import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobsPanelProps } from "@/components/JobsPanel";
import type { JobHours, JobsHoursView } from "@/lib/jobs";
import { resolved } from "../utils";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  search: "timeframe=week",
  selector: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  usePathname: () => "/jobs",
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock("recharts", () => import("../mocks/recharts"));
vi.mock("@/components/ViewHours/TimeframeSelector", () => ({
  TimeframeSelector: (props: Record<string, unknown>) => {
    mocks.selector(props);
    return <div data-testid="timeframe" />;
  },
}));

import JobsPanel from "@/components/JobsPanel";

const acme: JobHours = {
  orgId: "org_a",
  name: "Acme",
  isAdmin: true,
  totalHours: 12,
  shifts: 2,
  members: [
    { userId: "me", name: "You", hours: 8, shifts: 1 },
    { userId: "u2", name: "Sam", hours: 4, shifts: 1 },
  ],
  entries: [
    {
      id: 2,
      userId: "u2",
      memberName: "Sam",
      clockIn: "2026-03-03T09:00:00.000Z",
      clockOut: null,
      hours: 4,
    },
    {
      id: 1,
      userId: "me",
      memberName: "You",
      clockIn: "2026-03-02T09:00:00.000Z",
      clockOut: "2026-03-02T17:00:00.000Z",
      hours: 8,
    },
  ],
};

const bakery: JobHours = {
  orgId: "org_b",
  name: "Bakery",
  isAdmin: false,
  totalHours: 0,
  shifts: 0,
  members: [],
  entries: [],
};

const view = (overrides: Partial<JobsHoursView> = {}): JobsHoursView => ({
  jobs: [acme, bakery].map(({ orgId, name, isAdmin }) => ({
    orgId,
    name,
    isAdmin,
  })),
  selected: ["org_a", "org_b"],
  results: [acme, bakery],
  totalHours: 12,
  shifts: 2,
  ...overrides,
});

function renderPanel(
  value: JobsHoursView | null,
  overrides: Partial<JobsPanelProps> = {},
) {
  render(
    <JobsPanel
      endDatePromise={resolved("2026-03-07")}
      startDatePromise={resolved("2026-03-01")}
      timeframePromise={resolved("month")}
      viewPromise={resolved(
        value
          ? { ok: true as const, value }
          : { ok: false as const, error: { reason: "boom" } },
      )}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  mocks.search = "timeframe=week";
});

describe("JobsPanel", () => {
  it("shows the error when the jobs can't be loaded", () => {
    renderPanel(null);
    expect(screen.getByText(/Error loading your jobs/)).toHaveTextContent(
      "boom",
    );
  });

  it("shows each job's hours, with members only in admin jobs", () => {
    renderPanel(view());
    expect(mocks.selector).toHaveBeenLastCalledWith(
      expect.objectContaining({
        timeframe: "month",
        startDate: "2026-03-01",
        endDate: "2026-03-07",
      }),
    );
    expect(screen.getByText("Total across 2 jobs")).toBeInTheDocument();
    expect(screen.getByText("12.00 h")).toBeInTheDocument();
    expect(screen.getByText("2 shifts")).toBeInTheDocument();

    const admin = within(screen.getByRole("region", { name: "Acme" }));
    expect(admin.getByText(/Admin · all members/)).toBeInTheDocument();
    expect(admin.getByText("12.00 h · 2 shifts")).toBeInTheDocument();
    // Member total, chart chip and shift row.
    expect(admin.getAllByText("Sam")).toHaveLength(3);
    expect(admin.getByText(/– now/)).toBeInTheDocument();
    expect(admin.getByText(/Mon Mar 2, 9:00 AM – 5:00 PM/)).toBeInTheDocument();

    const member = within(screen.getByRole("region", { name: "Bakery" }));
    expect(member.getByText(/Your hours only/)).toBeInTheDocument();
    expect(member.getByText("0.00 h · 0 shifts")).toBeInTheDocument();
    expect(member.getByText("No shifts in this range.")).toBeInTheDocument();
  });

  it("uses singular labels and defaults the range to today", () => {
    const one = { ...acme, shifts: 1, entries: acme.entries.slice(1) };
    renderPanel(view({ selected: ["org_a"], results: [one], shifts: 1 }), {
      timeframePromise: resolved(undefined),
      startDatePromise: resolved(undefined),
      endDatePromise: resolved(undefined),
    });
    const today = new Date().toLocaleDateString("en-CA");
    expect(mocks.selector).toHaveBeenLastCalledWith(
      expect.objectContaining({
        timeframe: "week",
        startDate: today,
        endDate: today,
      }),
    );
    expect(screen.getByText("Total across 1 job")).toBeInTheDocument();
    expect(screen.getByText("1 shift")).toBeInTheDocument();
    expect(screen.getByText("12.00 h · 1 shift")).toBeInTheDocument();
  });

  it("shows a job that failed to load", () => {
    renderPanel(
      view({ results: [{ ...bakery, error: "Could not load this job" }] }),
    );
    expect(screen.getByText("Could not load this job")).toBeInTheDocument();
  });

  it("says when the user has no jobs", () => {
    renderPanel(
      view({ jobs: [], selected: [], results: [], totalHours: 0, shifts: 0 }),
    );
    expect(
      screen.getByText("You aren't a member of any organization yet."),
    ).toBeInTheDocument();
  });

  it("narrows to the jobs ticked and keeps the other params", () => {
    renderPanel(view());
    fireEvent.click(screen.getByRole("checkbox", { name: "Acme" }));
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/jobs?timeframe=week&jobs=org_b",
    );
  });

  it("never unticks the last job", () => {
    renderPanel(view({ selected: ["org_b"], results: [bakery] }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bakery" }));
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("adds a job back and drops the param once all are ticked", () => {
    mocks.search = "jobs=org_b";
    renderPanel(view({ selected: ["org_b"], results: [bakery] }));
    expect(screen.getByRole("button", { name: "All jobs" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Acme" }));
    expect(mocks.push).toHaveBeenLastCalledWith("/jobs");
  });

  it("selects every job from the All jobs button", () => {
    mocks.search = "jobs=org_b&timeframe=week";
    renderPanel(view({ selected: ["org_b"], results: [bakery] }));
    fireEvent.click(screen.getByRole("button", { name: "All jobs" }));
    expect(mocks.push).toHaveBeenLastCalledWith("/jobs?timeframe=week");
  });

  it("charts each member in their own colour and switches bar/line", () => {
    renderPanel(view());
    const admin = within(screen.getByRole("region", { name: "Acme" }));
    const bars = admin.getAllByTestId("bar");
    expect(bars.map((b) => b.dataset.key)).toEqual(["me", "u2"]);
    expect(admin.getByText("By day")).toBeInTheDocument();

    fireEvent.click(admin.getByRole("button", { name: "Line" }));
    expect(admin.getByTestId("line-chart")).toBeInTheDocument();
    expect(admin.getAllByTestId("line")).toHaveLength(2);

    // Every day of the picked range gets a point, shifts or not.
    const rows = JSON.parse(
      admin.getByTestId("line-chart").dataset.chart ?? "[]",
    );
    expect(rows.map((r: { name: string }) => r.name)).toEqual([
      "Mar 1",
      "Mar 2",
      "Mar 3",
      "Mar 4",
      "Mar 5",
      "Mar 6",
      "Mar 7",
    ]);
    expect(rows[0]).toMatchObject({ total: 0, me: 0, u2: 0 });
    expect(rows[1]).toMatchObject({ total: 8, me: 8, u2: 0 });
    expect(rows[2]).toMatchObject({ total: 4, me: 0, u2: 4 });

    // No chart for a job without shifts.
    const member = within(screen.getByRole("region", { name: "Bakery" }));
    expect(member.queryByTestId("bar-chart")).toBeNull();
  });

  it("hides and shows a member's series but never the last one", () => {
    renderPanel(view());
    const admin = within(screen.getByRole("region", { name: "Acme" }));
    const sam = admin.getByRole("button", { name: "Sam" });
    fireEvent.click(sam);
    expect(sam).toHaveAttribute("aria-pressed", "false");
    expect(admin.getAllByTestId("bar").map((b) => b.dataset.hidden)).toEqual([
      "false",
      "true",
    ]);

    const you = admin.getByRole("button", { name: "You" });
    fireEvent.click(you);
    expect(you).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(sam);
    expect(admin.getAllByTestId("bar").map((b) => b.dataset.hidden)).toEqual([
      "false",
      "false",
    ]);
  });

  it("lists shifts a page at a time", () => {
    const entries = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      userId: "me",
      memberName: "You",
      clockIn: new Date(Date.UTC(2026, 2, 1 + i, 9)).toISOString(),
      clockOut: new Date(Date.UTC(2026, 2, 1 + i, 10)).toISOString(),
      hours: 1,
    }));
    const big = { ...bakery, totalHours: 25, shifts: 25, entries };
    renderPanel(view({ selected: ["org_b"], results: [big] }));
    const job = within(screen.getByRole("region", { name: "Bakery" }));
    const items = () => job.getAllByRole("listitem");

    expect(items()).toHaveLength(10);
    expect(job.getByText("Showing 10 of 25")).toBeInTheDocument();
    fireEvent.click(job.getByRole("button", { name: "Show 10 more" }));
    expect(items()).toHaveLength(20);
    fireEvent.click(job.getByRole("button", { name: "Show 5 more" }));
    expect(items()).toHaveLength(25);
    expect(job.queryByRole("button", { name: /more/ })).toBeNull();

    fireEvent.click(job.getByRole("button", { name: "Show less" }));
    expect(items()).toHaveLength(10);
    fireEvent.click(job.getByRole("button", { name: "Show all" }));
    expect(items()).toHaveLength(25);

    fireEvent.click(job.getByRole("button", { name: /Shifts \(25\)/ }));
    expect(job.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("groups an open-ended range by the span of its shifts", () => {
    renderPanel(view(), {
      timeframePromise: resolved("custom"),
      startDatePromise: resolved("2026-03-01"),
      endDatePromise: resolved("2026-03-03"),
    });
    const admin = within(screen.getByRole("region", { name: "Acme" }));
    fireEvent.click(admin.getByRole("button", { name: "Line" }));
    const rows = JSON.parse(
      admin.getByTestId("line-chart").dataset.chart ?? "[]",
    );
    expect(rows).toHaveLength(3);
    expect(rows[2].fullLabel).toBe("Tue Mar 3, 2026");

    fireEvent.click(admin.getByRole("button", { name: "Bar" }));
    expect(admin.getByTestId("bar-chart")).toBeInTheDocument();
  });

  it("charts all time without filling empty buckets", () => {
    renderPanel(view(), { timeframePromise: resolved("all") });
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getByText("All time")).toBeInTheDocument();
    const rows = JSON.parse(all.getByTestId("bar-chart").dataset.chart ?? "[]");
    expect(rows.map((r: { total: number }) => r.total)).toEqual([8, 4]);
  });

  it("shows every month of a picked year", () => {
    renderPanel(view(), {
      timeframePromise: resolved("year"),
      startDatePromise: resolved("2026-01-01T00:00:00.000"),
      endDatePromise: resolved("2026-12-31T23:59:59.999"),
    });
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getByText("2026")).toBeInTheDocument();
    expect(all.getByRole("button", { name: "Year" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const rows = JSON.parse(all.getByTestId("bar-chart").dataset.chart ?? "[]");
    expect(rows).toHaveLength(12);
    expect(rows[0].name).toBe("Jan");
    expect(rows[2]).toMatchObject({
      name: "Mar",
      fullLabel: "March 2026",
      total: 12,
      org_a: 12,
    });
    expect(rows[11].name).toBe("Dec");
  });

  it("picks a week, month or year around the date shown", () => {
    mocks.search = "timeframe=week&jobs=org_a,org_b";
    renderPanel(view(), {
      timeframePromise: resolved("week"),
      startDatePromise: resolved("2026-03-08T00:00:00.000"),
      endDatePromise: resolved("2026-03-14T23:59:59.999"),
    });
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getByText("Mar 8 – Mar 14, 2026")).toBeInTheDocument();
    const lastUrl = () =>
      new URL(`http://x${mocks.push.mock.lastCall?.[0]}`).searchParams;

    fireEvent.click(all.getByRole("button", { name: "Year" }));
    expect(lastUrl().get("timeframe")).toBe("year");
    expect(lastUrl().get("start")).toBe("2026-01-01T00:00:00.000");
    expect(lastUrl().get("end")).toBe("2026-12-31T23:59:59.999");
    expect(lastUrl().get("jobs")).toBe("org_a,org_b");
    expect(mocks.push).toHaveBeenLastCalledWith(expect.any(String), {
      scroll: false,
    });

    fireEvent.click(all.getByRole("button", { name: "Month" }));
    expect(lastUrl().get("start")).toBe("2026-03-01T00:00:00.000");
    expect(lastUrl().get("end")).toBe("2026-03-31T23:59:59.999");

    fireEvent.click(all.getByRole("button", { name: "Week" }));
    expect(lastUrl().get("start")).toBe("2026-03-08T00:00:00.000");
  });

  it("titles a month", () => {
    renderPanel(view(), {
      startDatePromise: resolved("2026-03-01T00:00:00.000"),
      endDatePromise: resolved("2026-03-31T23:59:59.999"),
    });
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getByText("March 2026")).toBeInTheDocument();
    const rows = JSON.parse(all.getByTestId("bar-chart").dataset.chart ?? "[]");
    expect(rows).toHaveLength(31);
  });

  it("leaves the chart empty on the server, where the time zone is unknown", async () => {
    const { default: JobsChart } = await import("@/components/JobsChart");
    const html = renderToString(
      <JobsChart
        job={acme}
        period={{ timeframe: "week", start: "2026-03-01", end: "2026-03-07" }}
      />,
    );
    expect(html).toContain('data-chart="[]"');
  });

  it("charts every job together, one series per job with shifts", () => {
    const bakeryShift = {
      ...bakery,
      totalHours: 5,
      shifts: 1,
      members: [{ userId: "me", name: "You", hours: 5, shifts: 1 }],
      entries: [
        {
          id: 9,
          userId: "me",
          memberName: "You",
          clockIn: "2026-03-02T12:00:00.000Z",
          clockOut: "2026-03-02T17:00:00.000Z",
          hours: 5,
        },
      ],
    };
    renderPanel(view({ results: [acme, bakeryShift] }));
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getAllByTestId("bar").map((b) => b.dataset.key)).toEqual([
      "org_a",
      "org_b",
    ]);
    const rows = JSON.parse(all.getByTestId("bar-chart").dataset.chart ?? "[]");
    expect(rows[1]).toMatchObject({ total: 13, org_a: 8, org_b: 5 });
  });

  it("labels weeks, months and years of a long range", () => {
    const at = (id: number, clockIn: string) => ({
      ...acme.entries[1],
      id,
      clockIn,
    });
    const spread = (entries: JobHours["entries"]) => ({ ...acme, entries });
    const chartRows = () =>
      JSON.parse(
        within(screen.getByRole("region", { name: "Acme" })).getByTestId(
          "bar-chart",
        ).dataset.chart ?? "[]",
      );

    renderPanel(
      view({
        results: [
          spread([
            at(1, "2026-01-05T12:00:00Z"),
            at(2, "2026-03-02T12:00:00Z"),
          ]),
          bakery,
        ],
      }),
      { timeframePromise: resolved("all") },
    );
    expect(chartRows()[0].name).toBe("Wk of Jan 5");
    expect(chartRows()[0].fullLabel).toBe("Week of Jan 5, 2026");
    cleanup();

    renderPanel(
      view({
        results: [
          spread([
            at(1, "2025-06-15T12:00:00Z"),
            at(2, "2026-03-02T12:00:00Z"),
          ]),
          bakery,
        ],
      }),
      { timeframePromise: resolved("all") },
    );
    expect(chartRows()[0].name).toBe("Jun 2025");
    cleanup();

    renderPanel(
      view({
        results: [
          spread([
            at(1, "2020-06-15T12:00:00Z"),
            at(2, "2026-03-02T12:00:00Z"),
          ]),
          bakery,
        ],
      }),
      { timeframePromise: resolved("all") },
    );
    expect(chartRows()[0]).toMatchObject({ name: "2020", fullLabel: "2020" });
  });

  it("keeps the range buttons when no job has shifts", () => {
    const empty = {
      ...acme,
      totalHours: 0,
      shifts: 0,
      members: [],
      entries: [],
    };
    renderPanel(view({ results: [empty, bakery], totalHours: 0, shifts: 0 }));
    const all = within(screen.getByRole("region", { name: "All jobs chart" }));
    expect(all.getByRole("button", { name: "Year" })).toBeInTheDocument();
    expect(all.getByText("No shifts in this range.")).toBeInTheDocument();
    expect(all.queryByTestId("bar-chart")).toBeNull();
  });

  it("leaves out the all-jobs chart when one job is shown", () => {
    renderPanel(view({ selected: ["org_a"], results: [acme] }));
    expect(screen.queryByRole("region", { name: "All jobs chart" })).toBeNull();
  });
});
