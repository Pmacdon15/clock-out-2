"use client";

import { useUser } from "@clerk/nextjs";
import { CalendarCheck, CalendarPlus, CalendarX, Loader2 } from "lucide-react";
import { Suspense, use, useState, useTransition } from "react";
import { toast } from "sonner";
import { disconnectGoogleCalendarAction } from "@/lib/google-calendar-actions";
import type { ScheduledShift } from "@/lib/types";
import { useAddToGoogleCalendar } from "./AddToGoogleCalendar";
import CalendarSubscribe from "./CalendarSubscribe";
import { Button, Card } from "./ui";

const shiftWord = (count: number) => (count === 1 ? "shift" : "shifts");

/**
 * Everything about getting your shifts onto your own calendar, in one place:
 * add them all to Google Calendar, stop syncing (and revoke access), or
 * subscribe from Apple Calendar / Outlook.
 */
export default function ScheduleCalendar({
  upcoming,
  googleConnectedPromise,
  calendarFeedPromise,
}: {
  /** Current and upcoming shifts; only the viewer's own are added. */
  upcoming: Pick<ScheduledShift, "id" | "user_id">[];
  googleConnectedPromise?: Promise<boolean>;
  calendarFeedPromise?: Promise<string | null>;
}) {
  const { user } = useUser();
  const mine = upcoming.filter((shift) => shift.user_id === user?.id);

  return (
    <Card className="p-6 sm:p-8">
      <div className="mb-4 flex items-start gap-3">
        <div className="rounded-xl bg-blue-600 p-2 text-white dark:bg-zinc-100 dark:text-black">
          <CalendarCheck className="h-5 w-5" />
        </div>
        <div>
          <h4 className="font-bold text-lg">Your calendar</h4>
          <p className="text-muted-foreground text-sm">
            Put your shifts on your own calendar. New, moved and cancelled
            shifts update there by themselves.
          </p>
        </div>
      </div>

      <GoogleCalendarControls
        connectedPromise={googleConnectedPromise}
        shiftIds={mine.map((shift) => shift.id)}
      />

      {calendarFeedPromise && (
        <div className="mt-4 border-zinc-100 border-t pt-4 dark:border-zinc-800">
          <Suspense fallback={null}>
            <CalendarSubscribe feedPathPromise={calendarFeedPromise} />
          </Suspense>
        </div>
      )}
    </Card>
  );
}

function GoogleCalendarControls({
  shiftIds,
  connectedPromise,
}: {
  shiftIds: number[];
  connectedPromise?: Promise<boolean>;
}) {
  return (
    <>
      {connectedPromise && shiftIds.length > 0 && (
        <Suspense fallback={null}>
          <NotSyncingNote connectedPromise={connectedPromise} />
        </Suspense>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <AddAllButton shiftIds={shiftIds} />
        {connectedPromise && (
          <Suspense fallback={null}>
            <DisconnectButton connectedPromise={connectedPromise} />
          </Suspense>
        )}
      </div>
    </>
  );
}

/**
 * Says so when Clock Out can't reach the viewer's Google Calendar (never
 * connected, or the access was lost, as when signing in with Google again
 * replaces the calendar permission). Without it, new weeks of a repeating
 * shift silently stop showing up there.
 */
function NotSyncingNote({
  connectedPromise,
}: {
  connectedPromise: Promise<boolean>;
}) {
  if (use(connectedPromise)) return null;
  return (
    <p
      className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-amber-800 text-sm dark:bg-amber-950 dark:text-amber-200"
      role="status"
    >
      Google Calendar isn't syncing, so new and changed shifts won't show up
      there. Add your shifts below to allow access again.
    </p>
  );
}

function AddAllButton({ shiftIds }: { shiftIds: number[] }) {
  const { add, pending } = useAddToGoogleCalendar();
  const none = shiftIds.length === 0;
  return (
    <Button
      className="w-full sm:w-auto"
      disabled={pending || none}
      onClick={() => add(shiftIds)}
      title={none ? "You have no upcoming shifts" : undefined}
      type="button"
      variant="outline"
    >
      {pending ? (
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <CalendarPlus className="mr-2 h-4 w-4" />
      )}
      {pending
        ? "Adding…"
        : none
          ? "No upcoming shifts to add"
          : `Add ${shiftIds.length} ${shiftWord(shiftIds.length)} to Google Calendar`}
    </Button>
  );
}

function DisconnectButton({
  connectedPromise,
}: {
  connectedPromise: Promise<boolean>;
}) {
  const initiallyConnected = use(connectedPromise);
  const [connected, setConnected] = useState(initiallyConnected);
  const [isPending, startTransition] = useTransition();
  if (!connected) return null;

  const disconnect = () => {
    if (
      !window.confirm(
        "Disconnect Google Calendar? Your upcoming shifts are taken off your Google Calendar and Clock Out loses access to it. You can add them again any time.",
      )
    ) {
      return;
    }
    startTransition(async () => {
      try {
        const res = await disconnectGoogleCalendarAction();
        if (res.status === "ok") {
          setConnected(false);
          toast.success(
            res.removed > 0
              ? `Google Calendar disconnected, ${res.removed} ${shiftWord(res.removed)} removed`
              : "Google Calendar disconnected",
          );
        } else {
          toast.error(res.error);
        }
      } catch {
        toast.error("Couldn't reach Google Calendar. Try again.");
      }
    });
  };

  return (
    <Button
      className="w-full sm:w-auto"
      disabled={isPending}
      onClick={disconnect}
      type="button"
      variant="outline"
    >
      {isPending ? (
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <CalendarX className="mr-2 h-4 w-4" />
      )}
      {isPending ? "Disconnecting…" : "Disconnect Google Calendar"}
    </Button>
  );
}
