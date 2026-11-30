import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { apiPost } from "./apiClient.js";

const als = new AsyncLocalStorage();

/** @type {Map<string, { user: object, expiresAt: number }>} token -> session */
const byToken = new Map();
/** @type {Map<string, string>} alias (mcp:/oa:) -> session_token */
const aliases = new Map();

const STDIO_KEY = "stdio";
const TTL_MS = 8 * 60 * 60 * 1000;

function sessionKey() {
  return als.getStore()?.mcpSessionId || STDIO_KEY;
}

function pruneExpired() {
  const now = Date.now();
  for (const [token, row] of byToken.entries()) {
    if (row.expiresAt < now) {
      byToken.delete(token);
    }
  }
  for (const [alias, token] of aliases.entries()) {
    if (!byToken.has(token)) aliases.delete(alias);
  }
}

/**
 * Run fn with Timesheet login scoped to this MCP connection session id.
 */
export function runWithMcpSessionId(mcpSessionId, fn) {
  return als.run({ mcpSessionId: mcpSessionId || STDIO_KEY }, fn);
}

export function dropTimesheetSession(mcpSessionId) {
  if (!mcpSessionId) return;
  const token = aliases.get(`mcp:${mcpSessionId}`);
  aliases.delete(`mcp:${mcpSessionId}`);
  // Do not delete byToken — ChatGPT may still pass session_token after MCP session dies.
  void token;
}

function toPublicUser(user) {
  return {
    user_id: user.user_id,
    userRoleID: user.userRoleID,
    email: user.email,
    name: user.name,
  };
}

function getByToken(token) {
  if (!token) return null;
  pruneExpired();
  const row = byToken.get(token);
  if (!row) return null;
  if (row.expiresAt < Date.now()) {
    byToken.delete(token);
    return null;
  }
  return row.user;
}

function bindAlias(alias, token) {
  if (alias && token) aliases.set(alias, token);
}

function aliasesFromExtra(extra) {
  const meta = extra?._meta || {};
  const out = [];
  for (const key of ["openai/session", "openai/subject", "openai/user"]) {
    const value = meta[key];
    if (typeof value === "string" && value) {
      out.push(`oa:${key}:${value}`);
    }
  }
  return out;
}

/**
 * Validate Timesheet credentials and return a session user object (does not bind).
 */
export async function loginWithCredentials({ email, password } = {}) {
  if (!email || !password) {
    throw new Error(
      "email and password are required. Call the login tool with the user's Timesheet credentials.",
    );
  }

  const payload = await apiPost("/api/users/login", {
    email,
    password,
  });

  if (!payload?.success || !payload?.result) {
    throw new Error(payload?.message || "Login failed");
  }

  const user = payload.result;
  if (user.id === 1 || user.id === 2) {
    throw new Error(
      "Application Admin cannot create timesheets. Use an employee account.",
    );
  }

  return {
    user_id: user.id,
    userRoleID: user.userRoleID,
    email: user.email,
    name:
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      user.username ||
      user.email,
    raw: user,
  };
}

/** Bind a Timesheet user to the current (or given) MCP session key. */
export function bindUserSession(user, mcpSessionId) {
  const token = randomUUID();
  byToken.set(token, { user, expiresAt: Date.now() + TTL_MS });
  const key = mcpSessionId || sessionKey();
  if (key && key !== STDIO_KEY) bindAlias(`mcp:${key}`, token);
  return { ...toPublicUser(user), session_token: token };
}

/**
 * Login with the user's email/password. Returns session_token for later tools.
 * ChatGPT often starts a new MCP session per tool batch — pass session_token every time.
 */
export async function login({ email, password } = {}, extra) {
  pruneExpired();
  const user = await loginWithCredentials({ email, password });
  const token = randomUUID();
  byToken.set(token, { user, expiresAt: Date.now() + TTL_MS });

  const mcp = sessionKey();
  bindAlias(`mcp:${mcp}`, token);
  for (const alias of aliasesFromExtra(extra)) {
    bindAlias(alias, token);
  }

  return {
    ...toPublicUser(user),
    session_token: token,
    note: "Pass session_token to every later tool call (list_my_projects, put_timesheet, …).",
  };
}

export function clearSession({ session_token, extra } = {}) {
  const resolved =
    session_token ||
    (() => {
      for (const alias of aliasesFromExtra(extra)) {
        const t = aliases.get(alias);
        if (t) return t;
      }
      const mcp = sessionKey();
      if (mcp && mcp !== STDIO_KEY) return aliases.get(`mcp:${mcp}`);
      return null;
    })();

  if (resolved) {
    byToken.delete(resolved);
    for (const [alias, token] of aliases.entries()) {
      if (token === resolved) aliases.delete(alias);
    }
  }
}

/**
 * Resolve logged-in user from session_token, OpenAI chat meta, or MCP session.
 */
export async function ensureSession({ session_token, extra } = {}) {
  pruneExpired();

  let user = getByToken(session_token);
  if (user) {
    for (const alias of aliasesFromExtra(extra)) {
      bindAlias(alias, session_token);
    }
    return user;
  }

  for (const alias of aliasesFromExtra(extra)) {
    const token = aliases.get(alias);
    user = getByToken(token);
    if (user) return user;
  }

  const mcp = sessionKey();
  if (mcp && mcp !== STDIO_KEY) {
    user = getByToken(aliases.get(`mcp:${mcp}`));
    if (user) return user;
  }

  // Last resort: single stdio/local session
  if (mcp === STDIO_KEY) {
    user = getByToken(aliases.get(`mcp:${STDIO_KEY}`));
    if (user) return user;
    // legacy: token stored under raw key via old map shape — ignore
  }

  throw new Error(
    "Not logged in (session was lost — ChatGPT often resets MCP sessions). Call login again, then pass the returned session_token to list_my_projects / put_timesheet / etc.",
  );
}

export function getSession() {
  const mcp = sessionKey();
  if (mcp && mcp !== STDIO_KEY) {
    return getByToken(aliases.get(`mcp:${mcp}`));
  }
  return null;
}
