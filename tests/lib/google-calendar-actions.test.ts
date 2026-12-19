import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  protect: vi.fn(),
  getUserOauthAccessToken: vi.fn(),
  getUser: vi.fn(),
  updateUserMetadata: vi.fn(async () => ({})),
  getOrganization: vi.fn(async () => ({ name: "Acme" })),
  dbGetScheduledShiftById: vi.fn(),
  dbGetScheduledShifts: vi.fn(),
  write: vi.fn(),
  del: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: { protect: mocks.protect },
  clerkClient: vi.fn(async () => ({
    users: {
      getUserOauthAccessToken: mocks.getUserOauthAccessToken,
      getUser: mocks.getUser,
      updateUserMetadata: mocks.updateUserMetadata,
    },
    organizations: { getOrganization: mocks.getOrganization },
  })),
}));
vi.mock("@/lib/db", () => ({
  dbGetScheduledShiftById: mocks.dbGetScheduledShiftById,
  dbGetScheduledShifts: mocks.dbGetScheduledShifts,
}));
vi.mock("@/lib/google-calendar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google-calendar")>()),
  googleShiftEventId: (s: { id: number }) => `id${s.id}`,
  writeGoogleCalendarEvent: mocks.write,
  deleteGoogleCalendarEvent: mocks.del,
  revokeGoogleToken: mocks.revoke,
}));

import {
  addShiftsToGoogleCalendarAction,
  disconnectGoogleCalendarAction,
  googleCalendarConnectedAction,
  googleCalendarSyncStatusAction,
  stopGoogleCalendarSyncAction,
} from "@/lib/google-calendar-actions";
import { GOOGLE_CALENDAR_SCOPE } from "@/lib/google-calendar-scope";
import { SCHEDULING_UPGRADE_REASON } from "@/lib/plan-features";

const shift = (id: number, user_id = "user_1") => ({
  id,
  org_id: "org_1",
  user_id,
  shift_start: new Date("2026-01-05T09:00:00Z"),
  shift_end: new Date("2026-01-05T17:00:00Z"),
  note: null,
  created_by: "admin",
});

function session({
  role = "org:member",
  scheduling = true,
  userId = "user_1" as string | null,
} = {}) {
  mocks.protect.mockResolvedValue({
    userId,
    orgId: "org_1",
    orgRole: role,
    has: () => scheduling,
  });
}

const calendarToken = {
  data: [
    { token: "basic", scopes: ["openid"] },
    { token: "cal", scopes: ["openid", GOOGLE_CALENDAR_SCOPE] },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  session();
  mocks.dbGetScheduledShiftById.mockImplementation(async (id: number) =>
    id === 404 ? undefined : shift(id, id >= 100 ? "user_2" : "user_1"),
  );
  mocks.getUserOauthAccessToken.mockResolvedValue(calendarToken);
  mocks.write.mockResolvedValue({ ok: true, outcome: "added" });
});

describe("addShiftsToGoogleCalendarAction", () => {
  it("rejects a signed-out request", async () => {
    session({ userId: null });
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "error",
      error: "Unauthorized",
    });
  });

  it("needs Scheduling", async () => {
    session({ scheduling: false });
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "error",
      error: SCHEDULING_UPGRADE_REASON,
    });
  });

  it.each([[[]], [[1.5]], [Array.from({ length: 61 }, (_, i) => i + 1)]])(
    "rejects a bad list of shifts",
    async (ids) => {
      expect(await addShiftsToGoogleCalendarAction(ids)).toEqual({
        status: "error",
        error: "Pick between 1 and 60 shifts",
      });
    },
  );

  it("only lets members add their own shifts", async () => {
    expect(await addShiftsToGoogleCalendarAction([100, 404])).toEqual({
      status: "error",
      error: "Shift not found",
    });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("asks to connect without a calendar token", async () => {
    mocks.getUserOauthAccessToken.mockResolvedValue({
      data: [{ token: "basic", scopes: ["openid"] }, { token: "none" }],
    });
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "connect",
    });
  });

  it("asks to connect when Clerk has no Google account", async () => {
    mocks.getUserOauthAccessToken.mockRejectedValue(new Error("404"));
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "connect",
    });
  });

  it("adds and updates the member's shifts, once each", async () => {
    mocks.write
      .mockResolvedValueOnce({ ok: true, outcome: "added" })
      .mockResolvedValueOnce({ ok: true, outcome: "updated" });
    expect(await addShiftsToGoogleCalendarAction([1, 2, 2])).toEqual({
      status: "ok",
      added: 1,
      updated: 1,
    });
    expect(mocks.write).toHaveBeenCalledTimes(2);
    const [token, event, id] = mocks.write.mock.calls[0];
    expect(token).toBe("cal");
    expect(event.title).toBe("Shift · Acme");
    expect(id).toBe("id1");
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("titles another member's shift with their name for admins", async () => {
    session({ role: "org:admin" });
    mocks.getUser.mockImplementation(async (id: string) =>
      id === "user_2" ? { firstName: "Alex", lastName: null } : null,
    );
    mocks.dbGetScheduledShiftById.mockImplementation(async (id: number) =>
      shift(id, id === 103 ? "user_3" : "user_2"),
    );
    await addShiftsToGoogleCalendarAction([101, 102, 103]);
    const titles = mocks.write.mock.calls.map(([, event]) => event.title);
    expect(titles).toEqual([
      "Alex: Shift · Acme",
      "Alex: Shift · Acme",
      "Shift · Acme",
    ]);
    expect(mocks.getUser).toHaveBeenCalledTimes(2);
  });

  it("handles a failed name lookup", async () => {
    session({ role: "org:admin" });
    mocks.getUser.mockRejectedValue(new Error("gone"));
    await addShiftsToGoogleCalendarAction([100]);
    expect(mocks.write.mock.calls[0][1].title).toBe("Shift · Acme");
  });

  it("asks to reconnect when Google rejects the token", async () => {
    mocks.write.mockResolvedValue({ ok: false, failure: "reconnect" });
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "connect",
    });
  });

  it("explains a Calendar API that isn't turned on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.write.mockResolvedValue({ ok: false, failure: "api_disabled" });
    const res = await addShiftsToGoogleCalendarAction([1]);
    expect(res).toMatchObject({ status: "error", failure: "api_disabled" });
  });

  it("reports a write that throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.write.mockRejectedValue(new Error("network"));
    expect(await addShiftsToGoogleCalendarAction([1])).toEqual({
      status: "error",
      error: "Google Calendar didn't accept the shift. Try again.",
      failure: "failed",
    });
  });

  it("falls back to Clock Out when the org name can't be read", async () => {
    session();
    mocks.dbGetScheduledShiftById.mockResolvedValue(shift(1));
    mocks.getUserOauthAccessToken.mockResolvedValue({
      data: [{ token: "tok", scopes: [GOOGLE_CALENDAR_SCOPE] }],
    });
    mocks.write.mockResolvedValue({ ok: true, outcome: "added" });
    mocks.getOrganization.mockRejectedValueOnce(new Error("clerk down"));
    await addShiftsToGoogleCalendarAction([1]);
    expect(mocks.write.mock.calls.at(-1)?.[1].title).toBe("Shift · Clock Out");
    expect(mocks.getOrganization).toHaveBeenCalledWith({
      organizationId: "org_1",
    });
  });

  it("sets Blueberry colorId for Alpine Gasses and omits it for other orgs", async () => {
    mocks.getOrganization.mockResolvedValueOnce({ name: "Alpine Gasses" });
    await addShiftsToGoogleCalendarAction([1]);
    expect(mocks.write.mock.calls[0][1].colorId).toBe("9");

    mocks.write.mockClear();
    mocks.getOrganization.mockResolvedValueOnce({ name: "Acme" });
    await addShiftsToGoogleCalendarAction([1]);
    expect(mocks.write.mock.calls[0][1].colorId).toBeUndefined();
  });
});

describe("googleCalendarConnectedAction", () => {
  it("is true only with a calendar-scoped token", async () => {
    await expect(googleCalendarConnectedAction()).resolves.toBe(true);
    mocks.getUserOauthAccessToken.mockResolvedValue({
      data: [{ token: "basic", scopes: ["openid"] }],
    });
    await expect(googleCalendarConnectedAction()).resolves.toBe(false);
  });
});

describe("calendar sync setting", () => {
  const syncOn = (on: boolean) => ({
    privateMetadata: { googleCalendarSync: on || null },
  });

  it("turns sync on once shifts are added", async () => {
    await addShiftsToGoogleCalendarAction([1]);
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith(
      "user_1",
      syncOn(true),
    );
  });

  it("leaves sync alone when the add fails", async () => {
    mocks.write.mockResolvedValue({ ok: false, failure: "failed" });
    await addShiftsToGoogleCalendarAction([1]);
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
  });

  it("still reports the add when the setting can't be saved", async () => {
    mocks.updateUserMetadata.mockRejectedValueOnce(new Error("down"));
    await expect(addShiftsToGoogleCalendarAction([1])).resolves.toMatchObject({
      status: "ok",
    });
  });

  it("turns sync off on disconnect, even without a calendar token", async () => {
    mocks.getUserOauthAccessToken.mockResolvedValue({ data: [] });
    await disconnectGoogleCalendarAction();
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith(
      "user_1",
      syncOn(false),
    );
  });

  it("turns sync off when the user turns down calendar access", async () => {
    await stopGoogleCalendarSyncAction();
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith(
      "user_1",
      syncOn(false),
    );
    vi.clearAllMocks();
    session({ userId: null });
    await stopGoogleCalendarSyncAction();
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
  });
});

describe("googleCalendarSyncStatusAction", () => {
  const metadata = (privateMetadata: Record<string, unknown>) =>
    mocks.getUser.mockResolvedValue({ privateMetadata });

  it("is off when the user never turned sync on", async () => {
    metadata({});
    await expect(googleCalendarSyncStatusAction()).resolves.toBe("off");
    expect(mocks.getUserOauthAccessToken).not.toHaveBeenCalled();
  });

  it("is connected while the token has calendar access", async () => {
    metadata({ googleCalendarSync: true });
    await expect(googleCalendarSyncStatusAction()).resolves.toBe("connected");
  });

  it("is lost when signing in again dropped calendar access", async () => {
    metadata({ googleCalendarSync: true });
    mocks.getUserOauthAccessToken.mockResolvedValue({
      data: [{ token: "basic", scopes: ["openid"] }],
    });
    await expect(googleCalendarSyncStatusAction()).resolves.toBe("lost");
  });

  it("is off when signed out or Clerk can't be reached", async () => {
    session({ userId: null });
    await expect(googleCalendarSyncStatusAction()).resolves.toBe("off");
    session();
    mocks.getUser.mockRejectedValue(new Error("down"));
    await expect(googleCalendarSyncStatusAction()).resolves.toBe("off");
  });
});

describe("disconnectGoogleCalendarAction", () => {
  it("removes the user's upcoming shifts and revokes access", async () => {
    mocks.dbGetScheduledShifts.mockResolvedValue([shift(1), shift(2)]);
    mocks.del.mockResolvedValue(true);
    mocks.revoke.mockResolvedValue(true);
    await expect(disconnectGoogleCalendarAction()).resolves.toEqual({
      status: "ok",
      removed: 2,
    });
    expect(mocks.dbGetScheduledShifts.mock.calls[0].slice(0, 2)).toEqual([
      "org_1",
      "user_1",
    ]);
    expect(mocks.del).toHaveBeenCalledWith("cal", "id1");
    expect(mocks.del).toHaveBeenCalledWith("cal", "id2");
    expect(mocks.revoke).toHaveBeenCalledWith("cal");
  });

  it("can keep the events and only revoke access", async () => {
    mocks.revoke.mockResolvedValue(true);
    await expect(disconnectGoogleCalendarAction(false)).resolves.toEqual({
      status: "ok",
      removed: 0,
    });
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("does nothing when calendar access was never allowed", async () => {
    mocks.getUserOauthAccessToken.mockResolvedValue({ data: [] });
    await expect(disconnectGoogleCalendarAction()).resolves.toEqual({
      status: "ok",
      removed: 0,
    });
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it("rejects a signed-out caller", async () => {
    session({ userId: null });
    await expect(disconnectGoogleCalendarAction()).resolves.toEqual({
      status: "error",
      error: "Unauthorized",
    });
    await expect(googleCalendarConnectedAction()).resolves.toBe(false);
  });

  it("still revokes when shifts can't be loaded or removed", async () => {
    mocks.dbGetScheduledShifts.mockRejectedValueOnce(new Error("db"));
    mocks.revoke.mockResolvedValue(true);
    await expect(disconnectGoogleCalendarAction()).resolves.toEqual({
      status: "ok",
      removed: 0,
    });
    mocks.dbGetScheduledShifts.mockResolvedValue([shift(1), shift(2)]);
    mocks.del.mockRejectedValueOnce(new Error("net")).mockResolvedValue(true);
    await expect(disconnectGoogleCalendarAction()).resolves.toEqual({
      status: "ok",
      removed: 1,
    });
    expect(mocks.revoke).toHaveBeenCalledTimes(2);
  });

  it("reports a revoke that can't reach Google", async () => {
    mocks.dbGetScheduledShifts.mockResolvedValue([]);
    mocks.revoke.mockRejectedValue(new Error("net"));
    expect((await disconnectGoogleCalendarAction()).status).toBe("error");
  });

  it("reports a failed revoke", async () => {
    mocks.dbGetScheduledShifts.mockResolvedValue([]);
    mocks.revoke.mockResolvedValue(false);
    const res = await disconnectGoogleCalendarAction();
    expect(res.status).toBe("error");
  });
});
