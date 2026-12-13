"use client";

import { useUser } from "@clerk/nextjs";
import { use, useEffect, useRef } from "react";
import {
  type GoogleCalendarSyncStatus,
  stopGoogleCalendarSyncAction,
} from "@/lib/google-calendar-actions";
import { requestCalendarAccess } from "./AddToGoogleCalendar";

/** When this tab last sent the user to Google to restore calendar access. */
export const RESTORE_KEY = "googleCalendarRestoredAt";

/** A trip to Google newer than this that didn't restore access was turned down. */
const RESTORE_WINDOW_MS = 10 * 60_000;

/**
 * Keeps Google Calendar syncing after the user signs in again. Signing in
 * with Google (as each time a Clerk session runs out) replaces their Google
 * token with one that has no calendar access, so new weeks of their shifts
 * stopped reaching their calendar until they tapped "Add" again. Here, a user
 * who turned sync on is sent straight back through Google, which returns at
 * once when they already allowed calendar access. If they turn it down, sync
 * is switched off rather than asking again. Renders nothing.
 */
export default function GoogleCalendarKeepAlive({
  statusPromise,
}: {
  statusPromise: Promise<GoogleCalendarSyncStatus>;
}) {
  const status = use(statusPromise);
  const { user, isLoaded } = useUser();
  const started = useRef(false);

  useEffect(() => {
    if (status === "connected") sessionStorage.removeItem(RESTORE_KEY);
    if (status !== "lost" || !isLoaded || !user || started.current) return;
    started.current = true;
    const triedAt = Number(sessionStorage.getItem(RESTORE_KEY));
    if (triedAt && Date.now() - triedAt < RESTORE_WINDOW_MS) {
      sessionStorage.removeItem(RESTORE_KEY);
      void stopGoogleCalendarSyncAction().catch(() => {});
      return;
    }
    sessionStorage.setItem(RESTORE_KEY, String(Date.now()));
    requestCalendarAccess(user, window.location.href).catch((error) => {
      sessionStorage.removeItem(RESTORE_KEY);
      console.warn("[Google Calendar] Couldn't restore access:", error);
    });
  }, [status, isLoaded, user]);

  return null;
}
