import { auth, clerkClient } from "@clerk/nextjs/server";
import { addDays, format, startOfDay, subDays } from "date-fns";
import { errAsync, okAsync, type ResultAsync } from "neverthrow";
import { connection } from "next/server";
import { isValidTimeZone } from "./alerts";
import {
  BREAK_TYPE_VALUES,
  breakCountLimitMessage,
  getBreakLimits,
  getMealBreakType,
  isBreakCountReached,
  isBreakOverLimit,
  isBreakType,
  isMealBreakType,
  isValidBreakCountLimit,
  isValidBreakLimit,
  validateBreak,
} from "./break-utils";
import {
  createFeedToken,
  FEED_NONCE_METADATA_KEY,
  feedNonceFrom,
  feedPath,
  newFeedNonce,
} from "./calendar-feed";
import { fetchAllPages } from "./clerk-pagination";
import { parseFilterDate } from "./date-utils";
import {
  dbCancelTimeOffRequest,
  dbCheckActiveEntry,
  dbClockIn,
  dbClockOut,
  dbCreateScheduledShift,
  dbCreateShiftSeries,
  dbCreateSite,
  dbCreateTimeOffRequest,
  dbDeleteBreak,
  dbDeletePayRate,
  dbDeleteScheduledShift,
  dbDeleteShiftSeriesShiftsAfter,
  dbDeleteSite,
  dbDeleteTimeEntry,
  dbEndOpenBreak,
  dbEndShiftSeries,
  dbGetActiveEntry,
  dbGetApprovedTimeOffForPeriod,
  dbGetBreakSettings,
  dbGetBreaksForEntriesInOrg,
  dbGetBreakWithEntry,
  dbGetEntryBreaks,
  dbGetLocationSettings,
  dbGetOrgTimeEntries,
  dbGetOverlappingScheduledShift,
  dbGetOvertimeSettings,
  dbGetPayPeriodSettings,
  dbGetPayRates,
  dbGetPtoRequestsForPeriod,
  dbGetReportingSettings,
  dbGetScheduledShiftById,
  dbGetScheduledShifts,
  dbGetShiftSeriesById,
  dbGetSites,
  dbGetSitesForEnforcement,
  dbGetTimeEntries,
  dbGetTimeOffAllowance,
  dbGetTimeOffAllowances,
  dbGetTimeOffRequest,
  dbGetTimeOffRequests,
  dbReviewTimeOffRequest,
  dbSetTimeOffAllowance,
  dbStartBreak,
  dbUpdateBreak,
  dbUpdateBreakSettings,
  dbUpdateLocationSettings,
  dbUpdateOvertimeSettings,
  dbUpdatePayPeriodSettings,
  dbUpdateReportingSettings,
  dbUpdateScheduledShift,
  dbUpdateSite,
  dbUpdateTimeEntry,
  dbUpsertPayRate,
} from "./db";
import {
  type Coordinates,
  evaluateClockLocation,
  isCaptureEnabled,
  type StoredLocation,
} from "./geo";
import {
  invalidSiteTextReason,
  isWithinRecordedWindow,
  reportingSettingsSchema,
} from "./input-validation";
import {
  isValidBankAfterHours,
  isValidOvertimeThreshold,
  MAX_DAILY_OVERTIME_HOURS,
  MAX_WEEKLY_OVERTIME_HOURS,
} from "./overtime";
import { isValidHourlyRate, isValidOvertimeMultiplier } from "./pay";
import { isValidPayPeriodInput } from "./pay-period";
import {
  GEOFENCING_FEATURE,
  SCHEDULING_FEATURE,
  SCHEDULING_UPGRADE_REASON,
  TIME_OFF_FEATURE,
  TIME_OFF_UPGRADE_REASON,
} from "./plan-features";
import { punchReverseGeocode } from "./punch-geocode";
import {
  evaluateShifts,
  invalidShiftReason,
  OVERLAPPING_SHIFT_REASON,
  SCHEDULE_FUTURE_DAYS,
  SCHEDULE_PAST_DAYS,
} from "./schedule-utils";
import {
  NO_SHIFT_LOCATION,
  resolveShiftLocation,
  type ShiftLocation,
  type ShiftLocationInput,
} from "./shift-location";
import {
  formatTimeOffDates,
  invalidAllowanceReason,
  invalidTimeOffReason,
  MAX_TIME_OFF_NOTE_LENGTH,
  ptoOverAllowanceReason,
  shiftCalendarDays,
} from "./time-off-utils";
import type {
  BreakCountLimits,
  BreakLimits,
  BreakSettingsData,
  BreakType,
  LocationSettingsData,
  OvertimeSettingsData,
  PayPeriodSettingsData,
  PayRateData,
  ReportingSettingsData,
  ScheduledShift,
  ScheduledShiftWithStatus,
  SerializableResult,
  SiteData,
  TimeEntry,
  TimeEntryBreak,
  TimeOffAllowance,
  TimeOffRequest,
  TimeOffStatus,
  TimeOffType,
} from "./types";
import { getProcessedMembers, isOverMemberShipLimit } from "./utils-clerk";

export type { SerializableResult, TimeEntry, TimeEntryBreak };

/**
 * Resolves what should be stored with a punch, and whether the punch is
 * allowed at all. The client sends coordinates but never the verdict: the
 * org's entitlement, settings and sites are read here, server-side, on every
 * punch.
 *
 * An org without the `geofencing` feature is treated as having location off —
 * never as a punch to refuse — so losing the entitlement can't lock anyone out
 * of the clock.
 */
async function resolvePunchLocation(
  userId: string,
  orgId: string,
  coordinates: Coordinates | null | undefined,
  enforceGeofence: boolean,
  hasGeofencing: boolean,
): Promise<
  { ok: true; location: StoredLocation | null } | { ok: false; reason: string }
> {
  if (!hasGeofencing) {
    return { ok: true, location: null };
  }

  const settings = await dbGetLocationSettings(orgId);

  // Nothing switched on: behave exactly as before and store no coordinates.
  if (!isCaptureEnabled(settings)) {
    return { ok: true, location: null };
  }

  const sites = await dbGetSitesForEnforcement(orgId);
  const decision = evaluateClockLocation({
    coordinates,
    sites,
    settings,
    enforceGeofence,
  });

  if (!decision.allowed) {
    return { ok: false, reason: decision.reason };
  }

  if (!decision.location) {
    return { ok: true, location: null };
  }

  let address: string | null = null;
  try {
    address = await punchReverseGeocode(userId, {
      latitude: decision.location.latitude,
      longitude: decision.location.longitude,
    });
  } catch (err) {
    console.error("Error reverse geocoding punch location: ", err);
  }

  if (!address && decision.location.siteName && sites?.length) {
    const matched = sites.find((s) => s.name === decision.location?.siteName);
    if (matched?.address) {
      address = matched.address;
    }
  }

  return {
    ok: true,
    location: {
      ...decision.location,
      address,
    },
  };
}

export async function getOrgMembers() {
  const { orgId, orgRole } = await auth.protect();

  if (!orgId || orgRole !== "org:admin") {
    return [];
  }

  return clerkClient()
    .then((client) =>
      fetchAllPages(
        (params) =>
          client.organizations.getOrganizationMembershipList({
            organizationId: orgId,
            ...params,
          }),
        { label: `members of ${orgId}` },
      ),
    )
    .then((members) => getProcessedMembers(orgId, members))
    .catch((error) => {
      console.error("Error fetching members:", error);
      return [];
    });
}
export async function getTimeEntries(
  targetUserId?: string,
  filters?: { start?: string; end?: string; timezone?: string },
): Promise<SerializableResult<TimeEntry[], { reason: string }>> {
  const { userId, orgId, orgRole } = await auth.protect();

  if (!userId || !orgId) {
    return {
      ok: false,
      error: { reason: "Unauthorized or no organization selected" },
    };
  }

  const queryUserId = targetUserId || userId;
  const isAdmin = orgRole === "org:admin";

  if (queryUserId !== userId && !isAdmin) {
    return {
      ok: false,
      error: {
        reason: "Forbidden: You do not have permission to view these entries",
      },
    };
  }

  const tz = filters?.timezone || "UTC";
  if (!isValidTimeZone(tz)) {
    return { ok: false, error: { reason: "Invalid time zone" } };
  }
  const startDate = parseFilterDate(filters?.start, tz, false);
  const endDate = parseFilterDate(filters?.end, tz, true);

  return await dbGetTimeEntries(queryUserId, orgId, startDate, endDate)
    .then((data) => {
      return { ok: true as const, value: data };
    })
    .catch((e) => {
      console.error("Error user fetching entries: ", e);
      return {
        ok: false,
        error: { reason: "Error user fetching entries" },
      };
    });
}

export async function getOrgTimeEntries(filters?: {
  start?: string;
  end?: string;
  timezone?: string;
}): Promise<SerializableResult<TimeEntry[], { reason: string }>> {
  const { userId, orgId, orgRole } = await auth.protect();
  const isAdmin = orgRole === "org:admin";

  if (!userId || !orgId || !isAdmin) {
    return {
      error: {
        reason: "Unauthorized: You must be an admin to view organization stats",
      },
      ok: false,
    };
  }

  const tz = filters?.timezone || "UTC";
  if (!isValidTimeZone(tz)) {
    return { ok: false, error: { reason: "Invalid time zone" } };
  }
  const startDate = parseFilterDate(filters?.start, tz, false);
  const endDate = parseFilterDate(filters?.end, tz, true);

  return await dbGetOrgTimeEntries(orgId, startDate, endDate)
    .then((data) => {
      return { value: data, ok: true as const };
    })
    .catch((e) => {
      console.error("Error fetching org entries: ", e);
      return {
        error: { reason: "Error fetching org entries" },
        ok: false,
      };
    });
}

export async function clockIn(coordinates?: Coordinates | null) {
  const { userId, orgId, has } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({
      reason: "Unauthorized or no organization selected",
    } as const);
  }

  const [membershipLimitResult, activeEntry] = await Promise.all([
    isOverMemberShipLimit(orgId)
      .then((membershipLimit) => {
        if (membershipLimit) {
          return Promise.resolve(
            errAsync({
              reason: "Over organization membership limit.",
            } as const),
          );
        }
      })
      .catch((e) => {
        console.error("Unable to verify organization membership limit: ", e);
        return Promise.resolve(
          errAsync({
            reason: "Unable to verify organization membership limit.",
          } as const),
        );
      }),
    //////////////
    dbCheckActiveEntry(userId, orgId).catch((e) => {
      console.error("Error checking active clock-in entry: ", e);
      return errAsync({
        reason: "Error checking active clock-in entry",
      } as const);
    }),
  ]);

  if (membershipLimitResult) {
    return membershipLimitResult;
  }

  if (!Array.isArray(activeEntry)) {
    return activeEntry;
  }

  if (activeEntry.length > 0) {
    return errAsync({ reason: "Already clocked in" } as const);
  }

  const punchLocation = await resolvePunchLocation(
    userId,
    orgId,
    coordinates,
    true,
    has({ feature: GEOFENCING_FEATURE }),
  ).catch((e) => {
    console.error("Error verifying clock-in location: ", e);
    return { ok: false as const, reason: "Unable to verify your location." };
  });

  if (!punchLocation.ok) {
    return errAsync({ reason: punchLocation.reason } as const);
  }

  return await dbClockIn(userId, orgId, punchLocation.location)
    .then(
      (
        newEntry,
      ): ResultAsync<TimeEntry, { readonly reason: "Already clocked in" }> => {
        // A concurrent request may have clocked in between check and insert.
        if (!newEntry) {
          return errAsync({ reason: "Already clocked in" } as const);
        }
        return okAsync(newEntry);
      },
    )
    .catch((e) => {
      console.error("Error clocking in: ", e);
      return errAsync({ reason: "Error clocking in." } as const);
    });
}

export async function clockOut(coordinates?: Coordinates | null) {
  const { userId, orgId, has } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({
      reason: "Unauthorized or no organization selected",
    } as const);
  }

  // Clocking out is never geofenced — leaving a site must not trap anyone on
  // the clock — but it still records where it happened when capture is on.
  const punchLocation = await resolvePunchLocation(
    userId,
    orgId,
    coordinates,
    false,
    has({ feature: GEOFENCING_FEATURE }),
  ).catch((e) => {
    console.error("Error resolving clock-out location: ", e);
    return { ok: true as const, location: null };
  });

  // Close a break still running at clock-out, capped at its type's limit,
  // so the shift never ends with an open (and ever-growing) break on it.
  const breakSettings = await loadBreakSettings(orgId);
  await Promise.resolve()
    .then(() => dbEndOpenBreak(userId, orgId, getBreakLimits(breakSettings)))
    .catch((e) => {
      console.error("Error closing break at clock-out: ", e);
    });

  return await dbClockOut(
    userId,
    orgId,
    // Resolving without enforcement never refuses, so this cannot be a
    // refusal — but the union still has to be narrowed.
    /* v8 ignore next -- @preserve */
    punchLocation.ok ? punchLocation.location : null,
  )
    .then((clockedOutEntry) => {
      return okAsync(clockedOutEntry);
    })
    .catch((e) => {
      console.error("Error clocking out entry: ", e);
      return errAsync({
        reason: "Error clocking out.",
      } as const);
    });
}

export async function deleteTimeEntry(id: number) {
  const { userId, orgId, orgRole } = await auth.protect();
  const isAdmin = orgRole === "org:admin";
  if (!userId || !orgId || !isAdmin) {
    return errAsync({ reason: "Unauthorized" } as const);
  }

  return await dbDeleteTimeEntry(id, orgId)
    .then((deleted) => {
      return okAsync(deleted);
    })
    .catch((e) => {
      console.error("Delete error: ", e);
      return errAsync({ reason: "Failed to delete entry" } as const);
    });
}

export async function updateTimeEntry(
  id: number,
  clock_in: Date,
  clock_out: Date | null,
  skip_lunch?: boolean,
) {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({ reason: "Unauthorized" } as const);
  }

  const hasInvalidTime =
    Number.isNaN(clock_in.getTime()) ||
    (clock_out !== null && Number.isNaN(clock_out.getTime()));
  if (hasInvalidTime) {
    return errAsync({ reason: "Invalid clock-in or clock-out time" } as const);
  }
  if (
    !isWithinRecordedWindow(clock_in) ||
    (clock_out !== null && !isWithinRecordedWindow(clock_out))
  ) {
    return errAsync({
      reason:
        "Clock-in and clock-out must be after 2000 and no more than a week from now",
    } as const);
  }
  if (clock_out !== null && clock_out.getTime() <= clock_in.getTime()) {
    return errAsync({ reason: "Clock out must be after clock in" } as const);
  }

  const isAdmin = orgRole === "org:admin";
  const updatePromise =
    skip_lunch === undefined
      ? dbUpdateTimeEntry(id, clock_in, clock_out, orgId, isAdmin)
      : dbUpdateTimeEntry(id, clock_in, clock_out, orgId, isAdmin, skip_lunch);

  return await updatePromise
    .then(
      (
        updated,
      ): ResultAsync<
        TimeEntry,
        { readonly reason: "Time entry not found" }
      > => {
        // No row matched: unknown id, another org's entry, or not an admin.
        if (!updated) {
          return errAsync({ reason: "Time entry not found" } as const);
        }
        return okAsync(updated);
      },
    )
    .catch((e) => {
      console.error("Update error: ", e);
      return errAsync({ reason: "Failed to update entry" } as const);
    });
}

export async function getActiveEntry(): Promise<
  SerializableResult<TimeEntry | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetActiveEntry(userId, orgId)
    .then((activeEntry) => {
      return {
        value: activeEntry || null,
        ok: true as const,
      };
    })
    .catch((error) => {
      console.error("Error fetching active entries: ", error);
      return {
        error: { reason: "Error fetching active entries" },
        ok: false,
      };
    });
}

export async function updateReportingSettingsDal(
  frequency: string,
  day: string | null = null,
  interval: number = 1,
) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: "reporting" })
  ) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  const parsed = reportingSettingsSchema.safeParse({
    frequency,
    day,
    interval,
  });
  if (!parsed.success) {
    return errAsync({ reason: "Invalid reporting settings" } as const);
  }
  return await dbUpdateReportingSettings(
    authUser.orgId,
    parsed.data.frequency,
    parsed.data.day,
    parsed.data.interval,
  )
    .then((updated) => {
      return okAsync(updated);
    })
    .catch((e) => {
      console.error("Update settings error: ", e);
      return errAsync({
        reason: "Failed to update settings",
      } as const);
    });
}

export async function getOrgReportingSettings(): Promise<
  SerializableResult<ReportingSettingsData | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetReportingSettings(orgId)
    .then((settings) => {
      return {
        value: (settings as ReportingSettingsData) || null,
        ok: true as const,
      };
    })
    .catch((e) => {
      console.error("Error fetching settings.: ", e);
      return { error: { reason: "Error fetching settings." }, ok: false };
    });
}

export async function updateBreakSettingsDal(
  dockLunch: boolean,
  durationMinutes: number = 30,
  minShiftHours: number = 5,
  /** Per-break-type limits in minutes (null = none); undefined keeps them. */
  limits?: BreakLimits,
  /** Whether lunch is paid; undefined keeps the stored choice. */
  paidLunch?: boolean,
  /** Per-shift paid / unpaid break counts (null = none); undefined keeps them. */
  countLimits?: BreakCountLimits,
) {
  const authUser = await auth.protect();
  if (!authUser.userId || !authUser.orgId || authUser.orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    !Number.isFinite(durationMinutes) ||
    durationMinutes < 0 ||
    durationMinutes > 480 ||
    !Number.isFinite(minShiftHours) ||
    minShiftHours < 0 ||
    minShiftHours > 24 ||
    (limits !== undefined &&
      !BREAK_TYPE_VALUES.every((type) => isValidBreakLimit(limits[type]))) ||
    (paidLunch !== undefined && typeof paidLunch !== "boolean") ||
    (countLimits !== undefined &&
      !(
        isValidBreakCountLimit(countLimits.paid) &&
        isValidBreakCountLimit(countLimits.unpaid)
      ))
  ) {
    return errAsync({ reason: "Invalid break settings" } as const);
  }
  return await dbUpdateBreakSettings(
    authUser.orgId,
    dockLunch,
    durationMinutes,
    minShiftHours,
    limits,
    paidLunch,
    countLimits,
  )
    .then((updated) => {
      return okAsync(updated);
    })
    .catch((e) => {
      console.error("Update break settings error: ", e);
      return errAsync({
        reason: "Failed to update break settings",
      } as const);
    });
}

export async function getOrgBreakSettings(): Promise<
  SerializableResult<BreakSettingsData | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetBreakSettings(orgId)
    .then((settings) => {
      return {
        value: (settings as BreakSettingsData) || null,
        ok: true as const,
      };
    })
    .catch((e) => {
      console.error("Error fetching break settings.: ", e);
      return { error: { reason: "Error fetching break settings." }, ok: false };
    });
}

/* ------------------------------------------------------------ overtime -- */

export async function updateOvertimeSettingsDal(
  dailyThresholdHours: number | null,
  weeklyThresholdHours: number | null,
  banking?: { bankOvertime: boolean; bankAfterOvertimeHours: number | null },
) {
  const authUser = await auth.protect();
  if (!authUser.userId || !authUser.orgId || authUser.orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    !isValidOvertimeThreshold(dailyThresholdHours, MAX_DAILY_OVERTIME_HOURS) ||
    !isValidOvertimeThreshold(
      weeklyThresholdHours,
      MAX_WEEKLY_OVERTIME_HOURS,
    ) ||
    (banking !== undefined &&
      (typeof banking.bankOvertime !== "boolean" ||
        !isValidBankAfterHours(banking.bankAfterOvertimeHours)))
  ) {
    return errAsync({ reason: "Invalid overtime settings" } as const);
  }
  return await dbUpdateOvertimeSettings(
    authUser.orgId,
    dailyThresholdHours,
    weeklyThresholdHours,
    ...(banking ? [banking] : []),
  )
    .then((updated) => {
      return okAsync(updated);
    })
    .catch((e) => {
      console.error("Update overtime settings error: ", e);
      return errAsync({
        reason: "Failed to update overtime settings",
      } as const);
    });
}

export async function getOrgOvertimeSettings(): Promise<
  SerializableResult<OvertimeSettingsData | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetOvertimeSettings(orgId)
    .then((settings) => {
      return {
        value: settings || null,
        ok: true as const,
      };
    })
    .catch((e) => {
      console.error("Error fetching overtime settings.: ", e);
      return {
        error: { reason: "Error fetching overtime settings." },
        ok: false,
      };
    });
}

/* --------------------------------------------------------- pay periods -- */

export async function updatePayPeriodSettingsDal(
  enabled: boolean,
  frequency: PayPeriodSettingsData["frequency"],
  anchorPayday: string,
  holdbackDays: number,
  monthDays: [number, number] | null = null,
) {
  const authUser = await auth.protect();
  if (!authUser.userId || !authUser.orgId || authUser.orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    !isValidPayPeriodInput({
      enabled,
      frequency,
      anchorPayday,
      holdbackDays,
      monthDays,
    })
  ) {
    return errAsync({ reason: "Invalid pay period settings" } as const);
  }
  return await dbUpdatePayPeriodSettings(
    authUser.orgId,
    enabled,
    frequency,
    anchorPayday,
    holdbackDays,
    frequency === "semi-monthly" ? monthDays : null,
  )
    .then((updated) => {
      return okAsync(updated);
    })
    .catch((e) => {
      console.error("Update pay period settings error: ", e);
      return errAsync({
        reason: "Failed to update pay period settings",
      } as const);
    });
}

export async function getOrgPayPeriodSettings(): Promise<
  SerializableResult<PayPeriodSettingsData | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetPayPeriodSettings(orgId)
    .then((settings) => {
      return {
        value: settings || null,
        ok: true as const,
      };
    })
    .catch((e) => {
      console.error("Error fetching pay period settings.: ", e);
      return {
        error: { reason: "Error fetching pay period settings." },
        ok: false,
      };
    });
}

/* ----------------------------------------------------------- pay rates -- */

/**
 * Pay rates the caller may see: every member's for admins, only their own
 * for everyone else.
 */
export async function getOrgPayRates(): Promise<
  SerializableResult<PayRateData[], { reason: string }>
> {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetPayRates(orgId)
    .then((rates) => ({
      value:
        orgRole === "org:admin"
          ? rates
          : rates.filter((rate) => rate.user_id === userId),
      ok: true as const,
    }))
    .catch((e) => {
      console.error("Error fetching pay rates: ", e);
      return { error: { reason: "Error fetching pay rates." }, ok: false };
    });
}

/**
 * Sets (or, with a null rate, clears) one member's pay rate. Admins only, and
 * only for members of the admin's active organization.
 */
export async function updateMemberPayRateDal(
  memberId: string,
  hourlyRate: number | null,
  overtimeMultiplier: number,
) {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    (hourlyRate !== null && !isValidHourlyRate(hourlyRate)) ||
    !isValidOvertimeMultiplier(overtimeMultiplier)
  ) {
    return errAsync({ reason: "Invalid pay rate" } as const);
  }

  const members = await getOrgMembers();
  if (!members.some((member) => member.id === memberId)) {
    return errAsync({ reason: "Member not found" } as const);
  }

  try {
    if (hourlyRate === null) {
      await dbDeletePayRate(orgId, memberId);
      return okAsync({ org_id: orgId, user_id: memberId, cleared: true });
    }
    const updated = await dbUpsertPayRate(
      orgId,
      memberId,
      hourlyRate,
      overtimeMultiplier,
    );
    return okAsync({ ...updated, cleared: false });
  } catch (e) {
    console.error("Update pay rate error: ", e);
    return errAsync({ reason: "Failed to update pay rate" } as const);
  }
}

/* -------------------------------------------------------------- breaks -- */

/** A break plus the ids the server actions need for cache invalidation. */
export type BreakWithOwner = TimeEntryBreak & {
  user_id: string;
  org_id: string;
};

/**
 * The org's break settings for internal checks. A lookup failure degrades to
 * "no settings" (no paid-break limit) rather than blocking the punch.
 */
async function loadBreakSettings(
  orgId: string,
): Promise<BreakSettingsData | null> {
  return await Promise.resolve()
    .then(() => dbGetBreakSettings(orgId))
    .then(
      (settings) => settings ?? null,
      (e) => {
        console.error("Error fetching break settings: ", e);
        return null;
      },
    );
}

/**
 * Starts a break on the caller's running shift. Breaks only exist inside a
 * shift, so this fails when the member is not clocked in, and refuses a
 * second break while one is still running.
 *
 * Lunch is either paid or unpaid for the whole org (`paid_lunch`), so only
 * that meal-period kind can be started; with no type given, lunch is started.
 */
export async function startBreak(requestedType?: BreakType) {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({
      reason: "Unauthorized or no organization selected",
    } as const);
  }

  if (requestedType !== undefined && !isBreakType(requestedType)) {
    return errAsync({ reason: "Unknown break type" } as const);
  }

  const breakSettings = await loadBreakSettings(orgId);
  const mealType = getMealBreakType(breakSettings);
  const breakType = requestedType ?? mealType;
  if (isMealBreakType(breakType) && breakType !== mealType) {
    return errAsync({
      reason:
        mealType === "paid_meal"
          ? "Lunch is paid in this organization"
          : "Lunch is unpaid in this organization",
    } as const);
  }

  const activeEntry = await dbGetActiveEntry(userId, orgId).catch((e) => {
    console.error("Error checking active clock-in entry: ", e);
    return undefined;
  });

  if (activeEntry === undefined) {
    return errAsync({
      reason: "Error checking active clock-in entry",
    } as const);
  }
  if (activeEntry === null) {
    return errAsync({ reason: "Not clocked in" } as const);
  }
  // The org may cap how many paid / unpaid breaks fit in one shift.
  if (isBreakCountReached(activeEntry, breakType, breakSettings)) {
    return errAsync({
      reason: breakCountLimitMessage(breakType, breakSettings),
    });
  }
  const runningBreak = (activeEntry.breaks ?? []).find((brk) => !brk.break_end);
  if (runningBreak) {
    // A break past its type's limit is already over in all but the record:
    // close it at its deadline, then let the new break start.
    if (!isBreakOverLimit(runningBreak, breakSettings)) {
      return errAsync({ reason: "A break is already running" } as const);
    }
    const closed = await dbEndOpenBreak(
      userId,
      orgId,
      getBreakLimits(breakSettings),
    ).then(
      () => true,
      (e) => {
        console.error("Error closing expired paid break: ", e);
        return false;
      },
    );
    if (!closed) {
      return errAsync({ reason: "Error starting break." } as const);
    }
  }

  return await dbStartBreak(userId, orgId, breakType)
    .then(
      (
        started,
      ): ResultAsync<
        BreakWithOwner,
        { readonly reason: "A break is already running" }
      > => {
        // A concurrent request may have opened a break between check and insert.
        if (!started) {
          return errAsync({ reason: "A break is already running" } as const);
        }
        return okAsync({ ...started, user_id: userId, org_id: orgId });
      },
    )
    .catch((e) => {
      console.error("Error starting break: ", e);
      return errAsync({ reason: "Error starting break." } as const);
    });
}

/**
 * Ends the break running on the caller's open shift. The break is capped at
 * its type's limit, so ending it late (or automatically, once the limit runs
 * out) records it as ending exactly at the limit.
 */
export async function endBreak() {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({
      reason: "Unauthorized or no organization selected",
    } as const);
  }

  const breakSettings = await loadBreakSettings(orgId);

  return await dbEndOpenBreak(userId, orgId, getBreakLimits(breakSettings))
    .then(
      (
        ended,
      ): ResultAsync<
        BreakWithOwner,
        { readonly reason: "No break is running" }
      > => {
        if (!ended) {
          return errAsync({ reason: "No break is running" } as const);
        }
        return okAsync({ ...ended, user_id: userId, org_id: orgId });
      },
    )
    .catch((e) => {
      console.error("Error ending break: ", e);
      return errAsync({ reason: "Error ending break." } as const);
    });
}

/**
 * Lists the breaks recorded against the given entries. Members see their own
 * entries' breaks; admins see every member's.
 */
export async function getBreaksForEntries(
  entryIds: number[],
): Promise<SerializableResult<TimeEntryBreak[], { reason: string }>> {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  const ids = entryIds.filter((id) => Number.isFinite(id));

  return await dbGetBreaksForEntriesInOrg(
    ids,
    orgId,
    userId,
    orgRole === "org:admin",
  )
    .then((breaks) => ({ value: breaks, ok: true as const }))
    .catch((e) => {
      console.error("Error fetching breaks: ", e);
      return { error: { reason: "Error fetching breaks" }, ok: false };
    });
}

/** Valid values for `location_settings.capture_mode`. */
const CAPTURE_MODES = ["off", "optional", "required"];

export async function getOrgLocationSettings(): Promise<
  SerializableResult<LocationSettingsData | null, { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetLocationSettings(orgId)
    .then((settings) => {
      return {
        value: (settings as LocationSettingsData) || null,
        ok: true as const,
      };
    })
    .catch((e) => {
      console.error("Error fetching location settings.: ", e);
      return {
        error: { reason: "Error fetching location settings." },
        ok: false,
      };
    });
}

/**
 * Edits a recorded break. Admin-only, like editing the shift itself, and
 * checked against the shift window and the entry's other breaks.
 */
export async function updateBreakDal(
  id: number,
  breakStart: Date,
  breakEnd: Date | null,
  breakType: BreakType,
) {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    !isWithinRecordedWindow(breakStart) ||
    (breakEnd !== null && !isWithinRecordedWindow(breakEnd))
  ) {
    return errAsync({ reason: "Invalid break start or end time" } as const);
  }

  const existing = await dbGetBreakWithEntry(id, orgId).catch((e) => {
    console.error("Error fetching break: ", e);
    return undefined;
  });
  if (!existing) {
    return errAsync({ reason: "Break not found" } as const);
  }

  const siblings = await dbGetEntryBreaks(existing.time_entry_id).catch((e) => {
    console.error("Error fetching breaks: ", e);
    return undefined;
  });
  if (!siblings) {
    return errAsync({ reason: "Error fetching breaks" } as const);
  }

  const invalid = validateBreak({
    entry: { clock_in: existing.clock_in, clock_out: existing.clock_out },
    breaks: siblings,
    break_start: breakStart,
    break_end: breakEnd,
    break_type: breakType,
    excludeBreakId: id,
  });
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }

  return await dbUpdateBreak(id, orgId, breakStart, breakEnd, breakType)
    .then(
      (
        updated,
      ): ResultAsync<
        BreakWithOwner,
        { readonly reason: "Break not found" }
      > => {
        if (!updated) {
          return errAsync({ reason: "Break not found" } as const);
        }
        return okAsync({
          ...updated,
          user_id: existing.user_id,
          org_id: orgId,
        });
      },
    )
    .catch((e) => {
      console.error("Error updating break: ", e);
      return errAsync({ reason: "Failed to update break" } as const);
    });
}

export async function updateLocationSettingsDal(
  captureMode: string,
  restrictClockIn: boolean,
  arrivalPrompts?: boolean,
) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: GEOFENCING_FEATURE })
  ) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (
    !CAPTURE_MODES.includes(captureMode) ||
    (arrivalPrompts !== undefined && typeof arrivalPrompts !== "boolean")
  ) {
    return errAsync({ reason: "Invalid location settings" } as const);
  }
  return await dbUpdateLocationSettings(
    authUser.orgId,
    captureMode,
    restrictClockIn,
    arrivalPrompts,
  )
    .then((updated) => {
      return okAsync(updated);
    })
    .catch((e) => {
      console.error("Update location settings error: ", e);
      return errAsync({
        reason: "Failed to update location settings",
      } as const);
    });
}

/** Every member needs the site list; only admins can change it. */
export async function getOrgSites(): Promise<
  SerializableResult<SiteData[], { reason: string }>
> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }

  return await dbGetSites(orgId)
    .then((sites) => {
      return { value: sites, ok: true as const };
    })
    .catch((e) => {
      console.error("Error fetching sites.: ", e);
      return { error: { reason: "Error fetching sites." }, ok: false };
    });
}

/** Shared validation for the site form. Returns null when the input is fine. */
function invalidSiteReason(
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  const invalidText = invalidSiteTextReason(name, address);
  if (invalidText) return invalidText;
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return "Invalid site coordinates";
  }
  if (
    !Number.isFinite(radiusMeters) ||
    radiusMeters < 0 ||
    radiusMeters > 100_000
  ) {
    return "Invalid site radius";
  }
  return null;
}

/** Deletes a recorded break. Admin-only, like deleting the shift itself. */
export async function deleteBreakDal(id: number) {
  const { userId, orgId, orgRole } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }

  const existing = await dbGetBreakWithEntry(id, orgId).catch((e) => {
    console.error("Error fetching break: ", e);
    return undefined;
  });
  if (!existing) {
    return errAsync({ reason: "Break not found" } as const);
  }

  return await dbDeleteBreak(id, orgId)
    .then(
      (
        deleted,
      ): ResultAsync<
        BreakWithOwner,
        { readonly reason: "Break not found" }
      > => {
        if (!deleted) {
          return errAsync({ reason: "Break not found" } as const);
        }
        return okAsync({
          ...deleted,
          user_id: existing.user_id,
          org_id: orgId,
        });
      },
    )
    .catch((e) => {
      console.error("Error deleting break: ", e);
      return errAsync({ reason: "Failed to delete break" } as const);
    });
}

export async function createSiteDal(
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: GEOFENCING_FEATURE })
  ) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  const invalid = invalidSiteReason(
    name,
    latitude,
    longitude,
    radiusMeters,
    address,
  );
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }

  return await (address === undefined
    ? dbCreateSite(
        authUser.orgId,
        name.trim(),
        latitude,
        longitude,
        radiusMeters,
      )
    : dbCreateSite(
        authUser.orgId,
        name.trim(),
        latitude,
        longitude,
        radiusMeters,
        address,
      )
  )
    .then((created) => {
      return okAsync(created);
    })
    .catch((e) => {
      console.error("Create site error: ", e);
      return errAsync({ reason: "Failed to create site" } as const);
    });
}

export async function updateSiteDal(
  id: number,
  name: string,
  latitude: number,
  longitude: number,
  radiusMeters: number,
  address?: string | null,
) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: GEOFENCING_FEATURE })
  ) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  const invalid = invalidSiteReason(
    name,
    latitude,
    longitude,
    radiusMeters,
    address,
  );
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }

  return await (address === undefined
    ? dbUpdateSite(
        id,
        authUser.orgId,
        name.trim(),
        latitude,
        longitude,
        radiusMeters,
      )
    : dbUpdateSite(
        id,
        authUser.orgId,
        name.trim(),
        latitude,
        longitude,
        radiusMeters,
        address,
      )
  )
    .then(
      (
        updated,
      ): ResultAsync<SiteData, { readonly reason: "Site not found" }> => {
        // No row matched: unknown id, or a site belonging to another org.
        if (!updated) {
          return errAsync({ reason: "Site not found" } as const);
        }
        return okAsync(updated);
      },
    )
    .catch((e) => {
      console.error("Update site error: ", e);
      return errAsync({ reason: "Failed to update site" } as const);
    });
}

export async function deleteSiteDal(id: number) {
  const authUser = await auth.protect();
  if (
    !authUser.userId ||
    !authUser.orgId ||
    authUser.orgRole !== "org:admin" ||
    !authUser.has({ feature: GEOFENCING_FEATURE })
  ) {
    return errAsync({ reason: "Unauthorized" } as const);
  }

  return await dbDeleteSite(id, authUser.orgId)
    .then(
      (
        deleted,
      ): ResultAsync<SiteData, { readonly reason: "Site not found" }> => {
        if (!deleted) {
          return errAsync({ reason: "Site not found" } as const);
        }
        return okAsync(deleted);
      },
    )
    .catch((e) => {
      console.error("Delete site error: ", e);
      return errAsync({ reason: "Failed to delete site" } as const);
    });
}

/* ---------------------------------------------------- scheduled shifts -- */

/** Longest note an admin can attach to a shift. */
const MAX_SHIFT_NOTE_LENGTH = 500;

/**
 * Resolves the schedule form's location against the org's saved sites.
 * Errors are the user-facing reason; a database failure throws.
 */
async function shiftLocationFor(
  orgId: string,
  input: ShiftLocationInput,
): Promise<ReturnType<typeof resolveShiftLocation>> {
  const needsSites = input.siteId !== undefined && input.siteId !== null;
  const sites = needsSites ? await dbGetSitesForEnforcement(orgId) : [];
  return resolveShiftLocation(input, sites);
}

/**
 * The schedule from two weeks back to four weeks ahead, each shift compared
 * with the member's actual clock times. Admins see every member's shifts;
 * members see their own.
 */
export async function getSchedule(): Promise<
  SerializableResult<ScheduledShiftWithStatus[], { reason: string }>
> {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }
  // Without the paid feature there is simply no schedule to show.
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return { value: [], ok: true };
  }

  const isAdmin = orgRole === "org:admin";
  // The ranges depend on the clock, so this can't be part of a prerender.
  await connection();
  const now = new Date();
  // Whole days keep the cache keys stable across requests.
  const rangeStart = startOfDay(subDays(now, SCHEDULE_PAST_DAYS));
  const rangeEnd = startOfDay(addDays(now, SCHEDULE_FUTURE_DAYS + 1));
  // A day of slack before the range catches clock-ins made ahead of the
  // first shift (or a shift still running when it began).
  const entriesStart = subDays(rangeStart, 1);

  return await Promise.all([
    dbGetScheduledShifts(orgId, isAdmin ? null : userId, rangeStart, rangeEnd),
    isAdmin
      ? dbGetOrgTimeEntries(orgId, entriesStart, rangeEnd)
      : dbGetTimeEntries(userId, orgId, entriesStart, rangeEnd),
  ])
    .then(([shifts, entries]) => ({
      value: evaluateShifts(shifts, entries, now),
      ok: true as const,
    }))
    .catch((e) => {
      console.error("Error fetching schedule: ", e);
      return { error: { reason: "Error fetching schedule" }, ok: false };
    });
}

/**
 * The signed-in member's own shifts from yesterday through tomorrow, for the
 * time clock's countdown to the end of the shift they're working. Empty
 * without the scheduling feature.
 */
export async function getMyCurrentShifts(): Promise<
  SerializableResult<ScheduledShift[], { reason: string }>
> {
  const { userId, orgId, has } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return { value: [], ok: true };
  }

  // The range depends on the clock, so this can't be part of a prerender.
  await connection();
  const now = new Date();
  // Whole days keep the cache key stable across requests. A shift can last
  // up to a day, so one that started yesterday may still be running.
  return await dbGetScheduledShifts(
    orgId,
    userId,
    startOfDay(subDays(now, 1)),
    startOfDay(addDays(now, 2)),
  )
    .then((value) => ({ value, ok: true as const }))
    .catch((e) => {
      console.error("Error fetching current shifts: ", e);
      return { error: { reason: "Error fetching shifts" }, ok: false };
    });
}

/** Publishes a shift for a member of the admin's organization. */
export async function createScheduledShiftDal(
  memberId: string,
  shiftStart: Date,
  shiftEnd: Date,
  note?: string | null,
  localDays?: { start: string; end: string } | null,
  location?: ShiftLocationInput | null,
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return errAsync({ reason: SCHEDULING_UPGRADE_REASON } as const);
  }

  const invalid = invalidShiftReason(shiftStart, shiftEnd);
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }
  const trimmedNote = note?.trim() || null;
  if (trimmedNote && trimmedNote.length > MAX_SHIFT_NOTE_LENGTH) {
    return errAsync({ reason: "Note is too long" } as const);
  }

  let shiftLocation: ShiftLocation = NO_SHIFT_LOCATION;
  if (location) {
    let resolved: ReturnType<typeof resolveShiftLocation>;
    try {
      resolved = await shiftLocationFor(orgId, location);
    } catch (e) {
      console.error("Error checking shift location: ", e);
      return errAsync({ reason: "Failed to create shift" } as const);
    }
    if (!resolved.ok) {
      return errAsync({ reason: resolved.reason });
    }
    shiftLocation = resolved.value;
  }

  const members = await getOrgMembers();
  if (!members.some((member) => member.id === memberId)) {
    return errAsync({ reason: "Member not found" } as const);
  }

  // Members can still clock in on their time off, but they can't be
  // scheduled for it.
  const days = shiftCalendarDays(shiftStart, shiftEnd, localDays);
  let timeOff: TimeOffRequest[];
  try {
    timeOff = await dbGetApprovedTimeOffForPeriod(
      memberId,
      orgId,
      days.start,
      days.end,
    );
  } catch (e) {
    console.error("Error checking time off: ", e);
    return errAsync({ reason: "Failed to create shift" } as const);
  }
  if (timeOff.length > 0) {
    return errAsync({
      reason: `This member has approved time off on ${formatTimeOffDates(timeOff[0])}`,
    } as const);
  }

  // One person can't be in two shifts at once; this also stops the same
  // shift being published twice.
  try {
    if (
      await dbGetOverlappingScheduledShift(
        orgId,
        memberId,
        shiftStart,
        shiftEnd,
      )
    ) {
      return errAsync({ reason: OVERLAPPING_SHIFT_REASON } as const);
    }
  } catch (e) {
    console.error("Error checking overlapping shifts: ", e);
    return errAsync({ reason: "Failed to create shift" } as const);
  }

  return await dbCreateScheduledShift(
    orgId,
    memberId,
    shiftStart,
    shiftEnd,
    trimmedNote,
    userId,
    shiftLocation,
  )
    .then((created) => okAsync(created))
    .catch((e) => {
      console.error("Error creating shift: ", e);
      return errAsync({ reason: "Failed to create shift" } as const);
    });
}

/**
 * Moves a published shift to new times and/or changes its note. The same
 * checks as publishing apply, including the member's approved time off.
 */
export async function updateScheduledShiftDal(
  id: number,
  shiftStart: Date,
  shiftEnd: Date,
  note?: string | null,
  localDays?: { start: string; end: string } | null,
  /** Omit to keep the shift's location; `{}` clears it. */
  location?: ShiftLocationInput | null,
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return errAsync({ reason: SCHEDULING_UPGRADE_REASON } as const);
  }

  const invalid = invalidShiftReason(shiftStart, shiftEnd);
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }
  const trimmedNote = note?.trim() || null;
  if (trimmedNote && trimmedNote.length > MAX_SHIFT_NOTE_LENGTH) {
    return errAsync({ reason: "Note is too long" } as const);
  }

  let timeOff: TimeOffRequest[];
  let overlapping: ScheduledShift | undefined;
  let shiftLocation: ShiftLocation | undefined;
  try {
    const existing = await dbGetScheduledShiftById(id, orgId);
    if (!existing) {
      return errAsync({ reason: "Shift not found" } as const);
    }
    if (location) {
      const resolved = await shiftLocationFor(orgId, location);
      if (!resolved.ok) {
        return errAsync({ reason: resolved.reason });
      }
      shiftLocation = resolved.value;
    }
    const days = shiftCalendarDays(shiftStart, shiftEnd, localDays);
    timeOff = await dbGetApprovedTimeOffForPeriod(
      existing.user_id,
      orgId,
      days.start,
      days.end,
    );
    overlapping = await dbGetOverlappingScheduledShift(
      orgId,
      existing.user_id,
      shiftStart,
      shiftEnd,
      id,
    );
  } catch (e) {
    console.error("Error checking shift: ", e);
    return errAsync({ reason: "Failed to update shift" } as const);
  }
  if (timeOff.length > 0) {
    return errAsync({
      reason: `This member has approved time off on ${formatTimeOffDates(timeOff[0])}`,
    } as const);
  }
  if (overlapping) {
    return errAsync({ reason: OVERLAPPING_SHIFT_REASON } as const);
  }

  return await dbUpdateScheduledShift(
    id,
    orgId,
    shiftStart,
    shiftEnd,
    trimmedNote,
    shiftLocation,
  )
    .then(
      (
        updated,
      ): ResultAsync<
        ScheduledShift,
        { readonly reason: "Shift not found" }
      > => {
        if (!updated) {
          return errAsync({ reason: "Shift not found" } as const);
        }
        return okAsync(updated);
      },
    )
    .catch((e) => {
      console.error("Error updating shift: ", e);
      return errAsync({ reason: "Failed to update shift" } as const);
    });
}

export async function deleteScheduledShiftDal(id: number) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return errAsync({ reason: SCHEDULING_UPGRADE_REASON } as const);
  }

  return await dbDeleteScheduledShift(id, orgId)
    .then(
      (
        deleted,
      ): ResultAsync<
        ScheduledShift,
        { readonly reason: "Shift not found" }
      > => {
        if (!deleted) {
          return errAsync({ reason: "Shift not found" } as const);
        }
        return okAsync(deleted);
      },
    )
    .catch((e) => {
      console.error("Error deleting shift: ", e);
      return errAsync({ reason: "Failed to delete shift" } as const);
    });
}

/**
 * Makes a published shift repeat every week until stopped. The daily job
 * makes the coming weeks from it; the caller makes the first ones right away.
 */
export async function startShiftSeriesDal(
  shiftId: number,
  timezone: string | null | undefined,
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return errAsync({ reason: SCHEDULING_UPGRADE_REASON } as const);
  }
  if (!isValidTimeZone(timezone)) {
    return errAsync({ reason: "Couldn't tell your time zone" } as const);
  }

  try {
    const shift = await dbGetScheduledShiftById(shiftId, orgId);
    if (!shift) {
      return errAsync({ reason: "Shift not found" } as const);
    }
    if (shift.series_id != null) {
      const existing = await dbGetShiftSeriesById(shift.series_id, orgId);
      if (existing && existing.ended_at === null) {
        return errAsync({
          reason: "This shift already repeats weekly",
        } as const);
      }
    }
    const series = await dbCreateShiftSeries(shift, timezone, userId);
    return okAsync({ shift, series });
  } catch (e) {
    console.error("Error starting a repeating shift: ", e);
    return errAsync({ reason: "Failed to repeat shift" } as const);
  }
}

/**
 * Stops a shift repeating: no more weeks are made, and the weeks already made
 * after `shiftId` are removed (that shift and the ones before it stay).
 */
export async function stopShiftSeriesDal(shiftId: number) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: SCHEDULING_FEATURE })) {
    return errAsync({ reason: SCHEDULING_UPGRADE_REASON } as const);
  }

  try {
    const shift = await dbGetScheduledShiftById(shiftId, orgId);
    if (!shift) {
      return errAsync({ reason: "Shift not found" } as const);
    }
    if (shift.series_id == null) {
      return errAsync({ reason: "This shift doesn't repeat" } as const);
    }
    await dbEndShiftSeries(shift.series_id, orgId);
    const removed = await dbDeleteShiftSeriesShiftsAfter(
      shift.series_id,
      orgId,
      new Date(shift.shift_start),
    );
    return okAsync({ shift, removed });
  } catch (e) {
    console.error("Error stopping a repeating shift: ", e);
    return errAsync({ reason: "Failed to stop repeating" } as const);
  }
}

/* ------------------------------------------------------------ time off -- */

/** How far back the time off list (and the Hours view) can see. */
const TIME_OFF_LOOKBACK_DAYS = 400;

/**
 * Time off requests ending in the last ~13 months or later. Admins see every
 * member's; members see their own.
 */
export async function getTimeOffRequests(): Promise<
  SerializableResult<TimeOffRequest[], { reason: string }>
> {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }
  // Without the paid feature there is no time off, so Hours and reports
  // don't count any either.
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return { value: [], ok: true };
  }

  // Reads the clock, so it can't be part of a prerender.
  await connection();
  const since = format(
    subDays(new Date(), TIME_OFF_LOOKBACK_DAYS),
    "yyyy-MM-dd",
  );
  return await dbGetTimeOffRequests(
    orgId,
    orgRole === "org:admin" ? null : userId,
    since,
  )
    .then((requests) => ({ value: requests, ok: true as const }))
    .catch((e) => {
      console.error("Error fetching time off: ", e);
      return { error: { reason: "Error fetching time off" }, ok: false };
    });
}

/**
 * Why a vacation request would go over the member's PTO allowance, counting
 * their other requests with one of `statuses`; null when it fits.
 */
async function ptoAllowanceProblem(
  orgId: string,
  request: Pick<
    TimeOffRequest,
    "user_id" | "request_type" | "start_date" | "end_date"
  > & { id?: number },
  statuses: TimeOffStatus[],
) {
  if (request.request_type !== "vacation") return null;
  const allowance = await dbGetTimeOffAllowance(request.user_id, orgId);
  if (allowance === null) return null;
  const existing = await dbGetPtoRequestsForPeriod(
    request.user_id,
    orgId,
    `${request.start_date.slice(0, 4)}-01-01`,
    `${request.end_date.slice(0, 4)}-12-31`,
    statuses,
  );
  return ptoOverAllowanceReason(request, allowance, existing, statuses);
}

/**
 * Any member can ask for time off for themselves. Admins can also record
 * time off for another member (`memberId`) and file it already approved
 * (`approve`).
 */
export async function createTimeOffRequestDal(
  type: TimeOffType,
  startDate: string,
  endDate: string,
  hoursPerDay: number,
  note?: string | null,
  options?: { memberId?: string | null; approve?: boolean },
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return errAsync({ reason: TIME_OFF_UPGRADE_REASON } as const);
  }
  const targetUserId = options?.memberId || userId;
  const forSomeoneElse = targetUserId !== userId;
  const approve = options?.approve === true;
  if ((forSomeoneElse || approve) && orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }

  const invalid = invalidTimeOffReason({
    type,
    startDate,
    endDate,
    hoursPerDay,
  });
  if (invalid) {
    return errAsync({ reason: invalid } as const);
  }
  const trimmedNote = note?.trim() || null;
  if (trimmedNote && trimmedNote.length > MAX_TIME_OFF_NOTE_LENGTH) {
    return errAsync({ reason: "Note is too long" } as const);
  }

  if (forSomeoneElse) {
    const members = await getOrgMembers();
    if (!members.some((member) => member.id === targetUserId)) {
      return errAsync({ reason: "Member not found" } as const);
    }
  }

  // Pending requests count too, so a member can't queue up more PTO than
  // they have while waiting for approval.
  const overAllowance = await ptoAllowanceProblem(
    orgId,
    {
      user_id: targetUserId,
      request_type: type,
      start_date: startDate,
      end_date: endDate,
    },
    ["pending", "approved"],
  ).catch((e) => {
    console.error("Error checking PTO allowance: ", e);
    return "Failed to request time off";
  });
  if (overAllowance) {
    return errAsync({ reason: overAllowance });
  }

  return await dbCreateTimeOffRequest(
    orgId,
    targetUserId,
    type,
    startDate,
    endDate,
    hoursPerDay,
    trimmedNote,
    approve ? userId : null,
  )
    .then(
      (
        created,
      ): ResultAsync<
        TimeOffRequest,
        {
          readonly reason:
            | "You already have time off on those dates"
            | "This member already has time off on those dates";
        }
      > => {
        if (!created) {
          return errAsync({
            reason: forSomeoneElse
              ? "This member already has time off on those dates"
              : "You already have time off on those dates",
          } as const);
        }
        return okAsync(created);
      },
    )
    .catch((e) => {
      console.error("Error requesting time off: ", e);
      return errAsync({ reason: "Failed to request time off" } as const);
    });
}

/** Admins approve or deny pending requests. */
export async function reviewTimeOffRequestDal(
  id: number,
  decision: "approved" | "denied",
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return errAsync({ reason: TIME_OFF_UPGRADE_REASON } as const);
  }
  if (decision !== "approved" && decision !== "denied") {
    return errAsync({ reason: "Invalid decision" } as const);
  }

  if (decision === "approved") {
    const overAllowance = await dbGetTimeOffRequest(id, orgId)
      .then((request) =>
        request ? ptoAllowanceProblem(orgId, request, ["approved"]) : null,
      )
      .catch((e) => {
        console.error("Error checking PTO allowance: ", e);
        return "Failed to review request";
      });
    if (overAllowance) {
      return errAsync({ reason: overAllowance });
    }
  }

  return await dbReviewTimeOffRequest(id, orgId, decision, userId)
    .then(
      (
        updated,
      ): ResultAsync<
        TimeOffRequest,
        { readonly reason: "Request not found or already reviewed" }
      > => {
        if (!updated) {
          return errAsync({
            reason: "Request not found or already reviewed",
          } as const);
        }
        return okAsync(updated);
      },
    )
    .catch((e) => {
      console.error("Error reviewing time off: ", e);
      return errAsync({ reason: "Failed to review request" } as const);
    });
}

/**
 * Members withdraw their own pending requests; admins can also cancel
 * approved time off.
 */
export async function cancelTimeOffRequestDal(id: number) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return errAsync({ reason: TIME_OFF_UPGRADE_REASON } as const);
  }

  return await dbCancelTimeOffRequest(
    id,
    orgId,
    userId,
    orgRole === "org:admin",
  )
    .then(
      (
        updated,
      ): ResultAsync<
        TimeOffRequest,
        { readonly reason: "Request not found or can't be cancelled" }
      > => {
        if (!updated) {
          return errAsync({
            reason: "Request not found or can't be cancelled",
          } as const);
        }
        return okAsync(updated);
      },
    )
    .catch((e) => {
      console.error("Error cancelling time off: ", e);
      return errAsync({ reason: "Failed to cancel request" } as const);
    });
}

/**
 * Yearly PTO allowances. Admins see every member's; members see their own.
 */
export async function getTimeOffAllowances(): Promise<
  SerializableResult<TimeOffAllowance[], { reason: string }>
> {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId) {
    return {
      error: { reason: "Unauthorized or no organization selected" },
      ok: false,
    };
  }
  // Allowances only matter with the time off feature.
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return { value: [], ok: true };
  }
  return await dbGetTimeOffAllowances(
    orgId,
    orgRole === "org:admin" ? null : userId,
  )
    .then((allowances) => ({ value: allowances, ok: true as const }))
    .catch((e) => {
      console.error("Error fetching PTO allowances: ", e);
      return { error: { reason: "Error fetching PTO allowances" }, ok: false };
    });
}

/** Admins set how many PTO days a member gets per year; null = no limit. */
export async function setTimeOffAllowanceDal(
  memberId: string,
  ptoDays: number | null,
) {
  const { userId, orgId, orgRole, has } = await auth.protect();
  if (!userId || !orgId || orgRole !== "org:admin") {
    return errAsync({ reason: "Unauthorized" } as const);
  }
  if (!has({ feature: TIME_OFF_FEATURE })) {
    return errAsync({ reason: TIME_OFF_UPGRADE_REASON } as const);
  }
  if (ptoDays !== null) {
    const invalid = invalidAllowanceReason(ptoDays);
    if (invalid) return errAsync({ reason: invalid });
  }

  const members = await getOrgMembers();
  if (!members.some((member) => member.id === memberId)) {
    return errAsync({ reason: "Member not found" } as const);
  }

  return await dbSetTimeOffAllowance(orgId, memberId, ptoDays)
    .then((saved) => okAsync(saved))
    .catch((e) => {
      console.error("Error saving PTO allowance: ", e);
      return errAsync({ reason: "Failed to save PTO allowance" } as const);
    });
}

/**
 * The path of the signed-in member's private calendar feed for the current
 * org, for subscribing to their shifts in a calendar app. A member without a
 * feed nonce (who only ever had a legacy, unrevocable v1 link) is given one
 * first, so the link shown is always a revocable v2 one. Null when there is
 * no org or the server has no secret to sign feed URLs with.
 */
export async function getCalendarFeedPath(): Promise<string | null> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) return null;
  const client = await clerkClient();
  const user = await client.users.getUser(userId).catch(() => null);
  if (!user) return null;
  let nonce = feedNonceFrom(
    user.privateMetadata as Record<string, unknown> | undefined,
  );
  if (!nonce) {
    nonce = newFeedNonce();
    try {
      await client.users.updateUserMetadata(userId, {
        privateMetadata: { [FEED_NONCE_METADATA_KEY]: nonce },
      });
    } catch (e) {
      console.error("Error saving calendar feed nonce: ", e);
      return null;
    }
  }
  const token = createFeedToken(orgId, userId, nonce);
  return token ? feedPath(token) : null;
}

/**
 * Rotates the signed-in member's feed nonce, so every calendar feed URL
 * they've shared or subscribed to stops working, and returns the new path.
 */
export async function resetCalendarFeedPath(): Promise<string | null> {
  const { userId, orgId } = await auth.protect();
  if (!userId || !orgId) return null;
  const nonce = newFeedNonce();
  const client = await clerkClient();
  await client.users.updateUserMetadata(userId, {
    privateMetadata: { [FEED_NONCE_METADATA_KEY]: nonce },
  });
  const token = createFeedToken(orgId, userId, nonce);
  return token ? feedPath(token) : null;
}
