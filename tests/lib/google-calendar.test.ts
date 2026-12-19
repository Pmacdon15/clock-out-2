import { afterEach, describe, expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => ({
  getToken: vi.fn(),
  getOrganization: vi.fn(async () => ({ name: "Acme" })),
}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: vi.fn(async () => ({
    users: { getUserOauthAccessToken: clerk.getToken },
    organizations: { getOrganization: clerk.getOrganization },
  })),
}));

import {
  deleteGoogleCalendarEvent,
  GOOGLE_CALENDAR_BLUEBERRY_COLOR_ID,
  googleCalendarColorForOrg,
  googleCalendarToken,
  googleShiftEventId,
  mirrorShiftToGoogleCalendar,
  RATE_LIMIT_RETRY_MS,
  revokeGoogleToken,
  toGoogleCalendarEvent,
  writeGoogleCalendarEvent,
} from "@/lib/google-calendar";

// No real waiting between rate-limit retries.
RATE_LIMIT_RETRY_MS.splice(0, RATE_LIMIT_RETRY_MS.length, 0, 0, 0);

import { GOOGLE_CALENDAR_SCOPE } from "@/lib/google-calendar-scope";

const event = {
  uid: "u",
  title: "Shift · Clock Out",
  description: "Scheduled in Clock Out.",
  start: new Date("2026-01-05T09:00:00Z"),
  end: new Date("2026-01-05T17:00:00Z"),
};

const res = (status: number, body = "") => new Response(body, { status });

afterEach(() => vi.unstubAllGlobals());

function stubFetch(...responses: Response[]) {
  const fetch = vi.fn();
  for (const r of responses) fetch.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("googleShiftEventId", () => {
  it("is stable, distinct and only uses Google's allowed characters", () => {
    const a = googleShiftEventId({ id: 1, org_id: "org_1" });
    expect(a).toBe(googleShiftEventId({ id: 1, org_id: "org_1" }));
    expect(a).not.toBe(googleShiftEventId({ id: 2, org_id: "org_1" }));
    expect(a).toMatch(/^[a-v0-9]{5,1024}$/);
  });
});

describe("writeGoogleCalendarEvent", () => {
  it("creates the event on the primary calendar", async () => {
    const fetch = stubFetch(res(200, "{}"));
    expect(await writeGoogleCalendarEvent("tok", event, "abc123")).toEqual({
      ok: true,
      outcome: "added",
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    );
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body)).toEqual({
      id: "abc123",
      summary: "Shift · Clock Out",
      description: "Scheduled in Clock Out.",
      start: { dateTime: "2026-01-05T09:00:00.000Z" },
      end: { dateTime: "2026-01-05T17:00:00.000Z" },
      status: "confirmed",
    });
  });

  it("sends the shift's location when it has one", async () => {
    const fetch = stubFetch(res(200, "{}"));
    await writeGoogleCalendarEvent(
      "tok",
      { ...event, location: "Warehouse, 1 King St" },
      "abc123",
    );
    expect(JSON.parse(fetch.mock.calls[0][1].body).location).toBe(
      "Warehouse, 1 King St",
    );
  });

  it("sends colorId on both create and update when provided", async () => {
    const fetch = stubFetch(res(409), res(200, "{}"));
    expect(
      await writeGoogleCalendarEvent(
        "tok",
        { ...event, colorId: GOOGLE_CALENDAR_BLUEBERRY_COLOR_ID },
        "abc123",
      ),
    ).toEqual({
      ok: true,
      outcome: "updated",
    });
    expect(JSON.parse(fetch.mock.calls[0][1].body).colorId).toBe("9");
    expect(JSON.parse(fetch.mock.calls[1][1].body).colorId).toBe("9");
  });

  it("updates the event when it already exists", async () => {
    const fetch = stubFetch(res(409), res(200, "{}"));
    expect(await writeGoogleCalendarEvent("tok", event, "abc123")).toEqual({
      ok: true,
      outcome: "updated",
    });
    expect(fetch.mock.calls[1][0]).toMatch(/\/events\/abc123$/);
    expect(fetch.mock.calls[1][1].method).toBe("PUT");
  });

  it("reports a failed update", async () => {
    stubFetch(res(409), res(500));
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: false,
      failure: "failed",
    });
  });

  it.each([
    [res(401), "reconnect"],
    [res(403, '{"reason":"insufficientPermissions"}'), "reconnect"],
    [res(403, '{"reason":"accessNotConfigured"}'), "api_disabled"],
    [res(403, "SERVICE_DISABLED"), "api_disabled"],
    [res(400), "failed"],
  ])("maps an error response to %#", async (response, failure) => {
    stubFetch(response);
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: false,
      failure,
    });
  });

  const rateLimited = () =>
    res(
      403,
      '{"error":{"errors":[{"domain":"usageLimits","reason":"rateLimitExceeded"}],"code":403}}',
    );

  it("retries a rate-limited write until Google accepts it", async () => {
    const fetch = stubFetch(rateLimited(), res(429), res(200));
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: true,
      outcome: "added",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("retries a rate-limited update too", async () => {
    const fetch = stubFetch(res(409), rateLimited(), res(200));
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: true,
      outcome: "updated",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("reports a rate limit that outlasts the retries", async () => {
    const fetch = stubFetch(
      rateLimited(),
      rateLimited(),
      res(429),
      rateLimited(),
    );
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: false,
      failure: "rate_limited",
    });
    expect(fetch).toHaveBeenCalledTimes(1 + RATE_LIMIT_RETRY_MS.length);
  });

  it("reports a 429 that outlasts the retries", async () => {
    stubFetch(res(429), res(429), res(429), res(429));
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: false,
      failure: "rate_limited",
    });
  });

  it("doesn't retry other refusals", async () => {
    const fetch = stubFetch(res(403, '{"reason":"insufficientPermissions"}'));
    await writeGoogleCalendarEvent("tok", event, "x");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("treats an unreadable 403 body as a plain failure", async () => {
    const broken = res(403);
    vi.spyOn(broken, "text").mockRejectedValue(new Error("boom"));
    // The rate-limit check reads a copy of the body; that read fails too.
    const copy = res(403);
    vi.spyOn(copy, "text").mockRejectedValue(new Error("boom"));
    vi.spyOn(broken, "clone").mockReturnValue(copy);
    const fetch = stubFetch(broken);
    expect(await writeGoogleCalendarEvent("tok", event, "x")).toEqual({
      ok: false,
      failure: "failed",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const shift = {
  id: 7,
  org_id: "org_1",
  user_id: "user_1",
  shift_start: new Date("2026-01-05T09:00:00Z"),
  shift_end: new Date("2026-01-05T17:00:00Z"),
  note: null,
  created_by: "admin_1",
};
const withCalendar = {
  data: [{ token: "tok", scopes: ["email", GOOGLE_CALENDAR_SCOPE] }],
};

describe("googleCalendarToken", () => {
  it("only returns a token that allows calendar access", async () => {
    clerk.getToken.mockResolvedValueOnce(withCalendar);
    await expect(googleCalendarToken("user_1")).resolves.toBe("tok");
    expect(clerk.getToken).toHaveBeenCalledWith("user_1", "google");
    clerk.getToken.mockResolvedValueOnce({
      data: [{ token: "t", scopes: [] }],
    });
    await expect(googleCalendarToken("user_1")).resolves.toBeNull();
    clerk.getToken.mockRejectedValueOnce(new Error("no account"));
    await expect(googleCalendarToken("user_1")).resolves.toBeNull();
  });
});

describe("deleteGoogleCalendarEvent", () => {
  it("treats an event that's already gone as removed", async () => {
    const fetch = stubFetch(res(200), res(410), res(404), res(500));
    expect(await deleteGoogleCalendarEvent("tok", "abc")).toBe(true);
    expect(await deleteGoogleCalendarEvent("tok", "abc")).toBe(true);
    expect(await deleteGoogleCalendarEvent("tok", "abc")).toBe(true);
    expect(await deleteGoogleCalendarEvent("tok", "abc")).toBe(false);
    expect(fetch.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events/abc",
    );
    expect(fetch.mock.calls[0][1].method).toBe("DELETE");
  });
});

describe("mirrorShiftToGoogleCalendar", () => {
  it("leaves members who never allowed calendar access alone", async () => {
    clerk.getToken.mockResolvedValueOnce({ data: [] });
    const fetch = stubFetch();
    await mirrorShiftToGoogleCalendar("added", shift);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("adds or updates the event for a new or moved shift", async () => {
    clerk.getToken.mockResolvedValue(withCalendar);
    const fetch = stubFetch(res(200, "{}"), res(409), res(200, "{}"));
    await mirrorShiftToGoogleCalendar("added", shift);
    await mirrorShiftToGoogleCalendar("changed", shift);
    expect(fetch.mock.calls.map((c) => c[1].method)).toEqual([
      "POST",
      "POST",
      "PUT",
    ]);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.id).toBe(googleShiftEventId(shift));
    expect(body.summary).toBe("Shift · Acme");
    expect(body.colorId).toBeUndefined();
  });

  it("applies Blueberry colorId on create and update for Alpine Gasses", async () => {
    clerk.getToken.mockResolvedValue(withCalendar);
    clerk.getOrganization.mockResolvedValueOnce({ name: "Alpine Gasses" });
    clerk.getOrganization.mockResolvedValueOnce({ name: "Alpine Gasses" });
    const fetch = stubFetch(res(200, "{}"), res(409), res(200, "{}"));
    await mirrorShiftToGoogleCalendar("added", shift);
    await mirrorShiftToGoogleCalendar("changed", shift);
    expect(JSON.parse(fetch.mock.calls[0][1].body).colorId).toBe("9");
    expect(JSON.parse(fetch.mock.calls[1][1].body).colorId).toBe("9");
    expect(JSON.parse(fetch.mock.calls[2][1].body).colorId).toBe("9");
  });

  it("removes the event for a cancelled shift", async () => {
    clerk.getToken.mockResolvedValue(withCalendar);
    const fetch = stubFetch(res(200));
    await mirrorShiftToGoogleCalendar("removed", shift);
    expect(fetch.mock.calls[0][0]).toMatch(
      new RegExp(`/events/${googleShiftEventId(shift)}$`),
    );
  });

  it("logs a write or delete Google refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    clerk.getToken.mockResolvedValue(withCalendar);
    stubFetch(res(500), res(500));
    await mirrorShiftToGoogleCalendar("added", shift);
    await mirrorShiftToGoogleCalendar("removed", shift);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});

describe("revokeGoogleToken", () => {
  it("revokes the token, counting an already dead one as revoked", async () => {
    const fetch = stubFetch(res(200), res(400), res(500));
    expect(await revokeGoogleToken("tok")).toBe(true);
    expect(await revokeGoogleToken("tok")).toBe(true);
    expect(await revokeGoogleToken("tok")).toBe(false);
    expect(fetch.mock.calls[0][0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(fetch.mock.calls[0][1].method).toBe("POST");
    expect(fetch.mock.calls[0][1].body).toBe("token=tok");
  });
});

describe("googleCalendarColorForOrg", () => {
  it("maps Alpine Gasses to Blueberry (9) regardless of case or padding", () => {
    expect(googleCalendarColorForOrg("Alpine Gasses")).toBe("9");
    expect(googleCalendarColorForOrg("  alpine gasses  ")).toBe("9");
  });

  it("leaves other or missing organizations without a colorId override", () => {
    expect(googleCalendarColorForOrg("Acme")).toBeUndefined();
    expect(googleCalendarColorForOrg(null)).toBeUndefined();
    expect(googleCalendarColorForOrg(undefined)).toBeUndefined();
  });
});

describe("toGoogleCalendarEvent", () => {
  it("includes colorId only when the organization has a configured color", () => {
    expect(
      toGoogleCalendarEvent(shift, undefined, "Alpine Gasses").colorId,
    ).toBe("9");
    expect(
      toGoogleCalendarEvent(shift, undefined, "Acme").colorId,
    ).toBeUndefined();
  });
});
