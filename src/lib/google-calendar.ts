import { createHash } from "node:crypto";
import { clerkClient } from "@clerk/nextjs/server";
import {
  type CalendarShiftEvent,
  shiftToCalendarEvent,
} from "./calendar-export";
import { GOOGLE_CALENDAR_SCOPE } from "./google-calendar-scope";
import type { ScheduledShift } from "./types";

/**
 * Puts shifts straight onto the user's own Google Calendar through the
 * Calendar API, with the Google access token Clerk holds for their linked
 * Google account. Unlike a "new event" link, nothing depends on the Google
 * Calendar app picking up the link's details, so it works the same on phones
 * and computers.
 */

const EVENTS_URL =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/**
 * A stable Google event id per shift, so adding a shift again updates its
 * event instead of duplicating it. Google ids allow only 0-9 and a-v; hex
 * fits.
 */
export const googleShiftEventId = (
  shift: Pick<ScheduledShift, "id" | "org_id">,
) =>
  `clockout${createHash("sha256")
    .update(`${shift.org_id}:${shift.id}`)
    .digest("hex")
    .slice(0, 40)}`;

export type GoogleCalendarFailure =
  /** The token is gone, expired or lacks the calendar scope. */
  | "reconnect"
  /** The Calendar API isn't turned on for the app's Google Cloud project. */
  | "api_disabled"
  /** Google's rate limit, still hit after backing off. */
  | "rate_limited"
  | "failed";

export type GoogleCalendarWrite =
  | { ok: true; outcome: "added" | "updated" }
  | { ok: false; failure: GoogleCalendarFailure };

/** Google Calendar event color id for Blueberry (dark blue). */
export const GOOGLE_CALENDAR_BLUEBERRY_COLOR_ID = "9";

/**
 * Per-org Google Calendar event colorId defaults, keyed by normalized org name.
 * Orgs not listed here keep the user's primary calendar default color.
 */
const ORG_DEFAULT_CALENDAR_COLORS: Readonly<Record<string, string>> = {
  "alpine gasses": GOOGLE_CALENDAR_BLUEBERRY_COLOR_ID,
};

/** Returns the default Google Calendar colorId for an organization, if any. */
export function googleCalendarColorForOrg(
  orgName?: string | null,
): string | undefined {
  const key = orgName?.trim().toLowerCase();
  return key ? ORG_DEFAULT_CALENDAR_COLORS[key] : undefined;
}

/** Converts a shift into a Google Calendar event, applying any org colorId. */
export function toGoogleCalendarEvent(
  shift: ScheduledShift,
  memberName?: string,
  orgName?: string | null,
): CalendarShiftEvent {
  const colorId = googleCalendarColorForOrg(orgName);
  return {
    ...shiftToCalendarEvent(shift, memberName, orgName),
    ...(colorId ? { colorId } : {}),
  };
}

const eventBody = (event: CalendarShiftEvent, id: string) => ({
  id,
  summary: event.title,
  description: event.description,
  // Updates are a PUT (a full replace), so a cleared location goes away too.
  ...(event.location ? { location: event.location } : {}),
  // Sent on both POST and PUT so schedule updates preserve the event color.
  ...(event.colorId ? { colorId: event.colorId } : {}),
  start: { dateTime: event.start.toISOString() },
  end: { dateTime: event.end.toISOString() },
  // Brings back an event the user deleted when the shift is added again.
  status: "confirmed",
});

const RATE_LIMIT_REASON =
  /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/;

/**
 * Waits before each retry of a rate-limited request, as Google asks
 * (exponential backoff). Tests swap these for zero.
 */
export const RATE_LIMIT_RETRY_MS = [1_000, 2_000, 4_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function isRateLimited(res: Response) {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  const body = await res
    .clone()
    .text()
    .catch(() => "");
  return RATE_LIMIT_REASON.test(body);
}

/** A Calendar API request, retried with backoff while Google rate-limits it. */
async function calendarFetch(url: string, init: RequestInit) {
  let res = await fetch(url, init);
  for (const delay of RATE_LIMIT_RETRY_MS) {
    if (!(await isRateLimited(res))) return res;
    await sleep(delay);
    res = await fetch(url, init);
  }
  return res;
}

async function failureFor(res: Response): Promise<GoogleCalendarFailure> {
  const body = await res.text().catch(() => "");
  // Google's own reason, so a failed write can be told apart in the logs.
  console.warn(
    `[Google Calendar] Google answered ${res.status}: ${body.slice(0, 500)}`,
  );
  if (res.status === 401) return "reconnect";
  if (res.status === 429) return "rate_limited";
  if (res.status === 403) {
    if (RATE_LIMIT_REASON.test(body)) return "rate_limited";
    if (/accessNotConfigured|SERVICE_DISABLED/.test(body)) {
      return "api_disabled";
    }
    if (/insufficient/i.test(body)) return "reconnect";
  }
  return "failed";
}

/** Adds the shift's event, or updates it if it is already on the calendar. */
export async function writeGoogleCalendarEvent(
  accessToken: string,
  event: CalendarShiftEvent,
  id: string,
): Promise<GoogleCalendarWrite> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  const body = JSON.stringify(eventBody(event, id));

  const created = await calendarFetch(EVENTS_URL, {
    method: "POST",
    headers,
    body,
  });
  if (created.ok) return { ok: true, outcome: "added" };
  // 409: an event with this id exists (even one the user deleted).
  if (created.status !== 409) {
    return { ok: false, failure: await failureFor(created) };
  }

  const updated = await calendarFetch(`${EVENTS_URL}/${id}`, {
    method: "PUT",
    headers,
    body,
  });
  if (updated.ok) return { ok: true, outcome: "updated" };
  return { ok: false, failure: await failureFor(updated) };
}

/** The user's Google token, if they linked Google with calendar access. */
export async function googleCalendarToken(
  userId: string,
): Promise<string | null> {
  const client = await clerkClient();
  const tokens = await client.users
    .getUserOauthAccessToken(userId, "google")
    .catch((error) => {
      console.warn(
        `[Google Calendar] Couldn't get a Google token for ${userId}:`,
        error,
      );
      return null;
    });
  const token = tokens?.data.find((t) =>
    t.scopes?.includes(GOOGLE_CALENDAR_SCOPE),
  );
  if (tokens && !token) {
    console.warn(
      `[Google Calendar] ${userId} has no Google token with calendar access (${tokens.data.length} Google tokens)`,
    );
  }
  return token?.token ?? null;
}

/** The org's name for event titles, or undefined if Clerk can't say. */
export async function organizationName(
  orgId: string,
): Promise<string | undefined> {
  const client = await clerkClient();
  const org = await client.organizations
    .getOrganization({ organizationId: orgId })
    .catch(() => null);
  return org?.name || undefined;
}

/** Removes the shift's event; one that's already gone counts as removed. */
export async function deleteGoogleCalendarEvent(
  accessToken: string,
  id: string,
): Promise<boolean> {
  const res = await fetch(`${EVENTS_URL}/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return res.ok || res.status === 404 || res.status === 410;
}

/**
 * Revokes Clock Out's Google access for this token, so Google Calendar stops
 * accepting writes from us until the user allows access again. An already
 * revoked or expired token counts as revoked.
 */
export async function revokeGoogleToken(accessToken: string): Promise<boolean> {
  const res = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: accessToken }).toString(),
  });
  return res.ok || res.status === 400;
}

/**
 * Keeps a member's Google Calendar in step when an admin adds, moves or
 * cancels one of their shifts. Only for members who allowed calendar access
 * (by tapping a Google Calendar button); does nothing for anyone else.
 */
export async function mirrorShiftToGoogleCalendar(
  change: "added" | "changed" | "removed",
  shift: ScheduledShift,
) {
  const token = await googleCalendarToken(shift.user_id);
  if (!token) return;
  const id = googleShiftEventId(shift);
  if (change === "removed") {
    if (!(await deleteGoogleCalendarEvent(token, id))) {
      console.error("[Google Calendar] Couldn't remove a cancelled shift");
    }
    return;
  }
  const write = await writeGoogleCalendarEvent(
    token,
    toGoogleCalendarEvent(
      shift,
      undefined,
      await organizationName(shift.org_id),
    ),
    id,
  );
  if (!write.ok) {
    console.error("[Google Calendar] Couldn't update a shift:", write.failure);
  }
}
