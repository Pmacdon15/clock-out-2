import { err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(async () => ({ ok: true, remaining: 1 })),
  protect: vi.fn(),
  updateTag: vi.fn(),
  clockIn: vi.fn(),
  clockOut: vi.fn(),
  deleteTimeEntry: vi.fn(),
  updateTimeEntry: vi.fn(),
  startBreak: vi.fn(),
  endBreak: vi.fn(),
  updateBreakDal: vi.fn(),
  deleteBreakDal: vi.fn(),
  updateBreakSettingsDal: vi.fn(),
  updateLocationSettingsDal: vi.fn(),
  updateOvertimeSettingsDal: vi.fn(),
  updatePayPeriodSettingsDal: vi.fn(),
  updateMemberPayRateDal: vi.fn(),
  updateReportingSettingsDal: vi.fn(),
  createSiteDal: vi.fn(),
  updateSiteDal: vi.fn(),
  deleteSiteDal: vi.fn(),
  sendWeeklyReports: vi.fn(),
  reverseGeocode: vi.fn(),
  searchAddress: vi.fn(),
  queueShiftAlertSync: vi.fn(),
}));

vi.mock("@/lib/shift-series-runner", () => ({
  fillShiftSeries: vi.fn(),
  syncNewSeriesShifts: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: { protect: mocks.protect } }));
vi.mock("next/cache", () => ({ updateTag: mocks.updateTag }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/schedule-notify", () => ({ notifyScheduleChange: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedMessage: (s: number) => `Too many requests (${s}s).`,
  GEOCODE_LIMIT: { name: "geocode" },
  TEST_NOTIFICATION_LIMIT: { name: "test-notification" },
  TEST_REPORT_LIMIT: { name: "test-report" },
}));
vi.mock("@/lib/alert-jobs", () => ({
  queueShiftAlertSync: mocks.queueShiftAlertSync,
  syncShiftReminderJob: vi.fn(),
}));
vi.mock("@/lib/geoapify", () => ({
  reverseGeocode: mocks.reverseGeocode,
  searchAddress: mocks.searchAddress,
}));
vi.mock("@/lib/dal", () => ({
  clockIn: mocks.clockIn,
  clockOut: mocks.clockOut,
  deleteTimeEntry: mocks.deleteTimeEntry,
  updateTimeEntry: mocks.updateTimeEntry,
  startBreak: mocks.startBreak,
  endBreak: mocks.endBreak,
  updateBreakDal: mocks.updateBreakDal,
  deleteBreakDal: mocks.deleteBreakDal,
  updateBreakSettingsDal: mocks.updateBreakSettingsDal,
  updateLocationSettingsDal: mocks.updateLocationSettingsDal,
  updateOvertimeSettingsDal: mocks.updateOvertimeSettingsDal,
  updatePayPeriodSettingsDal: mocks.updatePayPeriodSettingsDal,
  updateMemberPayRateDal: mocks.updateMemberPayRateDal,
  updateReportingSettingsDal: mocks.updateReportingSettingsDal,
  createSiteDal: mocks.createSiteDal,
  updateSiteDal: mocks.updateSiteDal,
  deleteSiteDal: mocks.deleteSiteDal,
}));
vi.mock("@/lib/reports", () => ({
  sendWeeklyReports: mocks.sendWeeklyReports,
}));

import {
  clockInAction,
  clockOutAction,
  createSiteAction,
  deleteBreakAction,
  deleteSiteAction,
  deleteTimeEntryAction,
  endBreakAction,
  reverseGeocodeAction,
  searchAddressAction,
  sendCurrentWeekReportAction,
  startBreakAction,
  updateBreakAction,
  updateBreakSettingAction,
  updateLocationSettingsAction,
  updateMemberPayRateAction,
  updateOrgSettingAction,
  updateOvertimeSettingsAction,
  updatePayPeriodSettingsAction,
  updateSiteAction,
  updateTimeEntryAction,
} from "@/lib/actions";

const entry = { id: 1, user_id: "user_1", org_id: "org_1" };
const failure = err({ reason: "nope" });

describe("clockInAction", () => {
  it("revalidates the user's entries on success", async () => {
    mocks.clockIn.mockResolvedValue(ok(entry));
    await expect(clockInAction()).resolves.toEqual({
      success: true,
      data: entry,
    });
    expect(mocks.updateTag).toHaveBeenCalledWith("time-entries-user_1-org_1");
    // The admin schedule reads the org-wide list, so it must refresh too.
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
    // The new shift's alerts are scheduled.
    expect(mocks.queueShiftAlertSync).toHaveBeenCalledWith("org_1");
  });

  it("skips revalidation when no entry comes back", async () => {
    mocks.clockIn.mockResolvedValue(ok(undefined));
    await expect(clockInAction()).resolves.toEqual({
      success: true,
      data: undefined,
    });
    expect(mocks.updateTag).not.toHaveBeenCalled();
    expect(mocks.queueShiftAlertSync).not.toHaveBeenCalled();
  });

  it("returns the failure reason", async () => {
    mocks.clockIn.mockResolvedValue(failure);
    await expect(clockInAction()).resolves.toEqual({
      success: false,
      error: "nope",
    });
  });
});

describe.each([
  ["clockOutAction", clockOutAction, mocks.clockOut, { data: entry }],
  [
    "updateTimeEntryAction",
    () =>
      updateTimeEntryAction(
        1,
        "2026-01-05T09:00:00.000Z",
        "2026-01-05T17:00:00.000Z",
      ),
    mocks.updateTimeEntry,
    { data: entry },
  ],
  [
    "deleteTimeEntryAction",
    () => deleteTimeEntryAction(1),
    mocks.deleteTimeEntry,
    {},
  ],
] as const)("%s", (_name, action, dalFn, extra) => {
  it("revalidates user and org entries on success", async () => {
    dalFn.mockResolvedValue(ok(entry));
    await expect(action()).resolves.toEqual({ success: true, ...extra });
    expect(mocks.queueShiftAlertSync).toHaveBeenCalledWith("org_1");
    expect(mocks.updateTag).toHaveBeenCalledWith("time-entries-user_1-org_1");
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
  });

  it("skips revalidation when no entry comes back", async () => {
    dalFn.mockResolvedValue(ok(undefined));
    const result = await action();
    expect(result.success).toBe(true);
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });

  it("returns the failure reason", async () => {
    dalFn.mockResolvedValue(failure);
    await expect(action()).resolves.toEqual({ success: false, error: "nope" });
  });
});

describe("updateTimeEntryAction arguments", () => {
  it("converts ISO strings to dates", async () => {
    mocks.updateTimeEntry.mockResolvedValue(ok(entry));
    await updateTimeEntryAction(
      7,
      "2026-01-05T09:00:00.000Z",
      "2026-01-05T17:00:00.000Z",
    );
    expect(mocks.updateTimeEntry).toHaveBeenCalledWith(
      7,
      new Date("2026-01-05T09:00:00.000Z"),
      new Date("2026-01-05T17:00:00.000Z"),
    );
  });

  it("passes null when the entry has no clock-out", async () => {
    mocks.updateTimeEntry.mockResolvedValue(ok(entry));
    await updateTimeEntryAction(7, "2026-01-05T09:00:00.000Z", null);
    expect(mocks.updateTimeEntry).toHaveBeenCalledWith(
      7,
      new Date("2026-01-05T09:00:00.000Z"),
      null,
    );
  });

  it.each([
    ["a non-string clock-in", { not: "a date" }, null],
    ["an unparseable clock-in", "not a date", null],
    ["an unparseable clock-out", "2026-01-05T09:00:00.000Z", "nope"],
  ])(
    "rejects %s without calling the DAL",
    async (_label, clockIn, clockOut) => {
      await expect(
        updateTimeEntryAction(
          7,
          clockIn as unknown as string,
          clockOut as string | null,
        ),
      ).resolves.toEqual({
        success: false,
        error: "Invalid clock-in or clock-out time",
      });
      expect(mocks.updateTimeEntry).not.toHaveBeenCalled();
    },
  );

  it("forwards skip_lunch when provided", async () => {
    mocks.updateTimeEntry.mockResolvedValue(ok(entry));
    await updateTimeEntryAction(
      7,
      "2026-01-05T09:00:00.000Z",
      "2026-01-05T17:00:00.000Z",
      true,
    );
    expect(mocks.updateTimeEntry).toHaveBeenCalledWith(
      7,
      new Date("2026-01-05T09:00:00.000Z"),
      new Date("2026-01-05T17:00:00.000Z"),
      true,
    );
  });
});

describe("sendCurrentWeekReportAction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-15T15:30:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["no user", { userId: null, orgId: "org_1", orgRole: "org:admin" }],
    ["no org", { userId: "user_1", orgId: null, orgRole: "org:admin" }],
  ])("rejects requests with %s", async (_label, session) => {
    mocks.protect.mockResolvedValue(session);
    await expect(sendCurrentWeekReportAction()).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });
  });

  it("rejects non-admins", async () => {
    mocks.protect.mockResolvedValue({
      userId: "user_1",
      orgId: "org_1",
      orgRole: "org:member",
    });
    await expect(sendCurrentWeekReportAction()).resolves.toEqual({
      success: false,
      error: "Only admins can test reports",
    });
    expect(mocks.sendWeeklyReports).not.toHaveBeenCalled();
  });

  it("rejects admins whose plan doesn't include reporting", async () => {
    const has = vi.fn(() => false);
    mocks.protect.mockResolvedValue({
      userId: "user_1",
      orgId: "org_1",
      orgRole: "org:admin",
      has,
    });
    await expect(sendCurrentWeekReportAction()).resolves.toMatchObject({
      success: false,
    });
    expect(has).toHaveBeenCalledWith({ feature: "reporting" });
    expect(mocks.sendWeeklyReports).not.toHaveBeenCalled();
  });

  it("sends the last seven days of reports for the admin's org", async () => {
    mocks.protect.mockResolvedValue({
      userId: "user_1",
      orgId: "org_1",
      orgRole: "org:admin",
      has: () => true,
    });
    await expect(sendCurrentWeekReportAction()).resolves.toEqual({
      success: true,
    });
    expect(mocks.sendWeeklyReports).toHaveBeenCalledWith(
      new Date("2026-01-08T00:00:00Z"),
      new Date("2026-01-15T15:30:00Z"),
      "org_1",
    );
  });
});

describe("updateOrgSettingAction", () => {
  it("uses default day and interval and revalidates settings", async () => {
    mocks.updateReportingSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await expect(updateOrgSettingAction("weekly")).resolves.toEqual({
      success: true,
      data: { org_id: "org_1" },
    });
    expect(mocks.updateReportingSettingsDal).toHaveBeenCalledWith(
      "weekly",
      null,
      1,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("reporting-settings-org_1");
  });

  it("forwards a custom day and interval", async () => {
    mocks.updateReportingSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await updateOrgSettingAction("custom", "Friday", 2);
    expect(mocks.updateReportingSettingsDal).toHaveBeenCalledWith(
      "custom",
      "Friday",
      2,
    );
  });

  it("returns the failure reason", async () => {
    mocks.updateReportingSettingsDal.mockResolvedValue(failure);
    await expect(updateOrgSettingAction("weekly")).resolves.toEqual({
      success: false,
      error: "nope",
    });
  });
});

describe("updateBreakSettingAction", () => {
  it("uses default duration and min shift hours and revalidates break settings", async () => {
    mocks.updateBreakSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await expect(updateBreakSettingAction(true)).resolves.toEqual({
      success: true,
      data: { org_id: "org_1" },
    });
    expect(mocks.updateBreakSettingsDal).toHaveBeenCalledWith(
      true,
      30,
      5,
      undefined,
      undefined,
      undefined,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("break-settings-org_1");
    // New break limits can move "your break is over".
    expect(mocks.queueShiftAlertSync).toHaveBeenCalledWith("org_1");
  });

  it("forwards custom duration and min shift hours", async () => {
    mocks.updateBreakSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await updateBreakSettingAction(true, 45, 6);
    expect(mocks.updateBreakSettingsDal).toHaveBeenCalledWith(
      true,
      45,
      6,
      undefined,
      undefined,
      undefined,
    );
  });

  it("forwards the limits and whether lunch is paid", async () => {
    mocks.updateBreakSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    const limits = {
      unpaid_meal: 30,
      paid_meal: 30,
      unpaid_rest: 15,
      paid_rest: null,
    };
    await updateBreakSettingAction(false, 30, 5, limits, true);
    expect(mocks.updateBreakSettingsDal).toHaveBeenCalledWith(
      false,
      30,
      5,
      limits,
      true,
      undefined,
    );
  });

  it("returns the failure reason", async () => {
    mocks.updateBreakSettingsDal.mockResolvedValue(failure);
    await expect(updateBreakSettingAction(false)).resolves.toEqual({
      success: false,
      error: "nope",
    });
  });
});

const brk = {
  id: 7,
  time_entry_id: 1,
  break_type: "unpaid_meal",
  user_id: "user_1",
  org_id: "org_1",
};

describe("startBreakAction", () => {
  it("revalidates the member's and the org's entries on success", async () => {
    mocks.startBreak.mockResolvedValue(ok(brk));
    await expect(startBreakAction("unpaid_meal")).resolves.toEqual({
      success: true,
      data: brk,
    });
    expect(mocks.startBreak).toHaveBeenCalledWith("unpaid_meal");
    expect(mocks.updateTag).toHaveBeenCalledWith("time-entries-user_1-org_1");
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
    // The break's reminder is scheduled.
    expect(mocks.queueShiftAlertSync).toHaveBeenCalledWith("org_1");
  });

  it("leaves the default (the org's lunch) to the server", async () => {
    mocks.startBreak.mockResolvedValue(ok(brk));
    await startBreakAction();
    expect(mocks.startBreak).toHaveBeenCalledWith(undefined);
  });

  it("returns the failure reason", async () => {
    mocks.startBreak.mockResolvedValue(failure);
    await expect(startBreakAction()).resolves.toEqual({
      success: false,
      error: "nope",
    });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});

describe("endBreakAction", () => {
  it("revalidates both entry lists on success", async () => {
    mocks.endBreak.mockResolvedValue(ok(brk));
    await expect(endBreakAction()).resolves.toEqual({
      success: true,
      data: brk,
    });
    expect(mocks.updateTag).toHaveBeenCalledWith("time-entries-user_1-org_1");
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
  });

  it("returns the failure reason", async () => {
    mocks.endBreak.mockResolvedValue(failure);
    await expect(endBreakAction()).resolves.toEqual({
      success: false,
      error: "nope",
    });
  });
});

describe("updateBreakAction", () => {
  it("parses the dates and revalidates on success", async () => {
    mocks.updateBreakDal.mockResolvedValue(ok(brk));
    await expect(
      updateBreakAction(
        7,
        "2026-01-05T12:00:00.000Z",
        "2026-01-05T12:30:00.000Z",
        "unpaid_rest",
      ),
    ).resolves.toEqual({ success: true, data: brk });
    expect(mocks.updateBreakDal).toHaveBeenCalledWith(
      7,
      new Date("2026-01-05T12:00:00.000Z"),
      new Date("2026-01-05T12:30:00.000Z"),
      "unpaid_rest",
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
  });

  it("passes a null end through for a running break", async () => {
    mocks.updateBreakDal.mockResolvedValue(ok(brk));
    await updateBreakAction(7, "2026-01-05T12:00:00.000Z", null, "paid_rest");
    expect(mocks.updateBreakDal).toHaveBeenCalledWith(
      7,
      new Date("2026-01-05T12:00:00.000Z"),
      null,
      "paid_rest",
    );
  });

  it("rejects an unparseable start without calling the DAL", async () => {
    await expect(
      updateBreakAction(7, 12 as unknown as string, null, "paid_rest"),
    ).resolves.toEqual({
      success: false,
      error: "Invalid break start or end time",
    });
    expect(mocks.updateBreakDal).not.toHaveBeenCalled();
  });

  it("returns the failure reason", async () => {
    mocks.updateBreakDal.mockResolvedValue(failure);
    await expect(
      updateBreakAction(7, "2026-01-05T12:00:00.000Z", null, "unpaid_meal"),
    ).resolves.toEqual({ success: false, error: "nope" });
  });
});

describe("deleteBreakAction", () => {
  it("revalidates both entry lists on success", async () => {
    mocks.deleteBreakDal.mockResolvedValue(ok(brk));
    await expect(deleteBreakAction(7)).resolves.toEqual({ success: true });
    expect(mocks.deleteBreakDal).toHaveBeenCalledWith(7);
    expect(mocks.updateTag).toHaveBeenCalledWith("time-entries-user_1-org_1");
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
  });

  it("only revalidates the org list when the owner is unknown", async () => {
    mocks.deleteBreakDal.mockResolvedValue(ok({ ...brk, user_id: "" }));
    await expect(deleteBreakAction(7)).resolves.toEqual({ success: true });
    expect(mocks.updateTag).toHaveBeenCalledTimes(1);
    expect(mocks.updateTag).toHaveBeenCalledWith("org-time-entries-org_1");
  });

  it("returns the failure reason", async () => {
    mocks.deleteBreakDal.mockResolvedValue(failure);
    await expect(deleteBreakAction(7)).resolves.toEqual({
      success: false,
      error: "nope",
    });
  });
});
describe("clock actions forward coordinates to the DAL", () => {
  const coordinates = { latitude: 45.4215, longitude: -75.6972, accuracy: 5 };

  it("passes the browser's coordinates on clock-in", async () => {
    mocks.clockIn.mockResolvedValue(ok(entry));
    await clockInAction(coordinates);
    expect(mocks.clockIn).toHaveBeenCalledWith(coordinates);
  });

  it("passes nothing when the client has no coordinates", async () => {
    mocks.clockIn.mockResolvedValue(ok(entry));
    await clockInAction();
    expect(mocks.clockIn).toHaveBeenCalledWith(undefined);
  });

  it("passes the browser's coordinates on clock-out", async () => {
    mocks.clockOut.mockResolvedValue(ok(entry));
    await clockOutAction(coordinates);
    expect(mocks.clockOut).toHaveBeenCalledWith(coordinates);
  });
});

describe("updateLocationSettingsAction", () => {
  it("revalidates the org's location settings", async () => {
    mocks.updateLocationSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await expect(
      updateLocationSettingsAction("required", true),
    ).resolves.toEqual({ success: true, data: { org_id: "org_1" } });
    expect(mocks.updateLocationSettingsDal).toHaveBeenCalledWith(
      "required",
      true,
      undefined,
    );
    await updateLocationSettingsAction("off", false, true);
    expect(mocks.updateLocationSettingsDal).toHaveBeenLastCalledWith(
      "off",
      false,
      true,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("location-settings-org_1");
  });

  it("returns the failure reason", async () => {
    mocks.updateLocationSettingsDal.mockResolvedValue(failure);
    await expect(
      updateLocationSettingsAction("required", true),
    ).resolves.toEqual({ success: false, error: "nope" });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});

describe("site actions", () => {
  const site = { id: 3, org_id: "org_1", name: "Depot" };

  it("creates a site and revalidates the site list", async () => {
    mocks.createSiteDal.mockResolvedValue(ok(site));
    await expect(createSiteAction("Depot", 45, -75, 150)).resolves.toEqual({
      success: true,
      data: site,
    });
    expect(mocks.createSiteDal).toHaveBeenCalledWith("Depot", 45, -75, 150);
    expect(mocks.updateTag).toHaveBeenCalledWith("sites-org_1");
  });

  it("updates a site and revalidates the site list", async () => {
    mocks.updateSiteDal.mockResolvedValue(ok(site));
    await expect(updateSiteAction(3, "Depot", 45, -75, 150)).resolves.toEqual({
      success: true,
      data: site,
    });
    expect(mocks.updateSiteDal).toHaveBeenCalledWith(3, "Depot", 45, -75, 150);
    expect(mocks.updateTag).toHaveBeenCalledWith("sites-org_1");
  });

  it("deletes a site and revalidates the site list", async () => {
    mocks.deleteSiteDal.mockResolvedValue(ok(site));
    await expect(deleteSiteAction(3)).resolves.toEqual({
      success: true,
      data: site,
    });
    expect(mocks.deleteSiteDal).toHaveBeenCalledWith(3);
    expect(mocks.updateTag).toHaveBeenCalledWith("sites-org_1");
  });

  it("creates a site with address and forwards to DAL", async () => {
    mocks.createSiteDal.mockResolvedValue(
      ok({ ...site, address: "111 Albert St" }),
    );
    await expect(
      createSiteAction("Depot", 45, -75, 150, "111 Albert St"),
    ).resolves.toEqual({
      success: true,
      data: { ...site, address: "111 Albert St" },
    });
    expect(mocks.createSiteDal).toHaveBeenCalledWith(
      "Depot",
      45,
      -75,
      150,
      "111 Albert St",
    );
  });

  it("updates a site with address and forwards to DAL", async () => {
    mocks.updateSiteDal.mockResolvedValue(
      ok({ ...site, address: "111 Albert St" }),
    );
    await expect(
      updateSiteAction(3, "Depot", 45, -75, 150, "111 Albert St"),
    ).resolves.toEqual({
      success: true,
      data: { ...site, address: "111 Albert St" },
    });
    expect(mocks.updateSiteDal).toHaveBeenCalledWith(
      3,
      "Depot",
      45,
      -75,
      150,
      "111 Albert St",
    );
  });

  it.each([
    [
      "createSiteAction",
      () => createSiteAction("Depot", 45, -75, 150),
      mocks.createSiteDal,
    ],
    [
      "updateSiteAction",
      () => updateSiteAction(3, "Depot", 45, -75, 150),
      mocks.updateSiteDal,
    ],
    ["deleteSiteAction", () => deleteSiteAction(3), mocks.deleteSiteDal],
  ] as const)("%s returns the failure reason", async (_name, action, dalFn) => {
    dalFn.mockResolvedValue(failure);
    await expect(action()).resolves.toEqual({ success: false, error: "nope" });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});

describe("rate limited actions", () => {
  const limited = { ok: false, retryAfterSeconds: 30 };
  const admin = {
    userId: "u1",
    orgId: "o1",
    orgRole: "org:admin",
    has: () => true,
  };

  it("stops address search once the caller is over the geocode limit", async () => {
    mocks.protect.mockResolvedValue(admin);
    mocks.checkRateLimit.mockResolvedValueOnce(limited);
    mocks.searchAddress.mockClear();
    await expect(searchAddressAction("111 Albert")).resolves.toEqual({
      success: false,
      error: "Too many requests (30s).",
    });
    expect(mocks.checkRateLimit).toHaveBeenLastCalledWith(
      { name: "geocode" },
      "u1",
    );
    expect(mocks.searchAddress).not.toHaveBeenCalled();
  });

  it("stops reverse geocoding once the caller is over the geocode limit", async () => {
    mocks.protect.mockResolvedValue(admin);
    mocks.checkRateLimit.mockResolvedValueOnce(limited);
    mocks.reverseGeocode.mockClear();
    await expect(reverseGeocodeAction(45, -75)).resolves.toEqual({
      success: false,
      error: "Too many requests (30s).",
    });
    expect(mocks.reverseGeocode).not.toHaveBeenCalled();
  });

  it("stops test reports once the org is over its limit", async () => {
    mocks.protect.mockResolvedValue(admin);
    mocks.checkRateLimit.mockResolvedValueOnce(limited);
    mocks.sendWeeklyReports.mockClear();
    await expect(sendCurrentWeekReportAction()).resolves.toEqual({
      success: false,
      error: "Too many requests (30s).",
    });
    expect(mocks.checkRateLimit).toHaveBeenLastCalledWith(
      { name: "test-report" },
      "o1",
    );
    expect(mocks.sendWeeklyReports).not.toHaveBeenCalled();
  });
});

describe("searchAddressAction", () => {
  it("rejects unauthorized users or non-admins or without feature", async () => {
    mocks.protect.mockResolvedValue({
      userId: "u1",
      orgId: "o1",
      orgRole: "org:member",
      has: () => true,
    });
    await expect(searchAddressAction("111 Albert")).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });

    mocks.protect.mockResolvedValue({
      userId: "u1",
      orgId: "o1",
      orgRole: "org:admin",
      has: () => false,
    });
    await expect(searchAddressAction("111 Albert")).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });
  });

  it("returns address suggestions for authorized admins", async () => {
    mocks.protect.mockResolvedValue({
      userId: "u1",
      orgId: "o1",
      orgRole: "org:admin",
      has: (opts: { feature?: string; permission?: string }) =>
        opts?.feature === "geofencing",
    });
    const suggestions = [
      {
        formatted: "111 Albert St, Ottawa, ON",
        latitude: 45.4215,
        longitude: -75.6972,
      },
    ];
    mocks.searchAddress.mockResolvedValue(suggestions);

    await expect(searchAddressAction("111 Albert")).resolves.toEqual({
      success: true,
      data: suggestions,
    });
    expect(mocks.searchAddress).toHaveBeenCalledWith("111 Albert");
  });
});

describe("reverseGeocodeAction", () => {
  it("rejects unauthenticated users", async () => {
    mocks.protect.mockResolvedValue({ userId: null, orgId: null });
    await expect(reverseGeocodeAction(45.4215, -75.6972)).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });
  });

  it.each([
    ["members", "org:member", true],
    ["admins without geofencing", "org:admin", false],
  ])("rejects %s", async (_label, orgRole, geofencing) => {
    mocks.reverseGeocode.mockClear();
    mocks.protect.mockResolvedValue({
      userId: "u1",
      orgId: "o1",
      orgRole,
      has: () => geofencing,
    });
    await expect(reverseGeocodeAction(45.4215, -75.6972)).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });
    expect(mocks.reverseGeocode).not.toHaveBeenCalled();
  });

  it("returns resolved address for admins with geofencing", async () => {
    mocks.protect.mockResolvedValue({
      userId: "u1",
      orgId: "o1",
      orgRole: "org:admin",
      has: (opts: { feature?: string }) => opts?.feature === "geofencing",
    });
    mocks.reverseGeocode.mockResolvedValue("111 Albert St, Ottawa, ON");

    await expect(reverseGeocodeAction(45.4215, -75.6972)).resolves.toEqual({
      success: true,
      data: "111 Albert St, Ottawa, ON",
    });
    expect(mocks.reverseGeocode).toHaveBeenCalledWith({
      latitude: 45.4215,
      longitude: -75.6972,
    });
  });
});

describe("updateOvertimeSettingsAction", () => {
  it("saves the thresholds and revalidates overtime settings", async () => {
    mocks.updateOvertimeSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await expect(updateOvertimeSettingsAction(8, 40)).resolves.toEqual({
      success: true,
      data: { org_id: "org_1" },
    });
    expect(mocks.updateOvertimeSettingsDal).toHaveBeenCalledWith(
      8,
      40,
      undefined,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("overtime-settings-org_1");
  });

  it("passes the banking rules through", async () => {
    mocks.updateOvertimeSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    const banking = { bankOvertime: true, bankAfterOvertimeHours: 4 };
    await updateOvertimeSettingsAction(null, 40, banking);
    expect(mocks.updateOvertimeSettingsDal).toHaveBeenCalledWith(
      null,
      40,
      banking,
    );
  });

  it("returns the failure reason", async () => {
    mocks.updateOvertimeSettingsDal.mockResolvedValue(failure);
    await expect(updateOvertimeSettingsAction(null, null)).resolves.toEqual({
      success: false,
      error: "nope",
    });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});

describe("updatePayPeriodSettingsAction", () => {
  it("saves the pay period and revalidates it", async () => {
    mocks.updatePayPeriodSettingsDal.mockResolvedValue(ok({ org_id: "org_1" }));
    await expect(
      updatePayPeriodSettingsAction(true, "weekly", "2026-11-13", 7),
    ).resolves.toEqual({ success: true, data: { org_id: "org_1" } });
    expect(mocks.updatePayPeriodSettingsDal).toHaveBeenCalledWith(
      true,
      "weekly",
      "2026-11-13",
      7,
      null,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("pay-period-settings-org_1");
  });

  it("returns the failure reason", async () => {
    mocks.updatePayPeriodSettingsDal.mockResolvedValue(failure);
    await expect(
      updatePayPeriodSettingsAction(false, "weekly", "2026-11-13", 0),
    ).resolves.toEqual({ success: false, error: "nope" });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});

describe("updateMemberPayRateAction", () => {
  it("saves the rate and revalidates the org's pay rates", async () => {
    mocks.updateMemberPayRateDal.mockResolvedValue(
      ok({ org_id: "org_1", user_id: "user_2", cleared: false }),
    );
    await expect(updateMemberPayRateAction("user_2", 20, 1.5)).resolves.toEqual(
      {
        success: true,
        data: { org_id: "org_1", user_id: "user_2", cleared: false },
      },
    );
    expect(mocks.updateMemberPayRateDal).toHaveBeenCalledWith(
      "user_2",
      20,
      1.5,
    );
    expect(mocks.updateTag).toHaveBeenCalledWith("pay-rates-org_1");
  });

  it("returns the failure reason", async () => {
    mocks.updateMemberPayRateDal.mockResolvedValue(failure);
    await expect(
      updateMemberPayRateAction("user_2", null, 1.5),
    ).resolves.toEqual({ success: false, error: "nope" });
    expect(mocks.updateTag).not.toHaveBeenCalled();
  });
});
