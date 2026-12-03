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
  "prepare_timesheet_put",
  "put_timesheet",
  "update_timesheet_entry",
  "update_timesheet",
];

/** Tools that must exist on a current ChatGPT plugin cache. */
export const REQUIRED_TOOLS = [
  "get_my_task_style",
  "mcp_info",
  "check_ready",
  "prepare_timesheet_put",
  "update_timesheet_entry",
];

export const WHATS_NEW = [
  "put_timesheet re-reads the day and returns verified + mismatches",
  "schedule_warnings on prepare/put (gaps, overlaps soft hint, expected_hours)",
  "update_timesheet_entry — patch one row by index without rewriting the day",
  "Write logic extracted; membership always checked on put",
];

export const REFRESH_INSTRUCTIONS =
  "ChatGPT cached an old tool list. Refresh the Timesheet plugin: Plugins → Timesheet → Refresh (or remove and re-add). Then start a NEW chat and @Timesheet again before putting timesheet.";

export const REFRESH_HINT =
  "If you cannot call get_my_task_style, mcp_info, check_ready, or prepare_timesheet_put, ask the user to refresh the Timesheet plugin and open a new chat. Do not put timesheet until those tools are available.";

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
