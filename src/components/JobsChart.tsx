"use client";

import { format } from "date-fns";
import { BarChart3, LineChart as LineIcon } from "lucide-react";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { getTimeframeRange } from "@/lib/date-utils";
import {
  type ChartGranularity,
  granularityForTimeframe,
  type JobHours,
  jobChartRows,
} from "@/lib/jobs";
import { useIsClient } from "./LocalTime";
import { Card } from "./ui";
import { COLORS } from "./ViewHours/HoursLineChart";

/** One colour per member of a job, in the order of `job.members`. */
export function memberColor(index: number) {
  return COLORS[index % COLORS.length];
}

/** The page's picked range, as its URL params give it. */
export type ChartPeriod = { timeframe: string; start: string; end: string };

const PERIODS = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
] as const;

/** A `start`/`end` param as a local date; a bare end date means its last ms. */
export function parsePeriodDate(value: string, isEnd: boolean): Date {
  if (value.includes("T")) return new Date(value);
  return new Date(`${value}T${isEnd ? "23:59:59.999" : "00:00:00"}`);
}

/** Every bucket of a week, month or year range; none for open-ended ones. */
const fillRange = (period: ChartPeriod) =>
  period.timeframe === "all"
    ? undefined
    : {
        start: parsePeriodDate(period.start, false),
        end: parsePeriodDate(period.end, true),
      };

const periodTitle = (period: ChartPeriod) => {
  const start = parsePeriodDate(period.start, false);
  if (period.timeframe === "year") return format(start, "yyyy");
  if (period.timeframe === "month") return format(start, "MMMM yyyy");
  if (period.timeframe === "all") return "All time";
  const end = parsePeriodDate(period.end, true);
  return `${format(start, "MMM d")} – ${format(end, "MMM d, yyyy")}`;
};

/** Axis label; a year's months leave the year out, it's in the title. */
const labelFor = (start: number, g: ChartGranularity, inOneYear: boolean) => {
  const d = new Date(start);
  if (g === "year") return format(d, "yyyy");
  if (g === "month") return format(d, inOneYear ? "MMM" : "MMM yyyy");
  if (g === "week") return `Wk of ${format(d, "MMM d")}`;
  return format(d, "MMM d");
};

const fullLabelFor = (start: number, g: ChartGranularity) => {
  const d = new Date(start);
  if (g === "year") return format(d, "yyyy");
  if (g === "month") return format(d, "MMMM yyyy");
  if (g === "week") return `Week of ${format(d, "MMM d, yyyy")}`;
  return format(d, "EEE MMM d, yyyy");
};

const pill = (active: boolean) =>
  `rounded-md px-2 py-1 font-medium text-xs ${
    active
      ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-zinc-50"
      : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
  }`;

/** One stacked series in an hours chart: a member, or a whole job. */
export type ChartSeries = { id: string; name: string };

/** A shift as a chart counts it, under the series it belongs to. */
export type ChartEntry = { seriesId: string; clockIn: string; hours: number };

/**
 * Bar or line chart of one job's hours over the page's range, one colour per
 * member. The member chips hide or show each person's series.
 */
export default function JobsChart({
  job,
  period,
}: {
  job: JobHours;
  period: ChartPeriod;
}) {
  const series = useMemo(
    () => job.members.map((m) => ({ id: m.userId, name: m.name })),
    [job.members],
  );
  const entries = useMemo(
    () =>
      job.entries.map((e) => ({
        seriesId: e.userId,
        clockIn: e.clockIn,
        hours: e.hours,
      })),
    [job.entries],
  );
  return (
    <HoursChart
      entries={entries}
      label="Members"
      period={period}
      series={series}
    />
  );
}

/**
 * Every shown job's hours in one chart, one colour per job. Its Week / Month
 * / Year buttons pick the range for the whole page, around the date already
 * picked: a year shows each month, a month or week each day.
 */
export function AllJobsChart({
  jobs,
  period,
}: {
  jobs: JobHours[];
  period: ChartPeriod;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const series = useMemo(
    () =>
      jobs
        .filter((j) => j.entries.length > 0)
        .map((j) => ({ id: j.orgId, name: j.name })),
    [jobs],
  );
  const entries = useMemo(
    () =>
      jobs.flatMap((j) =>
        j.entries.map((e) => ({
          seriesId: j.orgId,
          clockIn: e.clockIn,
          hours: e.hours,
        })),
      ),
    [jobs],
  );

  const pickPeriod = (timeframe: (typeof PERIODS)[number]["value"]) => {
    const [start, end] = getTimeframeRange(
      timeframe,
      parsePeriodDate(period.start, false),
    ).split("|");
    const params = new URLSearchParams(searchParams.toString());
    params.set("timeframe", timeframe);
    params.set("start", start);
    params.set("end", end);
    router.push(`${pathname}?${params.toString()}` as Route, {
      scroll: false,
    });
  };

  return (
    <section aria-label="All jobs chart">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
          <div>
            <h3 className="font-semibold text-lg">All jobs together</h3>
            <p className="text-sm text-zinc-500">{periodTitle(period)}</p>
          </div>
          <fieldset className="flex gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800">
            <legend className="sr-only">Show</legend>
            {PERIODS.map((p) => (
              <button
                aria-pressed={period.timeframe === p.value}
                className={pill(period.timeframe === p.value)}
                key={p.value}
                onClick={() => pickPeriod(p.value)}
                type="button"
              >
                {p.label}
              </button>
            ))}
          </fieldset>
        </div>
        {entries.length === 0 ? (
          <p className="p-4 text-sm text-zinc-500">No shifts in this range.</p>
        ) : (
          <HoursChart
            entries={entries}
            label="Jobs"
            period={period}
            series={series}
          />
        )}
      </Card>
    </section>
  );
}

/**
 * Stacked bar or line chart of hours, one colour per series. The chips hide
 * or show each series; the last one can't be hidden.
 */
export function HoursChart({
  series,
  entries,
  label,
  period,
}: {
  series: ChartSeries[];
  entries: ChartEntry[];
  /** What the series are, for the chips' legend: "Members", "Jobs". */
  label: string;
  period: ChartPeriod;
}) {
  const isClient = useIsClient();
  const [kind, setKind] = useState<"bar" | "line">("bar");
  const granularity = granularityForTimeframe(period.timeframe, entries);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  const seriesIds = useMemo(() => series.map((m) => m.id), [series]);

  // Bucketing uses the browser's time zone, so it waits for the client.
  const rows = useMemo(
    () =>
      isClient
        ? jobChartRows(
            entries.map((e) => ({
              userId: e.seriesId,
              clockIn: e.clockIn,
              hours: e.hours,
            })),
            seriesIds,
            granularity,
            fillRange(period),
          ).map((row) => ({
            ...row,
            name: labelFor(row.start, granularity, period.timeframe === "year"),
            fullLabel: fullLabelFor(row.start, granularity),
          }))
        : [],
    [isClient, entries, seriesIds, granularity, period],
  );

  if (entries.length === 0) return null;

  const toggleMember = (id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < seriesIds.length - 1) next.add(id);
      return next;
    });
  };

  const visible = series.filter((m) => !hidden.has(m.id));
  const lastVisible = visible.at(-1)?.id;
  const showChips = series.length > 1;

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="flex gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800">
          <legend className="sr-only">Chart type</legend>
          <button
            aria-pressed={kind === "bar"}
            className={pill(kind === "bar")}
            onClick={() => setKind("bar")}
            type="button"
          >
            <BarChart3 className="mr-1 inline h-3.5 w-3.5" />
            Bar
          </button>
          <button
            aria-pressed={kind === "line"}
            className={pill(kind === "line")}
            onClick={() => setKind("line")}
            type="button"
          >
            <LineIcon className="mr-1 inline h-3.5 w-3.5" />
            Line
          </button>
        </fieldset>
        <span className="text-xs text-zinc-500">By {granularity}</span>
      </div>

      {showChips && (
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">{label} in chart</legend>
          {series.map((m, i) => {
            const on = !hidden.has(m.id);
            return (
              <button
                aria-pressed={on}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                  on
                    ? "border-zinc-300 dark:border-zinc-600"
                    : "border-zinc-200 text-zinc-400 line-through dark:border-zinc-800"
                }`}
                key={m.id}
                onClick={() => toggleMember(m.id)}
                type="button"
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 rounded-full"
                  style={{
                    backgroundColor: on ? memberColor(i) : "transparent",
                    border: `2px solid ${memberColor(i)}`,
                  }}
                />
                {m.name}
              </button>
            );
          })}
        </fieldset>
      )}

      <div className="h-64 w-full">
        <ResponsiveContainer height="100%" width="100%">
          {kind === "bar" ? (
            <BarChart
              data={rows}
              margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
            >
              <CartesianGrid
                stroke="#e5e7eb"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                axisLine={false}
                dataKey="name"
                tick={{ fill: "#71717a", fontSize: 11 }}
                tickLine={false}
              />
              <YAxis
                axisLine={false}
                tick={{ fill: "#71717a", fontSize: 11 }}
                tickLine={false}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                cursor={{ fill: "rgba(0,0,0,0.05)" }}
                itemStyle={{ color: "#fff" }}
                labelFormatter={(value, payload) =>
                  payload[0]?.payload.fullLabel || value
                }
              />
              {series.map((m, i) => (
                <Bar
                  dataKey={m.id}
                  fill={memberColor(i)}
                  hide={hidden.has(m.id)}
                  key={m.id}
                  name={m.name}
                  radius={lastVisible === m.id ? [4, 4, 0, 0] : 0}
                  stackId="hours"
                />
              ))}
            </BarChart>
          ) : (
            <LineChart
              data={rows}
              margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
            >
              <CartesianGrid
                stroke="#e5e7eb"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                axisLine={false}
                dataKey="name"
                tick={{ fill: "#71717a", fontSize: 11 }}
                tickLine={false}
              />
              <YAxis
                axisLine={false}
                tick={{ fill: "#71717a", fontSize: 11 }}
                tickLine={false}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                itemStyle={{ color: "#fff" }}
                labelFormatter={(value, payload) =>
                  payload[0]?.payload.fullLabel || value
                }
              />
              {series.map((m, i) => (
                <Line
                  activeDot={{ r: 5 }}
                  dataKey={m.id}
                  dot={{ r: 3, fill: memberColor(i) }}
                  hide={hidden.has(m.id)}
                  key={m.id}
                  name={m.name}
                  stroke={memberColor(i)}
                  strokeWidth={2.5}
                  type="monotone"
                />
              ))}
            </LineChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

const tooltipStyle = {
  borderRadius: "12px",
  border: "none",
  boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1)",
  backgroundColor: "#18181b",
  color: "#fff",
};
