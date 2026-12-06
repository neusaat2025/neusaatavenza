import { describe, expect, it } from "vitest";
import { zonedInstant } from "./attendance-rules.js";
import { assignDays, buildDay, syncStart, type Direction, type PunchLike } from "./punch-rules.js";
import type { ShiftRule } from "./shift-rules.js";

const IST = "Asia/Kolkata";
const D1 = "2027-03-01", D2 = "2027-03-02", D3 = "2027-03-03";
const punch = (day: string, time: string, direction: Direction = "unknown"): PunchLike => ({ at: zonedInstant(day, time, IST), direction });
const days = (...punches: PunchLike[]) => assignDays(punches, IST);
const NIGHT: ShiftRule = { id: "n", code: "N", startTime: "22:00", endTime: "06:00", actualHours: 8, minHours: 7, graceMinutes: 15 };
const times = (r: ReturnType<typeof buildDay>) =>
  "review" in r ? r.review : [r.checkIn, r.checkOut].map((t) => t && new Date(t.getTime() + 5.5 * 3_600_000).toISOString().slice(11, 16));

describe("assignDays", () => {
  it("uses the company's date, not UTC's", () => {
    expect(days(punch(D2, "02:00"))).toEqual([D2]); // still 1 March in UTC
  });

  it("keeps a night shift on the day it started", () => {
    expect(days(punch(D1, "22:00", "in"), punch(D2, "06:00", "out"), punch(D2, "22:00", "in"), punch(D3, "06:05", "out"))).toEqual([D1, D1, D2, D2]);
  });

  it("keeps a break in the middle of a night shift on the same day (HRMS split it)", () => {
    expect(days(punch(D1, "22:00", "in"), punch(D2, "01:00", "out"), punch(D2, "01:30", "in"), punch(D2, "06:00", "out"))).toEqual([D1, D1, D1, D1]);
  });

  it("starts afresh after a missed check-out, so one mistake cannot spread", () => {
    expect(days(punch(D1, "22:00", "in"), punch(D2, "22:00", "in"), punch(D3, "06:00", "out"))).toEqual([D1, D2, D2]);
    expect(days(punch(D1, "09:00", "in"), punch(D2, "09:00", "in"), punch(D2, "18:00", "out"))).toEqual([D1, D2, D2]);
  });

  it("does not join a check-out to work that started more than 16 hours before", () => {
    expect(days(punch(D1, "09:00", "in"), punch(D2, "01:00", "out"))).toEqual([D1, D1]);
    expect(days(punch(D1, "09:00", "in"), punch(D2, "01:01", "out"))).toEqual([D1, D2]);
  });

  it("never guesses when the device gives no direction", () => {
    expect(days(punch(D1, "22:00"), punch(D2, "06:00"))).toEqual([D1, D2]);
  });
});

describe("buildDay", () => {
  const build = (...punches: PunchLike[]) => times(buildDay(punches, IST, [NIGHT]));

  it("takes the first check-in and the last check-out", () => {
    expect(build(punch(D1, "09:00"), punch(D1, "13:00"), punch(D1, "18:00"))).toEqual(["09:00", "18:00"]);
    expect(build(punch(D1, "09:00", "in"), punch(D1, "13:00", "out"), punch(D1, "14:00", "in"), punch(D1, "18:00", "out"))).toEqual(["09:00", "18:00"]);
  });

  it("does not count a second tap, or coming back in, as leaving", () => {
    expect(build(punch(D1, "09:00"))).toEqual(["09:00", null]);
    expect(build(punch(D1, "09:00"), punch(D1, "09:05"))).toEqual(["09:00", null]); // HRMS: a 5-minute day
    expect(build(punch(D1, "09:00", "in"), punch(D1, "13:00", "out"), punch(D1, "14:00", "in"))).toEqual(["09:00", null]);
  });

  it("asks for a review when the check-in is missing", () => {
    expect(build(punch(D1, "18:00", "out"))).toBe("missing_check_in");
    expect(build(punch(D1, "13:00", "out"), punch(D1, "14:00", "in"), punch(D1, "18:00", "out"))).toBe("missing_check_in");
  });

  it("asks for a review instead of paying for an unlikely day", () => {
    expect(build(punch(D1, "05:00", "in"), punch(D1, "21:01", "out"))).toBe("too_long");
    expect(build(punch(D1, "05:00", "in"), punch(D1, "20:59", "out"))).toEqual(["05:00", "20:59"]);
    expect(build(punch(D1, "08:00"), punch(D1, "22:30"))).toBe("too_long_no_direction");
  });

  it("spots a night worker's morning exit and evening entry when there is no direction", () => {
    // Looks like a 14-hour day, but is one shift ending and the next starting.
    expect(build(punch(D1, "07:40"), punch(D1, "21:30"))).toBe("maybe_night_shift");
    // With directions it is clear, so nothing needs guessing.
    expect(build(punch(D1, "07:40", "in"), punch(D1, "21:30", "out"))).toEqual(["07:40", "21:30"]);
    expect(times(buildDay([punch(D1, "07:40"), punch(D1, "21:30")], IST, []))).toEqual(["07:40", "21:30"]); // no night shift here
    expect(build(punch(D1, "09:00"), punch(D1, "20:30"))).toEqual(["09:00", "20:30"]);
  });
});

describe("syncStart", () => {
  const now = new Date("2027-03-20T12:00:00Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it("starts 7 days back on the first run, or when a full check is due", () => {
    expect(syncStart({ lastPunchAt: null, lastFullCheckAt: null }, now)).toEqual({ from: hoursAgo(168), full: true });
    expect(syncStart({ lastPunchAt: hoursAgo(1), lastFullCheckAt: hoursAgo(25) }, now)).toEqual({ from: hoursAgo(168), full: true });
  });

  it("otherwise re-reads the last 6 hours", () => {
    expect(syncStart({ lastPunchAt: hoursAgo(1), lastFullCheckAt: hoursAgo(2) }, now)).toEqual({ from: hoursAgo(7), full: false });
  });

  it("goes back to the last punch after a long break, up to the 90 days accepted", () => {
    expect(syncStart({ lastPunchAt: hoursAgo(480), lastFullCheckAt: hoursAgo(480) }, now)).toEqual({ from: hoursAgo(486), full: true });
    const { from } = syncStart({ lastPunchAt: hoursAgo(5000), lastFullCheckAt: hoursAgo(5000) }, now);
    expect(from.getTime()).toBeGreaterThan(hoursAgo(90 * 24).getTime()); // a little inside, so nothing is refused as too old
  });
});
