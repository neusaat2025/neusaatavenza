import { describe, expect, it } from "vitest";
import { zonedInstant } from "./attendance-rules.js";
import { approvalChain, detectShift, isNightShift, overtimeHours, type ShiftRule } from "./shift-rules.js";

const IST = "Asia/Kolkata";
const day = "2027-03-01";
const shift = (code: string, startTime: string, endTime: string, over: Partial<ShiftRule> = {}): ShiftRule =>
  ({ id: code, code, startTime, endTime, actualHours: 9, minHours: 8, graceMinutes: 15, ...over });
const GENERAL = shift("GEN", "09:00", "18:00");
const NIGHT = shift("NIGHT", "22:00", "06:00", { actualHours: 8, minHours: 7 });
const MIDNIGHT = shift("MID", "00:00", "08:00", { actualHours: 8, minHours: 7 });

function detect(shifts: ShiftRule[], inAt: string, outAt: string, status = "present", zone = IST) {
  const outDay = outAt < inAt ? "2027-03-02" : day;
  return detectShift(day, zonedInstant(day, inAt, zone), zonedInstant(outDay, outAt, zone), status, zone, shifts);
}

describe("detectShift", () => {
  it("picks the shift that overlaps most, on the company's clock", () => {
    expect(detect([GENERAL, NIGHT], "09:05", "18:10")!.shift.code).toBe("GEN");
    expect(detect([GENERAL, NIGHT], "09:05", "18:10", "present", "America/New_York")!.shift.code).toBe("GEN");
  });

  it("handles a night shift, including somebody who checks in after midnight", () => {
    expect(isNightShift(NIGHT)).toBe(true);
    expect(isNightShift(GENERAL)).toBe(false);
    expect(detect([GENERAL, NIGHT], "21:55", "06:05")).toMatchObject({ shift: { code: "NIGHT" }, lateMinutes: 0 });
    // Started the evening before, so this is three hours late.
    expect(detect([GENERAL, NIGHT], "01:00", "06:00")).toMatchObject({ shift: { code: "NIGHT" }, lateMinutes: 180 });
  });

  it("matches a midnight shift for somebody who checks in before midnight (HRMS missed it)", () => {
    expect(detect([MIDNIGHT], "23:45", "08:00")).toMatchObject({ shift: { code: "MID" }, lateMinutes: 0 });
  });

  it("gives no shift when nothing overlaps (HRMS gave the first one)", () => {
    expect(detect([GENERAL], "02:00", "05:00")).toBeNull();
    expect(detect([GENERAL], "18:00", "20:00")).toBeNull(); // touching is not overlapping
    expect(detect([], "09:00", "18:00")).toBeNull();
  });

  it("breaks a tie by the nearest start and end, whatever the order", () => {
    const long = shift("ALL", "06:00", "22:00");
    for (const order of [[GENERAL, long], [long, GENERAL]]) expect(detect(order, "09:30", "17:30")!.shift.code).toBe("GEN");
    const twin = shift("AAA", "09:00", "18:00");
    for (const order of [[GENERAL, twin], [twin, GENERAL]]) expect(detect(order, "09:00", "18:00")!.shift.code).toBe("AAA");
  });

  it("counts late minutes from the start, but only past the grace period", () => {
    expect(detect([GENERAL], "09:15", "18:15")!.lateMinutes).toBe(0);
    expect(detect([GENERAL], "09:16", "18:16")!.lateMinutes).toBe(16);
    expect(detect([GENERAL], "08:30", "18:00")!.lateMinutes).toBe(0);
  });

  it("flags short hours on a present day only, and measures time beyond the shift", () => {
    expect(detect([GENERAL], "09:00", "16:59")!.isLessHours).toBe(true);
    expect(detect([GENERAL], "09:00", "17:00")!.isLessHours).toBe(false);
    expect(detect([GENERAL], "09:00", "13:00", "half_day")!.isLessHours).toBe(false);
    expect(detect([GENERAL], "09:00", "20:30")!.beyondShiftHours).toBe(2.5);
    expect(detect([GENERAL], "09:00", "17:30")!.beyondShiftHours).toBe(0);
  });
});

describe("overtime", () => {
  it("is the hours above the daily threshold", () => {
    expect(overtimeHours(10.25, 8)).toBe(2.25);
    expect(overtimeHours(8, 8)).toBe(0);
    expect(overtimeHours(7.5, 8)).toBe(0);
  });
});

describe("approvalChain", () => {
  const chain = (over: Partial<Parameters<typeof approvalChain>[0]> = {}) =>
    approvalChain({ managerId: "boss", levels: 1, additional: [], claimantId: "me", ...over }).map((s) => (s.byManager ? "manager" : s.approverId ?? "hr"));

  it("starts with the manager, then fills the remaining levels", () => {
    expect(chain()).toEqual(["manager"]);
    expect(chain({ levels: 3, additional: ["a", "b", "c"] })).toEqual(["manager", "a", "b"]);
    expect(chain({ levels: 1, additional: ["a"] })).toEqual(["manager"]);
  });

  it("never asks the same person twice, or the claimant, and never waits for a level nobody holds", () => {
    expect(chain({ levels: 3, additional: ["boss", "me", "a", "a"] })).toEqual(["manager", "a"]);
    expect(chain({ levels: 3 })).toEqual(["manager"]);
  });

  it("uses the chosen people, or HR, when there is no manager", () => {
    expect(chain({ managerId: null, levels: 2, additional: ["a", "b"] })).toEqual(["a", "b"]);
    expect(chain({ managerId: null, levels: 2 })).toEqual(["hr"]);
  });
});
