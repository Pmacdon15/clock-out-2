import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfDay,
  format,
  getDaysInMonth,
  isValid,
  parse,
  startOfDay,
  startOfMonth,
} from "date-fns";
import { toLocalISO } from "./date-utils";
import type { PayPeriodSettingsData } from "./types";

/**
 * Pay periods: the stretch of worked days each payday pays for.
 *
 * Paydays repeat every 7 (weekly) or 14 (bi-weekly) days from a known
 * payday. With no hold-back a period ends on its payday; a hold-back pays
 * for a period that ended that many days earlier, e.g. a payday on Friday
 * with a one-week hold-back pays for the 7 or 14 days ending the Friday
 * before. Dates are calendar days in the viewer's local time.
 *
 * Semi-monthly paydays fall on two chosen days of every month, e.g. the 1st
 * and 15th, or the 15th and the last day (31 means the month's last day;
 * a day past a short month's end falls on its last day). Each period runs
 * from the day after the previous payday to the payday, shifted back by any
 * hold-back.
 */

export const PAY_PERIOD_FREQUENCIES = [
  "weekly",
  "bi-weekly",
  "semi-monthly",
] as const;
export type PayPeriodFrequency = (typeof PAY_PERIOD_FREQUENCIES)[number];

/** Longest hold-back accepted, in days. */
export const MAX_HOLDBACK_DAYS = 28;

export type PayPeriod = {
  /** First worked day, at local midnight. */
  start: Date;
  /** Last worked day, at the end of that day. */
  end: Date;
  /** The day this period is paid. */
  payday: Date;
};

/** Day-of-month value that means "the last day of the month". */
export const LAST_DAY_OF_MONTH = 31;

const PERIOD_DAYS: Record<"weekly" | "bi-weekly", number> = {
  weekly: 7,
  "bi-weekly": 14,
};

export function isPayPeriodFrequency(
  value: unknown,
): value is PayPeriodFrequency {
  return PAY_PERIOD_FREQUENCIES.includes(value as PayPeriodFrequency);
}

/** A `YYYY-MM-DD` calendar date as local midnight, or null when invalid. */
export function parseDateOnly(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = parse(value, "yyyy-MM-dd", new Date());
  return isValid(date) ? date : null;
}

export function isValidHoldbackDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_HOLDBACK_DAYS
  );
}

function isMonthDay(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= LAST_DAY_OF_MONTH
  );
}

/** Two different days of the month (1–31, 31 = last day), first one lower. */
export function isValidMonthDays(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isMonthDay(value[0]) &&
    isMonthDay(value[1]) &&
    value[0] < value[1]
  );
}

export function isValidPayPeriodInput(input: {
  enabled: unknown;
  frequency: unknown;
  anchorPayday: unknown;
  holdbackDays: unknown;
  monthDays?: unknown;
}): boolean {
  return (
    typeof input.enabled === "boolean" &&
    isPayPeriodFrequency(input.frequency) &&
    parseDateOnly(input.anchorPayday) !== null &&
    isValidHoldbackDays(input.holdbackDays) &&
    (input.frequency !== "semi-monthly" || isValidMonthDays(input.monthDays))
  );
}

/** The saved semi-monthly paydays as a `[first, second]` pair, or null. */
export function getMonthDays(
  settings:
    | Pick<PayPeriodSettingsData, "first_month_day" | "second_month_day">
    | null
    | undefined,
): [number, number] | null {
  const days = [
    Number(settings?.first_month_day),
    Number(settings?.second_month_day),
  ];
  return isValidMonthDays(days) ? days : null;
}

/** Whether the org has turned pay periods on with usable settings. */
export function isPayPeriodEnabled(
  settings: PayPeriodSettingsData | null | undefined,
): settings is PayPeriodSettingsData {
  return Boolean(
    settings?.enabled &&
      isValidPayPeriodInput({
        enabled: settings.enabled,
        frequency: settings.frequency,
        anchorPayday: settings.anchor_payday,
        holdbackDays: settings.holdback_days,
        monthDays: getMonthDays(settings),
      }),
  );
}

function periodForPayday(
  payday: Date,
  periodDays: number,
  holdbackDays: number,
): PayPeriod {
  const lastDay = addDays(payday, -holdbackDays);
  return {
    start: startOfDay(addDays(lastDay, -(periodDays - 1))),
    end: endOfDay(lastDay),
    payday,
  };
}

/** The semi-monthly paydays in the month of `month`, earliest first. */
function paydaysInMonth(month: Date, days: [number, number]): Date[] {
  const first = startOfMonth(month);
  const last = getDaysInMonth(first);
  const dates = days.map((d) => addDays(first, Math.min(d, last) - 1));
  return dates[0].getTime() === dates[1].getTime() ? [dates[0]] : dates;
}

/** The first semi-monthly payday on or after `date`. */
function paydayOnOrAfter(date: Date, days: [number, number]): Date {
  const day = startOfDay(date);
  for (const month of [day, addMonths(startOfMonth(day), 1)]) {
    const found = paydaysInMonth(month, days).find((p) => p >= day);
    if (found) return found;
  }
  // Unreachable: next month always has a payday.
  return day;
}

/** The payday `steps` semi-monthly paydays after (or before) `payday`. */
function stepPayday(payday: Date, steps: number, days: [number, number]) {
  let current = payday;
  for (let i = 0; i < Math.abs(steps); i++) {
    if (steps > 0) {
      current = paydayOnOrAfter(addDays(current, 1), days);
    } else {
      const prevMonth = addMonths(startOfMonth(current), -1);
      const candidates = [
        ...paydaysInMonth(prevMonth, days),
        ...paydaysInMonth(current, days),
      ].filter((p) => p < current);
      current = candidates[candidates.length - 1];
    }
  }
  return current;
}

function getSemiMonthlyPayPeriod(
  days: [number, number],
  holdbackDays: number,
  date: Date,
  offset: number,
): PayPeriod {
  // The period paid on P covers the days up to P minus the hold-back, so
  // the payday for `date` is the first one on or after date + hold-back.
  const payday = stepPayday(
    paydayOnOrAfter(addDays(startOfDay(date), holdbackDays), days),
    offset,
    days,
  );
  const previous = stepPayday(payday, -1, days);
  return {
    start: startOfDay(addDays(previous, 1 - holdbackDays)),
    end: endOfDay(addDays(payday, -holdbackDays)),
    payday,
  };
}

/**
 * The pay period whose worked days include `date`, plus `offset` periods
 * after it (negative for earlier ones).
 */
export function getPayPeriod(
  settings: PayPeriodSettingsData,
  date: Date,
  offset = 0,
): PayPeriod {
  if (settings.frequency === "semi-monthly") {
    const days = getMonthDays(settings);
    if (days) {
      return getSemiMonthlyPayPeriod(
        days,
        settings.holdback_days,
        date,
        offset,
      );
    }
  }
  const anchor = parseDateOnly(settings.anchor_payday) as Date;
  const periodDays =
    settings.frequency === "weekly"
      ? PERIOD_DAYS.weekly
      : PERIOD_DAYS["bi-weekly"];
  // The first worked day of the period paid on the anchor payday.
  const anchorStart = addDays(
    anchor,
    -(settings.holdback_days + periodDays - 1),
  );
  const index = Math.floor(
    differenceInCalendarDays(startOfDay(date), anchorStart) / periodDays,
  );
  const payday = addDays(anchor, (index + offset) * periodDays);
  return periodForPayday(payday, periodDays, settings.holdback_days);
}

/**
 * Pay periods around `date`, newest first: `after` upcoming periods, the
 * one containing `date`, then `before` earlier ones.
 */
export function listPayPeriods(
  settings: PayPeriodSettingsData,
  date: Date,
  before: number,
  after: number,
): PayPeriod[] {
  const periods: PayPeriod[] = [];
  for (let offset = after; offset >= -before; offset--) {
    periods.push(getPayPeriod(settings, date, offset));
  }
  return periods;
}

/** The `start|end` value the Hours view's range params use. */
export function payPeriodRangeValue(period: PayPeriod): string {
  return `${toLocalISO(period.start)}|${toLocalISO(period.end)}`;
}

/** e.g. "Oct 31 – Nov 6". */
export function formatPayPeriodRange(period: PayPeriod): string {
  return `${format(period.start, "MMM d")} – ${format(period.end, "MMM d")}`;
}

/** e.g. "Fri, Nov 13". */
export function formatPayday(period: PayPeriod): string {
  return format(period.payday, "EEE, MMM d");
}

/** A hold-back in plain words, e.g. "1 week" or "3 days". */
export function describeHoldback(days: number): string {
  if (days === 0) return "No hold-back";
  if (days % 7 === 0) {
    const weeks = days / 7;
    return `${weeks} week${weeks === 1 ? "" : "s"}`;
  }
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** A day of the month in words, e.g. "1st", "22nd" or "last day". */
export function describeMonthDay(day: number): string {
  if (day >= LAST_DAY_OF_MONTH) return "last day";
  const tens = day % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ??
        "th");
  return `${day}${suffix}`;
}

/** How often paydays fall, in words, e.g. "on the 1st and 15th". */
export function describePayFrequency(settings: PayPeriodSettingsData): string {
  if (settings.frequency === "weekly") return "every week";
  if (settings.frequency === "semi-monthly") {
    const days = getMonthDays(settings);
    if (days) {
      return `twice a month, on the ${describeMonthDay(days[0])} and ${describeMonthDay(days[1])}`;
    }
    return "twice a month";
  }
  return "every 2 weeks";
}
