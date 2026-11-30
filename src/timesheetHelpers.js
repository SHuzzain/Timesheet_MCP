import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import customParseFormat from "dayjs/plugin/customParseFormat.js";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

/** Timesheet UI users are in India; Render runs UTC — always build wall-clock times in this zone. */
const TZ = process.env.TIMESHEET_TZ || "Asia/Kolkata";

const ONE_BY_SIXTY = 1 / 60;

/**
 * Hours between two dayjs/ISO values (same formula as the Timesheet UI).
 */
export function hoursBetween(start, end) {
  if (!start || !end) return 0;
  const milliSec = dayjs(end).valueOf() - dayjs(start).valueOf();
  const minutes = milliSec / (1000 * 60);
  const hours = minutes * ONE_BY_SIXTY;
  return hours > 0 ? Number(hours.toFixed(2)) : 0;
}

/**
 * Accept 24h ("20:05") or 12h ("8:05 PM", "08:05pm", "8.05 pm").
 * Returns padded 24h HH:mm for storage.
 */
export function parseHm(timeHm) {
  const raw = String(timeHm).trim().replace(/\./g, ":").replace(/\s+/g, " ");

  const ampm = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(raw);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = Number(ampm[2]);
    const mer = ampm[3].toLowerCase();
    if (h < 1 || h > 12 || m < 0 || m > 59) {
      throw new Error(`Invalid time "${timeHm}". Examples: 10:05 AM, 8:05 PM.`);
    }
    if (mer === "am") {
      if (h === 12) h = 0;
    } else if (h !== 12) {
      h += 12;
    }
    return {
      h,
      m,
      padded: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    };
  }

  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) {
    throw new Error(
      `Invalid time "${timeHm}". Use 10:05, 20:05, or 8:05 PM.`,
    );
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new Error(`Invalid time "${timeHm}". Use HH:mm or h:mm AM/PM.`);
  }
  return {
    h,
    m,
    padded: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
  };
}

/**
 * Combine YYYY-MM-DD + HH:mm into an ISO datetime in Timesheet local timezone
 * (Asia/Kolkata), matching what the browser UI stores.
 */
export function combineDateAndTime(dateStr, timeHm, { nextDay = false } = {}) {
  const { padded } = parseHm(timeHm);
  const datePart = dayjs(dateStr).format("YYYY-MM-DD");
  let local = dayjs.tz(`${datePart} ${padded}:00`, "YYYY-MM-DD HH:mm:ss", TZ);
  if (!local.isValid()) {
    throw new Error(`Invalid date/time "${dateStr} ${timeHm}"`);
  }
  if (nextDay) local = local.add(1, "day");
  return local.toISOString();
}

export function monthNameFromDate(dateStr) {
  return dayjs.tz(dayjs(dateStr).format("YYYY-MM-DD"), TZ).format("MMMM");
}

export function yearFromDate(dateStr) {
  return dayjs.tz(dayjs(dateStr).format("YYYY-MM-DD"), TZ).year();
}

/**
 * Build timesheet_data rows the API expects from agent-friendly entries.
 * Times are wall-clock in TIMESHEET_TZ (default Asia/Kolkata).
 * If end_time is earlier than start_time, end is treated as next calendar day.
 */
export function buildTimesheetData(dateStr, entries = []) {
  return entries.map((entry) => {
    const startIso = combineDateAndTime(dateStr, entry.start_time);
    let endIso = combineDateAndTime(dateStr, entry.end_time);
    if (dayjs(endIso).valueOf() <= dayjs(startIso).valueOf()) {
      endIso = combineDateAndTime(dateStr, entry.end_time, { nextDay: true });
    }
    const individual_hours = hoursBetween(startIso, endIso);
    const consider_bill =
      entry.consider_bill || (entry.billable === false ? "nonbill" : "bill");

    return {
      project_id: entry.project_id,
      project_name: entry.project_name ?? null,
      module_id: entry.module_id,
      module_name: entry.module_name ?? null,
      task: entry.task,
      leave_duration: null,
      billable: Boolean(entry.billable),
      time_spent: [startIso, endIso],
      consider_bill,
      individual_hours,
      task_type: false,
      customModule: false,
      LeaveType: false,
    };
  });
}

export function calculateBillableTotals(timesheetData) {
  let bill = 0;
  let nonbill = 0;

  for (const itm of timesheetData) {
    const hrs = hoursBetween(itm?.time_spent?.[0], itm?.time_spent?.[1]);
    if (itm.billable === true && itm.consider_bill === "bill") {
      bill += hrs;
    } else if (
      itm.billable === false &&
      itm.consider_bill === "bill" &&
      itm.project_id !== 1
    ) {
      nonbill += hrs;
    }
  }

  return {
    total_billable_hours: Number(bill.toFixed(2)) || 0,
    total_nonBillable_hours: Number(nonbill.toFixed(2)) || 0,
  };
}

export function sumTotalHours(timesheetData) {
  return Number(
    timesheetData
      .reduce(
        (sum, row) =>
          sum +
          (Number(row.individual_hours) ||
            hoursBetween(row?.time_spent?.[0], row?.time_spent?.[1])),
        0,
      )
      .toFixed(2),
  );
}

/**
 * Build full create/update body for /api/timesheet/create|edit.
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
    is_approved: null,
  };

  if (id != null) body.id = id;
  return body;
}

/**
 * Find an existing timesheet row id for a calendar date in a /get result list.
 */
export function findTimesheetForDate(rows, dateStr) {
  const target = dayjs(dateStr).format("YYYY-MM-DD");
  const list = Array.isArray(rows) ? rows : [];
  return (
    list.find((row) => dayjs(row.date).format("YYYY-MM-DD") === target) || null
  );
}
