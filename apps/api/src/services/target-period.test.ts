// Target periods, where two mistakes would be invisible until they cost someone
// their incentive.
//
// The fiscal year runs April to March here, so "Q1" is Apr–Jun; treating
// quarters as calendar quarters puts every target in the wrong bucket and looks
// entirely plausible. And the boundaries are Indian local time: an order booked
// at 9pm on the 31st is that month's, but a window computed in UTC would have
// rolled over at half past six that evening and counted it against the next.
import { describe, expect, it } from "vitest";
import {
  availablePeriods,
  fiscalYearOf,
  periodContains,
  periodElapsedFraction,
  periodFor,
  periodFromKey,
  periodOffset,
  periodsAround,
} from "./target-period.js";

/** An instant, given as Indian wall-clock time. */
function ist(text: string): Date {
  // `+05:30` written out, so each fixture reads as the local time a rep would
  // have seen on the clock.
  return new Date(`${text}+05:30`);
}

describe("monthly periods", () => {
  it("runs from the first to the first, in local time", () => {
    const period = periodFor("monthly", ist("2026-04-15T12:00:00"));

    expect(period.key).toBe("2026-04");
    expect(period.label).toBe("Apr 2026");
    expect(period.start.toISOString()).toBe(ist("2026-04-01T00:00:00").toISOString());
    expect(period.end.toISOString()).toBe(ist("2026-05-01T00:00:00").toISOString());
  });

  it("keeps a late-evening order in the month it was booked", () => {
    // The whole reason the boundaries are not UTC. 21:00 IST on the 30th is
    // 15:30 UTC on the 30th — but midnight IST on the 1st is 18:30 UTC on the
    // 30th, so a UTC-computed window would have closed hours earlier.
    const april = periodFor("monthly", ist("2026-04-15T00:00:00"));
    const lateOnTheLastDay = ist("2026-04-30T21:00:00");

    expect(periodContains(april, lateOnTheLastDay)).toBe(true);
    expect(periodContains(periodFor("monthly", ist("2026-05-15T00:00:00")), lateOnTheLastDay))
      .toBe(false);
  });

  it("is half-open, so a boundary instant belongs to exactly one period", () => {
    const april = periodFor("monthly", ist("2026-04-10T00:00:00"));
    const may = periodFor("monthly", ist("2026-05-10T00:00:00"));
    const boundary = ist("2026-05-01T00:00:00");

    expect(periodContains(april, boundary)).toBe(false);
    expect(periodContains(may, boundary)).toBe(true);
    // And they meet exactly — no gap, no overlap.
    expect(april.end.toISOString()).toBe(may.start.toISOString());
  });

  it("crosses the calendar year without help", () => {
    const december = periodFor("monthly", ist("2026-12-20T00:00:00"));
    expect(december.key).toBe("2026-12");
    expect(december.end.toISOString()).toBe(ist("2027-01-01T00:00:00").toISOString());
  });

  it("sorts correctly as a string, which is how period lists are ordered", () => {
    const keys = [
      periodFor("monthly", ist("2026-08-05T00:00:00")).key,
      periodFor("monthly", ist("2026-04-05T00:00:00")).key,
      periodFor("monthly", ist("2026-12-05T00:00:00")).key,
    ].sort();
    expect(keys).toEqual(["2026-04", "2026-08", "2026-12"]);
  });
});

describe("quarterly periods follow the fiscal year, not the calendar", () => {
  it("puts April in Q1", () => {
    const q1 = periodFor("quarterly", ist("2026-04-15T00:00:00"));

    expect(q1.key).toBe("FY2026-Q1");
    expect(q1.label).toBe("Q1 FY2026-27");
    expect(q1.start.toISOString()).toBe(ist("2026-04-01T00:00:00").toISOString());
    expect(q1.end.toISOString()).toBe(ist("2026-07-01T00:00:00").toISOString());
  });

  it("puts January in Q4 of the year that opened last April", () => {
    // The off-by-one this is all about: January 2027 is the fourth quarter of
    // FY2026, not the first quarter of anything.
    const q4 = periodFor("quarterly", ist("2027-01-15T00:00:00"));

    expect(q4.key).toBe("FY2026-Q4");
    expect(q4.label).toBe("Q4 FY2026-27");
    expect(q4.start.toISOString()).toBe(ist("2027-01-01T00:00:00").toISOString());
    expect(q4.end.toISOString()).toBe(ist("2027-04-01T00:00:00").toISOString());
  });

  it("covers every month exactly once across a full year", () => {
    const seen = new Map<string, number>();
    for (let month = 4; month <= 15; month++) {
      const year = month <= 12 ? 2026 : 2027;
      const m = month <= 12 ? month : month - 12;
      const key = periodFor(
        "quarterly",
        ist(`${year}-${String(m).padStart(2, "0")}-15T00:00:00`),
      ).key;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    // Four quarters, three months each, none left over.
    expect([...seen.keys()].sort()).toEqual([
      "FY2026-Q1", "FY2026-Q2", "FY2026-Q3", "FY2026-Q4",
    ]);
    expect([...seen.values()]).toEqual([3, 3, 3, 3]);
  });

  it("honours a calendar-year company when asked", () => {
    const q1 = periodFor("quarterly", ist("2026-02-10T00:00:00"), 1);
    expect(q1.key).toBe("FY2026-Q1");
    expect(q1.label).toBe("Q1 FY2026");
    expect(q1.start.toISOString()).toBe(ist("2026-01-01T00:00:00").toISOString());
  });
});

describe("yearly periods", () => {
  it("runs April to March", () => {
    const fy = periodFor("yearly", ist("2026-09-01T00:00:00"));

    expect(fy.key).toBe("FY2026");
    expect(fy.label).toBe("FY2026-27");
    expect(fy.start.toISOString()).toBe(ist("2026-04-01T00:00:00").toISOString());
    expect(fy.end.toISOString()).toBe(ist("2027-04-01T00:00:00").toISOString());
  });

  it("puts March in the year that opened the previous April", () => {
    expect(periodFor("yearly", ist("2027-03-31T23:00:00")).key).toBe("FY2026");
    expect(periodFor("yearly", ist("2027-04-01T00:30:00")).key).toBe("FY2027");
  });
});

describe("fiscalYearOf", () => {
  it("splits at the fiscal start month", () => {
    expect(fiscalYearOf(2026, 3)).toBe(2025);
    expect(fiscalYearOf(2026, 4)).toBe(2026);
    expect(fiscalYearOf(2026, 12)).toBe(2026);
  });
});

describe("periodFromKey", () => {
  it("round-trips every type", () => {
    for (const date of [ist("2026-04-15T00:00:00"), ist("2027-01-02T00:00:00")]) {
      for (const type of ["monthly", "quarterly", "yearly"] as const) {
        const period = periodFor(type, date);
        const parsed = periodFromKey(period.key);
        expect(parsed, `${type} ${period.key}`).not.toBeNull();
        expect(parsed!.key).toBe(period.key);
        expect(parsed!.start.toISOString()).toBe(period.start.toISOString());
        expect(parsed!.end.toISOString()).toBe(period.end.toISOString());
      }
    }
  });

  it("refuses a key it cannot read rather than guessing a window", () => {
    // A guessed window silently measures a target against the wrong months.
    for (const key of ["", "2026", "2026-13", "2026-00", "Apr-2026", "FY2026-Q5", "FYnope", "garbage"]) {
      expect(periodFromKey(key), key).toBeNull();
    }
  });
});

describe("periodOffset", () => {
  it("steps a month at a time", () => {
    const april = periodFor("monthly", ist("2026-04-10T00:00:00"));
    expect(periodOffset(april, 1).key).toBe("2026-05");
    expect(periodOffset(april, -1).key).toBe("2026-03");
    expect(periodOffset(april, -4).key).toBe("2025-12");
  });

  it("steps a quarter at a time, across the fiscal boundary", () => {
    const q4 = periodFor("quarterly", ist("2027-02-10T00:00:00"));
    expect(q4.key).toBe("FY2026-Q4");
    expect(periodOffset(q4, 1).key).toBe("FY2027-Q1");
    expect(periodOffset(q4, -1).key).toBe("FY2026-Q3");
  });

  it("steps a year at a time", () => {
    const fy = periodFor("yearly", ist("2026-06-01T00:00:00"));
    expect(periodOffset(fy, 1).key).toBe("FY2027");
    expect(periodOffset(fy, -2).key).toBe("FY2024");
  });
});

describe("periodsAround", () => {
  it("offers past periods too, because targets get entered late", () => {
    const list = periodsAround("monthly", ist("2026-04-15T00:00:00"), { back: 2, forward: 1 });
    expect(list.map((p) => p.key)).toEqual(["2026-02", "2026-03", "2026-04", "2026-05"]);
  });
});

describe("periodElapsedFraction", () => {
  it("says how far through the period we are", () => {
    const april = periodFor("monthly", ist("2026-04-15T00:00:00"));

    expect(periodElapsedFraction(april, ist("2026-04-01T00:00:00"))).toBe(0);
    // 15 days of 30, to the hour.
    expect(periodElapsedFraction(april, ist("2026-04-16T00:00:00"))).toBeCloseTo(0.5, 2);
    expect(periodElapsedFraction(april, ist("2026-05-01T00:00:00"))).toBe(1);
  });

  it("clamps outside the period rather than returning nonsense", () => {
    // A finished period is 100% elapsed, not 140%; a future one is 0%, not
    // negative. Either would render as a bar pointing the wrong way.
    const april = periodFor("monthly", ist("2026-04-15T00:00:00"));
    expect(periodElapsedFraction(april, ist("2026-06-01T00:00:00"))).toBe(1);
    expect(periodElapsedFraction(april, ist("2026-01-01T00:00:00"))).toBe(0);
  });
});

describe("availablePeriods", () => {
  it("runs from a year back to the end of the fiscal year three years ahead", () => {
    const today = ist("2026-10-02T10:00:00"); // FY2026-27
    const months = availablePeriods("monthly", today);
    expect(months[0]!.key).toBe("2025-10");
    expect(months.at(-1)!.key).toBe("2030-03");
    expect(months).toHaveLength(12 + 42);

    const quarters = availablePeriods("quarterly", today).map((p) => p.key);
    expect(quarters[0]).toBe("FY2025-Q3");
    expect(quarters.at(-1)).toBe("FY2029-Q4");

    expect(availablePeriods("yearly", today).map((p) => p.key)).toEqual(["FY2025", "FY2026", "FY2027", "FY2028", "FY2029"]);
  });

  it("rolls forward on its own when a new fiscal year starts", () => {
    expect(availablePeriods("monthly", ist("2027-03-31T23:00:00")).at(-1)!.key).toBe("2030-03");
    expect(availablePeriods("monthly", ist("2027-04-01T00:30:00")).at(-1)!.key).toBe("2031-03");
  });

  it("follows the tenant's fiscal start", () => {
    expect(availablePeriods("yearly", ist("2026-10-02T10:00:00"), 1).map((p) => p.label)).toEqual(["FY2025", "FY2026", "FY2027", "FY2028", "FY2029"]);
  });
});
