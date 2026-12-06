import { getEffectiveHours } from "./break-utils";
import type { BreakSettingsData, TimeEntry } from "./types";

/**
 * A "job" is one organization the signed-in user belongs to. The role comes
 * from Clerk's membership list for that user, never from the URL or client.
 */
export type Job = {
  orgId: string;
  name: string;
  isAdmin: boolean;
};

/** One shift as the Jobs page shows it: no coordinates or addresses. */
export type JobEntryRow = {
  id: number;
  userId: string;
  memberName: string;
  clockIn: string;
  clockOut: string | null;
  hours: number;
};

export type JobMemberTotal = {
  userId: string;
  name: string;
  hours: number;
  shifts: number;
};

export type JobHours = Job & {
  totalHours: number;
  shifts: number;
  /** Per-member totals, most hours first. Only the caller's own unless admin. */
  members: JobMemberTotal[];
  /** Newest first. */
  entries: JobEntryRow[];
  /** Set when this job's entries could not be read. */
  error?: string;
};

export type JobsHoursView = {
  /** Every job the caller holds, for the picker. */
  jobs: Job[];
  /** Org ids shown, in the order of `jobs`. */
  selected: string[];
  results: JobHours[];
  totalHours: number;
  shifts: number;
};

/** Upper bound on job ids read from the URL, so a huge list is cut short. */
export const MAX_JOB_SELECTION = 100;

/**
 * Reads the `jobs` search param: a comma-separated list of org ids. Missing,
 * empty or "all" means every job. Ids are only a request: the DAL keeps the
 * ones the caller actually belongs to.
 */
export function parseJobSelection(raw: string | undefined): string[] | "all" {
  if (!raw || raw === "all") return "all";
  const ids = [
    ...new Set(
      raw
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_JOB_SELECTION);
  return ids.length > 0 ? ids : "all";
}

/** The caller's jobs that the selection names, keeping the jobs' order. */
export function selectJobs(jobs: Job[], selection: string[] | "all"): Job[] {
  if (selection === "all") return jobs;
  const wanted = new Set(selection);
  return jobs.filter((job) => wanted.has(job.orgId));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const iso = (d: Date | string) => new Date(d).toISOString();

/**
 * Totals one job's entries. `entries` must already be scoped to what the
 * caller may see; this never widens it.
 */
export function summarizeJob(
  job: Job,
  entries: TimeEntry[],
  breakSettings: BreakSettingsData | null | undefined,
  memberName: (userId: string) => string,
  nowMs: number = Date.now(),
): JobHours {
  const rows: JobEntryRow[] = entries.map((entry) => ({
    id: entry.id,
    userId: entry.user_id,
    memberName: memberName(entry.user_id),
    clockIn: iso(entry.clock_in),
    clockOut: entry.clock_out ? iso(entry.clock_out) : null,
    hours: getEffectiveHours(entry, breakSettings, nowMs),
  }));

  const byMember = new Map<string, JobMemberTotal>();
  for (const row of rows) {
    const total = byMember.get(row.userId) ?? {
      userId: row.userId,
      name: row.memberName,
      hours: 0,
      shifts: 0,
    };
    total.hours += row.hours;
    total.shifts += 1;
    byMember.set(row.userId, total);
  }

  const members = [...byMember.values()]
    .map((m) => ({ ...m, hours: round2(m.hours) }))
    .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));

  return {
    ...job,
    totalHours: round2(rows.reduce((sum, row) => sum + row.hours, 0)),
    shifts: rows.length,
    members,
    entries: rows
      .map((row) => ({ ...row, hours: round2(row.hours) }))
      .sort((a, b) => b.clockIn.localeCompare(a.clockIn)),
  };
}

/** An empty result for a job whose entries could not be read. */
export function failedJob(job: Job, error: string): JobHours {
  return { ...job, totalHours: 0, shifts: 0, members: [], entries: [], error };
}

/** Builds `?jobs=` for a selection; null means "all jobs" (no param). */
export function jobSelectionParam(
  allJobs: Job[],
  selected: string[],
): string | null {
  if (selected.length === 0 || selected.length === allJobs.length) return null;
  return selected.join(",");
}

/** How a job's chart groups its shifts along the x-axis. */
export type ChartGranularity = "day" | "week" | "month" | "year";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A sensible grouping for a span of shifts: one bar per day is readable for a
 * week or a month, but a year of days is hundreds of bars, so longer spans
 * group by week, then by month.
 */
export function autoGranularity(
  entries: { clockIn: string }[],
): ChartGranularity {
  if (entries.length === 0) return "day";
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const e of entries) {
    const t = new Date(e.clockIn).getTime();
    if (t < min) min = t;
    if (t > max) max = t;
  }
  const days = (max - min) / DAY_MS;
  if (days <= 31) return "day";
  if (days <= 120) return "week";
  if (days <= 3 * 366) return "month";
  return "year";
}

/**
 * How the Jobs charts group a timeframe: a week or a month shows each day,
 * a year each month. Other ranges fall back to the span of the shifts.
 */
export function granularityForTimeframe(
  timeframe: string,
  entries: { clockIn: string }[],
): ChartGranularity {
  if (timeframe === "week" || timeframe === "month") return "day";
  if (timeframe === "pay-period") return "day";
  if (timeframe === "year") return "month";
  return autoGranularity(entries);
}

/** The start of the bucket after the one starting at `d`. */
export function nextBucket(d: Date, granularity: ChartGranularity): Date {
  const out = new Date(d);
  if (granularity === "day") out.setDate(out.getDate() + 1);
  else if (granularity === "week") out.setDate(out.getDate() + 7);
  else if (granularity === "month") out.setMonth(out.getMonth() + 1);
  else out.setFullYear(out.getFullYear() + 1);
  return out;
}

/** Upper bound on empty buckets a chart fills in, whatever the range. */
const MAX_BUCKETS = 400;

/** Start of the local day, Monday-based week, month or year containing `d`. */
export function bucketStart(d: Date, granularity: ChartGranularity): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (granularity === "week") {
    const offset = (out.getDay() + 6) % 7; // Monday = 0
    out.setDate(out.getDate() - offset);
  } else if (granularity === "month") {
    out.setDate(1);
  } else if (granularity === "year") {
    out.setMonth(0, 1);
  }
  return out;
}

export type JobChartRow = {
  /** Bucket start, ms since epoch (local time). */
  start: number;
  /** Total of all members in this bucket. */
  total: number;
  /** Hours per member id. Every member in `memberIds` has a key. */
  [userId: string]: number;
};

/**
 * Groups a job's shifts into chart rows, oldest first, with one column per
 * member. With a `range`, every bucket in it gets a row, empty or not, so a
 * year shows all twelve months. Uses the runtime's local time zone, so call
 * it in the browser.
 */
export function jobChartRows(
  entries: Pick<JobEntryRow, "userId" | "clockIn" | "hours">[],
  memberIds: string[],
  granularity: ChartGranularity,
  range?: { start: Date; end: Date },
): JobChartRow[] {
  const buckets = new Map<number, JobChartRow>();
  const rowAt = (start: number) => {
    let row = buckets.get(start);
    if (!row) {
      row = { start, total: 0 };
      for (const id of memberIds) row[id] = 0;
      buckets.set(start, row);
    }
    return row;
  };
  if (range) {
    let d = bucketStart(range.start, granularity);
    for (let i = 0; d <= range.end && i < MAX_BUCKETS; i++) {
      rowAt(d.getTime());
      d = nextBucket(d, granularity);
    }
  }
  for (const entry of entries) {
    const row = rowAt(
      bucketStart(new Date(entry.clockIn), granularity).getTime(),
    );
    row[entry.userId] = (row[entry.userId] ?? 0) + entry.hours;
    row.total += entry.hours;
  }
  return [...buckets.values()]
    .sort((a, b) => a.start - b.start)
    .map((row) => {
      const out: JobChartRow = { start: row.start, total: round2(row.total) };
      for (const [key, value] of Object.entries(row)) {
        if (key !== "start" && key !== "total") out[key] = round2(value);
      }
      return out;
    });
}
