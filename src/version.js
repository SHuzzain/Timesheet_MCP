import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
);

export const VERSION = pkg.version || "0.0.0";

export const TOOLS = [
  "login",
  "logout",
  "whoami",
  "list_my_projects",
  "list_my_modules",
  "get_my_timesheet",
  "get_my_task_style",
  "mcp_info",
  "check_ready",
  "check_holiday",
  "put_timesheet",
  "update_timesheet",
];

/** Tools that must exist on a current ChatGPT plugin cache. */
export const REQUIRED_TOOLS = [
  "get_my_task_style",
  "mcp_info",
  "check_ready",
];

export const WHATS_NEW = [
  "Fix put upsert: unwrap timesheetData from get (stops duplicate-date false fails)",
  "Parse API dates like '2 DECEMBER 2026'; prefer put_timesheet over update by id",
  "Hour math matches Timesheet UI; total_hours excludes Permission/Leave",
  "Writes: today/past only; reject locked, approved, billed",
];

export const REFRESH_INSTRUCTIONS =
  "ChatGPT cached an old tool list. Refresh the Timesheet plugin: Plugins → Timesheet → Refresh (or remove and re-add). Then start a NEW chat and @Timesheet again before putting timesheet.";

export const REFRESH_HINT =
  "If you cannot call get_my_task_style, mcp_info, or check_ready, ask the user to refresh the Timesheet plugin and open a new chat. Do not put timesheet until those tools are available.";

export function versionPayload() {
  return {
    server_version: VERSION,
    tools: TOOLS,
    required_tools: REQUIRED_TOOLS,
    whats_new: WHATS_NEW,
    refresh_instructions: REFRESH_INSTRUCTIONS,
    refresh_hint: REFRESH_HINT,
  };
}
