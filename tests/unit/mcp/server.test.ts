import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetOrgMemberships = vi.fn();
const mockGetUserOrgMemberships = vi.fn();
const mockCreateOrganizationInvitation = vi.fn();
const mockGetOrganizationInvitationList = vi.fn();
const mockRevokeOrganizationInvitation = vi.fn();

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: vi.fn(async () => ({
    users: {
      getOrganizationMembershipList: mockGetUserOrgMemberships,
    },
    organizations: {
      getOrganizationMembershipList: mockGetOrgMemberships,
      createOrganizationInvitation: mockCreateOrganizationInvitation,
      getOrganizationInvitationList: mockGetOrganizationInvitationList,
      revokeOrganizationInvitation: mockRevokeOrganizationInvitation,
    },
  })),
}));

const mockDbFindOverlapping = vi.fn();
const mockDbInsertTimeEntry = vi.fn();
const mockDbUpdateTimeEntry = vi.fn();
const mockDbGetTimeEntryById = vi.fn();
const mockDbGetActiveEntry = vi.fn();
const mockDbGetOrgTimeEntries = vi.fn(async () => []);
const mockDbGetTimeEntries = vi.fn(async () => []);
const mockDbClockInAt = vi.fn();
const mockDbClockOutAt = vi.fn();
const mockDbStartBreak = vi.fn();
const mockDbEndOpenBreak = vi.fn();
const mockDbInsertBreak = vi.fn();
const mockDbUpdateBreak = vi.fn();
const mockDbDeleteBreak = vi.fn();
const mockDbGetBreakWithEntry = vi.fn();
const mockDbGetEntryBreaks = vi.fn(async () => []);
const mockInvalidateTimeEntryCache = vi.fn();
const mockInvalidateReportingSettingsCache = vi.fn();
const mockDbGetBreakSettings = vi.fn(async () => undefined);
const mockDbGetOvertimeSettings = vi.fn(
  async (): Promise<
    | {
        org_id: string;
        daily_threshold_hours: number | null;
        weekly_threshold_hours: number | null;
      }
    | undefined
  > => undefined,
);
const mockDbGetReportingSettings = vi.fn(async () => undefined);
const mockDbGetSites = vi.fn(async () => []);
const mockDbGetLocationSettings = vi.fn(async () => ({
  capture_mode: "optional",
  restrict_clock_in: false,
}));
const mockDbUpdateReportingSettings = vi.fn();
const mockDbUpdateBreakSettings = vi.fn();
const mockInvalidateBreakSettingsCache = vi.fn();
const mockOrgHasReportingFeature = vi.fn(async () => true);
const mockSendWeeklyReports = vi.fn(async () => true);

vi.mock("@/mcp/db", () => ({
  dbClockInAt: (...args: unknown[]) => mockDbClockInAt(...args),
  dbClockOutAt: (...args: unknown[]) => mockDbClockOutAt(...args),
  dbDeleteBreak: (...args: unknown[]) => mockDbDeleteBreak(...args),
  dbDeleteTimeEntry: vi.fn(),
  dbEndOpenBreak: (...args: unknown[]) => mockDbEndOpenBreak(...args),
  dbFindOverlappingTimeEntries: (...args: unknown[]) =>
    mockDbFindOverlapping(...args),
  dbGetActiveEntry: (...args: unknown[]) => mockDbGetActiveEntry(...args),
  dbGetBreakSettings: (...args: unknown[]) => mockDbGetBreakSettings(...args),
  dbGetBreakWithEntry: (...args: unknown[]) => mockDbGetBreakWithEntry(...args),
  dbGetEntryBreaks: (...args: unknown[]) => mockDbGetEntryBreaks(...args),
  dbGetLocationSettings: (...args: unknown[]) =>
    mockDbGetLocationSettings(...args),
  dbGetOrgActiveEntries: vi.fn(async () => []),
  dbGetOrgTimeEntries: (...args: unknown[]) => mockDbGetOrgTimeEntries(...args),
  dbGetOvertimeSettings: () => mockDbGetOvertimeSettings(),
  dbGetReportingSettings: (...args: unknown[]) =>
    mockDbGetReportingSettings(...args),
  dbGetSites: (...args: unknown[]) => mockDbGetSites(...args),
  dbGetTimeEntries: (...args: unknown[]) => mockDbGetTimeEntries(...args),
  dbGetTimeEntryById: (...args: unknown[]) => mockDbGetTimeEntryById(...args),
  dbInsertBreak: (...args: unknown[]) => mockDbInsertBreak(...args),
  dbInsertTimeEntry: (...args: unknown[]) => mockDbInsertTimeEntry(...args),
  dbStartBreak: (...args: unknown[]) => mockDbStartBreak(...args),
  dbUpdateBreak: (...args: unknown[]) => mockDbUpdateBreak(...args),
  dbUpdateBreakSettings: (...args: unknown[]) =>
    mockDbUpdateBreakSettings(...args),
  dbUpdateReportingSettings: (...args: unknown[]) =>
    mockDbUpdateReportingSettings(...args),
  dbUpdateTimeEntry: (...args: unknown[]) => mockDbUpdateTimeEntry(...args),
  invalidateBreakSettingsCache: (...args: unknown[]) =>
    mockInvalidateBreakSettingsCache(...args),
  invalidateReportingSettingsCache: (...args: unknown[]) =>
    mockInvalidateReportingSettingsCache(...args),
  invalidateTimeEntryCache: (...args: unknown[]) =>
    mockInvalidateTimeEntryCache(...args),
}));

// The admin tools (schedule, time off, ...) read the app's database
// directly; they are covered in admin-tools.test.ts.
vi.mock("@/lib/db", () => ({}));
vi.mock("@/lib/alerts-db", () => ({}));
vi.mock("@/lib/schedule-notify", () => ({}));
vi.mock("@/lib/notify", () => ({}));

vi.mock("@/lib/utils-clerk", () => ({
  isOverMemberShipLimit: vi.fn(async () => false),
}));

vi.mock("@/lib/reports", () => ({
  orgHasReportingFeature: (...args: unknown[]) =>
    mockOrgHasReportingFeature(...args),
  sendWeeklyReports: (...args: unknown[]) => mockSendWeeklyReports(...args),
}));

const mockReverseGeocode = vi.fn(async () => null);
const mockSearchAddress = vi.fn(async () => []);

const mockCheckRateLimit = vi.fn(
  async (): Promise<
    { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number }
  > => ({ ok: true, remaining: 1 }),
);
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...(args as [])),
}));

vi.mock("@/lib/geoapify", () => ({
  reverseGeocode: (...args: unknown[]) => mockReverseGeocode(...args),
  searchAddress: (...args: unknown[]) => mockSearchAddress(...args),
}));

import { MCP_INSTRUCTIONS } from "@/mcp/instructions";
import {
  callerFrom,
  registerClockOutTools,
  SERVER_INFO,
  SERVER_OPTIONS,
} from "@/mcp/server";
import {
  addTimeEntryTool,
  clockInTool,
  clockOutTool,
  exportTimesheetTool,
  getClockStatus,
  getLocationSettingsTool,
  getTimesheetTablesTool,
  inviteMemberInputSchema,
  inviteMemberTool,
  listOrganizations,
  manageBreakSettingsTool,
  manageBreaksTool,
  manageReportingSettingsTool,
  resolveMemberFromList,
  resolveOrg,
  runHoursReportTool,
  toggleBreakTool,
  updateTimeEntryTool,
} from "@/mcp/tools";

type Registered = {
  name: string;
  config: {
    description?: string;
    inputSchema?: unknown;
    annotations?: Record<string, boolean>;
    _meta?: Record<string, unknown>;
  };
};

function registered() {
  const tools: Registered[] = [];
  const server = {
    registerTool: (name: string, config: Registered["config"]) => {
      tools.push({ name, config });
    },
    registerResource: () => {},
    server: { getClientVersion: () => undefined },
  };
  registerClockOutTools(server as never);
  return new Map(tools.map((t) => [t.name, t.config]));
}

const tools = registered();

describe("Clock Out MCP server", () => {
  it("exposes all expected tools", () => {
    expect([...tools.keys()].sort()).toEqual([
      "add_time_entry",
      "approve_shift_request",
      "audit_timesheets",
      "cancel_shift_request",
      "claim_shift",
      "clock_in",
      "clock_out",
      "delete_time_entry",
      "deny_shift_request",
      "export_timesheet",
      "get_calendar_shifts",
      "get_clock_status",
      "get_location_settings",
      "get_timesheet_tables",
      "get_weekly_timecard",
      "invite_member",
      "list_members",
      "list_open_shifts",
      "list_organizations",
      "list_pending_shift_requests",
      "list_time_entries",
      "manage_alert_settings",
      "manage_break_settings",
      "manage_breaks",
      "manage_location_settings",
      "manage_member",
      "manage_notification_preferences",
      "manage_overtime_settings",
      "manage_pay_period_settings",
      "manage_reporting_settings",
      "manage_schedule",
      "manage_time_off",
      "post_shift_for_pickup",
      "request_shift_pickup",
      "request_shift_swap",
      "run_hours_report",
      "toggle_break",
      "update_time_entry",
      "who_is_working",
    ]);
  });

  it("advertises Clock Out's own icons and websiteUrl in SERVER_INFO", () => {
    expect(SERVER_OPTIONS.serverInfo).toBe(SERVER_INFO);
    expect(SERVER_INFO.name).toBe("clock-out");
    expect(SERVER_INFO.websiteUrl).toContain("clockout.patmac.ca");
    expect(SERVER_INFO.icons.length).toBeGreaterThanOrEqual(2);
    expect(SERVER_INFO.icons[0]?.src).toContain("clockout.patmac.ca/icon.svg");
  });

  it("advertises fixed tool and prompt lists", () => {
    expect(SERVER_OPTIONS.capabilities).toEqual({
      tools: { listChanged: false },
      prompts: { listChanged: false },
      resources: { listChanged: false },
    });
  });

  it("marks read-only tools with readOnlyHint: true", () => {
    for (const name of [
      "list_organizations",
      "list_members",
      "who_is_working",
      "get_clock_status",
      "get_location_settings",
      "list_time_entries",
      "get_weekly_timecard",
      "export_timesheet",
      "get_timesheet_tables",
      "get_calendar_shifts",
      "list_open_shifts",
      "list_pending_shift_requests",
      "audit_timesheets",
    ]) {
      expect(tools.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    }
  });

  it("marks update_time_entry and delete_time_entry as destructive", () => {
    for (const name of ["update_time_entry", "delete_time_entry"]) {
      expect(tools.get(name)?.annotations?.destructiveHint, name).toBe(true);
      expect(tools.get(name)?.description, name).toMatch(/explicitly asks/);
    }
  });

  it("instructs AI clients to prevent double/overlapping times and handle timecard images", () => {
    expect(MCP_INSTRUCTIONS).toMatch(
      /Never create duplicate or overlapping shifts/,
    );
    expect(MCP_INSTRUCTIONS).toMatch(/Photos \/ Images of Timecards/);
  });

  it("extracts callerFrom verified auth", () => {
    expect(
      callerFrom({
        token: "t",
        clientId: "c",
        scopes: [],
        extra: { userId: "user_123" },
      }),
    ).toEqual({ userId: "user_123", client: null });
    expect(callerFrom(undefined)).toBeNull();
  });
});

describe("Double / overlapping time prevention & cache invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          organization: {
            id: "org_1",
            name: "PatMac Org",
            slug: "patmac-org",
            membersCount: 2,
          },
        },
      ],
    });
    mockGetOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          publicUserData: {
            userId: "user_admin",
            firstName: "Patrick",
            lastName: "MacDonald",
            identifier: "patrick@patmac.ca",
          },
        },
        {
          role: "org:member",
          publicUserData: {
            userId: "user_worker",
            firstName: "Alex",
            lastName: "Smith",
            identifier: "alex@patmac.ca",
          },
        },
      ],
    });
  });

  it("rejects duplicate/overlapping shifts within the same image/batch add_time_entry call", async () => {
    const res = await addTimeEntryTool(
      { userId: "user_admin", client: "Claude" },
      {
        member: "Alex",
        timezone: "America/Edmonton",
        entries: [
          { date: "2026-10-26", clock_in: "09:00", clock_out: "17:00" },
          { date: "2026-10-26", clock_in: "13:00", clock_out: "18:00" },
        ],
      },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("duplicate_or_overlapping_in_batch");
    expect(mockDbInsertTimeEntry).not.toHaveBeenCalled();
  });

  it("rejects add_time_entry when a shift overlaps with an existing database entry", async () => {
    mockDbFindOverlapping.mockResolvedValueOnce([
      {
        id: 42,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-26T15:00:00.000Z"),
        clock_out: new Date("2026-10-26T23:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const res = await addTimeEntryTool(
      { userId: "user_admin", client: "Gemini" },
      {
        member: "Alex",
        date: "2026-10-26",
        clock_in: "09:00",
        clock_out: "17:00",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("overlapping_existing_entries");
    expect(mockDbInsertTimeEntry).not.toHaveBeenCalled();
  });

  it("inserts non-overlapping shifts and invalidates cache immediately", async () => {
    mockDbFindOverlapping.mockResolvedValue([]);
    mockDbInsertTimeEntry.mockImplementation(
      async (userId: string, orgId: string, clockIn: Date, clockOut: Date) => ({
        id: 99,
        user_id: userId,
        org_id: orgId,
        clock_in: clockIn,
        clock_out: clockOut,
        created_at: new Date(),
        updated_at: new Date(),
      }),
    );

    const res = await addTimeEntryTool(
      { userId: "user_admin", client: "Muse" },
      {
        member: "Alex",
        date: "2026-10-27",
        clock_in: "09:00",
        clock_out: "17:00",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("added");
    expect(mockDbInsertTimeEntry).toHaveBeenCalledTimes(1);
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_worker",
      "org_1",
    );
  });

  it("rejects update_time_entry when the edited hours overlap another shift", async () => {
    mockDbGetTimeEntryById.mockResolvedValueOnce({
      id: 10,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date("2026-10-27T15:00:00.000Z"),
      clock_out: new Date("2026-10-27T19:00:00.000Z"),
      created_at: new Date(),
      updated_at: new Date(),
    });
    mockDbFindOverlapping.mockResolvedValueOnce([
      {
        id: 11,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-27T20:00:00.000Z"),
        clock_out: new Date("2026-10-27T23:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const res = await updateTimeEntryTool(
      { userId: "user_admin", client: "Claude" },
      {
        entry_id: 10,
        date: "2026-10-27",
        clock_in: "09:00",
        clock_out: "16:00",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("overlapping_existing_entries");
    expect(mockDbUpdateTimeEntry).not.toHaveBeenCalled();
  });

  it("exports a PDF timesheet with a Clerk-protected download URL and embedded PDF resource", async () => {
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([
      {
        id: 1,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-26T15:00:00.000Z"),
        clock_out: new Date("2026-10-26T23:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const res = await exportTimesheetTool(
      { userId: "user_admin", client: "Claude" },
      {
        start_date: "2026-10-26",
        end_date: "2026-10-28",
        format: "pdf",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("ready");
    expect(res.data.file_name).toBe(
      "timesheet-entire-organization-2026-10-26-to-2026-10-28.pdf",
    );
    expect(res.data.total_hours).toBe(8);
    expect(res.data.overtime_hours).toBeUndefined();
    expect(res.data.download_url).toContain(
      "/api/export/timesheet?org_id=org_1&member=all&start_date=2026-10-26&end_date=2026-10-28&format=pdf&timezone=America%2FEdmonton",
    );
    expect(res.resource?.mimeType).toBe("application/pdf");
    expect(res.resources).toHaveLength(2);
    expect(res.data.pdf).toEqual({
      file_name: "timesheet-entire-organization-2026-10-26-to-2026-10-28.pdf",
      mime_type: "application/pdf",
      download_url: expect.stringContaining("format=pdf"),
    });
    expect(res.data.spreadsheet).toEqual({
      file_name: "timesheet-entire-organization-2026-10-26-to-2026-10-28.xlsx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      download_url: expect.stringContaining("format=xlsx"),
    });
    const pdfContent = Buffer.from(res.resource?.blob ?? "", "base64").toString(
      "latin1",
    );
    expect(pdfContent.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfContent).toContain("(Alex Smith) Tj");
  });

  it("splits out overtime when the org tracks it, and exports without it if the lookup fails", async () => {
    const shift = {
      id: 1,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date("2026-10-26T15:00:00.000Z"),
      clock_out: new Date("2026-10-27T01:00:00.000Z"),
      created_at: new Date(),
      updated_at: new Date(),
    };
    const input = {
      start_date: "2026-10-26",
      end_date: "2026-10-28",
      format: "csv" as const,
      timezone: "America/Edmonton",
    };
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([shift]);
    mockDbGetOvertimeSettings.mockResolvedValueOnce({
      org_id: "org_1",
      daily_threshold_hours: 8,
      weekly_threshold_hours: null,
    });
    const res = await exportTimesheetTool(
      { userId: "user_admin", client: "Claude" },
      input,
    );
    expect(res.data.total_hours).toBe(10);
    expect(res.data.overtime_hours).toBe(2);
    expect(res.summary).toContain("10.00 hrs, 2.00 hrs overtime");
    expect(res.data.employee_breakdown[0].overtime_hours).toBe(2);
    expect(res.data.period_breakdown[0].overtime_hours).toBe(2);

    vi.spyOn(console, "error").mockImplementation(() => {});
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([shift]);
    mockDbGetOvertimeSettings.mockRejectedValueOnce(new Error("db down"));
    const fallback = await exportTimesheetTool(
      { userId: "user_admin", client: "Claude" },
      input,
    );
    expect(fallback.data.status).toBe("ready");
    expect(fallback.data.overtime_hours).toBeUndefined();
  });

  it("exports a CSV timesheet as the primary file while still linking the PDF and spreadsheet", async () => {
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([
      {
        id: 1,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-26T15:00:00.000Z"),
        clock_out: new Date("2026-10-26T23:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const res = await exportTimesheetTool(
      { userId: "user_admin", client: "Claude" },
      {
        start_date: "2026-10-26",
        end_date: "2026-10-28",
        format: "csv",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBeUndefined();
    expect(res.data.file_name).toBe(
      "timesheet-entire-organization-2026-10-26-to-2026-10-28.csv",
    );
    expect(res.data.mime_type).toBe("text/csv; charset=utf-8");
    expect(res.data.download_url).toContain("format=csv");
    expect(res.data.csv).toEqual({
      file_name: "timesheet-entire-organization-2026-10-26-to-2026-10-28.csv",
      mime_type: "text/csv; charset=utf-8",
      download_url: expect.stringContaining("format=csv"),
    });
    expect(res.resource?.mimeType).toBe("text/csv; charset=utf-8");

    const csv = Buffer.from(res.resource?.blob ?? "", "base64")
      .toString("utf8")
      .slice(1);
    expect(csv.split("\r\n")[0]).toBe(
      "Record Type,Employee,Date,Day,Clock In,Clock Out,Hours,Daily Total,Period,Days Worked,Shifts,Avg Hours/Day",
    );
    expect(csv).toContain("Shift,Alex Smith,2026-10-26,Mon,");
  });

  it("returns Shifts and Summary tables for Google Sheets without building files", async () => {
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([
      {
        id: 1,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-26T15:00:00.000Z"),
        clock_out: new Date("2026-10-26T23:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 2,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-27T15:00:00.000Z"),
        clock_out: null,
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const res = await getTimesheetTablesTool(
      { userId: "user_admin", client: "Claude" },
      {
        start_date: "2026-10-26",
        end_date: "2026-10-27",
        timezone: "America/Edmonton",
      },
    );

    expect(res.isError).toBeUndefined();
    expect(res.resource).toBeUndefined();
    expect(res.resources).toBeUndefined();
    expect(res.data.status).toBe("ready");
    expect(res.data.member).toBe("all");
    expect(res.data.shifts_count).toBe(2);
    expect(res.data.open_shifts).toBe(1);
    expect(res.data.total_hours).toBe(8);
    expect(res.data.overtime_hours).toBeUndefined();
    expect(res.data.estimated_gross_pay).toBeUndefined();
    expect(res.data.suggested_spreadsheet_title).toBe(
      "Clock Out timesheet - PatMac Org - Entire Organization - Oct 26, 2026 - Oct 27, 2026",
    );
    expect(res.summary).toContain("2 shifts, 8.00 hrs (1 still open");
    expect(res.summary).toContain('"Shifts" and "Summary"');

    const [shifts, summary] = res.data.tables as {
      title: string;
      headers: string[];
      rows: unknown[][];
    }[];
    expect(shifts?.title).toBe("Shifts");
    expect(shifts?.rows).toEqual([
      ["Alex Smith", "2026-10-26", "Mon", "9:00 AM", "5:00 PM", 0, 0, 8],
      [
        "Patrick MacDonald",
        "2026-10-27",
        "Tue",
        "9:00 AM",
        "In progress",
        0,
        0,
        null,
      ],
    ]);
    expect(summary?.title).toBe("Summary");
    expect(summary?.headers).toEqual([
      "Employee",
      "Mon Oct 26",
      "Tue Oct 27",
      "Total Hours",
    ]);
    expect(summary?.rows).toEqual([
      ["Alex Smith", 8, null, 8],
      ["Patrick MacDonald", null, 0, 0],
      ["Total", 8, 0, 8],
    ]);
  });

  it("includes overtime and pay totals in the Sheets tables when the org has them", async () => {
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([
      {
        id: 1,
        user_id: "user_worker",
        org_id: "org_1",
        clock_in: new Date("2026-10-26T15:00:00.000Z"),
        clock_out: new Date("2026-10-27T01:00:00.000Z"),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);
    mockDbGetOvertimeSettings.mockResolvedValueOnce({
      org_id: "org_1",
      daily_threshold_hours: 8,
      weekly_threshold_hours: null,
    });

    const res = await getTimesheetTablesTool(
      { userId: "user_admin", client: "Claude" },
      { start_date: "2026-10-26", end_date: "2026-10-26" },
    );

    expect(res.data.total_hours).toBe(10);
    expect(res.data.overtime_hours).toBe(2);
    expect(res.summary).toContain("1 shift, 10.00 hrs, 2.00 hrs overtime.");
    const [shifts] = res.data.tables as { headers: string[] }[];
    expect(shifts?.headers).toContain("Overtime Hours");
  });

  it("forbids non-admins from getting Sheets tables for everyone", async () => {
    mockGetUserOrgMemberships.mockResolvedValueOnce({
      data: [
        {
          role: "org:member",
          organization: {
            id: "org_1",
            name: "PatMac Org",
            slug: "patmac-org",
            membersCount: 2,
          },
        },
      ],
    });

    const res = await getTimesheetTablesTool(
      { userId: "user_worker", client: "Claude" },
      { member: "all", start_date: "2026-10-26", end_date: "2026-10-28" },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(mockDbGetOrgTimeEntries).not.toHaveBeenCalled();
  });

  it("forbids non-admin members from exporting timesheets for other members or 'all'", async () => {
    mockGetUserOrgMemberships.mockResolvedValueOnce({
      data: [
        {
          role: "org:member",
          organization: {
            id: "org_1",
            name: "PatMac Org",
            slug: "patmac-org",
            membersCount: 2,
          },
        },
      ],
    });

    const res = await exportTimesheetTool(
      { userId: "user_worker", client: "Claude" },
      {
        member: "all",
        start_date: "2026-10-26",
        end_date: "2026-10-28",
      },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
  });

  it("allows admins to invite new members by email and skips existing members/pending invites", async () => {
    mockGetOrganizationInvitationList.mockResolvedValueOnce({
      data: [
        {
          id: "orginv_existing",
          emailAddress: "pending@patmac.ca",
          role: "org:member",
          status: "pending",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    });
    mockCreateOrganizationInvitation.mockResolvedValueOnce({
      id: "orginv_new_1",
      emailAddress: "newhire@patmac.ca",
      role: "org:member",
      status: "pending",
      createdAt: 1730000000000,
      updatedAt: 1730000000000,
    });

    const res = await inviteMemberTool(
      { userId: "user_admin", client: "Claude" },
      {
        emails: ["newhire@patmac.ca", "alex@patmac.ca", "pending@patmac.ca"],
        role: "member",
      },
    );

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("invited");
    expect(mockCreateOrganizationInvitation).toHaveBeenCalledTimes(1);
    expect(mockCreateOrganizationInvitation).toHaveBeenCalledWith({
      organizationId: "org_1",
      inviterUserId: "user_admin",
      emailAddress: "newhire@patmac.ca",
      role: "org:member",
      redirectUrl: "https://clockout.patmac.ca",
    });
    expect(res.data.sent).toHaveLength(1);
    expect(res.data.skipped).toEqual([
      { email_address: "alex@patmac.ca", reason: "already_member" },
      {
        email_address: "pending@patmac.ca",
        reason: "already_invited",
        invitation_id: "orginv_existing",
      },
    ]);
  });

  it("lists and revokes pending organization invitations for admins", async () => {
    mockGetOrganizationInvitationList.mockResolvedValueOnce({
      data: [
        {
          id: "orginv_42",
          emailAddress: "invitee@patmac.ca",
          role: "org:admin",
          status: "pending",
          createdAt: 1730000000000,
          updatedAt: 1730000000000,
        },
      ],
    });

    const listRes = await inviteMemberTool(
      { userId: "user_admin", client: "Claude" },
      { action: "list" },
    );

    expect(listRes.isError).toBeUndefined();
    expect(listRes.data.pending_count).toBe(1);

    mockGetOrganizationInvitationList.mockResolvedValueOnce({
      data: [
        {
          id: "orginv_42",
          emailAddress: "invitee@patmac.ca",
          role: "org:admin",
          status: "pending",
          createdAt: 1730000000000,
          updatedAt: 1730000000000,
        },
      ],
    });
    mockRevokeOrganizationInvitation.mockResolvedValueOnce({
      id: "orginv_42",
      emailAddress: "invitee@patmac.ca",
      role: "org:admin",
      status: "revoked",
    });

    const revokeRes = await inviteMemberTool(
      { userId: "user_admin", client: "Claude" },
      { action: "revoke", email: "invitee@patmac.ca" },
    );

    expect(revokeRes.isError).toBeUndefined();
    expect(revokeRes.data.status).toBe("revoked");
    expect(mockRevokeOrganizationInvitation).toHaveBeenCalledWith({
      organizationId: "org_1",
      invitationId: "orginv_42",
      requestingUserId: "user_admin",
    });
  });

  it("forbids non-admin members from inviting users", async () => {
    mockGetUserOrgMemberships.mockResolvedValueOnce({
      data: [
        {
          role: "org:member",
          organization: {
            id: "org_1",
            name: "PatMac Org",
            slug: "patmac-org",
            membersCount: 2,
          },
        },
      ],
    });

    const res = await inviteMemberTool(
      { userId: "user_worker", client: "Claude" },
      { email: "someone@patmac.ca" },
    );

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(mockCreateOrganizationInvitation).not.toHaveBeenCalled();
  });
});

describe("run_hours_report", () => {
  const adminMembership = {
    role: "org:admin",
    organization: { id: "org_1", name: "PatMac Org", slug: "patmac-org" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockOrgHasReportingFeature.mockResolvedValue(true);
    mockSendWeeklyReports.mockResolvedValue(true);
    mockDbGetBreakSettings.mockResolvedValue(undefined);
    mockGetUserOrgMemberships.mockResolvedValue({ data: [adminMembership] });
    mockGetOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          publicUserData: {
            userId: "user_admin",
            firstName: "Patrick",
            lastName: "MacDonald",
            identifier: "patrick@patmac.ca",
          },
        },
        {
          role: "org:member",
          publicUserData: {
            userId: "user_adam",
            firstName: "Adam",
            lastName: "Jones",
            identifier: "adam@patmac.ca",
          },
        },
      ],
    });
    mockDbGetTimeEntries.mockResolvedValue([
      {
        id: 1,
        user_id: "user_adam",
        org_id: "org_1",
        // Oct 6 2026, 8:00–17:00 America/Edmonton (UTC-6)
        clock_in: new Date("2026-10-06T14:00:00.000Z"),
        clock_out: new Date("2026-10-06T23:00:00.000Z"),
      },
      {
        id: 2,
        user_id: "user_adam",
        org_id: "org_1",
        clock_in: new Date("2026-10-07T14:00:00.000Z"),
        clock_out: new Date("2026-10-07T18:00:00.000Z"),
      },
    ] as never);
  });

  const caller = { userId: "user_admin", client: "Claude" };

  it("is registered as an admin reporting tool", () => {
    expect(tools.get("run_hours_report")?.description).toMatch(/Admin-only/);
    expect(tools.get("run_hours_report")?.description).toMatch(/Reporting/);
  });

  it("rejects non-admins", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [{ ...adminMembership, role: "org:member" }],
    });
    const res = await runHoursReportTool(
      { userId: "user_adam", client: "Claude" },
      { member: "Adam", start_date: "2026-10-01", end_date: "2026-10-15" },
    );
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(mockDbGetTimeEntries).not.toHaveBeenCalled();
  });

  it("requires the paid reporting feature", async () => {
    mockOrgHasReportingFeature.mockResolvedValue(false);
    const res = await runHoursReportTool(caller, {
      member: "Adam",
      start_date: "2026-10-01",
      end_date: "2026-10-15",
    });
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("reporting_not_enabled");
    expect(mockDbGetTimeEntries).not.toHaveBeenCalled();
  });

  it("rejects an end date before the start date", async () => {
    const res = await runHoursReportTool(caller, {
      member: "Adam",
      start_date: "2026-10-15",
      end_date: "2026-10-01",
    });
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("invalid_dates");
  });

  it("returns a member's net hours for the range to the AI without emailing", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      dock_lunch: true,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
    } as never);

    const res = await runHoursReportTool(caller, {
      member: "Adam",
      start_date: "2026-10-01",
      end_date: "2026-10-15",
      timezone: "America/Edmonton",
    });

    expect(res.isError).toBeUndefined();
    expect(mockDbGetTimeEntries).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
      new Date("2026-10-01T06:00:00.000Z"),
      new Date("2026-10-16T05:59:59.999Z"),
    );
    const reports = res.data.reports as {
      name: string;
      total_hours: number;
      gross_hours: number;
      days_worked: number;
    }[];
    expect(reports).toHaveLength(1);
    // 9h shift docked 30m lunch + 4h shift under the lunch threshold
    expect(reports[0]).toMatchObject({
      name: "Adam Jones",
      gross_hours: 13,
      total_hours: 12.5,
      days_worked: 2,
    });
    expect(res.summary).toMatch(/Adam Jones worked/);
    expect(mockSendWeeklyReports).not.toHaveBeenCalled();
    expect(res.data.email).toBeUndefined();
  });

  it("emails the report to admins when asked, limited to the requested member", async () => {
    const res = await runHoursReportTool(caller, {
      member: "Adam",
      start_date: "2026-10-01",
      end_date: "2026-10-15",
      deliver: "both",
    });

    expect(mockSendWeeklyReports).toHaveBeenCalledTimes(1);
    const [start, end, orgId, timeframe, options] = mockSendWeeklyReports.mock
      .calls[0] as unknown as [
      Date,
      Date,
      string,
      string,
      { userIds: string[] },
    ];
    expect(orgId).toBe("org_1");
    expect(timeframe).toBe("custom");
    expect(options).toEqual({ userIds: ["user_adam"] });
    expect(end.getTime() - start.getTime()).toBe(15 * 86_400_000);
    expect(res.data.email).toMatchObject({
      status: "sent",
      recipients: ["patrick@patmac.ca"],
      members_emailed: ["Adam Jones"],
    });
    expect(res.data.reports).toBeDefined();
  });

  it("reports on everyone by default", async () => {
    mockDbGetOrgTimeEntries.mockResolvedValueOnce([]);
    const res = await runHoursReportTool(caller, {
      start_date: "2026-10-01",
      end_date: "2026-10-07",
      deliver: "email_admins",
    });
    expect(mockDbGetOrgTimeEntries).toHaveBeenCalled();
    expect(mockSendWeeklyReports).not.toHaveBeenCalled();
    expect(res.data.email).toMatchObject({ status: "no_completed_shifts" });
    expect(res.data.reports).toBeUndefined();
  });

  it("doesn't email the report once the org's report limit is reached", async () => {
    mockCheckRateLimit.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 1200,
    });
    const res = await runHoursReportTool(caller, {
      member: "Adam",
      start_date: "2026-10-01",
      end_date: "2026-10-15",
      deliver: "both",
    });

    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "test-report" }),
      "org_1",
    );
    expect(mockSendWeeklyReports).not.toHaveBeenCalled();
    expect(res.data.email).toMatchObject({
      status: "rate_limited",
      retry_after_seconds: 1200,
    });
    expect(res.summary).toContain("No email sent: Too many requests");
    // The hours still come back to the chat.
    expect(res.data.reports).toBeDefined();
  });
});

describe("manage_reporting_settings", () => {
  const adminMembership = {
    role: "org:admin",
    organization: { id: "org_1", name: "PatMac Org", slug: "patmac-org" },
  };
  const caller = { userId: "user_admin", client: "Claude" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockOrgHasReportingFeature.mockResolvedValue(true);
    mockGetUserOrgMemberships.mockResolvedValue({ data: [adminMembership] });
    mockDbGetReportingSettings.mockResolvedValue(undefined);
    mockDbUpdateReportingSettings.mockImplementation(
      async (
        orgId: string,
        report_frequency: string,
        report_day: string | null,
        report_interval: number,
      ) => ({ org_id: orgId, report_frequency, report_day, report_interval }),
    );
  });

  it("reports whether the plan includes Reporting when viewing settings", async () => {
    mockOrgHasReportingFeature.mockResolvedValue(false);
    const res = await manageReportingSettingsTool(caller, { action: "get" });
    expect(res.isError).toBeUndefined();
    expect(res.data.reporting_enabled).toBe(false);
  });

  it("requires the paid reporting feature to update settings", async () => {
    mockOrgHasReportingFeature.mockResolvedValue(false);
    const res = await manageReportingSettingsTool(caller, {
      action: "update",
      report_frequency: "twice-monthly",
    });
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("reporting_not_enabled");
    expect(mockDbUpdateReportingSettings).not.toHaveBeenCalled();
  });

  it("requires the paid reporting feature to send a test report", async () => {
    mockOrgHasReportingFeature.mockResolvedValue(false);
    const res = await manageReportingSettingsTool(caller, {
      action: "send_test_report",
    });
    expect(res.data.status).toBe("reporting_not_enabled");
    expect(mockSendWeeklyReports).not.toHaveBeenCalled();
  });

  it("sends a test report within the org's report limit", async () => {
    mockSendWeeklyReports.mockResolvedValueOnce(true);
    const res = await manageReportingSettingsTool(caller, {
      action: "send_test_report",
    });
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "test-report" }),
      "org_1",
    );
    expect(mockSendWeeklyReports).toHaveBeenCalledTimes(1);
    expect(res.data.status).toBe("report_sent");
  });

  it("refuses a test report once the org's report limit is reached", async () => {
    mockCheckRateLimit.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 1200,
    });
    const res = await manageReportingSettingsTool(caller, {
      action: "send_test_report",
    });
    expect(res.isError).toBe(true);
    expect(res.data).toMatchObject({
      status: "rate_limited",
      retry_after_seconds: 1200,
    });
    expect(res.summary).toContain("Too many requests");
    expect(mockSendWeeklyReports).not.toHaveBeenCalled();
  });

  it("rejects updates from non-admins", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [{ ...adminMembership, role: "org:member" }],
    });
    const res = await manageReportingSettingsTool(
      { userId: "user_adam", client: "Claude" },
      { action: "update", report_frequency: "weekly" },
    );
    expect(res.data.status).toBe("forbidden");
    expect(mockDbUpdateReportingSettings).not.toHaveBeenCalled();
  });

  it("updates the schedule and invalidates the settings cache", async () => {
    const res = await manageReportingSettingsTool(caller, {
      action: "update",
      report_frequency: "custom",
      report_day: "Friday",
      report_interval: 2,
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "custom",
      "Friday",
      2,
    );
    expect(mockInvalidateReportingSettingsCache).toHaveBeenCalledWith("org_1");
  });

  it("can turn emailed reports off", async () => {
    await manageReportingSettingsTool(caller, {
      action: "update",
      report_frequency: "off",
    });
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "off",
      null,
      1,
    );
  });

  it("treats a day-only update as a custom schedule, keeping the current interval", async () => {
    mockDbGetReportingSettings.mockResolvedValue({
      org_id: "org_1",
      report_frequency: "custom",
      report_day: "Monday",
      report_interval: 2,
    } as never);
    await manageReportingSettingsTool(caller, {
      action: "update",
      report_day: "Thursday",
    });
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "custom",
      "Thursday",
      2,
    );
  });

  it("allows setting bi-weekly reporting schedule with a chosen day", async () => {
    const res = await manageReportingSettingsTool(caller, {
      action: "update",
      report_frequency: "bi-weekly",
      report_day: "Friday",
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "bi-weekly",
      "Friday",
      2,
    );
  });

  it("normalizes 'biweekly' and infers action update when schedule fields are given", async () => {
    const res = await manageReportingSettingsTool(caller, {
      report_frequency: "biweekly",
      report_day: "Tuesday",
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "bi-weekly",
      "Tuesday",
      2,
    );
  });

  it("defaults day to Friday when switching to bi-weekly without a stored day", async () => {
    mockDbGetReportingSettings.mockResolvedValue(null);
    const res = await manageReportingSettingsTool(caller, {
      action: "update",
      report_frequency: "bi-weekly",
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateReportingSettings).toHaveBeenCalledWith(
      "org_1",
      "bi-weekly",
      "Friday",
      2,
    );
  });
});

describe("manage_break_settings", () => {
  const adminMembership = {
    role: "org:admin",
    organization: { id: "org_1", name: "PatMac Org", slug: "patmac-org" },
  };
  const caller = { userId: "user_admin", client: "Claude" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserOrgMemberships.mockResolvedValue({ data: [adminMembership] });
    mockDbGetBreakSettings.mockResolvedValue(undefined);
    mockDbUpdateBreakSettings.mockImplementation(
      async (
        orgId: string,
        dock_lunch: boolean,
        lunch_duration_minutes: number,
        lunch_min_shift_hours: number,
      ) => ({
        org_id: orgId,
        dock_lunch,
        lunch_duration_minutes,
        lunch_min_shift_hours,
      }),
    );
  });

  it("shows defaults when nothing is saved yet", async () => {
    const res = await manageBreakSettingsTool(caller, {});
    expect(res.isError).toBeUndefined();
    expect(res.data.settings).toEqual({
      org_id: "org_1",
      dock_lunch: false,
      paid_lunch: false,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
      max_meal_break_minutes: null,
      max_unpaid_rest_break_minutes: null,
      max_paid_break_minutes: null,
    });
  });

  it("lets admins set or clear one break limit and keeps the others", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      dock_lunch: true,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
      max_meal_break_minutes: 30,
      max_unpaid_rest_break_minutes: "15",
      max_paid_break_minutes: null,
    } as never);
    const res = await manageBreakSettingsTool(caller, {
      action: "update",
      max_paid_break_minutes: 10,
      max_meal_break_minutes: null,
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      true,
      30,
      5,
      { unpaid_meal: null, paid_meal: null, unpaid_rest: 15, paid_rest: 10 },
      undefined,
    );
  });

  it("lets admins make lunch paid, keeping the stored limits", async () => {
    mockDbUpdateBreakSettings.mockImplementation(
      async (
        orgId: string,
        dock_lunch: boolean,
        lunch_duration_minutes: number,
        lunch_min_shift_hours: number,
        _limits?: unknown,
        paid_lunch?: boolean,
      ) => ({
        org_id: orgId,
        dock_lunch,
        paid_lunch: paid_lunch ?? false,
        lunch_duration_minutes,
        lunch_min_shift_hours,
      }),
    );
    const res = await manageBreakSettingsTool(caller, {
      action: "update",
      paid_lunch: true,
    });
    expect(res.data.status).toBe("updated");
    expect(res.summary).toContain("lunch is paid");
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      false,
      30,
      5,
      undefined,
      true,
    );
  });

  it("saves lunch pay together with a new meal limit", async () => {
    const res = await manageBreakSettingsTool(caller, {
      action: "update",
      paid_lunch: true,
      max_meal_break_minutes: 30,
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      false,
      30,
      5,
      { unpaid_meal: 30, paid_meal: 30, unpaid_rest: null, paid_rest: null },
      true,
    );
  });

  it("describes an unpaid lunch that is docked", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      dock_lunch: true,
      paid_lunch: false,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
    } as never);
    const res = await manageBreakSettingsTool(caller, {});
    expect(res.summary).toContain("lunch is unpaid, deducting 30 min");
  });

  it("does not require the paid reporting feature", async () => {
    mockOrgHasReportingFeature.mockResolvedValue(false);
    const res = await manageBreakSettingsTool(caller, {
      action: "update",
      dock_lunch: true,
    });
    expect(res.data.status).toBe("updated");
  });

  it("rejects updates from non-admins", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [{ ...adminMembership, role: "org:member" }],
    });
    const res = await manageBreakSettingsTool(
      { userId: "user_adam", client: "Claude" },
      { action: "update", dock_lunch: true },
    );
    expect(res.data.status).toBe("forbidden");
    expect(mockDbUpdateBreakSettings).not.toHaveBeenCalled();
  });

  it("rejects an update with nothing to change", async () => {
    const res = await manageBreakSettingsTool(caller, { action: "update" });
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("invalid_input");
    expect(mockDbUpdateBreakSettings).not.toHaveBeenCalled();
  });

  it("merges a partial update with the saved settings and invalidates the cache", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      dock_lunch: true,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
    } as never);
    const res = await manageBreakSettingsTool(caller, {
      action: "update",
      lunch_duration_minutes: 45,
    });
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      true,
      45,
      5,
    );
    expect(mockInvalidateBreakSettingsCache).toHaveBeenCalledWith("org_1");
  });

  it("can turn the deduction off", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      dock_lunch: true,
      lunch_duration_minutes: 60,
      lunch_min_shift_hours: 6,
    } as never);
    await manageBreakSettingsTool(caller, {
      action: "update",
      dock_lunch: false,
    });
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      false,
      60,
      6,
    );
  });

  it("toggles dock_lunch on and off with action=toggle", async () => {
    mockDbGetBreakSettings.mockResolvedValueOnce({
      org_id: "org_1",
      dock_lunch: false,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
    } as never);
    const onRes = await manageBreakSettingsTool(caller, { action: "toggle" });
    expect(onRes.data.status).toBe("updated");
    expect(mockDbUpdateBreakSettings).toHaveBeenCalledWith(
      "org_1",
      true,
      30,
      5,
    );

    mockDbGetBreakSettings.mockResolvedValueOnce({
      org_id: "org_1",
      dock_lunch: true,
      lunch_duration_minutes: 30,
      lunch_min_shift_hours: 5,
    } as never);
    const offRes = await manageBreakSettingsTool(caller, { action: "toggle" });
    expect(offRes.data.status).toBe("updated");
    expect(mockDbUpdateBreakSettings).toHaveBeenLastCalledWith(
      "org_1",
      false,
      30,
      5,
    );
  });
});

describe("toggle_break and manage_breaks", () => {
  const adminMembership = {
    role: "org:admin",
    organization: { id: "org_1", name: "PatMac Org", slug: "patmac-org" },
  };
  const adminCaller = { userId: "user_admin", client: "Claude" };
  const memberCaller = { userId: "user_adam", client: "Claude" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockDbGetBreakSettings.mockResolvedValue(undefined);
    mockGetUserOrgMemberships.mockResolvedValue({ data: [adminMembership] });
    mockGetOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          publicUserData: {
            userId: "user_admin",
            firstName: "Patrick",
            lastName: "MacDonald",
            identifier: "patrick@patmac.ca",
          },
        },
        {
          role: "org:member",
          publicUserData: {
            userId: "user_adam",
            firstName: "Adam",
            lastName: "Jones",
            identifier: "adam@patmac.ca",
          },
        },
      ],
    });
  });

  it("toggles a live break on when clocked in and no break is open, defaulting to unpaid_meal", async () => {
    mockDbGetActiveEntry.mockResolvedValue({
      id: 42,
      user_id: "user_admin",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [],
    });
    mockDbStartBreak.mockResolvedValue({
      id: 101,
      time_entry_id: 42,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: null,
      break_type: "unpaid_meal",
    });

    const res = await toggleBreakTool(adminCaller, {});
    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("break_started");
    expect(mockDbStartBreak).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
      "unpaid_meal",
    );
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
    );
  });

  it("starts a live paid_rest or unpaid_rest break when specified", async () => {
    mockDbGetActiveEntry.mockResolvedValue({
      id: 42,
      user_id: "user_admin",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [],
    });
    mockDbStartBreak.mockImplementation(
      async (_userId: string, orgId: string, breakType: string) => ({
        id: 102,
        time_entry_id: 42,
        org_id: orgId,
        break_start: new Date("2026-10-06T16:00:00.000Z"),
        break_end: null,
        break_type: breakType,
      }),
    );

    const paidRes = await toggleBreakTool(adminCaller, {
      action: "start",
      break_type: "paid_rest",
    });
    expect(paidRes.data.status).toBe("break_started");
    expect(mockDbStartBreak).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
      "paid_rest",
    );

    const unpaidRestRes = await toggleBreakTool(adminCaller, {
      action: "start",
      break_type: "unpaid_rest",
    });
    expect(unpaidRestRes.data.status).toBe("break_started");
    expect(mockDbStartBreak).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
      "unpaid_rest",
    );
  });

  it("starts the org's paid lunch by default and refuses an unpaid one", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      paid_lunch: true,
    } as never);
    mockDbGetActiveEntry.mockResolvedValue({
      id: 42,
      user_id: "user_admin",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [],
    });
    mockDbStartBreak.mockResolvedValue({
      id: 103,
      time_entry_id: 42,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: null,
      break_type: "paid_meal",
    });

    const res = await toggleBreakTool(adminCaller, {});
    expect(res.data.status).toBe("break_started");
    expect(mockDbStartBreak).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
      "paid_meal",
    );

    mockDbStartBreak.mockClear();
    const unpaidRes = await toggleBreakTool(adminCaller, {
      action: "start",
      break_type: "unpaid_meal",
    });
    expect(unpaidRes.isError).toBe(true);
    expect(unpaidRes.data.status).toBe("meal_type_not_allowed");
    expect(unpaidRes.data.meal_break_type).toBe("paid_meal");
    expect(mockDbStartBreak).not.toHaveBeenCalled();
  });

  it("refuses a paid lunch while the org's lunch is unpaid", async () => {
    mockDbGetActiveEntry.mockResolvedValue({
      id: 42,
      user_id: "user_admin",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [],
    });
    const res = await toggleBreakTool(adminCaller, {
      action: "start",
      break_type: "paid_meal",
    });
    expect(res.isError).toBe(true);
    expect(res.summary).toContain("Lunch is unpaid");
    expect(mockDbStartBreak).not.toHaveBeenCalled();
  });

  it("toggles a running break off when one is already open", async () => {
    mockDbGetActiveEntry.mockResolvedValue({
      id: 42,
      user_id: "user_admin",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [
        {
          id: 101,
          time_entry_id: 42,
          org_id: "org_1",
          break_start: new Date("2026-10-06T18:00:00.000Z"),
          break_end: null,
          break_type: "unpaid_meal",
        },
      ],
    });
    mockDbEndOpenBreak.mockResolvedValue({
      id: 101,
      time_entry_id: 42,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: new Date("2026-10-06T18:30:00.000Z"),
      break_type: "unpaid_meal",
    });

    const res = await toggleBreakTool(adminCaller, {});
    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("break_ended");
    expect(mockDbEndOpenBreak).toHaveBeenCalledWith("user_admin", "org_1");
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_admin",
      "org_1",
    );
  });

  it("returns an error when toggling a break while not clocked in", async () => {
    mockDbGetActiveEntry.mockResolvedValue(undefined);
    const res = await toggleBreakTool(adminCaller, {});
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("not_clocked_in");
  });

  it("allows an admin to toggle a break for another member, and forbids non-admins", async () => {
    mockDbGetActiveEntry.mockResolvedValue({
      id: 55,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: null,
      breaks: [],
    });
    mockDbStartBreak.mockResolvedValue({
      id: 105,
      time_entry_id: 55,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: null,
      break_type: "paid_rest",
    });

    const adminRes = await toggleBreakTool(adminCaller, {
      member: "Adam",
      break_type: "paid_rest",
    });
    expect(adminRes.data.status).toBe("break_started");
    expect(mockDbStartBreak).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
      "paid_rest",
    );

    mockGetUserOrgMemberships.mockResolvedValueOnce({
      data: [{ ...adminMembership, role: "org:member" }],
    });
    const memberRes = await toggleBreakTool(memberCaller, {
      member: "Patrick",
    });
    expect(memberRes.isError).toBe(true);
    expect(memberRes.data.status).toBe("forbidden");
  });

  it("allows an admin to add breaks of all 4 kinds (unpaid_meal, paid_meal, unpaid_rest, paid_rest) to a shift", async () => {
    const shift = {
      id: 77,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"), // 08:00 America/Edmonton
      clock_out: new Date("2026-10-06T22:00:00.000Z"), // 16:00 America/Edmonton
      breaks: [],
    };
    mockDbGetTimeEntryById.mockResolvedValue(shift);
    mockDbGetEntryBreaks.mockResolvedValue([]);
    let nextBreakId = 200;
    mockDbInsertBreak.mockImplementation(
      async (
        timeEntryId: number,
        orgId: string,
        breakStart: Date,
        breakEnd: Date,
        breakType: string,
      ) => ({
        id: ++nextBreakId,
        time_entry_id: timeEntryId,
        org_id: orgId,
        break_start: breakStart,
        break_end: breakEnd,
        break_type: breakType,
      }),
    );

    for (const breakType of [
      "unpaid_meal",
      "paid_meal",
      "unpaid_rest",
      "paid_rest",
    ] as const) {
      const res = await manageBreaksTool(adminCaller, {
        action: "add",
        entry_id: 77,
        break_type: breakType,
        break_start: "12:00",
        break_end: "12:30",
        timezone: "America/Edmonton",
      });
      expect(res.isError).toBeUndefined();
      expect(res.data.status).toBe("break_added");
      expect(res.data.break).toMatchObject({
        entry_id: 77,
        break_type: breakType,
        duration_minutes: 30,
        paid: breakType.startsWith("paid_"),
      });
    }

    expect(mockDbInsertBreak).toHaveBeenCalledTimes(4);
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
    );
  });

  it("allows an admin to add a break using duration_minutes without explicit start/end times", async () => {
    const shift = {
      id: 77,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"), // 8h shift
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
      breaks: [],
    };
    mockDbGetTimeEntryById.mockResolvedValue(shift);
    mockDbGetEntryBreaks.mockResolvedValue([]);
    mockDbInsertBreak.mockImplementation(
      async (
        timeEntryId: number,
        orgId: string,
        breakStart: Date,
        breakEnd: Date,
        breakType: string,
      ) => ({
        id: 210,
        time_entry_id: timeEntryId,
        org_id: orgId,
        break_start: breakStart,
        break_end: breakEnd,
        break_type: breakType,
      }),
    );

    const res = await manageBreaksTool(adminCaller, {
      action: "add",
      entry_id: 77,
      break_type: "paid_rest",
      duration_minutes: 15,
    });
    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("break_added");
    expect(res.data.break).toMatchObject({
      break_type: "paid_rest",
      duration_minutes: 15,
      paid: true,
    });
  });

  it("adds the org's paid lunch, 30 minutes long, when no kind is given", async () => {
    mockDbGetBreakSettings.mockResolvedValue({
      org_id: "org_1",
      paid_lunch: true,
    } as never);
    mockDbGetTimeEntryById.mockResolvedValue({
      id: 77,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
      breaks: [],
    });
    mockDbGetEntryBreaks.mockResolvedValue([]);
    mockDbInsertBreak.mockImplementation(
      async (
        timeEntryId: number,
        orgId: string,
        breakStart: Date,
        breakEnd: Date,
        breakType: string,
      ) => ({
        id: 220,
        time_entry_id: timeEntryId,
        org_id: orgId,
        break_start: breakStart,
        break_end: breakEnd,
        break_type: breakType,
      }),
    );

    const res = await manageBreaksTool(adminCaller, {
      action: "add",
      entry_id: 77,
      break_start: "12:00",
      timezone: "America/Edmonton",
    });
    expect(res.isError).toBeUndefined();
    expect(res.data.break).toMatchObject({
      break_type: "paid_meal",
      duration_minutes: 30,
      paid: true,
    });
  });

  it("rejects break additions that fall outside the shift window or overlap existing breaks", async () => {
    const shift = {
      id: 77,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"), // 08:00 America/Edmonton
      clock_out: new Date("2026-10-06T22:00:00.000Z"), // 16:00 America/Edmonton
      breaks: [],
    };
    mockDbGetTimeEntryById.mockResolvedValue(shift);
    mockDbGetEntryBreaks.mockResolvedValue([
      {
        id: 300,
        time_entry_id: 77,
        org_id: "org_1",
        break_start: new Date("2026-10-06T18:00:00.000Z"), // 12:00
        break_end: new Date("2026-10-06T18:30:00.000Z"), // 12:30
        break_type: "unpaid_meal",
      },
    ] as never);

    const overlapRes = await manageBreaksTool(adminCaller, {
      action: "add",
      entry_id: 77,
      break_type: "unpaid_rest",
      break_start: "12:15",
      break_end: "12:45",
      timezone: "America/Edmonton",
    });
    expect(overlapRes.isError).toBe(true);
    expect(overlapRes.data.status).toBe("invalid_break");
    expect(mockDbInsertBreak).not.toHaveBeenCalled();
  });

  it("allows an admin to edit/update a break's type and times", async () => {
    const existingBreak = {
      id: 301,
      time_entry_id: 77,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"), // 12:00 America/Edmonton
      break_end: new Date("2026-10-06T18:30:00.000Z"), // 12:30 America/Edmonton
      break_type: "unpaid_meal" as const,
      user_id: "user_adam",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
    };
    mockDbGetBreakWithEntry.mockResolvedValue(existingBreak);
    mockDbGetEntryBreaks.mockResolvedValue([existingBreak] as never);
    mockDbUpdateBreak.mockImplementation(
      async (
        breakId: number,
        orgId: string,
        breakStart: Date,
        breakEnd: Date | null,
        breakType: string,
      ) => ({
        id: breakId,
        time_entry_id: 77,
        org_id: orgId,
        break_start: breakStart,
        break_end: breakEnd,
        break_type: breakType,
      }),
    );

    const res = await manageBreaksTool(adminCaller, {
      action: "update",
      break_id: 301,
      break_type: "paid_rest",
      duration_minutes: 20,
      timezone: "America/Edmonton",
    });

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("break_updated");
    expect(res.data.break).toMatchObject({
      break_id: 301,
      break_type: "paid_rest",
      duration_minutes: 20,
      paid: true,
    });
    expect(mockDbUpdateBreak).toHaveBeenCalledWith(
      301,
      "org_1",
      new Date("2026-10-06T18:00:00.000Z"),
      new Date("2026-10-06T18:20:00.000Z"),
      "paid_rest",
    );
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
    );
  });

  it("changes a recorded break to a different kind, keeping its times", async () => {
    const existingBreak = {
      id: 303,
      time_entry_id: 77,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: new Date("2026-10-06T18:30:00.000Z"),
      break_type: "unpaid_meal" as const,
      user_id: "user_adam",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
    };
    mockDbGetBreakWithEntry.mockResolvedValue(existingBreak);
    mockDbGetEntryBreaks.mockResolvedValue([existingBreak] as never);
    mockDbUpdateBreak.mockImplementation(
      async (
        breakId: number,
        orgId: string,
        breakStart: Date,
        breakEnd: Date | null,
        breakType: string,
      ) => ({
        id: breakId,
        time_entry_id: 77,
        org_id: orgId,
        break_start: breakStart,
        break_end: breakEnd,
        break_type: breakType,
      }),
    );

    const res = await manageBreaksTool(adminCaller, {
      action: "update",
      break_id: 303,
      break_type: "paid_meal",
    });

    expect(res.isError).toBeUndefined();
    expect(res.data.break).toMatchObject({
      break_id: 303,
      break_type: "paid_meal",
      duration_minutes: 30,
      paid: true,
    });
    expect(mockDbUpdateBreak).toHaveBeenCalledWith(
      303,
      "org_1",
      new Date("2026-10-06T18:00:00.000Z"),
      new Date("2026-10-06T18:30:00.000Z"),
      "paid_meal",
    );
  });

  it("allows an admin to delete a break by break_id or from a single-break shift", async () => {
    const existingBreak = {
      id: 302,
      time_entry_id: 77,
      org_id: "org_1",
      break_start: new Date("2026-10-06T18:00:00.000Z"),
      break_end: new Date("2026-10-06T18:30:00.000Z"),
      break_type: "unpaid_rest" as const,
      user_id: "user_adam",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
    };
    mockDbGetBreakWithEntry.mockResolvedValue(existingBreak);
    mockDbDeleteBreak.mockResolvedValue({
      id: 302,
      time_entry_id: 77,
    });

    const res = await manageBreaksTool(adminCaller, {
      action: "delete",
      break_id: 302,
    });

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("break_deleted");
    expect(mockDbDeleteBreak).toHaveBeenCalledWith(302, "org_1");
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
    );
  });

  it("forbids non-admins from adding, updating, or deleting breaks", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [{ ...adminMembership, role: "org:member" }],
    });

    for (const action of ["add", "update", "delete"] as const) {
      const res = await manageBreaksTool(memberCaller, {
        action,
        entry_id: 77,
        break_id: 301,
      });
      expect(res.isError).toBe(true);
      expect(res.data.status).toBe("forbidden");
    }
    expect(mockDbInsertBreak).not.toHaveBeenCalled();
    expect(mockDbUpdateBreak).not.toHaveBeenCalled();
    expect(mockDbDeleteBreak).not.toHaveBeenCalled();
  });

  it("allows updating skip_lunch on update_time_entry to waive automatic lunch deduction", async () => {
    const existingEntry = {
      id: 77,
      user_id: "user_adam",
      org_id: "org_1",
      clock_in: new Date("2026-10-06T14:00:00.000Z"),
      clock_out: new Date("2026-10-06T22:00:00.000Z"),
      skip_lunch: false,
      breaks: [],
    };
    mockDbGetTimeEntryById.mockResolvedValue(existingEntry);
    mockDbFindOverlapping.mockResolvedValue([]);
    mockDbUpdateTimeEntry.mockResolvedValue({
      ...existingEntry,
      skip_lunch: true,
    });

    const res = await updateTimeEntryTool(adminCaller, {
      entry_id: 77,
      skip_lunch: true,
    });

    expect(res.isError).toBeUndefined();
    expect(res.data.status).toBe("updated");
    expect(mockDbUpdateTimeEntry).toHaveBeenCalledWith(
      77,
      existingEntry.clock_in,
      existingEntry.clock_out,
      "org_1",
      true,
      true,
    );
    expect(mockInvalidateTimeEntryCache).toHaveBeenCalledWith(
      "user_adam",
      "org_1",
    );
  });
});

describe("Clerk pagination in MCP tools", () => {
  const caller = { userId: "user_admin", client: null };

  /** Serves `items` the way Clerk does: one `limit`-sized slice per call. */
  const servePages =
    <T>(items: T[]) =>
    async ({ limit, offset }: { limit: number; offset: number }) => ({
      data: items.slice(offset, offset + limit),
      totalCount: items.length,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("lists every organization the caller belongs to, past the first page", async () => {
    const memberships = Array.from({ length: 101 }, (_, i) => ({
      role: "org:member",
      organization: { id: `org_${i + 1}`, name: `Org ${i + 1}`, slug: null },
    }));
    mockGetUserOrgMemberships.mockImplementation(servePages(memberships));

    const result = await listOrganizations(caller);

    expect(mockGetUserOrgMemberships.mock.calls).toEqual([
      [{ userId: "user_admin", limit: 100, offset: 0 }],
      [{ userId: "user_admin", limit: 100, offset: 100 }],
    ]);
    const data = result.data as { organizations: { org_id: string }[] };
    expect(data.organizations).toHaveLength(101);
    expect(data.organizations.at(-1)?.org_id).toBe("org_101");
  });

  it("sees members and pending invitations past the first page", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          organization: { id: "org_1", name: "PatMac Org", slug: null },
        },
      ],
    });
    const members = Array.from({ length: 101 }, (_, i) => ({
      role: "org:member",
      publicUserData: {
        userId: `user_${i + 1}`,
        firstName: `Member${i + 1}`,
        lastName: null,
        identifier: `member${i + 1}@patmac.ca`,
      },
    }));
    mockGetOrgMemberships.mockImplementation(servePages(members));
    const invitations = Array.from({ length: 101 }, (_, i) => ({
      id: `orginv_${i + 1}`,
      emailAddress: `invited${i + 1}@patmac.ca`,
      role: "org:member",
      status: "pending",
      createdAt: 0,
      updatedAt: 0,
    }));
    mockGetOrganizationInvitationList.mockImplementation(
      servePages(invitations),
    );

    // An invite for someone already invited on the second page is caught.
    const result = await inviteMemberTool(caller, {
      email: "invited101@patmac.ca",
    });

    expect(mockGetOrgMemberships).toHaveBeenCalledTimes(2);
    expect(mockGetOrganizationInvitationList).toHaveBeenCalledTimes(2);
    expect(mockCreateOrganizationInvitation).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({
      status: "skipped",
      skipped: [
        {
          email_address: "invited101@patmac.ca",
          reason: "already_invited",
          invitation_id: "orginv_101",
        },
      ],
    });
  });

  describe("clockInTool and clockOutTool location resolution", () => {
    const caller = { userId: "user_admin", client: "Claude" };

    beforeEach(() => {
      vi.clearAllMocks();
      mockDbGetActiveEntry.mockResolvedValue(undefined);
      mockGetUserOrgMemberships.mockResolvedValue({
        data: [
          {
            role: "org:admin",
            organization: {
              id: "org_1",
              name: "PatMac Org",
              slug: "patmac-org",
              membersCount: 2,
            },
          },
        ],
      });
      mockGetOrgMemberships.mockResolvedValue({
        data: [
          {
            role: "org:admin",
            publicUserData: {
              userId: "user_admin",
              firstName: "Patrick",
              lastName: "MacDonald",
              identifier: "patrick@patmac.ca",
            },
          },
        ],
      });
    });

    it("defaults to the organization's primary site on clock-in when sites exist", async () => {
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 1,
          org_id: "org_1",
          name: "Headquarters",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 100,
          address: "111 Albert St, Ottawa, ON",
        },
      ]);
      mockDbClockInAt.mockResolvedValueOnce({
        id: 101,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T14:00:00.000Z"),
        clock_out: null,
        clock_in_latitude: 45.4215,
        clock_in_longitude: -75.6972,
        clock_in_accuracy_m: 0,
        clock_in_site_name: "Headquarters",
        clock_in_address: "111 Albert St, Ottawa, ON",
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockInTool(caller, { timezone: "America/Edmonton" });

      expect(res.isError).toBeUndefined();
      expect(res.data.status).toBe("clocked_in");
      expect(mockDbClockInAt).toHaveBeenCalledWith(
        "user_admin",
        "org_1",
        undefined,
        expect.objectContaining({
          siteName: "Headquarters",
          latitude: 45.4215,
          longitude: -75.6972,
          address: "111 Albert St, Ottawa, ON",
        }),
      );
      expect(res.summary).toContain("Headquarters (111 Albert St, Ottawa, ON)");
    });

    it("allows specifying custom coordinates and reverse geocodes on clock-in", async () => {
      mockDbGetSites.mockResolvedValueOnce([]);
      mockReverseGeocode.mockResolvedValueOnce("742 Evergreen Terrace");
      mockDbClockInAt.mockResolvedValueOnce({
        id: 102,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T14:00:00.000Z"),
        clock_out: null,
        clock_in_latitude: 51.0722,
        clock_in_longitude: -114.1637,
        clock_in_accuracy_m: 10,
        clock_in_site_name: null,
        clock_in_address: "742 Evergreen Terrace",
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockInTool(caller, {
        latitude: 51.0722,
        longitude: -114.1637,
        accuracy: 10,
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBeUndefined();
      expect(mockReverseGeocode).toHaveBeenCalledWith({
        latitude: 51.0722,
        longitude: -114.1637,
      });
      expect(mockDbClockInAt).toHaveBeenCalledWith(
        "user_admin",
        "org_1",
        undefined,
        expect.objectContaining({
          latitude: 51.0722,
          longitude: -114.1637,
          accuracy: 10,
          address: "742 Evergreen Terrace",
        }),
      );
      expect(res.summary).toContain("at 742 Evergreen Terrace");
    });

    it("clocks out and stores location when provided", async () => {
      mockDbGetActiveEntry.mockResolvedValueOnce({
        id: 101,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T10:00:00.000Z"),
      });
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 2,
          org_id: "org_1",
          name: "Remote Office",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 100,
          address: "200 Queen St, Ottawa, ON",
        },
      ]);
      mockDbClockOutAt.mockResolvedValueOnce({
        id: 101,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T10:00:00.000Z"),
        clock_out: new Date("2026-10-30T18:00:00.000Z"),
        clock_out_latitude: 45.4215,
        clock_out_longitude: -75.6972,
        clock_out_accuracy_m: 0,
        clock_out_site_name: "Remote Office",
        clock_out_address: "200 Queen St, Ottawa, ON",
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockOutTool(caller, {
        site: "Remote Office",
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBeUndefined();
      expect(mockDbClockOutAt).toHaveBeenCalledWith(
        "user_admin",
        "org_1",
        undefined,
        expect.objectContaining({
          siteName: "Remote Office",
          latitude: 45.4215,
          longitude: -75.6972,
          address: "200 Queen St, Ottawa, ON",
        }),
      );
      expect(res.summary).toContain("Remote Office (200 Queen St, Ottawa, ON)");
    });

    it("strictly rejects clock-in without location when capture_mode is required", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "required",
        restrict_clock_in: false,
      });

      const res = await clockInTool(caller, { timezone: "America/Edmonton" });

      expect(res.isError).toBe(true);
      expect(res.data.status).toBe("location_required");
      expect(res.summary).toContain("requires your location to clock in");
      expect(mockDbClockInAt).not.toHaveBeenCalled();
    });

    it("allows clock-in with site name when capture_mode is required", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "required",
        restrict_clock_in: false,
      });
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 1,
          org_id: "org_1",
          name: "Main Office",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 100,
          address: "100 Main St",
        },
      ]);
      mockDbClockInAt.mockResolvedValueOnce({
        id: 105,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T14:00:00.000Z"),
        clock_out: null,
        clock_in_latitude: 45.4215,
        clock_in_longitude: -75.6972,
        clock_in_accuracy_m: 0,
        clock_in_site_name: "Main Office",
        clock_in_address: "100 Main St",
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockInTool(caller, {
        site: "Main Office",
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBeUndefined();
      expect(res.data.status).toBe("clocked_in");
      expect(res.data.location).toMatchObject({
        siteName: "Main Office",
        address: "100 Main St",
      });
      expect(res.data.entry.clock_in_location).toMatchObject({
        site_name: "Main Office",
        address: "100 Main St",
      });
    });

    it("does not store location when capture_mode is off", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "off",
        restrict_clock_in: false,
      });
      mockDbClockInAt.mockResolvedValueOnce({
        id: 106,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T14:00:00.000Z"),
        clock_out: null,
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockInTool(caller, {
        site: "Headquarters",
        latitude: 45.4215,
        longitude: -75.6972,
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBeUndefined();
      expect(mockDbClockInAt).toHaveBeenCalledWith(
        "user_admin",
        "org_1",
        undefined,
        null,
      );
      expect(res.data.location).toBeNull();
    });

    it("rejects clock-in when restricted to approved sites and user is outside", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "required",
        restrict_clock_in: true,
      });
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 1,
          org_id: "org_1",
          name: "HQ",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 100,
        },
      ]);

      const res = await clockInTool(caller, {
        latitude: 51.0447,
        longitude: -114.0719,
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBe(true);
      expect(res.data.status).toBe("geofence_rejected");
      expect(res.summary).toContain("not at an approved work site");
      expect(mockDbClockInAt).not.toHaveBeenCalled();
    });

    it.each([
      { site: "ware" },
      { site: "Warehouse" },
      { address: "1 Warehouse Rd, Ottawa, ON" },
    ])(
      "refuses a site name or address as proof of location when clock-in is restricted (%o)",
      async (locationInput) => {
        mockDbGetLocationSettings.mockResolvedValueOnce({
          org_id: "org_1",
          capture_mode: "required",
          restrict_clock_in: true,
        });
        mockDbGetSites.mockResolvedValueOnce([
          {
            id: 1,
            org_id: "org_1",
            name: "Warehouse",
            latitude: 45.4215,
            longitude: -75.6972,
            radius_meters: 100,
            address: "1 Warehouse Rd, Ottawa, ON",
          },
        ]);

        const res = await clockInTool(caller, {
          ...locationInput,
          timezone: "America/Edmonton",
        });

        expect(res.isError).toBe(true);
        expect(res.data.status).toBe("location_required");
        expect(res.summary).toContain("latitude and longitude are required");
        expect(res.data.device_location_retry).toEqual({
          tool: "clock_in",
          arguments: {
            org_id: "org_1",
            member: "user_admin",
            timezone: "America/Edmonton",
          },
        });
        expect(mockDbClockInAt).not.toHaveBeenCalled();
      },
    );

    it("keeps the geofenced site name when restricted coordinates come with a different site label", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "required",
        restrict_clock_in: true,
      });
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 1,
          org_id: "org_1",
          name: "Warehouse",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 100,
          address: "1 Warehouse Rd, Ottawa, ON",
        },
      ]);
      mockDbClockInAt.mockResolvedValueOnce({
        id: 110,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T14:00:00.000Z"),
        clock_out: null,
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await clockInTool(caller, {
        site: "Head Office",
        latitude: 45.4215,
        longitude: -75.6972,
        accuracy: 5,
        timezone: "America/Edmonton",
      });

      expect(res.isError).toBeUndefined();
      expect(mockDbClockInAt).toHaveBeenCalledWith(
        "user_admin",
        "org_1",
        undefined,
        expect.objectContaining({ siteName: "Warehouse", accuracy: 5 }),
      );
    });

    it("returns organization location settings and sites via getLocationSettingsTool", async () => {
      mockDbGetLocationSettings.mockResolvedValueOnce({
        org_id: "org_1",
        capture_mode: "required",
        restrict_clock_in: true,
      });
      mockDbGetSites.mockResolvedValueOnce([
        {
          id: 1,
          org_id: "org_1",
          name: "Main Campus",
          address: "500 Main St",
          latitude: 45.4215,
          longitude: -75.6972,
          radius_meters: 200,
        },
      ]);

      const res = await getLocationSettingsTool(caller, { org_id: "org_1" });

      expect(res.isError).toBeUndefined();
      expect(res.data.settings).toEqual({
        capture_mode: "required",
        restrict_clock_in: true,
      });
      expect(res.data.sites).toHaveLength(1);
      expect(res.data.sites[0]).toMatchObject({
        name: "Main Campus",
        address: "500 Main St",
      });
      expect(res.summary).toContain("REQUIRED");
    });

    it("includes location in getClockStatus and whoIsWorking responses", async () => {
      mockDbGetActiveEntry.mockResolvedValueOnce({
        id: 201,
        user_id: "user_admin",
        org_id: "org_1",
        clock_in: new Date("2026-10-30T10:00:00.000Z"),
        clock_in_site_name: "Downtown Hub",
        clock_in_address: "100 Bay St, Toronto",
        clock_in_latitude: 43.6532,
        clock_in_longitude: -79.3832,
      });

      const statusRes = await getClockStatus(caller, {
        timezone: "America/Edmonton",
      });

      expect(statusRes.isError).toBeUndefined();
      expect(statusRes.data.is_clocked_in).toBe(true);
      expect(statusRes.data.active_entry.clock_in_location).toMatchObject({
        site_name: "Downtown Hub",
        address: "100 Bay St, Toronto",
      });
      expect(statusRes.summary).toContain("Downtown Hub (100 Bay St, Toronto)");
    });
  });
});

describe("custom punch times and add_time_entry are limited for non-admins", () => {
  const memberCaller = { userId: "user_worker", client: "Claude" };
  const adminCaller = { userId: "user_admin", client: "Claude" };
  const orgMembership = (role: string) => ({
    data: [
      {
        role,
        organization: {
          id: "org_1",
          name: "PatMac Org",
          slug: "patmac-org",
          membersCount: 2,
        },
      },
    ],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockDbGetLocationSettings.mockResolvedValue({
      org_id: "org_1",
      capture_mode: "off",
      restrict_clock_in: false,
    });
    mockDbFindOverlapping.mockResolvedValue([]);
    mockGetUserOrgMemberships.mockResolvedValue(orgMembership("org:member"));
    mockGetOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          publicUserData: {
            userId: "user_admin",
            firstName: "Patrick",
            lastName: "MacDonald",
            identifier: "patrick@patmac.ca",
          },
        },
        {
          role: "org:member",
          publicUserData: {
            userId: "user_worker",
            firstName: "Alex",
            lastName: "Smith",
            identifier: "alex@patmac.ca",
          },
        },
      ],
    });
  });

  const minutesFromNow = (m: number) =>
    new Date(Date.now() + m * 60_000).toISOString();

  it("forbids a member from backdating clock_in beyond the grace window", async () => {
    mockDbGetActiveEntry.mockResolvedValueOnce(null);

    const res = await clockInTool(memberCaller, {
      clock_in: minutesFromNow(-180),
    });

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(res.data.reason).toBe("custom_time_requires_admin");
    expect(mockDbClockInAt).not.toHaveBeenCalled();
  });

  it("lets a member nudge clock_in by a few minutes", async () => {
    mockDbGetActiveEntry.mockResolvedValueOnce(null);
    mockDbClockInAt.mockResolvedValueOnce({
      id: 201,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date(),
      clock_out: null,
      created_at: new Date(),
      updated_at: new Date(),
    });

    const res = await clockInTool(memberCaller, {
      clock_in: minutesFromNow(-5),
    });

    expect(res.isError).toBeUndefined();
    expect(mockDbClockInAt).toHaveBeenCalled();
  });

  it("forbids a member from extending clock_out into the future", async () => {
    mockDbGetActiveEntry.mockResolvedValueOnce({
      id: 202,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date(Date.now() - 4 * 3600_000),
    });

    const res = await clockOutTool(memberCaller, {
      clock_out: minutesFromNow(240),
    });

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("future_time");
    expect(mockDbClockOutAt).not.toHaveBeenCalled();
  });

  it("forbids a member from backdating clock_out beyond the grace window", async () => {
    mockDbGetActiveEntry.mockResolvedValueOnce({
      id: 203,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date(Date.now() - 10 * 3600_000),
    });

    const res = await clockOutTool(memberCaller, {
      clock_out: minutesFromNow(-120),
    });

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(mockDbClockOutAt).not.toHaveBeenCalled();
  });

  it("still lets an admin backdate clock_out but not into the future", async () => {
    mockGetUserOrgMemberships.mockResolvedValue(orgMembership("org:admin"));
    mockDbGetActiveEntry.mockResolvedValue({
      id: 204,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date(Date.now() - 10 * 3600_000),
    });
    mockDbClockOutAt.mockResolvedValueOnce({
      id: 204,
      user_id: "user_worker",
      org_id: "org_1",
      clock_in: new Date(Date.now() - 10 * 3600_000),
      clock_out: new Date(Date.now() - 2 * 3600_000),
      created_at: new Date(),
      updated_at: new Date(),
    });

    const ok = await clockOutTool(adminCaller, {
      member: "Alex",
      clock_out: minutesFromNow(-120),
    });
    expect(ok.isError).toBeUndefined();

    const future = await clockOutTool(adminCaller, {
      member: "Alex",
      clock_out: minutesFromNow(60),
    });
    expect(future.isError).toBe(true);
    expect(future.data.status).toBe("future_time");
  });

  it("forbids members from adding time entries, even for themselves", async () => {
    const res = await addTimeEntryTool(memberCaller, {
      entries: [{ date: "2026-11-01", hours_worked: 12 }],
    });

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("forbidden");
    expect(mockDbInsertTimeEntry).not.toHaveBeenCalled();
  });

  it("rejects admin add_time_entry for shifts in the future", async () => {
    mockGetUserOrgMemberships.mockResolvedValue(orgMembership("org:admin"));

    const res = await addTimeEntryTool(adminCaller, {
      member: "Alex",
      clock_in: minutesFromNow(60),
      clock_out: minutesFromNow(120),
    });

    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("future_time");
    expect(mockDbInsertTimeEntry).not.toHaveBeenCalled();
  });
});

describe("resolveMemberFromList never exposes the roster to non-admins", () => {
  const members = [
    {
      userId: "user_admin",
      name: "Patrick MacDonald",
      firstName: "Patrick",
      lastName: "MacDonald",
      email: "patrick@patmac.ca",
      role: "org:admin",
      isAdmin: true,
    },
    {
      userId: "user_worker",
      name: "Alex Smith",
      firstName: "Alex",
      lastName: "Smith",
      email: "alex@patmac.ca",
      role: "org:member",
      isAdmin: false,
    },
  ];

  it.each(["@", "zzzz", "patrick", "user_admin", "patrick@patmac.ca"])(
    "returns a bare forbidden for %s",
    (needle) => {
      const res = resolveMemberFromList(members, "user_worker", false, needle);
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.result.data).toEqual({ status: "forbidden" });
      expect(res.result.summary).not.toContain("@patmac.ca");
      expect(res.result.summary).not.toContain("user_admin");
    },
  );

  it.each(["Alex", "alex smith", "alex@patmac.ca", "me", "user_worker"])(
    "still resolves the member's own %s to themselves",
    (needle) => {
      const res = resolveMemberFromList(members, "user_worker", false, needle);
      expect(res.ok && res.member.userId).toBe("user_worker");
    },
  );

  it("still lists matches for admins", () => {
    const res = resolveMemberFromList(members, "user_admin", true, "@");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.result.data.status).toBe("ambiguous_member");
  });
});

describe("resolveOrg prefers exact matches and refuses ambiguous ones", () => {
  const memberships = [
    {
      role: "org:admin",
      organization: { id: "org_west", name: "Acme West", slug: "acme-west" },
    },
    {
      role: "org:admin",
      organization: { id: "org_acme", name: "Acme", slug: "acme-hq" },
    },
    {
      role: "org:member",
      organization: { id: "org_east", name: "Acme East", slug: "acme" },
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserOrgMemberships.mockResolvedValue({ data: memberships });
  });

  it.each([
    ["org_acme", "org_acme"],
    ["ORG_WEST", "org_west"],
    // Exact slug beats an exact name match on another org.
    ["acme", "org_east"],
    ["acme-hq", "org_acme"],
    // Exact name beats a substring match listed earlier.
    ["Acme West", "org_west"],
    // A single substring match is still accepted.
    ["east", "org_east"],
  ])("resolves %s to %s", async (needle, expected) => {
    const res = await resolveOrg("user_admin", needle);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.org.orgId).toBe(expected);
  });

  it("returns ambiguous_organization when a substring matches several orgs", async () => {
    const res = await resolveOrg("user_admin", "ac");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.result.isError).toBe(true);
    expect(res.result.data).toMatchObject({
      status: "ambiguous_organization",
      requested_org: "ac",
    });
    const orgs = (res.result.data as { organizations: { orgId: string }[] })
      .organizations;
    expect(orgs.map((o) => o.orgId).sort()).toEqual([
      "org_acme",
      "org_east",
      "org_west",
    ]);
  });

  it("returns ambiguous_organization when two orgs share an exact name", async () => {
    mockGetUserOrgMemberships.mockResolvedValue({
      data: [
        {
          role: "org:admin",
          organization: { id: "org_1", name: "Shop", slug: null },
        },
        {
          role: "org:admin",
          organization: { id: "org_2", name: "Shop", slug: null },
        },
      ],
    });
    const res = await resolveOrg("user_admin", "shop");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.result.data).toMatchObject({ status: "ambiguous_organization" });
  });

  it("still reports organization_not_found when nothing matches", async () => {
    const res = await resolveOrg("user_admin", "globex");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.result.data).toMatchObject({ status: "organization_not_found" });
  });
});

describe("invite_member limits", () => {
  const caller = { userId: "user_admin", client: "Claude" };
  const adminOf = (maxAllowedMemberships?: number) => ({
    data: [
      {
        role: "org:admin",
        organization: {
          id: "org_1",
          name: "PatMac Org",
          slug: "patmac-org",
          maxAllowedMemberships,
        },
      },
    ],
  });
  const member = (n: number) => ({
    role: "org:member",
    publicUserData: {
      userId: `user_${n}`,
      firstName: `M${n}`,
      lastName: null,
      identifier: `m${n}@patmac.ca`,
    },
  });
  const pending = (n: number) => ({
    id: `orginv_${n}`,
    emailAddress: `pending${n}@patmac.ca`,
    role: "org:member",
    status: "pending",
    createdAt: 0,
    updatedAt: 0,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ ok: true, remaining: 10 });
    mockGetUserOrgMemberships.mockResolvedValue(adminOf());
    mockGetOrgMemberships.mockResolvedValue({ data: [member(1)] });
    mockGetOrganizationInvitationList.mockResolvedValue({ data: [] });
    mockCreateOrganizationInvitation.mockImplementation(
      async ({ emailAddress }: { emailAddress: string }) => ({
        id: `orginv_${emailAddress}`,
        emailAddress,
        role: "org:member",
        status: "pending",
        createdAt: 0,
      }),
    );
  });

  it("caps the emails array in the input schema", () => {
    const emails = (n: number) =>
      Array.from({ length: n }, (_, i) => `p${i}@patmac.ca`);
    expect(
      inviteMemberInputSchema.safeParse({ emails: emails(20) }).success,
    ).toBe(true);
    expect(
      inviteMemberInputSchema.safeParse({ emails: emails(21) }).success,
    ).toBe(false);
    expect(
      inviteMemberInputSchema.safeParse({
        email: `${"a".repeat(250)}@x.ca`,
      }).success,
    ).toBe(false);
  });

  it("refuses more than 20 addresses even when the schema is skipped", async () => {
    const res = await inviteMemberTool(caller, {
      email: "extra@patmac.ca",
      emails: Array.from({ length: 20 }, (_, i) => `p${i}@patmac.ca`),
    });
    expect(res.isError).toBe(true);
    expect(res.data).toMatchObject({
      status: "too_many_invitations",
      max_per_request: 20,
      requested: 21,
    });
    expect(mockCreateOrganizationInvitation).not.toHaveBeenCalled();
  });

  it("refuses a batch that would exceed the cap once pending invitations are counted", async () => {
    mockGetUserOrgMemberships.mockResolvedValue(adminOf(4));
    mockGetOrganizationInvitationList.mockResolvedValue({
      data: [pending(1), pending(2)],
    });

    // 1 member + 2 pending + 2 new = 5 > 4
    const res = await inviteMemberTool(caller, {
      emails: ["a@patmac.ca", "b@patmac.ca"],
    });

    expect(res.isError).toBe(true);
    expect(res.data).toMatchObject({
      status: "membership_limit_reached",
      max_allowed: 4,
      members: 1,
      pending_invitations: 2,
      requested: 2,
      room: 1,
    });
    expect(mockCreateOrganizationInvitation).not.toHaveBeenCalled();
  });

  it("sends a batch that fits the cap, and treats a cap of 0 as unlimited", async () => {
    mockGetUserOrgMemberships.mockResolvedValue(adminOf(4));
    const fits = await inviteMemberTool(caller, {
      emails: ["a@patmac.ca", "b@patmac.ca", "c@patmac.ca"],
    });
    expect(fits.data.status).toBe("invited");
    expect(mockCreateOrganizationInvitation).toHaveBeenCalledTimes(3);

    mockGetUserOrgMemberships.mockResolvedValue(adminOf(0));
    const unlimited = await inviteMemberTool(caller, {
      emails: Array.from({ length: 10 }, (_, i) => `u${i}@patmac.ca`),
    });
    expect(unlimited.data.status).toBe("invited");
  });

  it("meters each invitation per org and stops at the limit", async () => {
    mockCheckRateLimit
      .mockResolvedValueOnce({ ok: true, remaining: 1 })
      .mockResolvedValue({ ok: false, retryAfterSeconds: 600 });

    const res = await inviteMemberTool(caller, {
      emails: ["a@patmac.ca", "b@patmac.ca", "c@patmac.ca"],
    });

    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "invite" }),
      "org_1",
    );
    expect(mockCreateOrganizationInvitation).toHaveBeenCalledTimes(1);
    expect(res.data.status).toBe("invited");
    expect(res.data.skipped).toEqual([
      { email_address: "b@patmac.ca", reason: "rate_limited" },
      { email_address: "c@patmac.ca", reason: "rate_limited" },
    ]);
    expect(res.summary).toContain("invitation limit reached");
  });

  it("reports rate_limited as an error when nothing could be sent", async () => {
    mockCheckRateLimit.mockResolvedValue({
      ok: false,
      retryAfterSeconds: 600,
    });
    const res = await inviteMemberTool(caller, { email: "a@patmac.ca" });
    expect(res.isError).toBe(true);
    expect(res.data.status).toBe("rate_limited");
    expect(mockCreateOrganizationInvitation).not.toHaveBeenCalled();
  });
});
