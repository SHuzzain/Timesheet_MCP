import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { apiPost } from "./apiClient.js";

const als = new AsyncLocalStorage();

/** @type {Map<string, { user: object|null, pending?: boolean, expiresAt: number }>} */
const byToken = new Map();
/** @type {Map<string, string>} alias -> session_token */
const aliases = new Map();
/** @type {Map<string, { session_token: string, expiresAt: number }>} browser login pending id */
const pendingLogins = new Map();

const STDIO_KEY = "stdio";
const TTL_MS = 8 * 60 * 60 * 1000;
const PENDING_TTL_MS = 15 * 60 * 1000;

function sessionKey() {
  return als.getStore()?.mcpSessionId || STDIO_KEY;
}

function pruneExpired() {
  const now = Date.now();
  for (const [token, row] of byToken.entries()) {
    if (row.expiresAt < now) byToken.delete(token);
  }
  for (const [pending, row] of pendingLogins.entries()) {
    if (row.expiresAt < now) pendingLogins.delete(pending);
  }
  for (const [alias, token] of aliases.entries()) {
    if (!byToken.has(token)) aliases.delete(alias);
  }
}

export function runWithMcpSessionId(mcpSessionId, fn) {
  return als.run({ mcpSessionId: mcpSessionId || STDIO_KEY }, fn);
}

export function dropTimesheetSession(mcpSessionId) {
  if (!mcpSessionId) return;
  aliases.delete(`mcp:${mcpSessionId}`);
}

function toPublicUser(user) {
  return {
    user_id: user.user_id,
    userRoleID: user.userRoleID,
    email: user.email,
    name: user.name,
  };
}

function getRow(token) {
  if (!token) return null;
  pruneExpired();
  const row = byToken.get(token);
  if (!row || row.expiresAt < Date.now()) {
    if (token) byToken.delete(token);
    return null;
  }
  return row;
}

function getByToken(token) {
  return getRow(token)?.user || null;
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

function bindContextAliases(token, extra) {
  bindAlias(`mcp:${sessionKey()}`, token);
  for (const alias of aliasesFromExtra(extra)) {
    bindAlias(alias, token);
  }
}

/**
 * Validate Timesheet credentials (does not bind).
 */
export async function loginWithCredentials({ email, password } = {}) {
  if (!email || !password) {
    throw new Error("email and password are required.");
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

/**
 * Start a browser login (password never goes through ChatGPT).
 * Returns login_url + session_token to reuse after the user signs in.
 */
export function startBrowserLogin(publicBaseUrl, extra) {
  pruneExpired();
  const session_token = randomUUID();
  const pending = randomUUID();
  const expiresAt = Date.now() + TTL_MS;

  byToken.set(session_token, { user: null, pending: true, expiresAt });
  pendingLogins.set(pending, {
    session_token,
    expiresAt: Date.now() + PENDING_TTL_MS,
  });
  bindContextAliases(session_token, extra);

  const base = String(publicBaseUrl || "").replace(/\/$/, "");
  const login_url = `${base}/login?pending=${encodeURIComponent(pending)}`;

  return {
    session_token,
    login_url,
    /** Minutes until the browser login_url expires — NOT the logged-in session. */
    login_url_expires_in_minutes: Math.floor(PENDING_TTL_MS / 60000),
    /** Hours the session_token stays valid after successful browser sign-in. */
    session_expires_in_hours: Math.floor(TTL_MS / (60 * 60 * 1000)),
    /** @deprecated Same as login_url_expires_in_minutes (link only, not session). */
    expires_in_minutes: Math.floor(PENDING_TTL_MS / 60000),
    note:
      "Open login_url in a browser within login_url_expires_in_minutes. Do NOT type the password in chat. After sign-in, session_token lasts session_expires_in_hours — always pass it on later tools. Do not tell the user the session expires in 15 minutes.",
  };
}

export function getPendingLogin(pendingId) {
  pruneExpired();
  return pendingLogins.get(pendingId) || null;
}

/**
 * Complete browser form login and bind the user to the pending session_token.
 */
export async function completeBrowserLogin(pendingId, { email, password }) {
  pruneExpired();
  const pending = pendingLogins.get(pendingId);
  if (!pending) {
    throw new Error("Login link expired. Call the login tool again for a new link.");
  }

  const user = await loginWithCredentials({ email, password });
  byToken.set(pending.session_token, {
    user,
    pending: false,
    expiresAt: Date.now() + TTL_MS,
  });
  pendingLogins.delete(pendingId);

  return {
    session_token: pending.session_token,
    user: toPublicUser(user),
  };
}

/** Bind a Timesheet user (OAuth/legacy helpers). */
export function bindUserSession(user, mcpSessionId) {
  const token = randomUUID();
  byToken.set(token, { user, expiresAt: Date.now() + TTL_MS });
  const key = mcpSessionId || sessionKey();
  bindAlias(`mcp:${key}`, token);
  return { ...toPublicUser(user), session_token: token };
}

/**
 * Direct credential login (Cursor/stdio only). Prefer startBrowserLogin for ChatGPT.
 */
export async function login({ email, password } = {}, extra) {
  pruneExpired();
  const user = await loginWithCredentials({ email, password });
  const token = randomUUID();
  byToken.set(token, { user, expiresAt: Date.now() + TTL_MS });
  bindContextAliases(token, extra);

  return {
    ...toPublicUser(user),
    session_token: token,
    note: "Pass session_token to every later tool call.",
  };
}

export function clearSession({ session_token, extra } = {}) {
  let resolved = session_token || null;
  if (!resolved) {
    for (const alias of aliasesFromExtra(extra)) {
      const t = aliases.get(alias);
      if (t) {
        resolved = t;
        break;
      }
    }
  }
  if (!resolved) {
    resolved = aliases.get(`mcp:${sessionKey()}`) || null;
  }

  if (resolved) {
    byToken.delete(resolved);
    for (const [alias, token] of aliases.entries()) {
      if (token === resolved) aliases.delete(alias);
    }
  }
}

function resolveToken({ session_token, extra } = {}) {
  if (session_token) return session_token;
  for (const alias of aliasesFromExtra(extra)) {
    const t = aliases.get(alias);
    if (t) return t;
  }
  return aliases.get(`mcp:${sessionKey()}`) || null;
}

/**
 * Resolve logged-in user. Throws with login guidance if pending or missing.
 */
export async function ensureSession({ session_token, extra } = {}) {
  pruneExpired();

  const token = resolveToken({ session_token, extra });
  const row = getRow(token);

  if (row?.user) {
    for (const alias of aliasesFromExtra(extra)) {
      bindAlias(alias, token);
    }
    return row.user;
  }

  if (row?.pending) {
    throw new Error(
      "Browser login not finished yet. Open the login_url from the login tool, sign in there (do not type the password in chat), then retry with the same session_token.",
    );
  }

  // Try other aliases even without explicit token
  for (const alias of aliasesFromExtra(extra)) {
    const user = getByToken(aliases.get(alias));
    if (user) return user;
  }
  const mcpUser = getByToken(aliases.get(`mcp:${sessionKey()}`));
  if (mcpUser) return mcpUser;

  throw new Error(
    "Not logged in or session was lost (pass the same session_token from login; logged-in sessions last ~8 hours, but a free-host restart can wipe in-memory sessions). Call login (no password in chat), open login_url, then retry with the new session_token. Do not claim sessions expire in 15 minutes — that is only the login link.",
  );
}

export function getSession() {
  return getByToken(aliases.get(`mcp:${sessionKey()}`));
}
