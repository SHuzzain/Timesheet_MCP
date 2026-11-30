import { AsyncLocalStorage } from "node:async_hooks";
import { apiPost } from "./apiClient.js";

const als = new AsyncLocalStorage();
/** @type {Map<string, object>} */
const timesheetByMcpSession = new Map();

const STDIO_KEY = "stdio";

function sessionKey() {
  return als.getStore()?.mcpSessionId || STDIO_KEY;
}

/**
 * Run fn with Timesheet login scoped to this MCP connection session id.
 */
export function runWithMcpSessionId(mcpSessionId, fn) {
  return als.run({ mcpSessionId: mcpSessionId || STDIO_KEY }, fn);
}

export function dropTimesheetSession(mcpSessionId) {
  if (mcpSessionId) timesheetByMcpSession.delete(mcpSessionId);
}

export function getSession() {
  return timesheetByMcpSession.get(sessionKey()) || null;
}

export function clearSession() {
  timesheetByMcpSession.delete(sessionKey());
}

function toPublicUser(session) {
  return {
    user_id: session.user_id,
    userRoleID: session.userRoleID,
    email: session.email,
    name: session.name,
  };
}

/**
 * Validate Timesheet credentials and return a session user object (does not bind to MCP session).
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
  const key = mcpSessionId || sessionKey();
  timesheetByMcpSession.set(key, user);
  return toPublicUser(user);
}

/**
 * Login with the user's own email/password (any employee).
 */
export async function login({ email, password } = {}) {
  const session = await loginWithCredentials({ email, password });
  timesheetByMcpSession.set(sessionKey(), session);
  return toPublicUser(session);
}

export async function ensureSession() {
  const session = getSession();
  if (session?.user_id) return session;
  throw new Error(
    "Not logged in. Call login first with the user's Timesheet email and password.",
  );
}
