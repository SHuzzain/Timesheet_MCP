/**
 * Smoke test: login + list projects.
 * Usage: pnpm smoke -- you@example.com your-password
 *    or: TIMESHEET_SMOKE_EMAIL=... TIMESHEET_SMOKE_PASSWORD=... pnpm smoke
 */
import { login } from "./session.js";
import { apiPost } from "./apiClient.js";
import { config } from "./config.js";

async function main() {
  const email = process.argv[2] || process.env.TIMESHEET_SMOKE_EMAIL;
  const password = process.argv[3] || process.env.TIMESHEET_SMOKE_PASSWORD;

  console.log("API:", config.apiUrl);

  if (!email || !password) {
    console.error(
      "Usage: pnpm smoke -- <email> <password>\n(or set TIMESHEET_SMOKE_EMAIL / TIMESHEET_SMOKE_PASSWORD)",
    );
    process.exit(1);
  }

  const user = await login({ email, password });
  console.log("Login OK:", user);

  const projects = await apiPost("/api/project/userProject", {
    id: user.user_id,
    userRoleID: user.userRoleID,
  });
  console.log(
    "Projects:",
    projects.success,
    Array.isArray(projects.result)
      ? `${projects.result.length} items`
      : projects.message,
  );

  console.log("Smoke passed.");
}

main().catch((error) => {
  console.error("Smoke failed:", error.message || error);
  process.exit(1);
});
