"use server";

import { auth } from "@clerk/nextjs/server";
import { startOfDay, subDays } from "date-fns";
import type { Result } from "neverthrow";
import { updateTag } from "next/cache";
import { after } from "next/server";
import { queueShiftAlertSync, syncShiftReminderJob } from "./alert-jobs";
import {
  cancelTimeOffRequestDal as dalCancelTimeOffRequest,
  clockIn as dalClockIn,
  clockOut as dalClockOut,
  createScheduledShiftDal as dalCreateScheduledShift,
  createSiteDal as dalCreateSite,
  createTimeOffRequestDal as dalCreateTimeOffRequest,
  deleteBreakDal as dalDeleteBreak,
  deleteScheduledShiftDal as dalDeleteScheduledShift,
  deleteSiteDal as dalDeleteSite,
  deleteTimeEntry as dalDeleteTimeEntry,
  endBreak as dalEndBreak,
  reviewTimeOffRequestDal as dalReviewTimeOffRequest,
  setTimeOffAllowanceDal as dalSetTimeOffAllowance,
  startBreak as dalStartBreak,
  startShiftSeriesDal as dalStartShiftSeries,
  stopShiftSeriesDal as dalStopShiftSeries,
  updateBreakDal as dalUpdateBreak,
  updateScheduledShiftDal as dalUpdateScheduledShift,
  updateSiteDal as dalUpdateSite,
  updateTimeEntry as dalUpdateTimeEntry,
  updateBreakSettingsDal,
  updateLocationSettingsDal,
  updateMemberPayRateDal,
  updateOvertimeSettingsDal,
  updatePayPeriodSettingsDal,
  updateReportingSettingsDal,
} from "./dal";
import type { Coordinates } from "./geo";
import { reverseGeocode, searchAddress } from "./geoapify";
import { mirrorShiftToGoogleCalendar } from "./google-calendar";
import { parseClientDate } from "./input-validation";
import {
  checkRateLimit,
  GEOCODE_LIMIT,
  rateLimitedMessage,
  TEST_REPORT_LIMIT,
} from "./rate-limit";
import { sendWeeklyReports } from "./reports";
import {
  notifyScheduleChange,
  notifyWeeklyShiftsAdded,
} from "./schedule-notify";
import { MAX_REPEAT_WEEKS } from "./schedule-utils";
import type { ShiftLocationInput } from "./shift-location";
import { fillShiftSeries, syncNewSeriesShifts } from "./shift-series-runner";
import type {
  BreakCountLimits,
  BreakLimits,
  BreakType,
  PayPeriodSettingsData,
  ScheduledShift,
  TimeOffType,
} from "./types";

/**
 * `coordinates` is whatever the browser's Geolocation API gave the client, or
 * undefined when it gave nothing. It is only ever evidence: the DAL reads the
 * org's settings and sites and makes the geofence decision server-side.
 */
export async function clockInAction(coordinates?: Coordinates | null) {
  const result = await dalClockIn(coordinates);

  return result.match(
    (entry) => {
      if (entry) {
        updateTag(`time-entries-${entry.user_id}-${entry.org_id}`);
        // The admin schedule compares shifts with the org-wide list, so a
        // clock-in has to show there right away, not only at clock-out.
        updateTag(`org-time-entries-${entry.org_id}`);
        // When this shift's next alert is due may have changed.
        queueShiftAlertSync(entry.org_id);
      }
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function clockOutAction(coordinates?: Coordinates | null) {
  const result = await dalClockOut(coordinates);

  return result.match(
    (entry) => {
      if (entry) {
        updateTag(`time-entries-${entry.user_id}-${entry.org_id}`);
        updateTag(`org-time-entries-${entry.org_id}`);
        // When this shift's next alert is due may have changed.
        queueShiftAlertSync(entry.org_id);
      }
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function deleteTimeEntryAction(id: number) {
  const result = await dalDeleteTimeEntry(id);

  return result.match(
    (entry) => {
      if (entry) {
        updateTag(`time-entries-${entry.user_id}-${entry.org_id}`);
        updateTag(`org-time-entries-${entry.org_id}`);
        // When this shift's next alert is due may have changed.
        queueShiftAlertSync(entry.org_id);
      }
      return { success: true };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateTimeEntryAction(
  id: number,
  clock_in: string,
  clock_out: string | null,
  skip_lunch?: boolean,
) {
  const clockInDate = parseClientDate(clock_in);
  // The edit form sends "" for a shift that is still open.
  const clockOutDate = clock_out ? parseClientDate(clock_out) : null;
  if (!clockInDate || (clock_out && !clockOutDate)) {
    return { success: false, error: "Invalid clock-in or clock-out time" };
  }
  const result =
    skip_lunch === undefined
      ? await dalUpdateTimeEntry(id, clockInDate, clockOutDate)
      : await dalUpdateTimeEntry(id, clockInDate, clockOutDate, skip_lunch);

  return result.match(
    (entry) => {
      if (entry) {
        updateTag(`time-entries-${entry.user_id}-${entry.org_id}`);
        updateTag(`org-time-entries-${entry.org_id}`);
        // When this shift's next alert is due may have changed.
        queueShiftAlertSync(entry.org_id);
      }
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function sendCurrentWeekReportAction() {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return { success: false, error: "Unauthorized" };
  }
  const isAdmin = orgRole === "org:admin";
  if (!isAdmin) {
    return { success: false, error: "Only admins can test reports" };
  }
  // Server actions can be called directly, so the plan check can't rely on
  // the UI hiding the button.
  if (!has({ feature: "reporting" })) {
    return {
      success: false,
      error:
        "Email reports are only available on paid plans. Upgrade your organization to unlock them.",
    };
  }
  const limited = await checkRateLimit(TEST_REPORT_LIMIT, orgId);
  if (!limited.ok) {
    return {
      success: false,
      error: rateLimitedMessage(limited.retryAfterSeconds),
    };
  }

  const endDate = new Date();
  const startDate = startOfDay(subDays(endDate, 7));

  await sendWeeklyReports(startDate, endDate, orgId);
  return { success: true };
}

export async function updateOrgSettingAction(
  frequency: string,
  day: string | null = null,
  interval: number = 1,
) {
  const result = await updateReportingSettingsDal(frequency, day, interval);

  return result.match(
    (entry) => {
      // updateTag(`settings-${entry.org_id}`)
      updateTag(`reporting-settings-${entry.org_id}`);
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateBreakSettingAction(
  dockLunch: boolean,
  durationMinutes: number = 30,
  minShiftHours: number = 5,
  limits?: BreakLimits,
  paidLunch?: boolean,
  countLimits?: BreakCountLimits,
) {
  const result = await updateBreakSettingsDal(
    dockLunch,
    durationMinutes,
    minShiftHours,
    limits,
    paidLunch,
    countLimits,
  );

  return result.match(
    (entry) => {
      updateTag(`break-settings-${entry.org_id}`);
      // Break time limits decide when "your break is over" is sent.
      queueShiftAlertSync(entry.org_id);
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateOvertimeSettingsAction(
  dailyThresholdHours: number | null,
  weeklyThresholdHours: number | null,
  banking?: { bankOvertime: boolean; bankAfterOvertimeHours: number | null },
) {
  const result = await updateOvertimeSettingsDal(
    dailyThresholdHours,
    weeklyThresholdHours,
    banking,
  );

  return result.match(
    (entry) => {
      updateTag(`overtime-settings-${entry.org_id}`);
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updatePayPeriodSettingsAction(
  enabled: boolean,
  frequency: PayPeriodSettingsData["frequency"],
  anchorPayday: string,
  holdbackDays: number,
  monthDays: [number, number] | null = null,
) {
  const result = await updatePayPeriodSettingsDal(
    enabled,
    frequency,
    anchorPayday,
    holdbackDays,
    monthDays,
  );

  return result.match(
    (entry) => {
      updateTag(`pay-period-settings-${entry.org_id}`);
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

/**
 * Break records change the hours a shift is worth, so every break mutation
 * invalidates the member's entries and the org-wide list the Hours view and
 * the exports read from.
 */
function updateBreakTags(entry: { user_id: string; org_id: string }) {
  if (entry.user_id) {
    updateTag(`time-entries-${entry.user_id}-${entry.org_id}`);
  }
  updateTag(`org-time-entries-${entry.org_id}`);
  // A break starting, ending or moving changes when its reminder is due.
  queueShiftAlertSync(entry.org_id);
}

export async function startBreakAction(breakType?: BreakType) {
  const result = await dalStartBreak(breakType);

  return result.match(
    (brk) => {
      updateBreakTags(brk);
      return { success: true, data: brk };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function endBreakAction() {
  const result = await dalEndBreak();

  return result.match(
    (brk) => {
      updateBreakTags(brk);
      return { success: true, data: brk };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateBreakAction(
  id: number,
  break_start: string,
  break_end: string | null,
  break_type: BreakType,
) {
  const breakStart = parseClientDate(break_start);
  const breakEnd = break_end ? parseClientDate(break_end) : null;
  if (!breakStart || (break_end && !breakEnd)) {
    return { success: false, error: "Invalid break start or end time" };
  }
  const result = await dalUpdateBreak(id, breakStart, breakEnd, break_type);

  return result.match(
    (brk) => {
      updateBreakTags(brk);
      return { success: true, data: brk };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateLocationSettingsAction(
  captureMode: string,
  restrictClockIn: boolean,
  arrivalPrompts?: boolean,
) {
  const result = await updateLocationSettingsDal(
    captureMode,
    restrictClockIn,
    arrivalPrompts,
  );

  return result.match(
    (entry) => {
      updateTag(`location-settings-${entry.org_id}`);
      return { success: true, data: entry };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function createSiteAction(
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  const result =
    address === undefined
      ? await dalCreateSite(name, latitude, longitude, radiusMeters)
      : await dalCreateSite(name, latitude, longitude, radiusMeters, address);

  return result.match(
    (site) => {
      updateTag(`sites-${site.org_id}`);
      return { success: true, data: site };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function updateSiteAction(
  id: number,
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  const result =
    address === undefined
      ? await dalUpdateSite(id, name, latitude, longitude, radiusMeters)
      : await dalUpdateSite(
          id,
          name,
          latitude,
          longitude,
          radiusMeters,
          address,
        );

  return result.match(
    (site) => {
      updateTag(`sites-${site.org_id}`);
      return { success: true, data: site };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function searchAddressAction(query: string) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: "geofencing" })
  ) {
    return { success: false as const, error: "Unauthorized" };
  }
  const limited = await checkRateLimit(GEOCODE_LIMIT, authUser.userId);
  if (!limited.ok) {
    return {
      success: false as const,
      error: rateLimitedMessage(limited.retryAfterSeconds),
    };
  }
  const results = await searchAddress(query);
  return { success: true as const, data: results };
}

export async function reverseGeocodeAction(
  latitude: number,
  longitude: number,
) {
  // Each call spends Geoapify quota, so only the admins who manage work
  // sites (the only UI that uses it) may call it, like searchAddressAction.
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: "geofencing" })
  ) {
    return { success: false as const, error: "Unauthorized" };
  }
  const limited = await checkRateLimit(GEOCODE_LIMIT, authUser.userId);
  if (!limited.ok) {
    return {
      success: false as const,
      error: rateLimitedMessage(limited.retryAfterSeconds),
    };
  }
  const address = await reverseGeocode({ latitude, longitude });
  return { success: true as const, data: address };
}

export async function deleteBreakAction(id: number) {
  const result = await dalDeleteBreak(id);

  return result.match(
    (brk) => {
      updateBreakTags(brk);
      return { success: true };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function deleteSiteAction(id: number) {
  const result = await dalDeleteSite(id);

  return result.match(
    (site) => {
      updateTag(`sites-${site.org_id}`);
      return { success: true, data: site };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}

export async function createScheduledShiftAction(
  memberId: string,
  shiftStart: string,
  shiftEnd: string,
  note?: string | null,
  /** The admin's browser zone: wording fallback for the member's notice. */
  timezone?: string | null,
  /** The shift's days on the admin's calendar, for the time off check. */
  localDays?: { start: string; end: string } | null,
  /** A saved site by id, or a location typed in. */
  location?: ShiftLocationInput | null,
) {
  const result = await dalCreateScheduledShift(
    memberId,
    new Date(shiftStart),
    new Date(shiftEnd),
    note,
    localDays,
    location,
  );

  return result.match(
    (shift) => {
      updateTag(`scheduled-shifts-${shift.org_id}`);
      after(() => notifyScheduleChange("added", shift, timezone));
      after(() => syncShiftReminderJob("added", shift).catch(logJobError));
      // The org's scheduled auto clock-in/out follows the schedule.
      queueShiftAlertSync(shift.org_id);
      after(() =>
        mirrorShiftToGoogleCalendar("added", shift).catch(logCalendarError),
      );
      return { success: true as const, data: shift };
    },
    (err) => {
      return { success: false as const, error: err.reason };
    },
  );
}

/** One week's copy of a shift being repeated weekly. */
export type WeeklyShiftOccurrence = {
  shiftStart: string;
  shiftEnd: string;
  /** The shift's days on the admin's calendar, for the time off check. */
  localDays?: { start: string; end: string } | null;
};

/**
 * Publishes the same shift on the same weekday for several weeks (the browser
 * works out each week's times, so they follow the admin's local clock). Weeks
 * the member has time off or another shift are skipped and reported back; the
 * member is told about the rest in one notice.
 */
export async function createWeeklyScheduledShiftsAction(
  memberId: string,
  occurrences: WeeklyShiftOccurrence[],
  note?: string | null,
  timezone?: string | null,
  location?: ShiftLocationInput | null,
) {
  if (!Array.isArray(occurrences) || occurrences.length === 0) {
    return { success: false as const, error: "Choose how many weeks" };
  }
  if (occurrences.length > MAX_REPEAT_WEEKS) {
    return {
      success: false as const,
      error: `Shifts can repeat for up to ${MAX_REPEAT_WEEKS} weeks`,
    };
  }

  const created: ScheduledShift[] = [];
  const skipped: { shiftStart: string; reason: string }[] = [];
  // One at a time, so each week is checked against the weeks before it.
  for (const occurrence of occurrences) {
    const result = await dalCreateScheduledShift(
      memberId,
      new Date(occurrence.shiftStart),
      new Date(occurrence.shiftEnd),
      note,
      occurrence.localDays,
      location,
    );
    if (result.isOk()) {
      created.push(result.value);
    } else {
      skipped.push({
        shiftStart: occurrence.shiftStart,
        reason: result.error.reason,
      });
      // Not allowed at all: every other week would fail the same way.
      if (
        result.error.reason === "Unauthorized" ||
        result.error.reason === "Member not found"
      ) {
        break;
      }
    }
  }

  // Every week was skipped (there is at least one): say why the first was.
  if (created.length === 0) {
    return { success: false as const, error: skipped[0].reason };
  }

  updateTag(`scheduled-shifts-${created[0].org_id}`);
  after(() => notifyWeeklyShiftsAdded(created, timezone));
  queueShiftAlertSync(created[0].org_id);
  for (const shift of created) {
    after(() => syncShiftReminderJob("added", shift).catch(logJobError));
    after(() =>
      mirrorShiftToGoogleCalendar("added", shift).catch(logCalendarError),
    );
  }
  return { success: true as const, data: created, skipped };
}

/** What publishing a repeating shift reports back to the form. */
export type RepeatingShiftResult =
  | {
      success: true;
      /** Every week made now, the first shift included when it is new. */
      data: ScheduledShift[];
      skipped: { shiftStart: string; reason: string }[];
    }
  | { success: false; error: string };

/**
 * Makes a published shift repeat every week until stopped, and makes the
 * coming weeks now (the daily job keeps adding weeks after that).
 */
async function startRepeating(
  shiftId: number,
  /** The first shift, when it was published just now. */
  newShift: ScheduledShift | null,
  timezone: string | null | undefined,
): Promise<RepeatingShiftResult> {
  const started = await dalStartShiftSeries(shiftId, timezone);
  if (started.isErr()) {
    return { success: false, error: started.error.reason };
  }
  const { shift, series } = started.value;
  const fill = await fillShiftSeries(series);
  const created = newShift ? [newShift, ...fill.created] : fill.created;

  updateTag(`scheduled-shifts-${shift.org_id}`);
  queueShiftAlertSync(shift.org_id);
  if (created.length > 0) {
    after(() => notifyWeeklyShiftsAdded(created, timezone));
    after(() => syncNewSeriesShifts(created));
  }
  return { success: true, data: created, skipped: fill.skipped };
}

/** Publishes a shift that repeats every week until an admin stops it. */
export async function createRepeatingShiftAction(
  memberId: string,
  shiftStart: string,
  shiftEnd: string,
  note?: string | null,
  timezone?: string | null,
  localDays?: { start: string; end: string } | null,
  location?: ShiftLocationInput | null,
): Promise<RepeatingShiftResult> {
  const first = await dalCreateScheduledShift(
    memberId,
    new Date(shiftStart),
    new Date(shiftEnd),
    note,
    localDays,
    location,
  );
  if (first.isErr()) {
    return { success: false, error: first.error.reason };
  }
  const result = await startRepeating(first.value.id, first.value, timezone);
  if (!result.success) {
    // The first shift is published either way; say so with the reason.
    updateTag(`scheduled-shifts-${first.value.org_id}`);
    after(() => notifyScheduleChange("added", first.value, timezone));
    after(() => syncNewSeriesShifts([first.value]));
    queueShiftAlertSync(first.value.org_id);
    return {
      success: false,
      error: `Shift published, but it couldn't be set to repeat: ${result.error}`,
    };
  }
  return result;
}

/** Makes an already published shift repeat every week until stopped. */
export async function repeatShiftWeeklyAction(
  shiftId: number,
  timezone?: string | null,
): Promise<RepeatingShiftResult> {
  return startRepeating(shiftId, null, timezone);
}

/**
 * Stops a shift repeating. That shift and the weeks before it stay; the
 * weeks already made after it are removed.
 */
export async function stopRepeatingShiftAction(shiftId: number) {
  const result = await dalStopShiftSeries(shiftId);
  return result.match(
    ({ shift, removed }) => {
      updateTag(`scheduled-shifts-${shift.org_id}`);
      queueShiftAlertSync(shift.org_id);
      for (const gone of removed) {
        after(() => syncShiftReminderJob("removed", gone).catch(logJobError));
        after(() =>
          mirrorShiftToGoogleCalendar("removed", gone).catch(logCalendarError),
        );
      }
      return { success: true as const, removed: removed.length };
    },
    (err) => ({ success: false as const, error: err.reason }),
  );
}

export async function updateScheduledShiftAction(
  id: number,
  shiftStart: string,
  shiftEnd: string,
  note?: string | null,
  timezone?: string | null,
  localDays?: { start: string; end: string } | null,
  /** Omit to keep the shift's location; `{}` clears it. */
  location?: ShiftLocationInput | null,
) {
  const result = await dalUpdateScheduledShift(
    id,
    new Date(shiftStart),
    new Date(shiftEnd),
    note,
    localDays,
    location,
  );

  return result.match(
    (shift) => {
      updateTag(`scheduled-shifts-${shift.org_id}`);
      after(() => notifyScheduleChange("changed", shift, timezone));
      after(() => syncShiftReminderJob("changed", shift).catch(logJobError));
      // The org's scheduled auto clock-in/out follows the schedule.
      queueShiftAlertSync(shift.org_id);
      after(() =>
        mirrorShiftToGoogleCalendar("changed", shift).catch(logCalendarError),
      );
      return { success: true as const, data: shift };
    },
    (err) => {
      return { success: false as const, error: err.reason };
    },
  );
}

export async function deleteScheduledShiftAction(
  id: number,
  timezone?: string | null,
) {
  const result = await dalDeleteScheduledShift(id);

  return result.match(
    (shift) => {
      updateTag(`scheduled-shifts-${shift.org_id}`);
      after(() => notifyScheduleChange("removed", shift, timezone));
      after(() => syncShiftReminderJob("removed", shift).catch(logJobError));
      // The org's scheduled auto clock-in/out follows the schedule.
      queueShiftAlertSync(shift.org_id);
      after(() =>
        mirrorShiftToGoogleCalendar("removed", shift).catch(logCalendarError),
      );
      return { success: true as const };
    },
    (err) => {
      return { success: false as const, error: err.reason };
    },
  );
}

function logCalendarError(error: unknown) {
  console.error("[Google Calendar] Failed to update a shift event:", error);
}

function logJobError(error: unknown) {
  console.error("[Jobs] Failed to schedule shift reminder:", error);
}

/** Time off shows in the time off tab, the Hours view and reports. */
function timeOffResult<T extends { org_id: string }>(
  result: Result<T, { reason: string }>,
) {
  return result.match(
    (request) => {
      updateTag(`time-off-${request.org_id}`);
      return { success: true as const, data: request };
    },
    (err) => ({ success: false as const, error: err.reason }),
  );
}

export async function createTimeOffRequestAction(
  type: TimeOffType,
  startDate: string,
  endDate: string,
  hoursPerDay: number,
  note?: string | null,
  /** Admins only: record it for another member and/or approve it now. */
  options?: { memberId?: string | null; approve?: boolean },
) {
  return timeOffResult(
    options === undefined
      ? await dalCreateTimeOffRequest(
          type,
          startDate,
          endDate,
          hoursPerDay,
          note,
        )
      : await dalCreateTimeOffRequest(
          type,
          startDate,
          endDate,
          hoursPerDay,
          note,
          options,
        ),
  );
}

export async function reviewTimeOffRequestAction(
  id: number,
  decision: "approved" | "denied",
) {
  return timeOffResult(await dalReviewTimeOffRequest(id, decision));
}

export async function cancelTimeOffRequestAction(id: number) {
  return timeOffResult(await dalCancelTimeOffRequest(id));
}

/** Sets a member's yearly PTO days; null removes the limit. */
export async function setTimeOffAllowanceAction(
  memberId: string,
  ptoDays: number | null,
) {
  return timeOffResult(await dalSetTimeOffAllowance(memberId, ptoDays));
}

export async function updateMemberPayRateAction(
  memberId: string,
  hourlyRate: number | null,
  overtimeMultiplier: number,
) {
  const result = await updateMemberPayRateDal(
    memberId,
    hourlyRate,
    overtimeMultiplier,
  );

  return result.match(
    (rate) => {
      updateTag(`pay-rates-${rate.org_id}`);
      return { success: true, data: rate };
    },
    (err) => {
      return { success: false, error: err.reason };
    },
  );
}
