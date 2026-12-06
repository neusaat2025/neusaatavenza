import { describe, expect, it } from "vitest";
import { countMonth, expectedFor, isProblem, leaveDays, localTime, monthDays, shapeDay, zonedInstant } from "./attendance-rules.js";

const IST = "Asia/Kolkata";
const ok = (r: ReturnType<typeof shapeDay>) => {
  if (isProblem(r)) throw new Error(r.message);
  return r;
};
const problem = (r: ReturnType<typeof shapeDay>) => (isProblem(r) ? r.code : "ok");

describe("time zones", () => {
  it("reads HH:mm on the company clock", () => {
    expect(zonedInstant("2027-03-01", "09:30", IST).toISOString()).toBe("2027-03-01T04:00:00.000Z");
    expect(zonedInstant("2027-03-01", "02:00", IST).toISOString()).toBe("2027-02-28T20:30:00.000Z");
    expect(localTime(new Date("2027-02-28T20:30:00Z"), IST)).toBe("02:00");
  });

  it("is right on both sides of a daylight saving change", () => {
    // London moved to summer time on 2027-03-28.
    expect(zonedInstant("2027-03-27", "09:00", "Europe/London").toISOString()).toBe("2027-03-27T09:00:00.000Z");
    expect(zonedInstant("2027-03-29", "09:00", "Europe/London").toISOString()).toBe("2027-03-29T08:00:00.000Z");
    expect(localTime(new Date("2027-03-29T08:00:00Z"), "Europe/London")).toBe("09:00");
  });
});

describe("shapeDay", () => {
  const day = "2027-03-01";
  const need = { needCheckIn: true };

  it("works out hours, including a night shift into the next morning", () => {
    expect(ok(shapeDay({ day, status: "present", checkIn: "09:00", checkOut: "17:45" }, IST, need)).workedHours).toBe(8.75);
    const night = ok(shapeDay({ day, status: "present", checkIn: "22:00", checkOut: "06:30" }, IST, need));
    expect(night.workedHours).toBe(8.5);
    expect(night.checkOut!.toISOString()).toBe("2027-03-02T01:00:00.000Z");
  });

  it("allows a check-in alone, which has no hours yet", () => {
    expect(ok(shapeDay({ day, status: "half_day", checkIn: "09:00" }, IST, need))).toMatchObject({ checkOut: null, workedHours: null });
  });

  it("refuses what HRMS let through", () => {
    expect(problem(shapeDay({ day, status: "present", checkIn: "09:00", checkOut: "09:00" }, IST, need))).toBe("SAME_TIMES");
    expect(problem(shapeDay({ day, status: "absent", checkIn: "09:00" }, IST, need))).toBe("TIMES_NOT_ALLOWED");
    expect(problem(shapeDay({ day, status: "on_leave", checkOut: "18:00" }, IST, need))).toBe("TIMES_NOT_ALLOWED");
    expect(problem(shapeDay({ day, status: "present", checkOut: "18:00" }, IST, need))).toBe("CHECK_IN_REQUIRED");
    expect(problem(shapeDay({ day, status: "present", checkIn: "9:00" }, IST, need))).toBe("BAD_TIME");
    expect(problem(shapeDay({ day, status: "present", checkIn: "09:00", checkOut: "24:00" }, IST, need))).toBe("BAD_TIME");
  });

  it("needs a check-in for present when marking one day, but not in an upload (as in HRMS)", () => {
    expect(problem(shapeDay({ day, status: "present" }, IST, need))).toBe("CHECK_IN_REQUIRED");
    expect(ok(shapeDay({ day, status: "present" }, IST, { needCheckIn: false }))).toEqual({ checkIn: null, checkOut: null, workedHours: null });
    expect(ok(shapeDay({ day, status: "absent", checkIn: "", checkOut: null }, IST, need))).toEqual({ checkIn: null, checkOut: null, workedHours: null });
  });
});

describe("months", () => {
  it("lists every day, leap years included", () => {
    expect(monthDays("2028-02")).toHaveLength(29);
    expect(monthDays("2027-02").at(-1)).toBe("2027-02-28");
    expect(monthDays("2027-12")[0]).toBe("2027-12-01");
  });

  it("spreads approved leave over its days, with a full day winning over a half", () => {
    const days = leaveDays(
      [{ startDate: "2027-02-25", endDate: "2027-03-02", halfDay: null }, { startDate: "2027-03-05", endDate: "2027-03-05", halfDay: "first_half" }],
      "2027-03-01", "2027-03-31",
    );
    expect([...days]).toEqual([["2027-03-01", false], ["2027-03-02", false], ["2027-03-05", true]]);
    const both = leaveDays([{ startDate: "2027-03-05", endDate: "2027-03-05", halfDay: "first_half" }, { startDate: "2027-03-04", endDate: "2027-03-06", halfDay: null }], "2027-03-01", "2027-03-31");
    expect(both.get("2027-03-05")).toBe(false);
  });

  it("says what a day was expected to be, holiday first", () => {
    const ctx = { workingDays: [1, 2, 3, 4, 5], holidays: new Map([["2027-03-01", "Festival"]]), leave: new Map([["2027-03-01", false], ["2027-03-02", true]]) };
    expect(expectedFor("2027-03-01", ctx)).toEqual({ kind: "holiday", name: "Festival" });
    expect(expectedFor("2027-03-02", ctx)).toEqual({ kind: "leave", halfDay: true });
    expect(expectedFor("2027-03-06", ctx)).toEqual({ kind: "weekly_off" }); // a Saturday
    expect(expectedFor("2027-03-03", ctx)).toBeNull();
  });

  it("counts a month, with unmarked working days separate from days off", () => {
    const c = countMonth([
      { status: "present", workedHours: 8.5, expected: null, counted: true },
      { status: "half_day", workedHours: 4, expected: null, counted: true },
      { status: "present", workedHours: 6, expected: { kind: "weekly_off" }, counted: true },
      { status: "absent", workedHours: null, expected: null, counted: true },
      { status: null, workedHours: null, expected: null, counted: true },
      { status: null, workedHours: null, expected: { kind: "holiday", name: "x" }, counted: true },
      { status: null, workedHours: null, expected: null, counted: false }, // before joining, or still to come
    ]);
    expect(c).toEqual({ present: 2, halfDays: 1, absent: 1, onLeave: 0, holidays: 0, hours: 18.5, notMarked: 1 });
  });
});
