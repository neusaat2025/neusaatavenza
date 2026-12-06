import { describe, expect, it } from "vitest";
import {
  accruedSoFar, allocateCredits, canHold, compOffDays, compOffExpiry, remainingDays, type Credit, type Hold, countWorkingDays, daysBetween, entitlementFor, isOnProbation, pickPolicy, policiesClash, round1, shareOfYear,
} from "./leave-rules.js";

const annual = { annualQuota: 12, accrual: "annual" as const, prorateOnJoining: true };
const settings = { prorationEnabled: true, joiningCutoffDay: 15 };

describe("shareOfYear and round1", () => {
  it("rounds ties up without floating-point error", () => {
    expect(shareOfYear(3, 1)).toBe(0.3); // exactly 0.25
    expect(shareOfYear(15, 7)).toBe(8.8); // exactly 8.75
    expect(shareOfYear(12, 12)).toBe(12);
    expect(shareOfYear(12, 99)).toBe(12);
    expect(shareOfYear(12, -3)).toBe(0);
    expect(round1(0.1 + 0.2)).toBe(0.3);
    expect(round1(-0.5)).toBe(-0.5);
  });
});

describe("entitlement", () => {
  it("counts the joining month up to and including the cut-off day", () => {
    expect(entitlementFor(annual, settings, "2026-07-15", 2026)).toBe(6);
    expect(entitlementFor(annual, settings, "2026-07-16", 2026)).toBe(5);
    expect(entitlementFor(annual, settings, "2026-12-31", 2026)).toBe(0);
    expect(entitlementFor(annual, settings, "2026-01-01", 2026)).toBe(12);
  });

  it("is full in later years, and nothing before joining", () => {
    expect(entitlementFor(annual, settings, "2026-07-16", 2027)).toBe(12);
    expect(entitlementFor(annual, settings, "2026-07-16", 2025)).toBe(0);
  });

  it("is full when reduction is off, or for monthly accrual", () => {
    expect(entitlementFor(annual, { ...settings, prorationEnabled: false }, "2026-07-16", 2026)).toBe(12);
    expect(entitlementFor({ ...annual, prorateOnJoining: false }, settings, "2026-07-16", 2026)).toBe(12);
    expect(entitlementFor({ ...annual, accrual: "monthly" }, settings, "2026-07-16", 2026)).toBe(12);
  });
});

describe("monthly accrual", () => {
  const at = (joined: string, year: number, today: string) => accruedSoFar(18, "monthly", joined, year, today);
  it("credits each month, starting with the joining month", () => {
    expect(at("2020-01-01", 2026, "2026-01-01")).toBe(1.5);
    expect(at("2020-01-01", 2026, "2026-12-31")).toBe(18);
    expect(at("2026-10-31", 2026, "2026-12-01")).toBe(4.5);
    expect(at("2026-10-31", 2026, "2026-09-01")).toBe(0);
  });
  it("is complete for past years and empty for future ones", () => {
    expect(at("2020-01-01", 2025, "2026-03-01")).toBe(18);
    expect(at("2020-01-01", 2027, "2026-03-01")).toBe(0);
    expect(accruedSoFar(18, "annual", "2020-01-01", 2027, "2026-03-01")).toBe(18);
  });
});

describe("probation", () => {
  const check = (confirmationDate: string | null, probationEndDate: string | null) =>
    isOnProbation({ confirmationDate, probationEndDate }, "2026-12-01");
  it("ends on the confirmation date, or after the probation end date", () => {
    expect(check("2026-12-02", null)).toBe(true);
    expect(check("2026-12-01", null)).toBe(false);
    expect(check(null, "2026-12-01")).toBe(true);
    expect(check(null, "2026-11-30")).toBe(false);
    expect(check("2026-06-01", "2027-01-01")).toBe(false); // confirmed early
    expect(check(null, null)).toBe(false);
  });
});

describe("choosing a policy", () => {
  const everyone = { id: "all", gradeIds: [], departmentIds: [] };
  const grade = { id: "grade", gradeIds: ["g1"], departmentIds: [] };
  const dept = { id: "dept", gradeIds: [], departmentIds: ["d1"] };
  const pick = (list: Array<typeof everyone>, gradeId: string | null, departmentId: string | null) => pickPolicy(list, { gradeId, departmentId })?.id ?? null;

  it("prefers grade, then department, then everyone", () => {
    const list = [everyone, dept, grade] as never;
    expect(pick(list, "g1", "d1")).toBe("grade");
    expect(pick(list, "g2", "d1")).toBe("dept");
    expect(pick(list, null, null)).toBe("all");
  });
  it("never gives somebody a policy meant for other people", () => {
    expect(pick([grade, dept] as never, "g2", "d2")).toBeNull();
    expect(pick([grade, dept] as never, null, null)).toBeNull();
  });
  it("spots pairs that would be ambiguous", () => {
    expect(policiesClash(everyone, everyone)).toBe(true);
    expect(policiesClash(grade, { gradeIds: ["g0", "g1"], departmentIds: [] })).toBe(true);
    expect(policiesClash(everyone, grade)).toBe(false);
    expect(policiesClash(grade, dept)).toBe(false);
  });
});

describe("counting days", () => {
  const monToSat = [1, 2, 3, 4, 5, 6];
  it("leaves out weekly offs and holidays", () => {
    // 2026-11-09 is a Monday.
    expect(countWorkingDays("2026-11-09", "2026-11-15", monToSat, new Set())).toBe(6);
    expect(countWorkingDays("2026-11-09", "2026-11-15", [1, 2, 3, 4, 5], new Set(["2026-11-10"]))).toBe(4);
    expect(countWorkingDays("2026-11-15", "2026-11-15", monToSat, new Set())).toBe(0);
    // A holiday on a weekly off is not taken away twice.
    expect(countWorkingDays("2026-11-09", "2026-11-15", monToSat, new Set(["2026-11-15"]))).toBe(6);
  });
  it("handles leap years and month ends", () => {
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(countWorkingDays("2028-02-28", "2028-03-01", [0, 1, 2, 3, 4, 5, 6], new Set())).toBe(3);
  });
});

describe("comp-off", () => {
  const credit = (earned: string, until: string, days = 1): Credit => ({ earned, until, days });
  const hold = (on: string, days = 1): Hold => ({ on, days });

  it("earns half a day below 8 hours, and expires after the set months", () => {
    expect([0.5, 7.75, 8, 24].map(compOffDays)).toEqual([0.5, 0.5, 1, 1]);
    expect(compOffExpiry("2026-12-13", 3)).toBe("2027-03-13");
    expect(compOffExpiry("2026-11-30", 3)).toBe("2027-03-02"); // no 30 February, as in HRMS
  });

  it("does not take back a used day when its credit expires", () => {
    // HRMS bug: earn 2, use 1, the first expires, and both were gone.
    const credits = [credit("2026-01-04", "2026-04-04"), credit("2026-03-01", "2026-06-01")];
    const used = [hold("2026-03-20")];
    expect(remainingDays(credits, used, 0, 2026, "2026-03-25")).toBe(1);
    expect(remainingDays(credits, used, 0, 2026, "2026-04-05")).toBe(1);
    expect(remainingDays(credits, used, 0, 2026, "2026-06-01")).toBe(1);
    expect(remainingDays(credits, used, 0, 2026, "2026-06-02")).toBe(0);
  });

  it("can be used across a year end, but not twice", () => {
    const credits = [credit("2026-12-20", "2027-03-20")];
    expect(canHold(credits, [], 0, hold("2027-01-05"))).toBe(true);
    expect(canHold(credits, [hold("2026-12-28")], 0, hold("2027-01-05"))).toBe(false);
    expect(remainingDays(credits, [hold("2026-12-28")], 0, 2027, "2026-12-29")).toBe(0);
    expect(remainingDays(credits, [], 0, 2025, "2026-12-29")).toBe(0);
  });

  it("only covers leave between the date worked and the expiry date", () => {
    const credits = [credit("2026-05-03", "2026-08-03")];
    const ok = (on: string) => canHold(credits, [], 0, hold(on));
    expect([ok("2026-05-03"), ok("2026-05-04"), ok("2026-08-03"), ok("2026-08-04")]).toEqual([false, true, true, false]);
    expect(canHold(credits, [], 0, hold("2026-06-01", 1.5))).toBe(false);
  });

  it("uses the yearly balance for the rest, and never a credit other leave relies on", () => {
    const credits = [credit("2026-01-04", "2026-04-04")];
    expect(canHold(credits, [], 2, hold("2026-02-02", 3))).toBe(true);
    expect(canHold(credits, [], 2, hold("2026-02-02", 3.5))).toBe(false);
    expect(canHold(credits, [], 2, hold("2026-05-04", 3))).toBe(false); // the credit has expired by then
    // The only credit is promised to January, so December leave cannot take it.
    expect(canHold([credit("2026-12-06", "2027-03-06")], [hold("2027-01-05")], 0, hold("2026-12-28"))).toBe(false);
    // Moves the later leave to the later credit to make room.
    const two = [credit("2026-01-04", "2026-04-04"), credit("2026-02-15", "2026-05-15")];
    expect(canHold(two, [hold("2026-02-20")], 0, hold("2026-02-10"))).toBe(true);
  });

  it("lets a correction remove credits, and never goes below zero", () => {
    const credits = [credit("2026-01-04", "2026-04-04")];
    expect(remainingDays(credits, [], -1, 2026, "2026-02-01")).toBe(0);
    expect(canHold(credits, [], -1, hold("2026-02-02"))).toBe(false);
    expect(remainingDays([], [hold("2026-02-02", 5)], 3, 2026, "2026-02-01")).toBe(0);
  });

  it("covers as much leave as an exhaustive search, for 2,000 random cases", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
    const best = (left: Credit[], holds: Hold[]): number => {
      const [first, ...rest] = holds;
      if (!first) return 0;
      let most = best(left, rest);
      left.forEach((c, i) => {
        if (c.earned < first.on && c.until >= first.on) most = Math.max(most, 1 + best(left.filter((_, j) => j !== i), rest));
      });
      return most;
    };
    for (let round = 0; round < 2000; round++) {
      const credits = Array.from({ length: rand(5) }, () => { const start = rand(20); return credit(at(start), at(start + 1 + rand(12))); });
      const holds = Array.from({ length: rand(5) }, () => hold(at(rand(30))));
      expect(holds.length - allocateCredits(credits, holds).uncovered(2026)).toBe(best(credits, holds));
    }
  });
});
