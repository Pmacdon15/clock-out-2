"use client";

import type { NotificationSettingsView } from "@/lib/alerts-dal";
import type { ArrivalWatchConfig } from "@/lib/arrival-dal";
import type { GoogleCalendarSyncStatus } from "@/lib/google-calendar-actions";
import type { SerializableResult } from "@/lib/types";
import ArrivalPromptSync from "./ArrivalPromptSync";
import GoogleCalendarKeepAlive from "./GoogleCalendarKeepAlive";
import { useOrgSwitcher } from "./OrgSwitcher";
import PushTokenSync from "./PushTokenSync";
import TimezoneSync from "./TimezoneSync";

/**
 * Background work every dashboard page needs, whichever page the member
 * opened first: follow the session's active organization, keep this
 * device's time zone and push token current, watch for arrivals at a work
 * site, and keep Google Calendar access after signing in again. Renders
 * nothing.
 */
export default function DashboardSync({
  orgIdPromise,
  settingsPromise,
  arrivalConfigPromise,
  googleCalendarPromise,
}: {
  orgIdPromise: Promise<string | undefined>;
  settingsPromise: Promise<
    SerializableResult<NotificationSettingsView, { reason: string }>
  >;
  arrivalConfigPromise: Promise<
    SerializableResult<ArrivalWatchConfig, { reason: string }>
  >;
  googleCalendarPromise?: Promise<GoogleCalendarSyncStatus>;
}) {
  useOrgSwitcher(orgIdPromise);
  return (
    <>
      <TimezoneSync settingsPromise={settingsPromise} />
      <PushTokenSync settingsPromise={settingsPromise} />
      <ArrivalPromptSync configPromise={arrivalConfigPromise} />
      {googleCalendarPromise && (
        <GoogleCalendarKeepAlive statusPromise={googleCalendarPromise} />
      )}
    </>
  );
}
