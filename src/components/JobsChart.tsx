"use client";

import { format } from "date-fns";
import { BarChart3, LineChart as LineIcon } from "lucide-react";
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
import {
  autoGranularity,
  type ChartGranularity,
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

const GRANULARITIES: { value: ChartGranularity; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

const labelFor = (start: number, g: ChartGranularity) => {
  const d = new Date(start);
  if (g === "year") return format(d, "yyyy");
  if (g === "month") return format(d, "MMM yyyy");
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
 * Bar or line chart of one job's hours, one colour per member. Long ranges
 * group by week or month so a year doesn't turn into hundreds of bars; the
 * member chips hide or show each person's series.
 */
export default function JobsChart({ job }: { job: JobHours }) {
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
  return <HoursChart entries={entries} label="Members" series={series} />;
}

/**
 * Every shown job's hours in one chart, one colour per job, so a year (or
 * any range picked above) of all jobs can be compared side by side.
 */
export function AllJobsChart({ jobs }: { jobs: JobHours[] }) {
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
  if (entries.length === 0) return null;
  return (
    <section aria-label="All jobs chart">
      <Card>
        <h3 className="px-4 pt-4 font-semibold text-lg">All jobs together</h3>
        <p className="px-4 text-sm text-zinc-500">
          Hours per job across the range picked above. Pick YEAR to see the
          whole year.
        </p>
        <HoursChart entries={entries} label="Jobs" series={series} />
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
}: {
  series: ChartSeries[];
  entries: ChartEntry[];
  /** What the series are, for the chips' legend: "Members", "Jobs". */
  label: string;
}) {
  const isClient = useIsClient();
  const [kind, setKind] = useState<"bar" | "line">("bar");
  const [granularity, setGranularity] = useState<ChartGranularity>(() =>
    autoGranularity(entries),
  );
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
          ).map((row) => ({
            ...row,
            name: labelFor(row.start, granularity),
            fullLabel: fullLabelFor(row.start, granularity),
          }))
        : [],
    [isClient, entries, seriesIds, granularity],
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
        <fieldset className="flex gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800">
          <legend className="sr-only">Group by</legend>
          {GRANULARITIES.map((g) => (
            <button
              aria-pressed={granularity === g.value}
              className={pill(granularity === g.value)}
              key={g.value}
              onClick={() => setGranularity(g.value)}
              type="button"
            >
              {g.label}
            </button>
          ))}
        </fieldset>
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
