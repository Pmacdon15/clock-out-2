import { shiftLocationText } from "./shift-location";
import type { ScheduledShift } from "./types";

/**
 * Putting scheduled shifts on the user's own calendar straight from the app,
 * without going through the AI: "add event" links for one shift, and the
 * iCalendar text the subscription feed (see calendar-feed.ts) serves.
 */

export type CalendarShiftEvent = {
  uid: string;
  title: string;
  description: string;
  /** Where the shift is, when it has a location. */
  location?: string;
  /** Optional Google Calendar event color id (1-11), e.g. "9" for Blueberry. */
  colorId?: string;
  start: Date;
  end: Date;
};

/** "Shift · Acme Coffee", or "Shift · Clock Out" when the org name is unknown. */
export const shiftTitle = (orgName?: string | null, memberName?: string) =>
  `${memberName ? `${memberName}: ` : ""}Shift · ${orgName?.trim() || "Clock Out"}`;

/** A stable id per shift, so re-importing a shift updates it instead of duplicating it. */
export const shiftEventUid = (shift: Pick<ScheduledShift, "id" | "org_id">) =>
  `clockout-${shift.org_id}-shift-${shift.id}@clockout`;

export function shiftToCalendarEvent(
  shift: ScheduledShift,
  memberName?: string,
  orgName?: string | null,
): CalendarShiftEvent {
  return {
    uid: shiftEventUid(shift),
    title: shiftTitle(orgName, memberName),
    description: [
      ...(shift.note ? [shift.note, ""] : []),
      memberName
        ? `Scheduled in Clock Out for ${memberName}.`
        : "Scheduled in Clock Out.",
    ].join("\n"),
    ...locationField(shift),
    start: new Date(shift.shift_start),
    end: new Date(shift.shift_end),
  };
}

function locationField(shift: ScheduledShift): { location?: string } {
  const location = shiftLocationText(shift);
  return location ? { location } : {};
}

/** UTC in the compact iCalendar / Google form: 20260105T090000Z. */
export const formatUtcStamp = (date: Date) =>
  `${date.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

/** A Google Calendar link that opens a prefilled "new event" page. */
export function googleCalendarUrl(event: CalendarShiftEvent): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${formatUtcStamp(event.start)}/${formatUtcStamp(event.end)}`,
    details: event.description,
    ...(event.location ? { location: event.location } : {}),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** An Outlook.com link that opens a prefilled "new event" page. */
export function outlookCalendarUrl(event: CalendarShiftEvent): string {
  const params = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: event.title,
    startdt: event.start.toISOString(),
    enddt: event.end.toISOString(),
    body: event.description,
    ...(event.location ? { location: event.location } : {}),
  });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}

/** Control characters other than tab, CR and LF: never valid in TEXT. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
const ICS_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Escapes text for an iCalendar TEXT value (RFC 5545 §3.3.11). Every line
 * break, a lone CR included, becomes "\n", so a shift note or location can
 * never start a new property line in the feed.
 */
export const escapeIcsText = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(ICS_CONTROL_CHARS, "");

/** Folds a content line to at most 75 octets (RFC 5545 §3.1). */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const charSize = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + charSize > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += charSize;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/** An iCalendar file with one VEVENT per shift. */
export function buildIcsCalendar(
  events: CalendarShiftEvent[],
  now: Date = new Date(),
  name = "Clock Out shifts",
): string {
  const stamp = formatUtcStamp(now);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Clock Out//Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(name)}`,
    // Ask subscribed apps to check for changes every hour.
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...events.flatMap((event) => [
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${formatUtcStamp(event.start)}`,
      `DTEND:${formatUtcStamp(event.end)}`,
      `SUMMARY:${escapeIcsText(event.title)}`,
      `DESCRIPTION:${escapeIcsText(event.description)}`,
      ...(event.location ? [`LOCATION:${escapeIcsText(event.location)}`] : []),
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
