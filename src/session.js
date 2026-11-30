import { apiPost } from "./apiClient.js";

let session = null;

export function getSession() {
  return session;
}

export function clearSession() {
  session = null;
}

/**
 * Login with the user's own email/password (any employee).
 * No shared env credentials — each person logs in for their own timesheet.
 */
export async function login({ email, password } = {}) {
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

  session = {
    user_id: user.id,
    userRoleID: user.userRoleID,
    email: user.email,
    name:
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      user.username ||
      user.email,
    raw: user,
  };

  return {
    user_id: session.user_id,
    userRoleID: session.userRoleID,
    email: session.email,
    name: session.name,
  };
}

export async function ensureSession() {
  if (session?.user_id) return session;
  throw new Error(
    "Not logged in. Call login first with the user's Timesheet email and password.",
  );
}
