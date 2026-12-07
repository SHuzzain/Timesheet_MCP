import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiPost } from "./apiClient.js";
import { config } from "./config.js";
import {
  clearSession,
  ensureSession,
  login,
  startBrowserLogin,
} from "./session.js";
import dayjs from "dayjs";
import {
  detectFormalAiProse,
  extractRecentTasks,
  normalizeTimesheetRows,
  summarizeTaskStyle,
} from "./timesheetHelpers.js";
import {
  patchTimesheetEntry,
  prepareTimesheetDay,
  putTimesheetDay,
  requireOwnedWritableRow,
} from "./timesheetWrite.js";
import {
  REFRESH_HINT,
  VERSION,
  versionPayload,
} from "./version.js";

/** Public MCP: no gateway auth; Timesheet identity is via the login tool. */
const PUBLIC_META = {
  securitySchemes: [{ type: "noauth" }],
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
/** ChatGPT treats non-readOnly tools as write actions and asks permission first. */
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

/** ChatGPT often resets MCP sessions between tool batches — pass this every time. */
const sessionTokenField = z
  .string()
  .uuid()
  .optional()
  .describe(
    "session_token from the login tool response. Always pass it on later tools — ChatGPT may not keep the MCP session.",
  );

const entrySchema = z.object({
  project_id: z.number().describe("Project id from list_my_projects"),
  module_id: z.number().describe("Module id from list_my_modules"),
  task: z.string().describe("Task / work description for this log row"),
  start_time: z
    .string()
    .describe(
      "Start time India local. Flexible: 10, 10:05, 10am, 10:05 AM, 20:05",
    ),
  end_time: z
    .string()
    .describe(
      "End time India local. Flexible: 8, 8pm, 8:05 PM, 20:05. Chat slang like 10→8 means 8 PM.",
    ),
  project_name: z.string().optional(),
  module_name: z.string().optional(),
  billable: z
    .boolean()
    .optional()
    .describe(
      "Client-billable flag (default false). Does NOT remove hours from day TOTAL — Break/lunch stays in total_hours",
    ),
  consider_bill: z
    .enum(["bill", "nonbill"])
    .optional()
    .describe(
      "Counts toward day TOTAL when bill. Break/lunch = bill. Only Permission(2)/Leave(3) default to nonbill",
    ),
});

function ok(data, meta) {
  const result = {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
  if (meta) result._meta = meta;
  return result;
}

function fail(error) {
  const message = error?.message || String(error);
  const extra = error?.payload ? { api: error.payload } : {};
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ success: false, error: message, ...extra }, null, 2),
      },
    ],
    isError: true,
  };
}

const STYLE_REMINDER =
  "Task lines should match get_my_task_style examples for THIS user — short slang, not formal AI prose.";

function withLoginMeta(body, sessionToken, extraMeta = {}) {
  return ok(
    {
      ...body,
      ...versionPayload(),
    },
    {
      session_token: sessionToken,
      widgetSessionId: sessionToken,
      ...extraMeta,
    },
  );
}

function putSuccessPayload(result) {
  const { action, payload, timesheet_id, body, schedule_warnings, verification } =
    result;
  const style_warning = detectFormalAiProse(
    (body.timesheet_data || []).map((e) => e.task),
  );
  return {
    success: true,
    action,
    message:
      payload.message ||
      (action === "updated" ? "Timesheet updated" : "Timesheet created"),
    timesheet_id,
    verified: Boolean(verification?.verified),
    verification,
    schedule_warnings: schedule_warnings?.length ? schedule_warnings : undefined,
    request: {
      date: body.date,
      month: body.month,
      year: body.year,
      total_hours: body.total_hours,
      entries: body.timesheet_data.map((e) => ({
        project_id: e.project_id,
        module_id: e.module_id,
        task: e.task,
        individual_hours: e.individual_hours,
      })),
    },
    result: payload.result,
    style_reminder: STYLE_REMINDER,
    ...(style_warning ? { style_warning } : {}),
    server_version: VERSION,
  };
}

async function loadTaskStyleForUser(session, monthsBack = 3) {
  const allRows = [];
  const months_checked = [];
  for (let i = 0; i < monthsBack; i++) {
    const d = dayjs().subtract(i, "month");
    const month = d.format("MMMM");
    const year = d.year();
    months_checked.push({ month, year });
    const payload = await apiPost("/api/timesheet/get", {
      user_id: session.user_id,
      month,
      year,
    });
    if (payload?.success) {
      allRows.push(...normalizeTimesheetRows(payload.result));
    }
  }
  const recent_tasks = extractRecentTasks(allRows, { limit: 40 });
  const style = summarizeTaskStyle(recent_tasks);
  return { months_checked, recent_tasks, style };
}

/**
 * Build a new McpServer with all Timesheet tools registered.
 */
export function createTimesheetServer() {
  const server = new McpServer(
    {
      name: "timesheet-mcp",
      version: VERSION,
    },
    {
      instructions: [
        "NEVER ask the user to type a Timesheet password in chat. Call login with no args; show login_url; pass session_token on every later tool.",
        "VERSION / REFRESH: After login, call check_ready or get_my_task_style. If those tools are missing, ask the user to Refresh the Timesheet plugin and start a NEW chat.",
        "TASK WORDING: Call get_my_task_style before drafting; match THIS user's examples; show draft before put.",
        "WRITE FLOW: prepare_timesheet_put → put_timesheet (optional id). Prefer put over update_timesheet. For one task change use update_timesheet_entry.",
        "Trust verified=true from put only after save verification. On fetch failed: wake health URL, retry prepare then put once — no duplicate create.",
        "DATES: Only today (Asia/Kolkata) or past. Do not put locked, approved, or billed days.",
      ].join(" "),
    },
  );

  server.registerTool(
    "login",
    {
      description:
        "Start Timesheet sign-in. Prefer calling with NO email/password: returns a login_url for the user to open in a browser (password never enters chat). Returns session_token to pass to later tools. Optional email+password is only for trusted local/Cursor clients.",
      inputSchema: {
        email: z
          .string()
          .email()
          .optional()
          .describe("Only for local/Cursor — never ask ChatGPT users for this in chat"),
        password: z
          .string()
          .optional()
          .describe("Only for local/Cursor — never ask ChatGPT users for this in chat"),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ email, password }, extra) => {
      try {
        if (email && password) {
          const user = await login({ email, password }, extra);
          return withLoginMeta(
            {
              success: true,
              message: "Logged in",
              user,
              session_token: user.session_token,
            },
            user.session_token,
          );
        }

        const browser = startBrowserLogin(config.publicBaseUrl, extra);
        return withLoginMeta(
          {
            success: true,
            message:
              "Open login_url in your browser and sign in there. Do not type the password in this chat. Then call check_ready or get_my_task_style; if those tools are missing, ask the user to refresh the Timesheet plugin.",
            login_url: browser.login_url,
            session_token: browser.session_token,
            expires_in_minutes: browser.expires_in_minutes,
            note: browser.note,
          },
          browser.session_token,
          { login_url: browser.login_url },
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "mcp_info",
    {
      description:
        "Server version, tool list, whats_new, and ChatGPT refresh instructions. Call when unsure if the plugin cache is current.",
      inputSchema: {},
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async () => ok({ success: true, ...versionPayload() }),
  );

  server.registerTool(
    "check_ready",
    {
      description:
        "Preflight after login: confirms session, loads task style, returns next_step and refresh_hint. Prefer this before drafting a day's timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        months_back: z
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe("Months of history for style (default 3)"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, months_back }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const { months_checked, recent_tasks, style } =
          await loadTaskStyleForUser(session, months_back || 3);

        return ok({
          success: true,
          logged_in: true,
          user: {
            user_id: session.user_id,
            userRoleID: session.userRoleID,
            email: session.email,
            name: session.name,
          },
          style_loaded: Boolean(style?.has_samples),
          months_checked,
          recent_tasks,
          style,
          next_step: style?.has_samples
            ? "Draft today's task lines in this user's slang from style.examples, show the user, then put_timesheet after confirmation."
            : "No past task samples. Ask how they usually write task lines; keep short and technical.",
          missing_steps: [],
          ...versionPayload(),
          agent_reminder: REFRESH_HINT,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "logout",
    {
      description: "Clear the Timesheet login for this session_token.",
      inputSchema: { session_token: sessionTokenField },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      clearSession({ session_token, extra });
      return ok({ success: true, message: "Logged out" });
    },
  );

  server.registerTool(
    "whoami",
    {
      description: "Show the currently logged-in Timesheet user.",
      inputSchema: { session_token: sessionTokenField },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        return ok({
          success: true,
          user: {
            user_id: session.user_id,
            userRoleID: session.userRoleID,
            email: session.email,
            name: session.name,
          },
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "list_my_projects",
    {
      description:
        "List projects for the logged-in user. Pass session_token from login. Use project_id when putting timesheet.",
      inputSchema: { session_token: sessionTokenField },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const payload = await apiPost("/api/project/userProject", {
          id: session.user_id,
          userRoleID: session.userRoleID,
        });
        if (!payload?.success) {
          throw new Error(payload?.message || "Failed to list projects");
        }
        const projects = (payload.result || []).map((p) => ({
          project_id: p.value,
          project_name: p.label,
          customModule: p.customModule,
          customer_name: p.customer_name,
        }));
        return ok({
          success: true,
          session_token: session_token || undefined,
          count: projects.length,
          projects,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "list_my_modules",
    {
      description:
        "List modules for a project. Pass session_token from login. Use module_id when putting timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        project_id: z.number().describe("Project id from list_my_projects"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, project_id }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const payload = await apiPost("/api/module/userModule", {
          id: session.user_id,
          userRoleID: session.userRoleID,
          project_id,
        });
        if (!payload?.success) {
          throw new Error(payload?.message || "Failed to list modules");
        }
        const result = payload.result || {};
        const mapMod = (m) => ({
          module_id: m.value,
          module_name: m.label || m.title,
          project_id: m.project_id ?? project_id,
          isDraft: m.isDraft,
        });
        const modules = Array.isArray(result)
          ? result.map(mapMod)
          : {
              mainModules: (result.mainModules || []).map(mapMod),
              draftModules: (result.draftModules || []).map(mapMod),
            };
        return ok({ success: true, project_id, modules });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "get_my_timesheet",
    {
      description:
        "Get timesheet rows for a month/year. Also useful to learn how this user writes task lines. Pass session_token from login.",
      inputSchema: {
        session_token: sessionTokenField,
        month: z
          .string()
          .describe('Month name as stored by the API, e.g. "November"'),
        year: z.number().describe("Year, e.g. 2026"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, month, year }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const payload = await apiPost("/api/timesheet/get", {
          user_id: session.user_id,
          month,
          year,
        });
        if (!payload?.success) {
          throw new Error(payload?.message || "Failed to get timesheet");
        }
        const rows = normalizeTimesheetRows(payload.result);
        return ok({
          success: true,
          month,
          year,
          count: rows.length,
          timesheet: rows,
          // Keep raw envelope for debugging (timesheet_details / monthReport).
          data: payload.result,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "get_my_task_style",
    {
      description:
        "REQUIRED before drafting task text for put_timesheet. Loads this user's recent task lines and style notes so you match their slang/wording (not generic AI English). Pass session_token from login.",
      inputSchema: {
        session_token: sessionTokenField,
        months_back: z
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe("How many months of history to scan (default 3)"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, months_back }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const { months_checked, recent_tasks, style } =
          await loadTaskStyleForUser(session, months_back || 3);

        return ok({
          success: true,
          months_checked,
          recent_tasks,
          style,
          server_version: VERSION,
          agent_reminder:
            "Draft new task lines to sound like recent_tasks / style.examples. Show the draft to the user before put_timesheet.",
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "check_holiday",
    {
      description:
        "Check whether a date is a weekend or public holiday. Pass session_token from login.",
      inputSchema: {
        session_token: sessionTokenField,
        date: z.string().describe("Date YYYY-MM-DD"),
        type: z
          .enum(["weekend", "publicHoliday"])
          .default("weekend")
          .describe("Check as weekend or publicHoliday"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, type }, extra) => {
      try {
        await ensureSession({ session_token, extra });
        const payload = await apiPost("/api/timesheet/checkHoliday", {
          date,
          type,
        });
        return ok({
          success: payload?.success ?? false,
          message: payload?.message,
          result: payload?.result,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "prepare_timesheet_put",
    {
      description:
        "Read-only preflight: validates entries, gap/expected-hour warnings, resolves timesheet_id, checks locked/approved/billed. Then put_timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        date: z.string().describe("Work date YYYY-MM-DD (today or past)"),
        entries: z
          .array(entrySchema)
          .min(1)
          .describe("Proposed work log rows for the day"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working"),
        expected_hours: z
          .number()
          .optional()
          .describe("Optional expected day total; soft warning if mismatch"),
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, entries, type, expected_hours }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const { body, existing, writable, block_reason, schedule_warnings } =
          await prepareTimesheetDay(session, {
            date,
            entries,
            type,
            expected_hours,
          });

        return ok({
          success: true,
          date: body.date,
          month: body.month,
          year: body.year,
          exists: Boolean(existing?.id),
          timesheet_id: existing?.id || null,
          writable,
          block_reason,
          total_hours: body.total_hours,
          schedule_warnings,
          entry_preview: body.timesheet_data.map((e) => ({
            project_id: e.project_id,
            module_id: e.module_id,
            task: e.task,
            individual_hours: e.individual_hours,
            consider_bill: e.consider_bill,
          })),
          next_step: !writable
            ? "Do not put — see block_reason."
            : existing?.id
              ? `Call put_timesheet with id=${existing.id} and the same date/entries.`
              : "Call put_timesheet with the same date/entries to create (omit id).",
          server_version: VERSION,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "put_timesheet",
    {
      description:
        "Create or update one day's timesheet (upsert), then re-read to verify. Pass optional id from prepare. Date must be today or past.",
      inputSchema: {
        session_token: sessionTokenField,
        date: z.string().describe("Work date YYYY-MM-DD (today or past)"),
        entries: z
          .array(entrySchema)
          .min(1)
          .describe("One or more work log rows for the day"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working")
          .describe("Day type; usually working"),
        id: z
          .number()
          .optional()
          .describe("Existing timesheet id from prepare_timesheet_put"),
        expected_hours: z
          .number()
          .optional()
          .describe("Optional expected day total; soft warning if mismatch"),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async (
      { session_token, date, entries, type, id, expected_hours },
      extra,
    ) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const result = await putTimesheetDay(session, {
          date,
          entries,
          type,
          id,
          expected_hours,
        });
        return ok(putSuccessPayload(result));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "update_timesheet_entry",
    {
      description:
        "Patch a single log row by entry_index (0-based) on an existing day, then save and verify. Safer than replacing the whole day.",
      inputSchema: {
        session_token: sessionTokenField,
        date: z.string().describe("Work date YYYY-MM-DD"),
        entry_index: z
          .number()
          .int()
          .min(0)
          .describe("0-based index in that day's timesheet_data"),
        id: z.number().optional().describe("Optional timesheet id"),
        task: z.string().optional(),
        start_time: z.string().optional(),
        end_time: z.string().optional(),
        project_id: z.number().optional(),
        module_id: z.number().optional(),
        project_name: z.string().optional(),
        module_name: z.string().optional(),
        billable: z.boolean().optional(),
        consider_bill: z.enum(["bill", "nonbill"]).optional(),
        expected_hours: z.number().optional(),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async (
      {
        session_token,
        date,
        entry_index,
        id,
        task,
        start_time,
        end_time,
        project_id,
        module_id,
        project_name,
        module_name,
        billable,
        consider_bill,
        expected_hours,
      },
      extra,
    ) => {
      try {
        const session = await ensureSession({ session_token, extra });
        const result = await patchTimesheetEntry(session, {
          date,
          entry_index,
          id,
          expected_hours,
          patch: {
            task,
            start_time,
            end_time,
            project_id,
            module_id,
            project_name,
            module_name,
            billable,
            consider_bill,
          },
        });
        return ok({
          ...putSuccessPayload(result),
          patched_entry_index: entry_index,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "update_timesheet",
    {
      description:
        "Full-day replace by id. Prefer put_timesheet or update_timesheet_entry for single-task edits.",
      inputSchema: {
        session_token: sessionTokenField,
        id: z.number().describe("Existing timesheet row id"),
        date: z.string().describe("Work date YYYY-MM-DD matching that id"),
        entries: z.array(entrySchema).min(1).describe("Full replacement log rows"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working"),
        expected_hours: z.number().optional(),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token, id, date, entries, type, expected_hours }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        await requireOwnedWritableRow(session, { id, date });
        const result = await putTimesheetDay(session, {
          date,
          entries,
          type,
          id,
          expected_hours,
        });
        return ok(putSuccessPayload(result));
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}
