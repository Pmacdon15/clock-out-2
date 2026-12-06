import {
  endOfDay,
  endOfMonth,
  endOfYear,
  format,
  startOfDay,
  startOfMonth,
  startOfYear,
} from "date-fns";
import { fromZonedTime } from "date-fns-tz";

export const toLocalISO = (date: Date) =>
  format(date, "yyyy-MM-dd'T'HH:mm:ss.SSS");

export const getWeekRange = (year: number, month: number, weekNum: number) => {
  const baseDate = new Date(year, month, 1);
  const weekStart = new Date(year, month, (weekNum - 1) * 7 + 1);
  const weekEnd =
    weekNum === 4
      ? endOfMonth(baseDate)
      : endOfDay(new Date(year, month, weekNum * 7));
  return `${toLocalISO(startOfDay(weekStart))}|${toLocalISO(weekEnd)}`;
};

export const getMonthRange = (year: number, month: number) => {
  const baseDate = new Date(year, month, 1);
  return `${toLocalISO(startOfMonth(baseDate))}|${toLocalISO(endOfMonth(baseDate))}`;
};

export const getYearRange = (year: number) => {
  const baseDate = new Date(year, 0, 1);
  return `${toLocalISO(startOfYear(baseDate))}|${toLocalISO(endOfYear(baseDate))}`;
};

/**
 * The `start|end` range of the week, month or year that `anchor` falls in,
 * as the timeframe picker lays them out (weeks 1–4 of a month, the fourth
 * running to its end).
 */
export function getTimeframeRange(
  timeframe: "week" | "month" | "year",
  anchor: Date,
): string {
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  if (timeframe === "year") return getYearRange(year);
  if (timeframe === "month") return getMonthRange(year, month);
  return getWeekRange(
    year,
    month,
    Math.min(4, Math.ceil(anchor.getDate() / 7)),
  );
}

/**
 * Turns a `start`/`end` URL param into an instant in `tz`. A bare end date
 * (YYYY-MM-DD) means the end of that day.
 */
export function parseFilterDate(
  dateStr: string | undefined,
  tz: string,
  isEnd: boolean = false,
) {
  if (!dateStr) return undefined;
  // If the date is just YYYY-MM-DD, and it's the end date, make it the end of that day.
  if (isEnd && dateStr.length === 10) {
    return fromZonedTime(`${dateStr}T23:59:59.999`, tz);
  }
  return fromZonedTime(dateStr, tz);
}

/** The first year Clock Out has time entries for. */
export const FIRST_ENTRY_YEAR = 2025;

/**
 * Years the timeframe pickers offer, newest first: every year from the
 * first entry year through the current one.
 */
export function getSelectableYears(now: Date = new Date()): number[] {
  const years: number[] = [];
  for (let y = now.getFullYear(); y >= FIRST_ENTRY_YEAR; y--) years.push(y);
  return years;
}
