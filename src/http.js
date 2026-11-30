#!/usr/bin/env node
/**
 * Timesheet MCP over Streamable HTTP — for Render / free hosting.
 * Endpoint: POST|GET|DELETE /mcp
 * Auth: Authorization: Bearer <MCP_API_KEY>
 */
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createTimesheetServer } from "./createServer.js";
import { config } from "./config.js";
import {
  dropTimesheetSession,
  runWithMcpSessionId,
} from "./session.js";

const PORT = Number(process.env.PORT) || 8080;
const MCP_API_KEY = process.env.MCP_API_KEY || "";

const IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 200;

/** @type {Map<string, { transport: StreamableHTTPServerTransport, open: number, lastActive: number }>} */
const sessions = new Map();

function requireBearer(req, res, next) {
  if (!MCP_API_KEY) {
    res.status(500).json({
      error: "Server misconfigured: MCP_API_KEY is not set",
    });
    return;
  }
  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || match[1] !== MCP_API_KEY) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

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

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    name: "timesheet-mcp",
    transport: "streamable-http",
    mcp: "/mcp",
    api: config.apiUrl,
  });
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

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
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

      // During initialize, session id may not exist yet; after init header is set.
      await runWithMcpSessionId(transport.sessionId || "pending", () =>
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

app.post("/mcp", requireBearer, handleMcp);
app.get("/mcp", requireBearer, handleMcp);
app.delete("/mcp", requireBearer, handleMcp);

app.listen(PORT, "0.0.0.0", () => {
  console.error(
    `timesheet-mcp http ready on :${PORT}/mcp (api=${config.apiUrl})`,
  );
  if (!MCP_API_KEY) {
    console.error("WARNING: MCP_API_KEY is not set — requests will fail auth");
  }
});
