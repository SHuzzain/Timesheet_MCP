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
  assertDateNotFuture,
  assertSaneTimesheetEntries,
  assertWritableTimesheetRow,
  buildTimesheetPayload,
  detectFormalAiProse,
  extractRecentTasks,
  findTimesheetById,
  findTimesheetForDate,
  monthNameFromDate,
  normalizeTimesheetRows,
  summarizeTaskStyle,
  yearFromDate,
} from "./timesheetHelpers.js";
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
    .describe("Whether this row is billable (default false)"),
  consider_bill: z
    .enum(["bill", "nonbill"])
    .optional()
    .describe(
      "bill or nonbill. Permission(2)/Leave(3) default to nonbill and are excluded from total_hours like the UI",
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

/**
 * Load caller's month sheet and require a writable row they own (blocks IDOR by id).
 */
async function requireOwnedUnlockedTimesheet({ user_id, id, date }) {
  const month = monthNameFromDate(date);
  const year = yearFromDate(date);
  const payload = await apiPost("/api/timesheet/get", {
    user_id,
    month,
    year,
  });
  const rows = normalizeTimesheetRows(payload?.result);
  let row = findTimesheetById(rows, id);
  if (!row?.id) {
    const byDate = findTimesheetForDate(rows, date);
    if (byDate?.id) {
      throw new Error(
        `Timesheet id ${id} was not found for ${date}. That date's id is ${byDate.id}. Prefer put_timesheet (upsert by date) instead of update_timesheet.`,
      );
    }
    const ids = rows
      .map((r) => r?.id)
      .filter(Boolean)
      .slice(0, 20);
    throw new Error(
      `Timesheet id ${id} not found for ${month} ${year}. Available ids: ${ids.join(", ") || "none"}. Prefer put_timesheet.`,
    );
  }
  return assertWritableTimesheetRow(row, { user_id, id, date });
}

function flattenModules(modulesPayload) {
  if (Array.isArray(modulesPayload)) return modulesPayload;
  return [
    ...(modulesPayload?.mainModules || []),
    ...(modulesPayload?.draftModules || []),
  ];
}

/** Ensure each entry.project_id / module_id is on this user's lists. */
async function assertEntriesBelongToUser(session, entries = []) {
  const projectsPayload = await apiPost("/api/project/userProject", {
    id: session.user_id,
    userRoleID: session.userRoleID,
  });
  if (!projectsPayload?.success) {
    throw new Error(projectsPayload?.message || "Failed to verify projects");
  }
  const allowedProjects = new Set(
    (projectsPayload.result || []).map((p) => Number(p.value)),
  );
  const moduleCache = new Map();

  for (const entry of entries) {
    const project_id = Number(entry.project_id);
    const module_id = Number(entry.module_id);
    if (!allowedProjects.has(project_id)) {
      throw new Error(
        `project_id ${project_id} is not assigned to this user. Call list_my_projects.`,
      );
    }
    if (!moduleCache.has(project_id)) {
      const modPayload = await apiPost("/api/module/userModule", {
        id: session.user_id,
        userRoleID: session.userRoleID,
        project_id,
      });
      if (!modPayload?.success) {
        throw new Error(
          modPayload?.message || `Failed to verify modules for project ${project_id}`,
        );
      }
      const mods = flattenModules(modPayload.result).map((m) => ({
        module_id: Number(m.value),
        module_name: m.label || m.title,
      }));
      moduleCache.set(project_id, new Set(mods.map((m) => m.module_id)));
    }
    if (!moduleCache.get(project_id).has(module_id)) {
      throw new Error(
        `module_id ${module_id} is not valid for project ${project_id}. Call list_my_modules.`,
      );
    }
  }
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
        "WRITE FLOW (avoid timeouts): prepare_timesheet_put → then put_timesheet with the returned timesheet_id when present. Prefer put_timesheet over update_timesheet.",
        "On fetch failed / timeout: wake the MCP (health), retry prepare then put once with id — do not create a second row.",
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
        "Read-only preflight before put: validates date/entries, resolves timesheet_id for that day, checks locked/approved/billed. Then call put_timesheet with the returned timesheet_id to keep the write short.",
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
      },
      annotations: READ_ONLY,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, entries, type }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        assertDateNotFuture(date);
        await assertEntriesBelongToUser(session, entries);
        const body = buildTimesheetPayload({
          user_id: session.user_id,
          userRoleID: session.userRoleID,
          date,
          entries,
          type,
        });
        assertSaneTimesheetEntries(body.timesheet_data);

        const existingPayload = await apiPost("/api/timesheet/get", {
          user_id: session.user_id,
          month: body.month,
          year: body.year,
        });
        const monthRows = normalizeTimesheetRows(existingPayload?.result);
        const existing = findTimesheetForDate(monthRows, body.date);

        let writable = true;
        let block_reason = null;
        if (existing?.id) {
          try {
            assertWritableTimesheetRow(existing, {
              user_id: session.user_id,
              id: existing.id,
              date: body.date,
            });
          } catch (error) {
            writable = false;
            block_reason = error.message;
          }
        }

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
              ? `Call put_timesheet with id=${existing.id}, same date/entries (skips project re-check for a faster edit).`
              : "Call put_timesheet with same date/entries to create (omit id).",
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
        "Create or update one day's timesheet (upsert). Pass optional id from prepare_timesheet_put/get_my_timesheet for a faster edit. Date must be today or past.",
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
          .describe(
            "Existing timesheet id from prepare_timesheet_put or get_my_timesheet — forces edit path",
          ),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token, date, entries, type, id }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        assertDateNotFuture(date);

        // When id is known (after prepare), skip membership round-trips to beat ChatGPT timeouts.
        if (id == null) {
          await assertEntriesBelongToUser(session, entries);
        }

        const body = buildTimesheetPayload({
          user_id: session.user_id,
          userRoleID: session.userRoleID,
          date,
          entries,
          type,
        });
        assertSaneTimesheetEntries(body.timesheet_data);

        const existingPayload = await apiPost("/api/timesheet/get", {
          user_id: session.user_id,
          month: body.month,
          year: body.year,
        });
        const monthRows = normalizeTimesheetRows(existingPayload?.result);
        let existing =
          id != null
            ? findTimesheetById(monthRows, id)
            : findTimesheetForDate(monthRows, body.date);

        if (id != null && !existing?.id) {
          const byDate = findTimesheetForDate(monthRows, body.date);
          throw new Error(
            byDate?.id
              ? `id ${id} not found for ${body.date}; that date's id is ${byDate.id}. Retry put with id=${byDate.id}.`
              : `id ${id} not found for ${body.month} ${body.year}. Call prepare_timesheet_put first.`,
          );
        }

        if (existing?.id) {
          assertWritableTimesheetRow(existing, {
            user_id: session.user_id,
            id: existing.id,
            date: body.date,
          });
        }

        let action = "created";
        let payload;
        if (existing?.id) {
          action = "updated";
          body.id = existing.id;
          payload = await apiPost("/api/timesheet/edit", body);
          if (!payload?.success) {
            throw Object.assign(
              new Error(payload?.message || "Update failed"),
              { payload },
            );
          }
        } else {
          payload = await apiPost("/api/timesheet/create", body);
          if (!payload?.success) {
            const msg = String(payload?.message || "");
            if (/already exist/i.test(msg)) {
              const again = await apiPost("/api/timesheet/get", {
                user_id: session.user_id,
                month: body.month,
                year: body.year,
              });
              const againRows = normalizeTimesheetRows(again?.result);
              existing = findTimesheetForDate(againRows, body.date);
              if (!existing?.id) {
                const sample = againRows.slice(0, 10).map((r) => ({
                  id: r?.id,
                  date: r?.date,
                }));
                throw Object.assign(
                  new Error(
                    `Timesheet already exists for ${body.date} but id lookup failed. Sample rows: ${JSON.stringify(sample)}. Retry prepare_timesheet_put then put with timesheet_id.`,
                  ),
                  { payload },
                );
              }
              assertWritableTimesheetRow(existing, {
                user_id: session.user_id,
                date: body.date,
              });
              action = "updated";
              body.id = existing.id;
              payload = await apiPost("/api/timesheet/edit", body);
              if (!payload?.success) {
                throw Object.assign(
                  new Error(payload?.message || "Update failed"),
                  { payload },
                );
              }
            } else {
              throw Object.assign(
                new Error(payload?.message || "Create failed"),
                { payload },
              );
            }
          }
        }

        const style_warning = detectFormalAiProse(
          (entries || []).map((e) => e.task),
        );

        return ok({
          success: true,
          action,
          message:
            payload.message ||
            (action === "updated" ? "Timesheet updated" : "Timesheet created"),
          timesheet_id: body.id || payload.result?.id,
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
        "Update an existing timesheet by id. Prefer put_timesheet for most cases. Requires session_token, matching date, and an id from get_my_timesheet.",
      inputSchema: {
        session_token: sessionTokenField,
        id: z.number().describe("Existing timesheet row id from get_my_timesheet"),
        date: z.string().describe("Work date YYYY-MM-DD matching that id"),
        entries: z.array(entrySchema).min(1).describe("Full replacement log rows"),
        type: z
          .enum(["working", "semiWorking", "leave", "weekend", "publicHoliday"])
          .default("working"),
      },
      annotations: WRITE,
      _meta: PUBLIC_META,
    },
    async ({ session_token, id, date, entries, type }, extra) => {
      try {
        const session = await ensureSession({ session_token, extra });
        assertDateNotFuture(date);
        await assertEntriesBelongToUser(session, entries);
        const owned = await requireOwnedUnlockedTimesheet({
          user_id: session.user_id,
          id,
          date,
        });
        const body = buildTimesheetPayload({
          user_id: session.user_id,
          userRoleID: session.userRoleID,
          date,
          entries,
          type,
          id: owned.id,
        });
        assertSaneTimesheetEntries(body.timesheet_data);
        const payload = await apiPost("/api/timesheet/edit", body);
        if (!payload?.success) {
          throw Object.assign(new Error(payload?.message || "Update failed"), {
            payload,
          });
        }
        const style_warning = detectFormalAiProse(
          (entries || []).map((e) => e.task),
        );
        return ok({
          success: true,
          message: payload.message || "Timesheet updated",
          result: payload.result,
          style_reminder: STYLE_REMINDER,
          ...(style_warning ? { style_warning } : {}),
          server_version: VERSION,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}
