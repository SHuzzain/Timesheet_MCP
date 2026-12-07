import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import customParseFormat from "dayjs/plugin/customParseFormat.js";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

/** Timesheet UI users are in India; Render runs UTC — always build wall-clock times in this zone. */
const TZ = process.env.TIMESHEET_TZ || "Asia/Kolkata";

/**
 * Exact constant from Timesheet UI / backend helpers/timeCalculator.js
 * (not 1/60 — matches conversion tooltip 0.25 / 0.50 / 0.75).
 */
const ONE_BY_SIXTY = 0.0166666666666667;

/**
 * Only Permission(2) & Leave(3) are excluded from day TOTAL (UI consider_bill nonbill).
 * Break(1) / lunch counts toward total_hours even when billable is false.
 */
const NONBILL_PROJECT_IDS = new Set([2, 3]);

/**
 * Same as frontend convertTimeToOne(time_spent) — raw hour float before formatNumber.
 */
export function convertTimeToOne(timespentArr) {
  if (!timespentArr?.length || !timespentArr[0] || !timespentArr[1]) return 0;
  const milliSec =
    dayjs(timespentArr[1]).valueOf() - dayjs(timespentArr[0]).valueOf();
  const calMints = milliSec / (1000 * 60);
  const mintsToRound =
    calMints * ONE_BY_SIXTY > 0 ? calMints * ONE_BY_SIXTY : 0;
  return mintsToRound || 0;
}

/** Same as AddLogBdyDnD formatNumber — 1, "0.25", "2.50", etc. */
export function formatHoursNumber(mintsToRound) {
  const roundedNumber = Number(mintsToRound).toFixed(2);
  if (roundedNumber.endsWith(".00")) {
    return Math.floor(Number(roundedNumber));
  }
  return Number(roundedNumber);
}

/**
 * Hours between two dayjs/ISO values (UI-compatible, 2-decimal).
 */
export function hoursBetween(start, end) {
  return formatHoursNumber(convertTimeToOne([start, end]));
}

export function defaultConsiderBill(entry) {
  const projectId = Number(entry?.project_id);
  // Permission / Leave never count toward day TOTAL.
  if (NONBILL_PROJECT_IDS.has(projectId)) return "nonbill";
  // Break (1) / lunch always counts — even if agent sets billable:false or nonbill.
  if (projectId === 1) return "bill";
  if (entry?.consider_bill === "bill" || entry?.consider_bill === "nonbill") {
    return entry.consider_bill;
  }
  // Do NOT map billable:false → nonbill. billable = client billing only.
  return "bill";
}

function paddedHm(h, m) {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Accept flexible chat times:
 * - 24h: "20:05", "10:05", "10"
 * - 12h: "8:05 PM", "8pm", "10am"
 * Returns { h, m, padded, meridiem } where meridiem is "am"|"pm"|null.
 */
export function parseHm(timeHm) {
  const raw = String(timeHm)
    .trim()
    .toLowerCase()
    .replace(/\./g, ":")
    .replace(/\s+/g, " ");

  const ampm = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(raw);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = Number(ampm[2] || "0");
    const mer = ampm[3].toLowerCase();
    if (h < 1 || h > 12 || m < 0 || m > 59) {
      throw new Error(`Invalid time "${timeHm}". Examples: 10am, 8:05 PM.`);
    }
    if (mer === "am") {
      if (h === 12) h = 0;
    } else if (h !== 12) {
      h += 12;
    }
    return { h, m, padded: paddedHm(h, m), meridiem: mer };
  }

  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(raw);
  if (!match) {
    throw new Error(
      `Invalid time "${timeHm}". Examples: 10, 10:05, 10am, 8pm, 20:05.`,
    );
  }
  const h = Number(match[1]);
  const m = Number(match[2] || "0");
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new Error(`Invalid time "${timeHm}". Examples: 10, 10:05, 8pm.`);
  }
  return { h, m, padded: paddedHm(h, m), meridiem: null };
}

/**
 * Workday slang: "10 to 8" → end 8 with no am/pm after a morning start means 8 PM.
 */
export function resolveEndAfterStart(start, end) {
  const startMins = start.h * 60 + start.m;
  const endMins = end.h * 60 + end.m;
  if (
    !end.meridiem &&
    end.h >= 1 &&
    end.h <= 11 &&
    startMins >= endMins &&
    (start.meridiem === "am" || (!start.meridiem && start.h < 12))
  ) {
    const h = end.h + 12;
    return { h, m: end.m, padded: paddedHm(h, end.m), meridiem: "pm" };
  }
  return end;
}

/**
 * Combine YYYY-MM-DD + HH:mm into an ISO datetime in Timesheet local timezone
 * (Asia/Kolkata), matching what the browser UI stores.
 */
export function combineDateAndTime(dateStr, timeHm, { nextDay = false } = {}) {
  const parsed = typeof timeHm === "object" ? timeHm : parseHm(timeHm);
  const datePart = dayjs(dateStr).format("YYYY-MM-DD");
  let local = dayjs.tz(
    `${datePart} ${parsed.padded}:00`,
    "YYYY-MM-DD HH:mm:ss",
    TZ,
  );
  if (!local.isValid()) {
    throw new Error(`Invalid date/time "${dateStr} ${parsed.padded}"`);
  }
  if (nextDay) local = local.add(1, "day");
  return local.toISOString();
}

/**
 * Calendar YYYY-MM-DD in Timesheet TZ.
 * API dates are often UTC midnight IST (e.g. 2026-12-01T18:30:00Z = Dec 2 IST).
 * Plain dayjs(...).format("YYYY-MM-DD") would shift those to the previous UTC day.
 */
export function calendarDateInTz(value) {
  const raw = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

  // API getTimeSheet formats dates as "2 DECEMBER 2026"
  const apiLabel = dayjs(
    raw,
    ["D MMMM YYYY", "DD MMMM YYYY", "D MMM YYYY", "DD MMM YYYY"],
    true,
  );
  if (apiLabel.isValid()) {
    return apiLabel.format("YYYY-MM-DD");
  }

  const parsed = dayjs(value);
  if (!parsed.isValid()) {
    throw new Error(`Invalid date "${value}". Use YYYY-MM-DD.`);
  }
  return parsed.tz(TZ).format("YYYY-MM-DD");
}

export function monthNameFromDate(dateStr) {
  return dayjs.tz(calendarDateInTz(dateStr), TZ).format("MMMM");
}

export function yearFromDate(dateStr) {
  return dayjs.tz(calendarDateInTz(dateStr), TZ).year();
}

/** Calendar "today" in Timesheet timezone (Asia/Kolkata by default). */
export function todayInTimesheetTz() {
  return dayjs().tz(TZ).format("YYYY-MM-DD");
}

/**
 * Writes allowed for today or past dates only (no future).
 */
export function assertDateNotFuture(dateStr) {
  const parsed = dayjs(String(dateStr).trim());
  if (!parsed.isValid()) {
    throw new Error(`Invalid date "${dateStr}". Use YYYY-MM-DD.`);
  }
  const date = parsed.format("YYYY-MM-DD");
  const today = todayInTimesheetTz();
  if (date > today) {
    throw new Error(
      `Cannot put/update a future timesheet (${date}). Only today (${today}) or past dates are allowed.`,
    );
  }
  return date;
}

/**
 * Build timesheet_data rows the API expects from agent-friendly entries.
 * Times are wall-clock in TIMESHEET_TZ (default Asia/Kolkata).
 * If end_time is earlier than start_time, end is treated as next calendar day.
 */
export function buildTimesheetData(dateStr, entries = []) {
  return entries.map((entry) => {
    const start = parseHm(entry.start_time);
    const end = resolveEndAfterStart(start, parseHm(entry.end_time));
    const startIso = combineDateAndTime(dateStr, start);
    let endIso = combineDateAndTime(dateStr, end);
    if (dayjs(endIso).valueOf() <= dayjs(startIso).valueOf()) {
      endIso = combineDateAndTime(dateStr, end, { nextDay: true });
    }
    const time_spent = [startIso, endIso];
    const individual_hours = formatHoursNumber(convertTimeToOne(time_spent));
    const consider_bill = defaultConsiderBill(entry);

    return {
      project_id: entry.project_id,
      project_name: entry.project_name ?? null,
      module_id: entry.module_id,
      module_name: entry.module_name ?? null,
      task: entry.task,
      leave_duration: null,
      billable: Boolean(entry.billable),
      time_spent,
      consider_bill,
      individual_hours,
      task_type: false,
      customModule: false,
      LeaveType: false,
    };
  });
}

/**
 * Same rules as AddLogBdyDnD calculatebillable.
 */
export function calculateBillableTotals(timesheetData) {
  let bill = 0;
  let nonbill = 0;

  for (const itm of timesheetData) {
    const hrs = convertTimeToOne(itm?.time_spent);
    if (itm.billable === true && itm.consider_bill === "bill") {
      bill += hrs;
    } else if (
      itm.billable === false &&
      itm.consider_bill === "bill" &&
      Number(itm.project_id) !== 1
    ) {
      nonbill += hrs;
    }
  }

  return {
    total_billable_hours: Number(bill.toFixed(2)) || 0,
    total_nonBillable_hours: Number(nonbill.toFixed(2)) || 0,
  };
}

/**
 * Same as AddLogBdyDnD sumUpTotalHrs — only rows with consider_bill === "bill"
 * (Permission/Leave use nonbill and are excluded from total hrs).
 */
export function sumTotalHours(timesheetData) {
  let accTotal = 0;
  for (const item of timesheetData || []) {
    if (item?.consider_bill !== "bill") continue;
    if (!item?.time_spent?.[0] || !item?.time_spent?.[1]) continue;
    accTotal += convertTimeToOne(item.time_spent);
  }
  return Number(Number(accTotal).toFixed(2));
}

/**
 * Build full create/update body for /api/timesheet/create|edit.
 * On update, omit is_approved so we do not clear an existing approval flag.
 */
export function buildTimesheetPayload({
  user_id,
  userRoleID,
  date,
  entries,
  type = "working",
  id,
}) {
  const dateStr = dayjs(date).format("YYYY-MM-DD");
  const timesheet_data = buildTimesheetData(dateStr, entries);
  const totals = calculateBillableTotals(timesheet_data);
  const total_hours = sumTotalHours(timesheet_data);

  const body = {
    user_id,
    userRoleID,
    date: dateStr,
    month: monthNameFromDate(dateStr),
    year: yearFromDate(dateStr),
    type,
    timesheet_data,
    total_hours,
    ...totals,
  };

  if (id == null) {
    body.is_approved = null;
  } else {
    body.id = id;
  }
  return body;
}

/** True when approval is fully approved (not pending / null). */
export function isTimesheetApproved(row) {
  const v = row?.is_approved;
  return v === true || v === 1 || v === "true";
}

/** HR marked the day/month billable via setBillable. */
export function isTimesheetBilled(row) {
  const v = row?.isBillable;
  return v === true || v === 1 || v === "true";
}

/**
 * Reject empty tasks, overlapping intervals, or >24h total for one day.
 * Uses built timesheet_data rows (ISO time_spent).
 */
export function assertSaneTimesheetEntries(timesheetData = []) {
  if (!Array.isArray(timesheetData) || !timesheetData.length) {
    throw new Error("At least one timesheet entry is required.");
  }

  const intervals = [];
  for (const row of timesheetData) {
    const task = String(row?.task || "").trim();
    if (!task) {
      throw new Error("Each entry needs a non-empty task description.");
    }
    const start = row?.time_spent?.[0];
    const end = row?.time_spent?.[1];
    if (!start || !end) {
      throw new Error(`Entry "${task}" is missing start/end time.`);
    }
    const a = dayjs(start).valueOf();
    const b = dayjs(end).valueOf();
    if (!(b > a)) {
      throw new Error(`Entry "${task}" has invalid time range.`);
    }
    intervals.push({ task, a, b });
  }

  intervals.sort((x, y) => x.a - y.a);
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i].a < intervals[i - 1].b) {
      throw new Error(
        `Overlapping entries: "${intervals[i - 1].task}" and "${intervals[i].task}". Adjust times so they do not overlap.`,
      );
    }
  }

  const total = sumTotalHours(timesheetData);
  if (total > 24) {
    throw new Error(
      `Total hours ${total} exceed 24 for one day. Fix entry times before putting.`,
    );
  }
  return total;
}

function hmInTz(iso) {
  return dayjs(iso).tz(TZ).format("HH:mm");
}

/** Rebuild agent-style entry fields from a stored timesheet_data row. */
export function entryFromStored(row) {
  return {
    project_id: Number(row.project_id),
    module_id: Number(row.module_id),
    project_name: row.project_name ?? undefined,
    module_name: row.module_name ?? undefined,
    task: String(row.task || "").trim(),
    start_time: hmInTz(row.time_spent?.[0]),
    end_time: hmInTz(row.time_spent?.[1]),
    billable: Boolean(row.billable),
    consider_bill: row.consider_bill === "nonbill" ? "nonbill" : "bill",
  };
}

/**
 * Soft warnings: gaps between sorted intervals, optional expected_hours mismatch.
 * Does not block save.
 */
export function collectScheduleWarnings(
  timesheetData = [],
  { expected_hours, minGapMinutes = 1 } = {},
) {
  const warnings = [];
  const intervals = [];
  for (const row of timesheetData) {
    const a = dayjs(row?.time_spent?.[0]).valueOf();
    const b = dayjs(row?.time_spent?.[1]).valueOf();
    if (!(b > a)) continue;
    intervals.push({
      task: String(row.task || "").trim(),
      a,
      b,
      start: hmInTz(row.time_spent[0]),
      end: hmInTz(row.time_spent[1]),
    });
  }
  intervals.sort((x, y) => x.a - y.a);
  for (let i = 1; i < intervals.length; i++) {
    const gapMin = (intervals[i].a - intervals[i - 1].b) / 60000;
    if (gapMin >= minGapMinutes) {
      warnings.push({
        type: "gap",
        minutes: Number(gapMin.toFixed(1)),
        message: `Gap of ${gapMin.toFixed(0)} min between "${intervals[i - 1].task}" (ends ${intervals[i - 1].end}) and "${intervals[i].task}" (starts ${intervals[i].start}).`,
      });
    }
  }

  const total = sumTotalHours(timesheetData);
  if (expected_hours != null && Number.isFinite(Number(expected_hours))) {
    const expected = Number(expected_hours);
    const delta = Number((total - expected).toFixed(2));
    if (Math.abs(delta) >= 0.25) {
      warnings.push({
        type: "expected_hours",
        total_hours: total,
        expected_hours: expected,
        delta,
        message: `Logged total ${total}h vs expected ${expected}h (delta ${delta > 0 ? "+" : ""}${delta}).`,
      });
    }
  }
  return warnings;
}

function normTask(t) {
  return String(t || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Compare requested timesheet_data to what is stored after save.
 */
export function compareTimesheetEntries(requested = [], saved = []) {
  const req = (requested || []).map((r) => ({
    project_id: Number(r.project_id),
    module_id: Number(r.module_id),
    task: normTask(r.task),
    start: hmInTz(r.time_spent?.[0]),
    end: hmInTz(r.time_spent?.[1]),
    individual_hours: Number(r.individual_hours),
  }));
  const got = (saved || []).map((r) => ({
    project_id: Number(r.project_id),
    module_id: Number(r.module_id),
    task: normTask(r.task),
    start: hmInTz(r.time_spent?.[0]),
    end: hmInTz(r.time_spent?.[1]),
    individual_hours: Number(r.individual_hours),
  }));

  const mismatches = [];
  if (req.length !== got.length) {
    mismatches.push({
      type: "count",
      message: `Entry count mismatch: requested ${req.length}, saved ${got.length}.`,
    });
  }
  const n = Math.max(req.length, got.length);
  for (let i = 0; i < n; i++) {
    const a = req[i];
    const b = got[i];
    if (!a || !b) {
      mismatches.push({
        type: "missing_row",
        index: i,
        message: !a ? `Extra saved row at index ${i}` : `Missing saved row at index ${i}`,
      });
      continue;
    }
    const fields = [];
    if (a.project_id !== b.project_id) fields.push("project_id");
    if (a.module_id !== b.module_id) fields.push("module_id");
    if (a.task !== b.task) fields.push("task");
    if (a.start !== b.start) fields.push("start_time");
    if (a.end !== b.end) fields.push("end_time");
    if (Number(a.individual_hours) !== Number(b.individual_hours)) {
      fields.push("individual_hours");
    }
    if (fields.length) {
      mismatches.push({
        type: "fields",
        index: i,
        fields,
        requested: a,
        saved: b,
        message: `Row ${i} differs on ${fields.join(", ")}.`,
      });
    }
  }

  return {
    verified: mismatches.length === 0,
    mismatches,
    requested_count: req.length,
    saved_count: got.length,
  };
}

/**
 * /api/timesheet/get returns result as:
 *   { timesheetData: [...], timesheet_details, monthReport }
 * Older shapes may be a bare array. Always normalize to the row list.
 */
export function normalizeTimesheetRows(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.timesheetData)) return result.timesheetData;
  if (Array.isArray(result?.timesheet)) return result.timesheet;
  if (Array.isArray(result?.data)) return result.data;
  return [];
}

/**
 * Find an existing timesheet row id for a calendar date in a /get result list.
 */
export function findTimesheetForDate(rows, dateStr) {
  const target = calendarDateInTz(dateStr);
  const list = normalizeTimesheetRows(rows);
  return (
    list.find((row) => calendarDateInTz(row.date) === target) || null
  );
}

export function findTimesheetById(rows, id) {
  const want = Number(id);
  if (!Number.isFinite(want)) return null;
  const list = normalizeTimesheetRows(rows);
  return list.find((row) => Number(row.id) === want) || null;
}

/**
 * Refuse writes when the row is missing, not owned, date-mismatched, locked,
 * approved, or billed. Rows from /get for session.user_id are already scoped.
 */
export function assertWritableTimesheetRow(
  row,
  { user_id, id, date } = {},
) {
  if (!row?.id) {
    throw new Error(
      "Timesheet not found for this user (wrong id or not your row).",
    );
  }
  if (id != null && Number(row.id) !== Number(id)) {
    throw new Error("Timesheet id does not match a row owned by this user.");
  }
  if (
    user_id != null &&
    row.user_id != null &&
    Number(row.user_id) !== Number(user_id)
  ) {
    throw new Error("Timesheet does not belong to this user.");
  }
  if (date) {
    const want = calendarDateInTz(date);
    const got = calendarDateInTz(row.date);
    if (got !== want) {
      throw new Error(
        `Timesheet id is for ${got}, not ${want}. Use put_timesheet with the correct date.`,
      );
    }
  }
  if (row.isLocked) {
    throw new Error("Timesheet is locked for this date. Please contact HR.");
  }
  if (isTimesheetApproved(row)) {
    throw new Error(
      "Timesheet is already approved. MCP cannot change approved days — contact your approver/HR.",
    );
  }
  if (isTimesheetBilled(row)) {
    throw new Error(
      "Timesheet is marked billed. MCP cannot change billed days — contact HR.",
    );
  }
  return row;
}

/**
 * Pull recent task strings from timesheet rows (newest first), skip breaks/leave noise.
 */
export function extractRecentTasks(rows, { limit = 40 } = {}) {
  const list = Array.isArray(rows) ? [...rows] : [];
  list.sort(
    (a, b) => dayjs(b.date).valueOf() - dayjs(a.date).valueOf(),
  );

  const tasks = [];
  const seen = new Set();

  for (const row of list) {
    const date = calendarDateInTz(row.date);
    const entries = Array.isArray(row.timesheet_data) ? row.timesheet_data : [];
    for (const entry of entries) {
      const task = String(entry?.task || "").trim();
      if (!task) continue;
      const lower = task.toLowerCase();
      if (
        lower === "break" ||
        lower === "lunch break" ||
        lower === "lunch" ||
        lower.includes("leave")
      ) {
        continue;
      }
      const key = lower;
      if (seen.has(key)) continue;
      seen.add(key);
      tasks.push({
        date,
        project_name: entry.project_name || null,
        module_name: entry.module_name || null,
        task,
      });
      if (tasks.length >= limit) return tasks;
    }
  }
  return tasks;
}

/**
 * Lightweight style notes from sample task lines (for the agent, not the user).
 */
/**
 * Soft heuristic: task text that looks like generic AI / corporate prose.
 * Does not block save — callers attach style_warning for the agent.
 */
export function detectFormalAiProse(tasks = []) {
  const buzz =
    /\b(leverage|utilize|utilising|streamline|comprehensive|facilitate|robust|seamless|enhance|optimiz(?:e|ing)|empower|synerg|stakeholder|deliverables|holistic|cutting[- ]edge)\b/i;
  const warnings = [];

  for (const raw of tasks) {
    const task = String(raw || "").trim();
    if (!task) continue;
    const reasons = [];
    if (task.length > 140) reasons.push("very_long");
    if ((task.match(/,/g) || []).length >= 3) reasons.push("many_commas");
    if (buzz.test(task)) reasons.push("buzzwords");
    if (/[.!?].*[.!?]/.test(task)) reasons.push("multi_sentence");
    if (reasons.length) {
      warnings.push({ task, reasons });
    }
  }

  if (!warnings.length) return null;
  return {
    message:
      "Some task lines look like formal AI prose. Offer to rewrite using get_my_task_style examples in THIS user's slang, then update_timesheet / put_timesheet again.",
    tasks: warnings,
  };
}

export function summarizeTaskStyle(samples) {
  const lines = (samples || []).map((s) => s.task).filter(Boolean);
  if (!lines.length) {
    return {
      has_samples: false,
      guidance:
        "No past tasks found. Ask the user how they usually write task lines, keep it short and technical, avoid corporate fluff.",
    };
  }

  const avgLen =
    lines.reduce((n, t) => n + t.length, 0) / Math.max(lines.length, 1);
  const endsWithPeriod = lines.filter((t) => /\.\s*$/.test(t)).length;
  const startsCapital = lines.filter((t) => /^[A-Z]/.test(t)).length;
  const hasAnd = lines.filter((t) => /\band\b/i.test(t)).length;
  const mentionsFrontend = lines.filter((t) => /frontend|ui|react/i.test(t))
    .length;

  return {
    has_samples: true,
    sample_count: lines.length,
    avg_length_chars: Math.round(avgLen),
    usually_sentence_case_or_fragment: endsWithPeriod < lines.length / 2,
    often_starts_capital: startsCapital >= lines.length / 2,
    often_uses_and: hasAnd >= lines.length / 3,
    often_mentions_frontend_or_ui: mentionsFrontend >= lines.length / 4,
    guidance: [
      "Copy THIS user's voice from examples — same slang, same short technical fragments.",
      "Do NOT rewrite into formal sentences, buzzwords, or polished corporate English.",
      "Reuse their verbs/nouns when possible (e.g. privileges, frontend, fixes, testing).",
      "Keep length similar to their samples; prefer one short line per work block.",
      "Show drafted task text to the user and adjust if they say it is not their style.",
    ].join(" "),
    examples: lines.slice(0, 12),
  };
}
