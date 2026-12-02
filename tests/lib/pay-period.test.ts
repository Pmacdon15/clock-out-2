import { describe, expect, it } from "vitest";
import {
  describeHoldback,
  describeMonthDay,
  describePayFrequency,
  formatPayday,
  formatPayPeriodRange,
  getPayPeriod,
  isPayPeriodEnabled,
  isPayPeriodFrequency,
  isValidHoldbackDays,
  isValidMonthDays,
  isValidPayPeriodInput,
  listPayPeriods,
  MAX_HOLDBACK_DAYS,
  parseDateOnly,
  payPeriodRangeValue,
} from "@/lib/pay-period";
import type { PayPeriodSettingsData } from "@/lib/types";

const settings = (
  overrides: Partial<PayPeriodSettingsData> = {},
): PayPeriodSettingsData => ({
  org_id: "org_1",
  enabled: true,
  frequency: "weekly",
  // A Friday.
  anchor_payday: "2026-11-13",
  holdback_days: 7,
  ...overrides,
});

const day = (value: string) => new Date(`${value}T00:00:00`);
const ymd = (date: Date) => date.toLocaleDateString("en-CA");

describe("isPayPeriodFrequency", () => {
  it("accepts weekly, bi-weekly and semi-monthly only", () => {
    expect(isPayPeriodFrequency("weekly")).toBe(true);
    expect(isPayPeriodFrequency("bi-weekly")).toBe(true);
    expect(isPayPeriodFrequency("semi-monthly")).toBe(true);
    expect(isPayPeriodFrequency("monthly")).toBe(false);
    expect(isPayPeriodFrequency(undefined)).toBe(false);
  });
});

describe("parseDateOnly", () => {
  it("parses a YYYY-MM-DD date as local midnight", () => {
    expect(parseDateOnly("2026-11-13")).toEqual(day("2026-11-13"));
  });

  it.each([
    ["a non-string", 20261113],
    ["a timestamp", "2026-11-13T00:00:00"],
    ["an impossible date", "2026-02-30"],
    ["an empty string", ""],
  ])("rejects %s", (_label, value) => {
    expect(parseDateOnly(value)).toBeNull();
  });
});

describe("isValidHoldbackDays", () => {
  it("accepts whole days from 0 to the maximum", () => {
    expect(isValidHoldbackDays(0)).toBe(true);
    expect(isValidHoldbackDays(7)).toBe(true);
    expect(isValidHoldbackDays(MAX_HOLDBACK_DAYS)).toBe(true);
  });

  it.each([-1, MAX_HOLDBACK_DAYS + 1, 1.5, Number.NaN, "7"])(
    "rejects %s",
    (value) => {
      expect(isValidHoldbackDays(value)).toBe(false);
    },
  );
});

describe("isValidPayPeriodInput", () => {
  const valid = {
    enabled: true,
    frequency: "bi-weekly",
    anchorPayday: "2026-11-13",
    holdbackDays: 0,
  };

  it("accepts complete settings", () => {
    expect(isValidPayPeriodInput(valid)).toBe(true);
    expect(isValidPayPeriodInput({ ...valid, enabled: false })).toBe(true);
  });

  it.each([
    ["a non-boolean enabled", { enabled: "yes" }],
    ["an unknown frequency", { frequency: "monthly" }],
    ["a bad payday", { anchorPayday: "soon" }],
    ["a bad hold-back", { holdbackDays: -7 }],
  ])("rejects %s", (_label, patch) => {
    expect(isValidPayPeriodInput({ ...valid, ...patch })).toBe(false);
  });
});

describe("isPayPeriodEnabled", () => {
  it("is true only for enabled, valid settings", () => {
    expect(isPayPeriodEnabled(settings())).toBe(true);
    expect(isPayPeriodEnabled(settings({ enabled: false }))).toBe(false);
    expect(isPayPeriodEnabled(settings({ anchor_payday: "nope" }))).toBe(false);
    expect(isPayPeriodEnabled(null)).toBe(false);
    expect(isPayPeriodEnabled(undefined)).toBe(false);
  });
});

describe("getPayPeriod", () => {
  it("pays a week held back by one week on the following Friday", () => {
    const period = getPayPeriod(settings(), day("2026-11-03"));
    expect(ymd(period.start)).toBe("2026-10-31");
    expect(ymd(period.end)).toBe("2026-11-06");
    expect(period.end.getHours()).toBe(23);
    expect(ymd(period.payday)).toBe("2026-11-13");
  });

  it("moves to the next period on the day after a period ends", () => {
    const period = getPayPeriod(settings(), day("2026-11-07"));
    expect(ymd(period.start)).toBe("2026-11-07");
    expect(ymd(period.payday)).toBe("2026-11-20");
  });

  it("ends the period on payday with no hold-back", () => {
    const period = getPayPeriod(
      settings({ holdback_days: 0 }),
      day("2026-11-13"),
    );
    expect(ymd(period.start)).toBe("2026-11-07");
    expect(ymd(period.end)).toBe("2026-11-13");
    expect(ymd(period.payday)).toBe("2026-11-13");
  });

  it("covers 14 days for bi-weekly pay, before and after the anchor", () => {
    const biWeekly = settings({ frequency: "bi-weekly" });
    const later = getPayPeriod(biWeekly, day("2026-12-01"));
    expect(ymd(later.start)).toBe("2026-11-21");
    expect(ymd(later.end)).toBe("2026-12-04");
    expect(ymd(later.payday)).toBe("2026-12-11");

    const earlier = getPayPeriod(biWeekly, day("2026-01-05"));
    expect(ymd(earlier.payday)).toBe("2026-01-23");
    expect(ymd(earlier.start)).toBe("2026-01-03");
    expect(ymd(earlier.end)).toBe("2026-01-16");
  });

  it("steps by offset", () => {
    const base = day("2026-11-03");
    expect(ymd(getPayPeriod(settings(), base, 1).payday)).toBe("2026-11-20");
    expect(ymd(getPayPeriod(settings(), base, -2).payday)).toBe("2026-10-30");
  });
});

describe("listPayPeriods", () => {
  it("lists upcoming, current then earlier periods, newest first", () => {
    const periods = listPayPeriods(settings(), day("2026-11-03"), 2, 1);
    expect(periods.map((p) => ymd(p.payday))).toEqual([
      "2026-11-20",
      "2026-11-13",
      "2026-11-06",
      "2026-10-30",
    ]);
  });
});

describe("formatting", () => {
  const period = getPayPeriod(settings(), day("2026-11-03"));

  it("formats the range param, dates and payday", () => {
    expect(payPeriodRangeValue(period)).toBe(
      "2026-10-31T00:00:00.000|2026-11-06T23:59:59.999",
    );
    expect(formatPayPeriodRange(period)).toBe("Oct 31 – Nov 6");
    expect(formatPayday(period)).toBe("Fri, Nov 13");
  });

  it.each([
    [0, "No hold-back"],
    [7, "1 week"],
    [14, "2 weeks"],
    [1, "1 day"],
    [3, "3 days"],
  ])("describes a %i-day hold-back", (days, text) => {
    expect(describeHoldback(days)).toBe(text);
  });
});

describe("semi-monthly pay periods", () => {
  const semi = (
    first: number,
    second: number,
    holdback = 0,
  ): PayPeriodSettingsData =>
    settings({
      frequency: "semi-monthly",
      first_month_day: first,
      second_month_day: second,
      holdback_days: holdback,
    });

  const range = (s: PayPeriodSettingsData, date: string, offset = 0) => {
    const p = getPayPeriod(s, day(date), offset);
    return [ymd(p.start), ymd(p.end), ymd(p.payday)];
  };

  it("pays the 15th and last day for the two halves of the month", () => {
    const s = semi(15, 31);
    expect(range(s, "2026-12-02")).toEqual([
      "2026-12-01",
      "2026-12-15",
      "2026-12-15",
    ]);
    expect(range(s, "2026-12-16")).toEqual([
      "2026-12-16",
      "2026-12-31",
      "2026-12-31",
    ]);
    // February's last day is the 28th.
    expect(range(s, "2027-02-20")).toEqual([
      "2027-02-16",
      "2027-02-28",
      "2027-02-28",
    ]);
  });

  it("pays the 1st and 15th, with each period ending on payday", () => {
    const s = semi(1, 15);
    expect(range(s, "2026-12-02")).toEqual([
      "2026-12-02",
      "2026-12-15",
      "2026-12-15",
    ]);
    expect(range(s, "2026-12-20")).toEqual([
      "2026-12-16",
      "2027-01-01",
      "2027-01-01",
    ]);
    expect(range(s, "2026-12-01")).toEqual([
      "2026-11-16",
      "2026-12-01",
      "2026-12-01",
    ]);
  });

  it("clamps a day past a short month to its last day", () => {
    const s = semi(1, 30);
    expect(range(s, "2027-02-10")).toEqual([
      "2027-02-02",
      "2027-02-28",
      "2027-02-28",
    ]);
    expect(range(s, "2027-03-05")).toEqual([
      "2027-03-02",
      "2027-03-30",
      "2027-03-30",
    ]);
  });

  it("pays once when both days fall past a short month's end", () => {
    const s = semi(29, 31);
    expect(range(s, "2027-02-10")).toEqual([
      "2027-02-01",
      "2027-02-28",
      "2027-02-28",
    ]);
    expect(range(s, "2027-03-01")).toEqual([
      "2027-03-01",
      "2027-03-29",
      "2027-03-29",
    ]);
  });

  it("falls back to 2-week periods when the days are missing", () => {
    const s = settings({ frequency: "semi-monthly", holdback_days: 0 });
    expect(range(s, "2026-11-13")).toEqual([
      "2026-10-31",
      "2026-11-13",
      "2026-11-13",
    ]);
    expect(describePayFrequency(s)).toBe("twice a month");
  });

  it("steps forward and back by offset across months", () => {
    const s = semi(1, 16);
    expect(range(s, "2026-12-10", 1)).toEqual([
      "2026-12-17",
      "2027-01-01",
      "2027-01-01",
    ]);
    expect(range(s, "2026-12-10", -2)).toEqual([
      "2026-11-02",
      "2026-11-16",
      "2026-11-16",
    ]);
  });

  it("shifts periods back by a hold-back", () => {
    const s = semi(15, 31, 7);
    // Paid Dec 31 for Dec 9–24 (Dec 15 − 7 + 1 to Dec 31 − 7).
    expect(range(s, "2026-12-20")).toEqual([
      "2026-12-09",
      "2026-12-24",
      "2026-12-31",
    ]);
  });

  it("lists contiguous periods", () => {
    const periods = listPayPeriods(semi(1, 15), day("2026-12-10"), 3, 3);
    for (let i = 0; i < periods.length - 1; i++) {
      expect(ymd(addDaysLocal(periods[i + 1].end, 1))).toBe(
        ymd(periods[i].start),
      );
    }
  });

  it("validates the two days", () => {
    expect(isValidMonthDays([1, 15])).toBe(true);
    expect(isValidMonthDays([15, 31])).toBe(true);
    expect(isValidMonthDays([15, 15])).toBe(false);
    expect(isValidMonthDays([16, 1])).toBe(false);
    expect(isValidMonthDays([0, 15])).toBe(false);
    expect(isValidMonthDays([1, 32])).toBe(false);
    expect(
      isValidPayPeriodInput({
        enabled: true,
        frequency: "semi-monthly",
        anchorPayday: "2026-12-01",
        holdbackDays: 0,
      }),
    ).toBe(false);
    expect(isPayPeriodEnabled(semi(1, 15))).toBe(true);
    expect(isPayPeriodEnabled(semi(15, 1))).toBe(false);
  });

  it("describes the paydays in words", () => {
    expect(describeMonthDay(1)).toBe("1st");
    expect(describeMonthDay(22)).toBe("22nd");
    expect(describeMonthDay(13)).toBe("13th");
    expect(describeMonthDay(31)).toBe("last day");
    expect(describePayFrequency(semi(15, 31))).toBe(
      "twice a month, on the 15th and last day",
    );
  });
});

function addDaysLocal(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}
