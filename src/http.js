#!/usr/bin/env node
/**
 * Timesheet MCP over Streamable HTTP — Render / free hosting.
 *
 * Auth:
 * - Cursor: Authorization: Bearer <MCP_API_KEY>
 * - ChatGPT: OAuth (Timesheet email/password login page) → Bearer access token
 *
 * Endpoint: POST|GET|DELETE /mcp
 */
import { randomUUID } from "node:crypto";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { createTimesheetServer } from "./createServer.js";
import { config } from "./config.js";
import {
  bindUserSession,
  dropTimesheetSession,
  runWithMcpSessionId,
} from "./session.js";
import { TimesheetAuthProvider } from "./oauth/timesheetAuthProvider.js";
import { renderLoginPage } from "./oauth/loginPage.js";

const PORT = Number(process.env.PORT) || 8080;
const MCP_API_KEY = process.env.MCP_API_KEY || "";
const PUBLIC_BASE_URL = (
  process.env.PUBLIC_BASE_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  `http://localhost:${PORT}`
).replace(/\/$/, "");

const IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 200;

/** @type {Map<string, { transport: StreamableHTTPServerTransport, open: number, lastActive: number }>} */
const sessions = new Map();

const issuerUrl = new URL(PUBLIC_BASE_URL);
const mcpServerUrl = new URL("/mcp", PUBLIC_BASE_URL);
const authProvider = new TimesheetAuthProvider({ publicBaseUrl: PUBLIC_BASE_URL });

function trackResponse(session, res) {
  if (!res.socket || res.destroyed) return;
  session.open += 1;
  res.on("close", () => {
    session.open -= 1;
    session.lastActive = Date.now();
  });
}

setInterval(() => {
  const cutoff = Date.now() - IDLE_MS;
  for (const [id, session] of sessions.entries()) {
    if (session.open === 0 && session.lastActive < cutoff) {
      session.transport.close().catch(() => {});
      dropTimesheetSession(id);
      sessions.delete(id);
    }
  }
}, 60_000).unref();

const app = createMcpExpressApp({ host: "0.0.0.0" });
app.use(express.urlencoded({ extended: false }));

// ChatGPT (browser + connectors) needs CORS on /mcp as well as OAuth routes.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, mcp-session-id, MCP-Protocol-Version",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, WWW-Authenticate");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.use(
  mcpAuthRouter({
    provider: authProvider,
    issuerUrl,
    baseUrl: issuerUrl,
    resourceServerUrl: mcpServerUrl,
    scopesSupported: ["mcp:tools"],
    resourceName: "Timesheet MCP",
    clientRegistrationOptions: {
      // ChatGPT retries during setup; default 20/hour is too easy to trip.
      rateLimit: { windowMs: 60 * 60 * 1000, max: 200 },
    },
  }),
);

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    name: "timesheet-mcp",
    transport: "streamable-http",
    mcp: "/mcp",
    api: config.apiUrl,
    auth: {
      oauth: true,
      login: "/login",
      bearerApiKey: Boolean(MCP_API_KEY),
    },
  });
});

app.get("/login", (req, res) => {
  const pending = String(req.query.pending || "");
  if (!pending || !authProvider.getPending(pending)) {
    res
      .status(400)
      .send(
        renderLoginPage({
          error: "Missing or expired login session. Start again from ChatGPT.",
          pending: "",
        }),
      );
    return;
  }
  res.type("html").send(renderLoginPage({ pending }));
});

app.post("/login", async (req, res) => {
  const pending = String(req.body.pending || "");
  const email = String(req.body.email || "");
  const password = String(req.body.password || "");
  try {
    const redirectTo = await authProvider.completeLogin(pending, {
      email,
      password,
    });
    res.redirect(redirectTo);
  } catch (error) {
    res.status(401).type("html").send(
      renderLoginPage({
        pending,
        error: error.message || "Login failed",
      }),
    );
  }
});

const PUBLIC_MCP_METHODS = new Set([
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "prompts/list",
  "notifications/initialized",
  "notifications/cancelled",
]);

function mcpMethodsFromBody(body) {
  if (!body) return [];
  if (Array.isArray(body)) {
    return body.map((item) => item?.method).filter(Boolean);
  }
  return body.method ? [body.method] : [];
}

/**
 * ChatGPT mixed auth: initialize/tools/list without token; protect tools/call.
 * Also allow unauthenticated GET probes — a 401 here is reported as
 * "The MCP server denied access" when Authentication is mixed.
 */
function isPublicDiscoveryRequest(req) {
  if (req.method === "DELETE") return false;
  if (req.method === "GET") return true;
  const methods = mcpMethodsFromBody(req.body);
  if (!methods.length) {
    return isInitializeRequest(req.body);
  }
  return methods.every(
    (method) =>
      PUBLIC_MCP_METHODS.has(method) || String(method).startsWith("notifications/"),
  );
}

/**
 * Accept either shared MCP_API_KEY (Cursor) or OAuth access token (ChatGPT).
 * Allow unauthenticated initialize/tools/list for ChatGPT plugin discovery.
 */
async function requireMcpAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1];

  if (token && MCP_API_KEY && token === MCP_API_KEY) {
    req.auth = {
      token,
      clientId: "mcp-api-key",
      scopes: ["mcp:tools"],
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      extra: { apiKey: true },
    };
    next();
    return;
  }

  if (!token && isPublicDiscoveryRequest(req)) {
    req.auth = null;
    next();
    return;
  }

  const oauthMiddleware = requireBearerAuth({
    verifier: authProvider,
    requiredScopes: [],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpServerUrl),
  });
  return oauthMiddleware(req, res, next);
}

function attachTimesheetUser(req, mcpSessionId) {
  const user = req.auth?.extra?.user;
  if (user && mcpSessionId) {
    bindUserSession(user, mcpSessionId);
  }
}

async function handleMcp(req, res) {
  const sessionId = req.headers["mcp-session-id"];

  try {
    const existing = sessionId ? sessions.get(sessionId) : undefined;

    if (existing) {
      trackResponse(existing, res);
      attachTimesheetUser(req, sessionId);
      await runWithMcpSessionId(sessionId, () =>
        existing.transport.handleRequest(req, res, req.body),
      );
      return;
    }

    if (!sessionId && isInitializeRequest(req.body)) {
      if (sessions.size >= MAX_SESSIONS) {
        res.status(503).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Too many open sessions" },
          id: null,
        });
        return;
      }

      let createdSessionId = null;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          createdSessionId = id;
          sessions.set(id, {
            transport,
            open: 0,
            lastActive: Date.now(),
          });
          attachTimesheetUser(req, id);
        },
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid && sessions.has(sid)) {
          dropTimesheetSession(sid);
          sessions.delete(sid);
        }
      };

      const server = createTimesheetServer();
      await server.connect(transport);

      await runWithMcpSessionId(createdSessionId || "pending", () =>
        transport.handleRequest(req, res, req.body),
      );
      return;
    }

    if (sessionId) {
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Session not found" },
        id: null,
      });
      return;
    }

    res.status(400).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Bad Request: No valid session ID provided",
      },
      id: null,
    });
  } catch (error) {
    console.error("MCP request error:", error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
}

app.post("/mcp", requireMcpAuth, handleMcp);
app.get("/mcp", requireMcpAuth, handleMcp);
app.delete("/mcp", requireMcpAuth, handleMcp);

app.listen(PORT, "0.0.0.0", () => {
  console.error(
    `timesheet-mcp http ready on ${PUBLIC_BASE_URL}/mcp (api=${config.apiUrl})`,
  );
  if (!MCP_API_KEY) {
    console.error("NOTE: MCP_API_KEY unset — Cursor Bearer key auth disabled; OAuth still works");
  }
});
