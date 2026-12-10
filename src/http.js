#!/usr/bin/env node
/**
 * Timesheet MCP over Streamable HTTP — public MCP (no gateway auth).
 *
 * ChatGPT / Cursor connect with "No authentication".
 * Timesheet identity: browser /login page (password never in chat), or
 * optional email/password on the login tool for local Cursor.
 *
 * Endpoint: POST|GET|DELETE /mcp
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createTimesheetServer } from "./createServer.js";
import { config } from "./config.js";
import {
  completeBrowserLogin,
  dropTimesheetSession,
  getPendingLogin,
  runWithMcpSessionId,
} from "./session.js";
import { buildCoffeeTip } from "./coffeeTip.js";
import { renderLoginPage } from "./oauth/loginPage.js";
import {
  REFRESH_INSTRUCTIONS,
  TOOLS,
  VERSION,
  WHATS_NEW,
} from "./version.js";

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC_BASE_URL = config.publicBaseUrl;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

const IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 200;

/** @type {Map<string, { transport: StreamableHTTPServerTransport, open: number, lastActive: number }>} */
const sessions = new Map();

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
app.use(express.static(PUBLIC_DIR));

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, mcp-session-id, MCP-Protocol-Version",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    name: "timesheet-mcp",
    version: VERSION,
    transport: "streamable-http",
    mcp: "/mcp",
    api: config.apiUrl,
    tools: TOOLS,
    whats_new: WHATS_NEW,
    refresh: REFRESH_INSTRUCTIONS,
    auth: {
      mcp: "public",
      timesheetLogin: "browser /login (preferred) or login tool",
      login: "/login",
    },
  });
});

app.get("/login", (req, res) => {
  const pending = String(req.query.pending || "");
  const tip = buildCoffeeTip(config);
  if (!pending || !getPendingLogin(pending)) {
    res.status(400).type("html").send(
      renderLoginPage({
        tip,
        error: "Missing or expired login link. Ask ChatGPT to call login again.",
        pending: "",
      }),
    );
    return;
  }
  res.type("html").send(renderLoginPage({ tip, pending }));
});

app.post("/login", async (req, res) => {
  const pending = String(req.body.pending || "");
  const email = String(req.body.email || "");
  const password = String(req.body.password || "");
  const tip = buildCoffeeTip(config);
  try {
    await completeBrowserLogin(pending, { email, password });
    res.type("html").send(renderLoginPage({ tip, success: true }));
  } catch (error) {
    res.status(401).type("html").send(
      renderLoginPage({
        tip,
        pending,
        error: error.message || "Login failed",
      }),
    );
  }
});

async function handleMcp(req, res) {
  const sessionId = req.headers["mcp-session-id"];

  try {
    const existing = sessionId ? sessions.get(sessionId) : undefined;

    if (existing) {
      trackResponse(existing, res);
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

app.post("/mcp", handleMcp);
app.get("/mcp", handleMcp);
app.delete("/mcp", handleMcp);

app.listen(PORT, "0.0.0.0", () => {
  console.error(
    `timesheet-mcp public http ready on ${PUBLIC_BASE_URL}/mcp (api=${config.apiUrl})`,
  );
});
