import { neon } from "@neondatabase/serverless";
import { cacheLife, cacheTag } from "next/cache";
import type { StoredLocation } from "./geo";
import { NO_SHIFT_LOCATION, type ShiftLocation } from "./shift-location";
import type {
  BreakCountLimits,
  BreakLimits,
  BreakSettingsData,
  BreakType,
  LocationSettingsData,
  OvertimeSettingsData,
  PayPeriodSettingsData,
  PayRateData,
  ReportingSettingsData,
  ScheduledShift,
  ShiftSeries,
  SiteData,
  TimeEntry,
  TimeEntryBreak,
  TimeOffAllowance,
  TimeOffRequest,
  TimeOffStatus,
  TimeOffType,
} from "./types";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not defined");
}

export const sql = neon(process.env.DATABASE_URL);

/*
 * The `ensure*Table` checks below remember only that they finished, never a
 * promise still in flight. A promise started in one request and awaited by
 * another is unsafe with Cache Components: if a prefetch prerender starts the
 * DDL, its fetch hangs until that prerender ends, and every `"use cache"` read
 * on the instance waiting on it hangs too (up to the 50s cache-fill timeout).
 * Running the idempotent DDL twice on a cold instance is the cheaper failure.
 */

export async function dbGetTimeEntries(
  userId: string,
  orgId: string,
  startDate?: Date,
  endDate?: Date,
) {
  "use cache";
  cacheTag(
    `time-entries-${userId}-${orgId}-${startDate}-${endDate}`,
    `time-entries-${userId}-${orgId}`,
  );
  cacheLife("hours");

  if (startDate && endDate) {
    const rows = await sql`
            SELECT * FROM time_entries 
            WHERE user_id = ${userId} AND org_id = ${orgId}
            AND clock_in >= ${startDate} AND clock_in < ${endDate}
            ORDER BY clock_in DESC
        `;
    return await attachBreaks(rows as unknown as TimeEntry[]);
  }

  const rows = await sql`
        SELECT * FROM time_entries 
        WHERE user_id = ${userId} AND org_id = ${orgId}
        ORDER BY clock_in DESC
    `;
  return await attachBreaks(rows as unknown as TimeEntry[]);
}

export async function dbGetOrgTimeEntries(
  orgId: string,
  startDate?: Date,
  endDate?: Date,
) {
  "use cache";
  const startStr = startDate?.toISOString() ?? "all";
  const endStr = endDate?.toISOString() ?? "all";
  cacheTag(
    `org-time-entries-${orgId}`,
    `org-time-entries-${orgId}-${startStr}-${endStr}`,
  );
  cacheLife("hours");

  if (startDate && endDate) {
    const rows = await sql`
            SELECT * FROM time_entries 
            WHERE org_id = ${orgId}
            AND clock_in >= ${startDate} AND clock_in < ${endDate}
            ORDER BY clock_in DESC
        `;
    return await attachBreaks(rows as unknown as TimeEntry[]);
  }

  const rows = await sql`
        SELECT * FROM time_entries 
        WHERE org_id = ${orgId}
        ORDER BY clock_in DESC
    `;
  return await attachBreaks(rows as unknown as TimeEntry[]);
}

/**
 * Every shift still open in an org, plus anything that started since
 * `since`, with breaks attached. Not cached: the live dashboard must see
 * a clock-in the moment it happens.
 */
export async function dbGetLiveOrgEntries(orgId: string, since: Date) {
  const rows = await sql`
        SELECT * FROM time_entries
        WHERE org_id = ${orgId}
        AND (clock_out IS NULL OR clock_in >= ${since})
        ORDER BY clock_in ASC
    `;
  return await attachBreaks(rows as unknown as TimeEntry[]);
}

export async function dbCheckActiveEntry(userId: string, orgId: string) {
  const activeEntry = await sql`
        SELECT id FROM time_entries 
        WHERE user_id = ${userId} AND org_id = ${orgId} AND clock_out IS NULL
        LIMIT 1
    `;
  return activeEntry;
}

export async function dbGetActiveEntry(userId: string, orgId: string) {
  const [activeEntry] = await sql`
        SELECT * FROM time_entries 
        WHERE user_id = ${userId} AND org_id = ${orgId} AND clock_out IS NULL
        LIMIT 1
    `;
  if (!activeEntry) return null;
  const [withBreaks] = await attachBreaks([
    activeEntry as unknown as TimeEntry,
  ]);
  return withBreaks as TimeEntry;
}

/**
 * Opens a new entry only if the user has no open entry in the org.
 * The advisory lock serialises concurrent clock-ins for the same user/org,
 * so two simultaneous requests cannot both insert. Returns undefined when
 * an open entry already exists.
 */
export async function dbClockIn(
  userId: string,
  orgId: string,
  location?: StoredLocation | null,
) {
  const [, inserted] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${orgId}`}::text, 0))`,
    sql`
        INSERT INTO time_entries (
            user_id, org_id, clock_in,
            clock_in_latitude, clock_in_longitude, clock_in_accuracy_m, clock_in_site_name,
            clock_in_address
        )
        SELECT ${userId}, ${orgId}, NOW(),
            ${location?.latitude ?? null}, ${location?.longitude ?? null},
            ${location?.accuracy ?? null}, ${location?.siteName ?? null},
            ${location?.address ?? null}
        WHERE NOT EXISTS (
            SELECT 1 FROM time_entries
            WHERE user_id = ${userId} AND org_id = ${orgId} AND clock_out IS NULL
        )
        RETURNING *
    `,
  ]);
  return inserted[0] as unknown as TimeEntry | undefined;
}

export async function dbClockOut(
  userId: string,
  orgId: string,
  location?: StoredLocation | null,
) {
  const [activeEntry] = await sql`
        UPDATE time_entries
        SET clock_out = NOW(),
            updated_at = NOW(),
            clock_out_latitude = ${location?.latitude ?? null},
            clock_out_longitude = ${location?.longitude ?? null},
            clock_out_accuracy_m = ${location?.accuracy ?? null},
            clock_out_site_name = ${location?.siteName ?? null},
            clock_out_address = ${location?.address ?? null}
        WHERE user_id = ${userId} AND org_id = ${orgId} AND clock_out IS NULL
        RETURNING *
    `;
  return activeEntry as unknown as TimeEntry | undefined;
}

export async function dbDeleteTimeEntry(
  id: number,
  orgId: string,
  // isAdmin: boolean,
) {
  const [deleted] = await sql`
      DELETE FROM time_entries 
      WHERE id = ${id} AND org_id = ${orgId}     
      RETURNING *
    `;
  return deleted as unknown as TimeEntry | undefined;
}

export async function dbUpdateTimeEntry(
  id: number,
  clock_in: Date,
  clock_out: Date | null,
  orgId: string,
  isAdmin: boolean,
  skip_lunch?: boolean,
) {
  if (skip_lunch !== undefined) {
    const [updated] = await sql`
      UPDATE time_entries
      SET clock_in = ${clock_in},
          clock_out = ${clock_out},
          skip_lunch = ${skip_lunch},
          updated_at = NOW()
      WHERE id = ${id} AND org_id = ${orgId}
      AND ${isAdmin}
      RETURNING *
    `;
    return updated as unknown as TimeEntry | undefined;
  }

  const [updated] = await sql`
      UPDATE time_entries
      SET clock_in = ${clock_in},
          clock_out = ${clock_out},
          updated_at = NOW()
      WHERE id = ${id} AND org_id = ${orgId}
      AND ${isAdmin}
      RETURNING *
    `;
  return updated as unknown as TimeEntry | undefined;
}

export async function dbGetTimeEntriesForPeriod(
  userId: string,
  orgId: string,
  startDate: Date,
  endDate: Date,
) {
  const rows = await sql`
        SELECT * FROM time_entries 
        WHERE user_id = ${userId} AND org_id = ${orgId}
        AND clock_in >= ${startDate} AND clock_in < ${endDate}
        ORDER BY clock_in ASC
    `;
  return await attachBreaks(rows as unknown as TimeEntry[]);
}

export async function dbGetReportingSettings(orgId: string) {
  "use cache";
  cacheTag(`reporting-settings-${orgId}`);
  cacheLife("hours");
  const [settings] = await sql`
		SELECT * FROM reporting_settings WHERE org_id = ${orgId}
	`;
  return settings as ReportingSettingsData | undefined;
}

export async function dbUpdateReportingSettings(
  orgId: string,
  frequency: string,
  day: string | null,
  interval: number,
) {
  // Ensure main settings entry exists
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  const [updated] = await sql`
		INSERT INTO reporting_settings (org_id, report_frequency, report_day, report_interval, updated_at)
		VALUES (${orgId}, ${frequency}, ${day}, ${interval}, NOW())
		ON CONFLICT (org_id) 
		DO UPDATE SET 
            report_frequency = ${frequency}, 
            report_day = ${day}, 
            report_interval = ${interval}, 
            updated_at = NOW()
		RETURNING *
	`;
  return updated as ReportingSettingsData;
}

let breakSettingsTableReady = false;

/**
 * Lunch-break settings are free for every admin. Production databases that
 * predate `break_settings` in schema.sql don't have the table, so create it
 * (and the `settings` parent it references) on first use. Runs once per
 * server instance; a failure is not cached, so the next call retries.
 */
export async function ensureBreakSettingsTable(): Promise<void> {
  if (breakSettingsTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS settings (
			org_id TEXT PRIMARY KEY,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS break_settings (
			org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
			dock_lunch BOOLEAN NOT NULL DEFAULT FALSE,
			lunch_duration_minutes INTEGER NOT NULL DEFAULT 30,
			lunch_min_shift_hours DOUBLE PRECISION NOT NULL DEFAULT 5,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		ALTER TABLE break_settings
			ADD COLUMN IF NOT EXISTS max_meal_break_minutes INTEGER,
			ADD COLUMN IF NOT EXISTS max_unpaid_rest_break_minutes INTEGER,
			ADD COLUMN IF NOT EXISTS max_paid_break_minutes INTEGER,
			ADD COLUMN IF NOT EXISTS paid_lunch BOOLEAN NOT NULL DEFAULT FALSE,
			ADD COLUMN IF NOT EXISTS max_paid_breaks_per_shift INTEGER,
			ADD COLUMN IF NOT EXISTS max_unpaid_breaks_per_shift INTEGER
	`;
  })();
  breakSettingsTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetBreakSettingsTableCheck() {
  breakSettingsTableReady = false;
}

export async function dbGetBreakSettings(orgId: string) {
  "use cache";
  cacheTag(`break-settings-${orgId}`);
  cacheLife("hours");
  await ensureBreakSettingsTable();
  const [settings] = await sql`
		SELECT * FROM break_settings WHERE org_id = ${orgId}
	`;
  return settings as BreakSettingsData | undefined;
}

export async function dbUpdateBreakSettings(
  orgId: string,
  dockLunch: boolean,
  durationMinutes: number,
  minShiftHours: number,
  /**
   * Per-break-type limits in minutes (null clears one). Omit (undefined) to
   * keep the stored limits, so callers that don't know about them (e.g. the
   * MCP tool) can't wipe them.
   */
  limits?: BreakLimits,
  /** Whether lunch is paid. Omit (undefined) to keep the stored choice. */
  paidLunch?: boolean,
  /**
   * Per-shift paid / unpaid break count limits (null clears one). Omit
   * (undefined) to keep the stored ones, like `limits`.
   */
  countLimits?: BreakCountLimits,
) {
  await ensureBreakSettingsTable();
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  const keepLimits = limits === undefined;
  const meal = limits?.unpaid_meal ?? null;
  const unpaidRest = limits?.unpaid_rest ?? null;
  const paidRest = limits?.paid_rest ?? null;
  const keepPaidLunch = paidLunch === undefined;
  const paid = paidLunch ?? false;
  const keepCounts = countLimits === undefined;
  const paidCount = countLimits?.paid ?? null;
  const unpaidCount = countLimits?.unpaid ?? null;
  const [updated] = await sql`
		INSERT INTO break_settings (
			org_id, dock_lunch, lunch_duration_minutes, lunch_min_shift_hours,
			max_meal_break_minutes, max_unpaid_rest_break_minutes, max_paid_break_minutes,
			paid_lunch, max_paid_breaks_per_shift, max_unpaid_breaks_per_shift,
			updated_at
		)
		VALUES (
			${orgId}, ${dockLunch}, ${durationMinutes}, ${minShiftHours},
			${meal}, ${unpaidRest}, ${paidRest},
			${paid}, ${paidCount}, ${unpaidCount},
			NOW()
		)
		ON CONFLICT (org_id)
		DO UPDATE SET
            dock_lunch = ${dockLunch},
            lunch_duration_minutes = ${durationMinutes},
            lunch_min_shift_hours = ${minShiftHours},
            max_meal_break_minutes = CASE WHEN ${keepLimits}
                THEN break_settings.max_meal_break_minutes
                ELSE ${meal}::INTEGER END,
            max_unpaid_rest_break_minutes = CASE WHEN ${keepLimits}
                THEN break_settings.max_unpaid_rest_break_minutes
                ELSE ${unpaidRest}::INTEGER END,
            max_paid_break_minutes = CASE WHEN ${keepLimits}
                THEN break_settings.max_paid_break_minutes
                ELSE ${paidRest}::INTEGER END,
            paid_lunch = CASE WHEN ${keepPaidLunch}
                THEN break_settings.paid_lunch
                ELSE ${paid}::BOOLEAN END,
            max_paid_breaks_per_shift = CASE WHEN ${keepCounts}
                THEN break_settings.max_paid_breaks_per_shift
                ELSE ${paidCount}::INTEGER END,
            max_unpaid_breaks_per_shift = CASE WHEN ${keepCounts}
                THEN break_settings.max_unpaid_breaks_per_shift
                ELSE ${unpaidCount}::INTEGER END,
            updated_at = NOW()
		RETURNING *
	`;
  return updated as BreakSettingsData;
}

/* --------------------------------------------------------- overtime -- */

let overtimeSettingsTableReady = false;

/**
 * Overtime thresholds are free for every admin. Production databases that
 * predate `overtime_settings` in schema.sql don't have the table, so create
 * it on first use, the same way `ensureBreakSettingsTable` does. Runs once
 * per server instance; a failure is not cached, so the next call retries.
 */
export async function ensureOvertimeSettingsTable(): Promise<void> {
  if (overtimeSettingsTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS settings (
			org_id TEXT PRIMARY KEY,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS overtime_settings (
			org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
			daily_threshold_hours DOUBLE PRECISION,
			weekly_threshold_hours DOUBLE PRECISION,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		ALTER TABLE overtime_settings
			ADD COLUMN IF NOT EXISTS bank_overtime BOOLEAN NOT NULL DEFAULT FALSE
	`;
    await sql`
		ALTER TABLE overtime_settings
			ADD COLUMN IF NOT EXISTS bank_after_overtime_hours DOUBLE PRECISION
	`;
  })();
  overtimeSettingsTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetOvertimeSettingsTableCheck() {
  overtimeSettingsTableReady = false;
}

export async function dbGetOvertimeSettings(orgId: string) {
  "use cache";
  cacheTag(`overtime-settings-${orgId}`);
  cacheLife("hours");
  await ensureOvertimeSettingsTable();
  const [settings] = await sql`
		SELECT * FROM overtime_settings WHERE org_id = ${orgId}
	`;
  return settings as OvertimeSettingsData | undefined;
}

export async function dbUpdateOvertimeSettings(
  orgId: string,
  dailyThresholdHours: number | null,
  weeklyThresholdHours: number | null,
  banking?: { bankOvertime: boolean; bankAfterOvertimeHours: number | null },
) {
  await ensureOvertimeSettingsTable();
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  // Without `banking`, leave the org's banking rules as they are.
  if (banking) {
    const [updated] = await sql`
		INSERT INTO overtime_settings (
			org_id, daily_threshold_hours, weekly_threshold_hours,
			bank_overtime, bank_after_overtime_hours, updated_at
		)
		VALUES (
			${orgId}, ${dailyThresholdHours}, ${weeklyThresholdHours},
			${banking.bankOvertime}, ${banking.bankAfterOvertimeHours}, NOW()
		)
		ON CONFLICT (org_id)
		DO UPDATE SET
            daily_threshold_hours = ${dailyThresholdHours},
            weekly_threshold_hours = ${weeklyThresholdHours},
            bank_overtime = ${banking.bankOvertime},
            bank_after_overtime_hours = ${banking.bankAfterOvertimeHours},
            updated_at = NOW()
		RETURNING *
	`;
    return updated as OvertimeSettingsData;
  }

  const [updated] = await sql`
		INSERT INTO overtime_settings (
			org_id, daily_threshold_hours, weekly_threshold_hours, updated_at
		)
		VALUES (${orgId}, ${dailyThresholdHours}, ${weeklyThresholdHours}, NOW())
		ON CONFLICT (org_id)
		DO UPDATE SET
            daily_threshold_hours = ${dailyThresholdHours},
            weekly_threshold_hours = ${weeklyThresholdHours},
            updated_at = NOW()
		RETURNING *
	`;
  return updated as OvertimeSettingsData;
}

/* -------------------------------------------------------- pay periods -- */

let payPeriodSettingsTableReady = false;

/**
 * Pay period settings (paydays and hold-back) are free for every admin.
 * Create the table on first use, like `ensureOvertimeSettingsTable`, for
 * databases that predate it. A failure is not cached, so the next call
 * retries.
 */
export async function ensurePayPeriodSettingsTable(): Promise<void> {
  if (payPeriodSettingsTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS settings (
			org_id TEXT PRIMARY KEY,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS pay_period_settings (
			org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
			enabled BOOLEAN NOT NULL DEFAULT FALSE,
			frequency TEXT NOT NULL DEFAULT 'bi-weekly',
			anchor_payday TEXT NOT NULL,
			holdback_days INTEGER NOT NULL DEFAULT 0,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    // Semi-monthly paydays (days of the month, 31 = last day).
    await sql`
		ALTER TABLE pay_period_settings
			ADD COLUMN IF NOT EXISTS first_month_day INTEGER,
			ADD COLUMN IF NOT EXISTS second_month_day INTEGER
	`;
  })();
  payPeriodSettingsTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetPayPeriodSettingsTableCheck() {
  payPeriodSettingsTableReady = false;
}

export async function dbGetPayPeriodSettings(orgId: string) {
  "use cache";
  cacheTag(`pay-period-settings-${orgId}`);
  cacheLife("hours");
  await ensurePayPeriodSettingsTable();
  const [settings] = await sql`
		SELECT * FROM pay_period_settings WHERE org_id = ${orgId}
	`;
  return settings as PayPeriodSettingsData | undefined;
}

export async function dbUpdatePayPeriodSettings(
  orgId: string,
  enabled: boolean,
  frequency: PayPeriodSettingsData["frequency"],
  anchorPayday: string,
  holdbackDays: number,
  monthDays: [number, number] | null = null,
) {
  await ensurePayPeriodSettingsTable();
  const firstMonthDay = monthDays?.[0] ?? null;
  const secondMonthDay = monthDays?.[1] ?? null;
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  const [updated] = await sql`
		INSERT INTO pay_period_settings (
			org_id, enabled, frequency, anchor_payday, holdback_days,
			first_month_day, second_month_day, updated_at
		)
		VALUES (${orgId}, ${enabled}, ${frequency}, ${anchorPayday}, ${holdbackDays}, ${firstMonthDay}, ${secondMonthDay}, NOW())
		ON CONFLICT (org_id)
		DO UPDATE SET
            enabled = ${enabled},
            frequency = ${frequency},
            anchor_payday = ${anchorPayday},
            holdback_days = ${holdbackDays},
            first_month_day = ${firstMonthDay},
            second_month_day = ${secondMonthDay},
            updated_at = NOW()
		RETURNING *
	`;
  return updated as PayPeriodSettingsData;
}

/* -------------------------------------------------------- pay rates -- */

let payRatesTableReady = false;

/**
 * Production databases that predate `member_pay_rates` in schema.sql don't
 * have the table, so create it on first use, like the overtime table. Runs
 * once per server instance; a failure is not cached, so the next call retries.
 */
export async function ensurePayRatesTable(): Promise<void> {
  if (payRatesTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS member_pay_rates (
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			hourly_rate DOUBLE PRECISION NOT NULL,
			overtime_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			PRIMARY KEY (org_id, user_id)
		)
	`;
  })();
  payRatesTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetPayRatesTableCheck() {
  payRatesTableReady = false;
}

export async function dbGetPayRates(orgId: string) {
  "use cache";
  cacheTag(`pay-rates-${orgId}`);
  cacheLife("hours");
  await ensurePayRatesTable();
  const rows = await sql`
		SELECT * FROM member_pay_rates WHERE org_id = ${orgId}
	`;
  return rows as PayRateData[];
}

export async function dbUpsertPayRate(
  orgId: string,
  userId: string,
  hourlyRate: number,
  overtimeMultiplier: number,
) {
  await ensurePayRatesTable();
  const [updated] = await sql`
		INSERT INTO member_pay_rates (
			org_id, user_id, hourly_rate, overtime_multiplier, updated_at
		)
		VALUES (${orgId}, ${userId}, ${hourlyRate}, ${overtimeMultiplier}, NOW())
		ON CONFLICT (org_id, user_id)
		DO UPDATE SET
            hourly_rate = ${hourlyRate},
            overtime_multiplier = ${overtimeMultiplier},
            updated_at = NOW()
		RETURNING *
	`;
  return updated as PayRateData;
}

export async function dbDeletePayRate(orgId: string, userId: string) {
  await ensurePayRatesTable();
  await sql`
		DELETE FROM member_pay_rates
		WHERE org_id = ${orgId} AND user_id = ${userId}
	`;
}

/* ----------------------------------------------------------- breaks -- */

let timeEntryBreaksTableReady = false;

/**
 * Break records live in their own table. Production databases that predate
 * `time_entry_breaks` in schema.sql don't have it, so create it on first use
 * (same approach as `ensureBreakSettingsTable`). Runs once per server
 * instance; a failure is not cached, so the next call retries.
 */
export async function ensureTimeEntryBreaksTable(): Promise<void> {
  if (timeEntryBreaksTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS time_entry_breaks (
			id SERIAL PRIMARY KEY,
			time_entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
			break_type TEXT NOT NULL DEFAULT 'unpaid_meal'
				CHECK (break_type IN ('unpaid_meal', 'paid_meal', 'unpaid_rest', 'paid_rest')),
			break_start TIMESTAMP WITH TIME ZONE NOT NULL,
			break_end TIMESTAMP WITH TIME ZONE,
			CHECK (break_end IS NULL OR break_end > break_start),
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
		)
	`;
    await sql`
		CREATE INDEX IF NOT EXISTS idx_time_entry_breaks_entry
			ON time_entry_breaks (time_entry_id, break_start)
	`;
    await sql`
		CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entry_breaks_one_open
			ON time_entry_breaks (time_entry_id)
			WHERE break_end IS NULL
	`;
    // Tables created before the paid meal period existed only allow the
    // first three kinds; swap that check for one that also allows it.
    await sql`
		DO $$
		DECLARE c RECORD;
		BEGIN
			FOR c IN
				SELECT conname FROM pg_constraint
				WHERE conrelid = 'time_entry_breaks'::regclass
				AND contype = 'c'
				AND pg_get_constraintdef(oid) LIKE '%break_type%'
				AND pg_get_constraintdef(oid) NOT LIKE '%paid_meal%'
			LOOP
				EXECUTE format('ALTER TABLE time_entry_breaks DROP CONSTRAINT %I', c.conname);
			END LOOP;
			IF NOT EXISTS (
				SELECT 1 FROM pg_constraint
				WHERE conrelid = 'time_entry_breaks'::regclass
				AND contype = 'c'
				AND pg_get_constraintdef(oid) LIKE '%paid_meal%'
			) THEN
				ALTER TABLE time_entry_breaks ADD CONSTRAINT time_entry_breaks_break_type_check
					CHECK (break_type IN ('unpaid_meal', 'paid_meal', 'unpaid_rest', 'paid_rest'));
			END IF;
		END $$
	`;
  })();
  timeEntryBreaksTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetTimeEntryBreaksTableCheck() {
  timeEntryBreaksTableReady = false;
}

export async function dbGetBreaksForEntries(entryIds: number[]) {
  if (entryIds.length === 0) return [] as TimeEntryBreak[];
  await ensureTimeEntryBreaksTable();
  const rows = await sql`
		SELECT * FROM time_entry_breaks
		WHERE time_entry_id = ANY(${entryIds})
		ORDER BY break_start ASC, id ASC
	`;
  return rows as unknown as TimeEntryBreak[];
}

/**
 * Loads the breaks of the given entries and hangs them off each one, so an
 * entry always arrives with its (possibly empty) compliance record.
 */
export async function attachBreaks<T extends TimeEntry>(
  entries: T[],
): Promise<T[]> {
  const breaks = await dbGetBreaksForEntries(entries.map((entry) => entry.id));
  const byEntry = new Map<number, TimeEntryBreak[]>();
  for (const brk of breaks) {
    const existing = byEntry.get(brk.time_entry_id);
    if (existing) existing.push(brk);
    else byEntry.set(brk.time_entry_id, [brk]);
  }
  return entries.map((entry) => ({
    ...entry,
    breaks: byEntry.get(entry.id) ?? [],
  }));
}

/**
 * Breaks for a set of entries, restricted to one organization and — unless
 * the caller is an admin — to the entries of one member.
 */
export async function dbGetBreaksForEntriesInOrg(
  entryIds: number[],
  orgId: string,
  userId: string,
  isAdmin: boolean,
) {
  if (entryIds.length === 0) return [] as TimeEntryBreak[];
  await ensureTimeEntryBreaksTable();
  const rows = await sql`
		SELECT b.* FROM time_entry_breaks b
		JOIN time_entries e ON e.id = b.time_entry_id
		WHERE b.time_entry_id = ANY(${entryIds})
		AND e.org_id = ${orgId}
		AND (${isAdmin} OR e.user_id = ${userId})
		ORDER BY b.break_start ASC, b.id ASC
	`;
  return rows as unknown as TimeEntryBreak[];
}

/** A break joined to the shift it belongs to, for validation and tagging. */
export type BreakWithEntry = TimeEntryBreak & {
  user_id: string;
  org_id: string;
  clock_in: Date;
  clock_out: Date | null;
};

export async function dbGetBreakWithEntry(id: number, orgId: string) {
  await ensureTimeEntryBreaksTable();
  const [row] = await sql`
		SELECT b.*, e.user_id, e.org_id, e.clock_in, e.clock_out
		FROM time_entry_breaks b
		JOIN time_entries e ON e.id = b.time_entry_id
		WHERE b.id = ${id} AND e.org_id = ${orgId}
	`;
  return row as unknown as BreakWithEntry | undefined;
}

export async function dbGetEntryBreaks(entryId: number) {
  await ensureTimeEntryBreaksTable();
  const rows = await sql`
		SELECT * FROM time_entry_breaks
		WHERE time_entry_id = ${entryId}
		ORDER BY break_start ASC, id ASC
	`;
  return rows as unknown as TimeEntryBreak[];
}

/**
 * Opens a break on the user's running shift, but only when that shift has no
 * break open already. The advisory lock serialises concurrent requests for
 * the same user/org the way `dbClockIn` does, so two taps cannot both insert.
 * Returns undefined when there is no open shift, or a break is already running.
 */
export async function dbStartBreak(
  userId: string,
  orgId: string,
  breakType: BreakType,
) {
  await ensureTimeEntryBreaksTable();
  const [, inserted] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${orgId}:break`}::text, 0))`,
    sql`
		INSERT INTO time_entry_breaks (time_entry_id, break_type, break_start)
		SELECT e.id, ${breakType}, NOW()
		FROM time_entries e
		WHERE e.user_id = ${userId} AND e.org_id = ${orgId} AND e.clock_out IS NULL
		AND NOT EXISTS (
			SELECT 1 FROM time_entry_breaks b
			WHERE b.time_entry_id = e.id AND b.break_end IS NULL
		)
		ORDER BY e.clock_in DESC
		LIMIT 1
		RETURNING *
	`,
  ]);
  return inserted[0] as unknown as TimeEntryBreak | undefined;
}

/**
 * Closes the break running on the user's open shift. Returns undefined when
 * no break is open.
 *
 * With `limits`, a break is never recorded as longer than its type's limit:
 * it ends at the earlier of now and `break_start + limit`, so a member who
 * comes back late (or whose tab was closed) is put back on the clock at the
 * moment the limit ran out.
 */
export async function dbEndOpenBreak(
  userId: string,
  orgId: string,
  limits?: BreakLimits | null,
) {
  await ensureTimeEntryBreaksTable();
  const meal = limits?.unpaid_meal ?? null;
  const paidMeal = limits?.paid_meal ?? null;
  const unpaidRest = limits?.unpaid_rest ?? null;
  const paidRest = limits?.paid_rest ?? null;
  const [updated] = await sql`
		UPDATE time_entry_breaks
		SET break_end = LEAST(
				NOW(),
				break_start + make_interval(mins => (CASE break_type
					WHEN 'unpaid_meal' THEN ${meal}::INTEGER
					WHEN 'paid_meal' THEN ${paidMeal}::INTEGER
					WHEN 'unpaid_rest' THEN ${unpaidRest}::INTEGER
					WHEN 'paid_rest' THEN ${paidRest}::INTEGER
				END))
			),
			updated_at = NOW()
		WHERE break_end IS NULL
		AND time_entry_id IN (
			SELECT id FROM time_entries
			WHERE user_id = ${userId} AND org_id = ${orgId} AND clock_out IS NULL
		)
		RETURNING *
	`;
  return updated as unknown as TimeEntryBreak | undefined;
}

export async function dbUpdateBreak(
  id: number,
  orgId: string,
  breakStart: Date,
  breakEnd: Date | null,
  breakType: BreakType,
) {
  await ensureTimeEntryBreaksTable();
  const [updated] = await sql`
		UPDATE time_entry_breaks b
		SET break_start = ${breakStart},
			break_end = ${breakEnd},
			break_type = ${breakType},
			updated_at = NOW()
		WHERE b.id = ${id}
		AND EXISTS (
			SELECT 1 FROM time_entries e
			WHERE e.id = b.time_entry_id AND e.org_id = ${orgId}
		)
		RETURNING *
	`;
  return updated as unknown as TimeEntryBreak | undefined;
}

export async function dbDeleteBreak(id: number, orgId: string) {
  await ensureTimeEntryBreaksTable();
  const [deleted] = await sql`
		DELETE FROM time_entry_breaks b
		WHERE b.id = ${id}
		AND EXISTS (
			SELECT 1 FROM time_entries e
			WHERE e.id = b.time_entry_id AND e.org_id = ${orgId}
		)
		RETURNING *
	`;
  return deleted as unknown as TimeEntryBreak | undefined;
}

let locationTablesReady = false;

/**
 * Location capture is opt-in per org. Production databases that predate
 * `location_settings` / `sites` in schema.sql don't have them (nor the
 * location columns on `time_entries`), so create them on first use, the same
 * way `ensureBreakSettingsTable` does. Runs once per server instance; a
 * failure is not cached, so the next call retries.
 */
export async function ensureLocationTables(): Promise<void> {
  if (locationTablesReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS settings (
			org_id TEXT PRIMARY KEY,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS location_settings (
			org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
			capture_mode TEXT NOT NULL DEFAULT 'off',
			restrict_clock_in BOOLEAN NOT NULL DEFAULT FALSE,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS sites (
			id SERIAL PRIMARY KEY,
			org_id TEXT NOT NULL REFERENCES settings(org_id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			latitude DOUBLE PRECISION NOT NULL,
			longitude DOUBLE PRECISION NOT NULL,
			radius_meters DOUBLE PRECISION NOT NULL DEFAULT 150,
			address TEXT,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		ALTER TABLE sites
			ADD COLUMN IF NOT EXISTS address TEXT
	`;
    await sql`
		ALTER TABLE location_settings
			ADD COLUMN IF NOT EXISTS arrival_prompts BOOLEAN NOT NULL DEFAULT FALSE
	`;
    await sql`
		ALTER TABLE time_entries
			ADD COLUMN IF NOT EXISTS clock_in_latitude DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_in_longitude DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_in_accuracy_m DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_in_site_name TEXT,
			ADD COLUMN IF NOT EXISTS clock_in_address TEXT,
			ADD COLUMN IF NOT EXISTS clock_out_latitude DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_out_longitude DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_out_accuracy_m DOUBLE PRECISION,
			ADD COLUMN IF NOT EXISTS clock_out_site_name TEXT,
			ADD COLUMN IF NOT EXISTS clock_out_address TEXT
	`;
  })();
  locationTablesReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetLocationTablesCheck() {
  locationTablesReady = false;
}

export async function dbGetLocationSettings(orgId: string) {
  "use cache";
  cacheTag(`location-settings-${orgId}`);
  cacheLife("hours");
  await ensureLocationTables();
  const [settings] = await sql`
		SELECT * FROM location_settings WHERE org_id = ${orgId}
	`;
  return settings as LocationSettingsData | undefined;
}

/**
 * `arrivalPrompts` left undefined keeps whatever is stored (new rows start
 * off), so callers that only manage capture can't switch prompts off.
 */
export async function dbUpdateLocationSettings(
  orgId: string,
  captureMode: string,
  restrictClockIn: boolean,
  arrivalPrompts?: boolean,
) {
  await ensureLocationTables();
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  const [updated] = await sql`
		INSERT INTO location_settings (org_id, capture_mode, restrict_clock_in, arrival_prompts, updated_at)
		VALUES (${orgId}, ${captureMode}, ${restrictClockIn}, ${arrivalPrompts ?? false}, NOW())
		ON CONFLICT (org_id)
		DO UPDATE SET
            capture_mode = ${captureMode},
            restrict_clock_in = ${restrictClockIn},
            arrival_prompts = COALESCE(${arrivalPrompts ?? null}, location_settings.arrival_prompts),
            updated_at = NOW()
		RETURNING *
	`;
  return updated as LocationSettingsData;
}

export async function dbGetSites(orgId: string) {
  "use cache";
  cacheTag(`sites-${orgId}`);
  cacheLife("hours");
  await ensureLocationTables();
  const rows = await sql`
		SELECT * FROM sites WHERE org_id = ${orgId} ORDER BY name ASC, id ASC
	`;
  return rows as unknown as SiteData[];
}

/**
 * Sites are read on every clock-in, where a cached read would let a member
 * clock in against a site an admin has just removed. This uncached read is the
 * one the enforcement path uses.
 */
export async function dbGetSitesForEnforcement(orgId: string) {
  await ensureLocationTables();
  const rows = await sql`
		SELECT * FROM sites WHERE org_id = ${orgId}
	`;
  return rows as unknown as SiteData[];
}

export async function dbCreateSite(
  orgId: string,
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  await ensureLocationTables();
  await sql`
		INSERT INTO settings (org_id, updated_at)
		VALUES (${orgId}, NOW())
		ON CONFLICT (org_id) DO UPDATE SET updated_at = NOW()
	`;

  const [created] = await sql`
		INSERT INTO sites (org_id, name, latitude, longitude, radius_meters, address)
		VALUES (${orgId}, ${name}, ${latitude}, ${longitude}, ${radiusMeters}, ${address ?? null})
		RETURNING *
	`;
  return created as unknown as SiteData;
}

export async function dbUpdateSite(
  id: number,
  orgId: string,
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  await ensureLocationTables();
  const [updated] = await sql`
		UPDATE sites
		SET name = ${name},
			latitude = ${latitude},
			longitude = ${longitude},
			radius_meters = ${radiusMeters},
			address = ${address ?? null},
			updated_at = NOW()
		WHERE id = ${id} AND org_id = ${orgId}
		RETURNING *
	`;
  return updated as unknown as SiteData | undefined;
}

export async function dbDeleteSite(id: number, orgId: string) {
  await ensureLocationTables();
  const [deleted] = await sql`
		DELETE FROM sites WHERE id = ${id} AND org_id = ${orgId}
		RETURNING *
	`;
  return deleted as unknown as SiteData | undefined;
}

/* ------------------------------------------------- scheduled shifts -- */

let scheduledShiftsTableReady = false;

/**
 * Production databases that predate `scheduled_shifts` in schema.sql don't
 * have it, so create it on first use (same approach as the other optional
 * tables). Runs once per server instance; a failure is not cached.
 */
export async function ensureScheduledShiftsTable(): Promise<void> {
  if (scheduledShiftsTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS scheduled_shifts (
			id SERIAL PRIMARY KEY,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			shift_start TIMESTAMP WITH TIME ZONE NOT NULL,
			shift_end TIMESTAMP WITH TIME ZONE NOT NULL,
			note TEXT,
			created_by TEXT NOT NULL,
			CHECK (shift_end > shift_start),
			created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE INDEX IF NOT EXISTS idx_scheduled_shifts_org_start
			ON scheduled_shifts (org_id, shift_start)
	`;
    await sql`
		ALTER TABLE scheduled_shifts
			ADD COLUMN IF NOT EXISTS site_id INTEGER,
			ADD COLUMN IF NOT EXISTS location TEXT,
			ADD COLUMN IF NOT EXISTS location_address TEXT,
			ADD COLUMN IF NOT EXISTS series_id INTEGER
	`;
  })();
  scheduledShiftsTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetScheduledShiftsTableCheck() {
  scheduledShiftsTableReady = false;
}

/**
 * Shifts starting in [start, end). With a `userId`, only that member's
 * shifts; with null, every member's.
 */
export async function dbGetScheduledShifts(
  orgId: string,
  userId: string | null,
  start: Date,
  end: Date,
) {
  "use cache";
  cacheTag(`scheduled-shifts-${orgId}`);
  cacheLife("hours");
  await ensureScheduledShiftsTable();
  const rows = await sql`
		SELECT * FROM scheduled_shifts
		WHERE org_id = ${orgId}
		AND (${userId}::TEXT IS NULL OR user_id = ${userId})
		AND shift_start >= ${start} AND shift_start < ${end}
		ORDER BY shift_start ASC, id ASC
	`;
  return rows as unknown as ScheduledShift[];
}

export async function dbCreateScheduledShift(
  orgId: string,
  userId: string,
  shiftStart: Date,
  shiftEnd: Date,
  note: string | null,
  createdBy: string,
  location: ShiftLocation = NO_SHIFT_LOCATION,
  /** The repeating shift this week's shift was made from, if any. */
  seriesId: number | null = null,
) {
  await ensureScheduledShiftsTable();
  const [created] = await sql`
		INSERT INTO scheduled_shifts (org_id, user_id, shift_start, shift_end, note, created_by,
			site_id, location, location_address, series_id)
		VALUES (${orgId}, ${userId}, ${shiftStart}, ${shiftEnd}, ${note}, ${createdBy},
			${location.site_id}, ${location.location}, ${location.location_address},
			${seriesId})
		RETURNING *
	`;
  return created as unknown as ScheduledShift;
}

/**
 * The member's first shift that overlaps [start, end), ignoring `excludeId`
 * (the shift being moved). Shifts that only touch end-to-start don't count.
 */
export async function dbGetOverlappingScheduledShift(
  orgId: string,
  userId: string,
  start: Date,
  end: Date,
  excludeId: number | null = null,
) {
  await ensureScheduledShiftsTable();
  const [row] = await sql`
		SELECT * FROM scheduled_shifts
		WHERE org_id = ${orgId} AND user_id = ${userId}
		AND shift_start < ${end} AND shift_end > ${start}
		AND (${excludeId}::INTEGER IS NULL OR id <> ${excludeId})
		ORDER BY shift_start ASC, id ASC
		LIMIT 1
	`;
  return row as unknown as ScheduledShift | undefined;
}

export async function dbGetScheduledShiftById(id: number, orgId: string) {
  await ensureScheduledShiftsTable();
  const [row] = await sql`
		SELECT * FROM scheduled_shifts WHERE id = ${id} AND org_id = ${orgId}
	`;
  return row as unknown as ScheduledShift | undefined;
}

/**
 * Moves a shift to new times and/or changes its note. Its location is
 * replaced when `location` is given and kept when it is left out.
 */
export async function dbUpdateScheduledShift(
  id: number,
  orgId: string,
  shiftStart: Date,
  shiftEnd: Date,
  note: string | null,
  location?: ShiftLocation,
) {
  await ensureScheduledShiftsTable();
  const [previous] = await sql`
		SELECT * FROM scheduled_shifts WHERE id = ${id} AND org_id = ${orgId}
	`;
  const keep = location === undefined;
  const next = location ?? NO_SHIFT_LOCATION;
  const [updated] = await sql`
		UPDATE scheduled_shifts
		SET shift_start = ${shiftStart}, shift_end = ${shiftEnd},
			note = ${note},
			site_id = CASE WHEN ${keep} THEN site_id ELSE ${next.site_id}::INTEGER END,
			location = CASE WHEN ${keep} THEN location ELSE ${next.location}::TEXT END,
			location_address = CASE WHEN ${keep} THEN location_address
				ELSE ${next.location_address}::TEXT END,
			updated_at = NOW()
		WHERE id = ${id} AND org_id = ${orgId}
		RETURNING *
	`;
  const shift = updated as unknown as ScheduledShift | undefined;
  if (shift?.series_id != null) {
    await dbFollowSeriesShiftEdit(
      shift,
      previous as unknown as ScheduledShift | undefined,
    );
  }
  return shift;
}

/**
 * Moving the newest week of a repeating shift moves the weeks still to be
 * made too: the series restarts from that week's new times (with `next_index`
 * counted from it), so later weeks keep its local start and end. Moving an
 * earlier week is a one-off change and leaves the series as it is.
 */
async function dbFollowSeriesShiftEdit(
  shift: ScheduledShift,
  previous: ScheduledShift | undefined,
) {
  if (!previous) return;
  const start = new Date(shift.shift_start);
  const end = new Date(shift.shift_end);
  if (
    start.getTime() === new Date(previous.shift_start).getTime() &&
    end.getTime() === new Date(previous.shift_end).getTime()
  ) {
    return;
  }
  await ensureShiftSeriesTable();
  // Which week of the series the shift was (to the nearest week, so a
  // daylight saving hour doesn't matter).
  await sql`
		UPDATE shift_series s
		SET first_start = ${start}, first_end = ${end},
			next_index = GREATEST(1, s.next_index - w.weeks),
			updated_at = NOW()
		FROM (
			SELECT id, ROUND(EXTRACT(EPOCH FROM (${previous.shift_start}::TIMESTAMPTZ - first_start)) / 604800)::INTEGER AS weeks
			FROM shift_series WHERE id = ${shift.series_id} AND org_id = ${shift.org_id}
		) w
		WHERE s.id = w.id AND s.ended_at IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM scheduled_shifts o
				WHERE o.series_id = s.id AND o.id <> ${shift.id}
					AND o.shift_start > ${previous.shift_start}
			)
	`;
}

export async function dbDeleteScheduledShift(id: number, orgId: string) {
  await ensureScheduledShiftsTable();
  const [deleted] = await sql`
		DELETE FROM scheduled_shifts WHERE id = ${id} AND org_id = ${orgId}
		RETURNING *
	`;
  return deleted as unknown as ScheduledShift | undefined;
}

/* ------------------------------------------------- repeating shifts -- */

let shiftSeriesTableReady = false;

/**
 * A shift that repeats every week with no end date. The rule keeps its first
 * shift's times and the zone they were set in, so later weeks keep the same
 * local start and end across daylight saving changes. `next_index` is the
 * week the daily job makes next (week 0 is the first shift); weeks it has
 * passed are never made again, so a removed or skipped week stays removed.
 */
export async function ensureShiftSeriesTable(): Promise<void> {
  if (shiftSeriesTableReady) return;
  await ensureScheduledShiftsTable();
  await sql`
		CREATE TABLE IF NOT EXISTS shift_series (
			id SERIAL PRIMARY KEY,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			first_start TIMESTAMP WITH TIME ZONE NOT NULL,
			first_end TIMESTAMP WITH TIME ZONE NOT NULL,
			timezone TEXT NOT NULL,
			note TEXT,
			site_id INTEGER,
			location TEXT,
			location_address TEXT,
			next_index INTEGER NOT NULL DEFAULT 1,
			created_by TEXT NOT NULL,
			ended_at TIMESTAMP WITH TIME ZONE,
			CHECK (first_end > first_start),
			created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
  await sql`
		CREATE INDEX IF NOT EXISTS idx_shift_series_active
			ON shift_series (org_id) WHERE ended_at IS NULL
	`;
  shiftSeriesTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetShiftSeriesTableCheck() {
  shiftSeriesTableReady = false;
}

/** Saves a repeating shift whose first week is `firstShift`, and links it. */
export async function dbCreateShiftSeries(
  firstShift: ScheduledShift,
  timezone: string,
  createdBy: string,
) {
  await ensureShiftSeriesTable();
  const [created] = await sql`
		INSERT INTO shift_series (org_id, user_id, first_start, first_end, timezone,
			note, site_id, location, location_address, created_by)
		VALUES (${firstShift.org_id}, ${firstShift.user_id}, ${firstShift.shift_start},
			${firstShift.shift_end}, ${timezone}, ${firstShift.note},
			${firstShift.site_id ?? null}, ${firstShift.location ?? null},
			${firstShift.location_address ?? null}, ${createdBy})
		RETURNING *
	`;
  const series = created as unknown as ShiftSeries;
  await sql`
		UPDATE scheduled_shifts SET series_id = ${series.id}, updated_at = NOW()
		WHERE id = ${firstShift.id} AND org_id = ${firstShift.org_id}
	`;
  return series;
}

export async function dbGetShiftSeriesById(id: number, orgId: string) {
  await ensureShiftSeriesTable();
  const [row] = await sql`
		SELECT * FROM shift_series WHERE id = ${id} AND org_id = ${orgId}
	`;
  return row as unknown as ShiftSeries | undefined;
}

/** Every repeating shift that hasn't been stopped, across all orgs. */
export async function dbGetActiveShiftSeries() {
  await ensureShiftSeriesTable();
  const rows = await sql`
		SELECT * FROM shift_series WHERE ended_at IS NULL ORDER BY org_id, id
	`;
  return rows as unknown as ShiftSeries[];
}

/**
 * Moves a repeating shift's next week from `from` to `to`, only if no other
 * run got there first. Returns whether this caller now owns those weeks, so
 * two overlapping runs never make the same week twice.
 */
export async function dbClaimShiftSeriesWeeks(
  id: number,
  from: number,
  to: number,
) {
  await ensureShiftSeriesTable();
  const rows = await sql`
		UPDATE shift_series SET next_index = ${to}, updated_at = NOW()
		WHERE id = ${id} AND next_index = ${from} AND ended_at IS NULL
		RETURNING id
	`;
  return rows.length > 0;
}

/** Stops a repeating shift: the daily job makes no more weeks of it. */
export async function dbEndShiftSeries(id: number, orgId: string) {
  await ensureShiftSeriesTable();
  const [row] = await sql`
		UPDATE shift_series SET ended_at = NOW(), updated_at = NOW()
		WHERE id = ${id} AND org_id = ${orgId} AND ended_at IS NULL
		RETURNING *
	`;
  return row as unknown as ShiftSeries | undefined;
}

/** Removes a repeating shift's weeks that start after `after`. */
export async function dbDeleteShiftSeriesShiftsAfter(
  seriesId: number,
  orgId: string,
  after: Date,
) {
  await ensureScheduledShiftsTable();
  const rows = await sql`
		DELETE FROM scheduled_shifts
		WHERE series_id = ${seriesId} AND org_id = ${orgId} AND shift_start > ${after}
		RETURNING *
	`;
  return rows as unknown as ScheduledShift[];
}

/* ------------------------------------------------------------ time off -- */

let timeOffTableReady = false;

/**
 * Production databases that predate `time_off_requests` in schema.sql don't
 * have it, so create it on first use (same approach as the other optional
 * tables). Runs once per server instance; a failure is not cached.
 */
export async function ensureTimeOffTable(): Promise<void> {
  if (timeOffTableReady) return;
  await (async () => {
    await sql`
		CREATE TABLE IF NOT EXISTS time_off_requests (
			id SERIAL PRIMARY KEY,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			request_type TEXT NOT NULL CHECK (request_type IN ('vacation', 'sick', 'unpaid')),
			start_date DATE NOT NULL,
			end_date DATE NOT NULL,
			hours_per_day DOUBLE PRECISION NOT NULL DEFAULT 8,
			note TEXT,
			status TEXT NOT NULL DEFAULT 'pending'
				CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
			reviewed_by TEXT,
			reviewed_at TIMESTAMP WITH TIME ZONE,
			CHECK (end_date >= start_date),
			created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
		)
	`;
    await sql`
		CREATE INDEX IF NOT EXISTS idx_time_off_requests_org_dates
			ON time_off_requests (org_id, end_date)
	`;
    // Tables made before unpaid time off only allow vacation and sick days.
    await sql`
		DO $$
		BEGIN
			IF NOT EXISTS (
				SELECT 1 FROM pg_constraint
				WHERE conname = 'time_off_requests_request_type_check'
				AND pg_get_constraintdef(oid) LIKE '%unpaid%'
			) THEN
				ALTER TABLE time_off_requests
					DROP CONSTRAINT IF EXISTS time_off_requests_request_type_check;
				ALTER TABLE time_off_requests
					ADD CONSTRAINT time_off_requests_request_type_check
					CHECK (request_type IN ('vacation', 'sick', 'unpaid'));
			END IF;
		END $$
	`;
    // Set on requests an AI imported from a calendar event, so importing the
    // same event again finds the request instead of filing a second one.
    await sql`
		ALTER TABLE time_off_requests ADD COLUMN IF NOT EXISTS external_ref TEXT
	`;
    await sql`
		CREATE UNIQUE INDEX IF NOT EXISTS idx_time_off_requests_external_ref
			ON time_off_requests (org_id, user_id, external_ref)
			WHERE external_ref IS NOT NULL
	`;
    await sql`
		CREATE TABLE IF NOT EXISTS time_off_allowances (
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			pto_days DOUBLE PRECISION NOT NULL CHECK (pto_days >= 0),
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
			PRIMARY KEY (org_id, user_id)
		)
	`;
  })();
  timeOffTableReady = true;
}

/** Test-only: forget that the table check ran. */
export function resetTimeOffTableCheck() {
  timeOffTableReady = false;
}

// Dates are read back as text so a DATE never turns into a midnight-UTC
// timestamp that shows up as the previous day west of Greenwich.

/**
 * Requests ending on or after `since` (`YYYY-MM-DD`), newest first. With a
 * `userId`, only that member's; with null, every member's.
 */
export async function dbGetTimeOffRequests(
  orgId: string,
  userId: string | null,
  since: string,
) {
  "use cache";
  cacheTag(`time-off-${orgId}`);
  cacheLife("hours");
  await ensureTimeOffTable();
  const rows = await sql`
		SELECT id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			external_ref, created_at, updated_at
		FROM time_off_requests
		WHERE org_id = ${orgId}
		AND (${userId}::TEXT IS NULL OR user_id = ${userId})
		AND end_date >= ${since}::DATE
		ORDER BY start_date DESC, id DESC
	`;
  return rows as unknown as TimeOffRequest[];
}

/** A member's approved time off overlapping [start, end] (inclusive dates). */
export async function dbGetApprovedTimeOffForPeriod(
  userId: string,
  orgId: string,
  start: string,
  end: string,
) {
  await ensureTimeOffTable();
  const rows = await sql`
		SELECT id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			created_at, updated_at
		FROM time_off_requests
		WHERE user_id = ${userId} AND org_id = ${orgId}
		AND status = 'approved'
		AND start_date <= ${end}::DATE AND end_date >= ${start}::DATE
		ORDER BY start_date ASC, id ASC
	`;
  return rows as unknown as TimeOffRequest[];
}

/**
 * A member's vacation (PTO) requests with one of `statuses` overlapping
 * [start, end] (inclusive dates), for checking their PTO allowance.
 */
export async function dbGetPtoRequestsForPeriod(
  userId: string,
  orgId: string,
  start: string,
  end: string,
  statuses: TimeOffStatus[],
) {
  await ensureTimeOffTable();
  const rows = await sql`
		SELECT id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			created_at, updated_at
		FROM time_off_requests
		WHERE user_id = ${userId} AND org_id = ${orgId}
		AND request_type = 'vacation'
		AND status = ANY(${statuses})
		AND start_date <= ${end}::DATE AND end_date >= ${start}::DATE
		ORDER BY start_date ASC, id ASC
	`;
  return rows as unknown as TimeOffRequest[];
}

/** One request in the org, or undefined. */
export async function dbGetTimeOffRequest(id: number, orgId: string) {
  await ensureTimeOffTable();
  const [row] = await sql`
		SELECT id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			created_at, updated_at
		FROM time_off_requests
		WHERE id = ${id} AND org_id = ${orgId}
	`;
  return row as unknown as TimeOffRequest | undefined;
}

/**
 * PTO allowances in the org. With a `userId`, only that member's; with null,
 * every member's.
 */
export async function dbGetTimeOffAllowances(
  orgId: string,
  userId: string | null,
) {
  "use cache";
  cacheTag(`time-off-${orgId}`);
  cacheLife("hours");
  await ensureTimeOffTable();
  const rows = await sql`
		SELECT org_id, user_id, pto_days, updated_at
		FROM time_off_allowances
		WHERE org_id = ${orgId}
		AND (${userId}::TEXT IS NULL OR user_id = ${userId})
	`;
  return rows as unknown as TimeOffAllowance[];
}

/** A member's yearly PTO days, or null when they have no limit. */
export async function dbGetTimeOffAllowance(userId: string, orgId: string) {
  await ensureTimeOffTable();
  const [row] = await sql`
		SELECT pto_days FROM time_off_allowances
		WHERE org_id = ${orgId} AND user_id = ${userId}
	`;
  return row ? Number(row.pto_days) : null;
}

/** Sets a member's yearly PTO days; null removes the limit. */
export async function dbSetTimeOffAllowance(
  orgId: string,
  userId: string,
  ptoDays: number | null,
) {
  await ensureTimeOffTable();
  if (ptoDays === null) {
    await sql`
		DELETE FROM time_off_allowances
		WHERE org_id = ${orgId} AND user_id = ${userId}
	`;
    return { org_id: orgId, user_id: userId, pto_days: null };
  }
  const [saved] = await sql`
		INSERT INTO time_off_allowances (org_id, user_id, pto_days)
		VALUES (${orgId}, ${userId}, ${ptoDays})
		ON CONFLICT (org_id, user_id)
		DO UPDATE SET pto_days = EXCLUDED.pto_days, updated_at = NOW()
		RETURNING org_id, user_id, pto_days, updated_at
	`;
  return saved as unknown as TimeOffAllowance;
}

/**
 * Files a pending request, unless it overlaps one of the member's pending or
 * approved requests (returns undefined then). The advisory lock stops two
 * overlapping requests sent together from both getting in. With
 * `approvedBy` (an admin's user id) it is filed already approved.
 */
export async function dbCreateTimeOffRequest(
  orgId: string,
  userId: string,
  type: TimeOffType,
  startDate: string,
  endDate: string,
  hoursPerDay: number,
  note: string | null,
  approvedBy: string | null = null,
  externalRef: string | null = null,
) {
  await ensureTimeOffTable();
  const [, inserted] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${orgId}:time-off`}::text, 0))`,
    sql`
		INSERT INTO time_off_requests
			(org_id, user_id, request_type, start_date, end_date, hours_per_day, note,
			status, reviewed_by, reviewed_at, external_ref)
		SELECT ${orgId}, ${userId}, ${type}, ${startDate}::DATE, ${endDate}::DATE,
			${hoursPerDay}, ${note}, ${approvedBy ? "approved" : "pending"},
			${approvedBy}, ${approvedBy ? new Date() : null}, ${externalRef}
		WHERE NOT EXISTS (
			SELECT 1 FROM time_off_requests
			WHERE user_id = ${userId} AND org_id = ${orgId}
			AND (
				(status IN ('pending', 'approved')
				AND start_date <= ${endDate}::DATE AND end_date >= ${startDate}::DATE)
				OR external_ref = ${externalRef}
			)
		)
		RETURNING id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			external_ref, created_at, updated_at
	`,
  ]);
  return inserted[0] as unknown as TimeOffRequest | undefined;
}

/**
 * The member's request imported from this external event (see
 * `external_ref`), in any status, or undefined if it was never imported.
 */
export async function dbGetTimeOffByExternalRef(
  orgId: string,
  userId: string,
  externalRef: string,
) {
  await ensureTimeOffTable();
  const [row] = await sql`
		SELECT id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			external_ref, created_at, updated_at
		FROM time_off_requests
		WHERE org_id = ${orgId} AND user_id = ${userId}
		AND external_ref = ${externalRef}
		LIMIT 1
	`;
  return row as unknown as TimeOffRequest | undefined;
}

/** Approves or denies a pending request. Undefined if none matched. */
export async function dbReviewTimeOffRequest(
  id: number,
  orgId: string,
  status: "approved" | "denied",
  reviewerId: string,
) {
  await ensureTimeOffTable();
  const [updated] = await sql`
		UPDATE time_off_requests
		SET status = ${status}, reviewed_by = ${reviewerId},
			reviewed_at = NOW(), updated_at = NOW()
		WHERE id = ${id} AND org_id = ${orgId} AND status = 'pending'
		RETURNING id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			created_at, updated_at
	`;
  return updated as unknown as TimeOffRequest | undefined;
}

/**
 * Cancels a request. Members can withdraw their own pending requests; admins
 * can also cancel approved ones. Undefined if nothing was allowed to change.
 */
export async function dbCancelTimeOffRequest(
  id: number,
  orgId: string,
  userId: string,
  isAdmin: boolean,
) {
  await ensureTimeOffTable();
  const [updated] = await sql`
		UPDATE time_off_requests
		SET status = 'cancelled', updated_at = NOW()
		WHERE id = ${id} AND org_id = ${orgId}
		AND (
			(user_id = ${userId} AND status = 'pending')
			OR (${isAdmin} AND status IN ('pending', 'approved'))
		)
		RETURNING id, org_id, user_id, request_type,
			start_date::TEXT AS start_date, end_date::TEXT AS end_date,
			hours_per_day, note, status, reviewed_by, reviewed_at,
			created_at, updated_at
	`;
  return updated as unknown as TimeOffRequest | undefined;
}
