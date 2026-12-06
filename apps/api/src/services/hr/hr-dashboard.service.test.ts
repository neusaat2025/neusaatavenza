import { describe, expect, it, vi } from "vitest";

vi.mock("../../db.js", () => ({ prisma: {} }));
const { birthdaysIn, dayCounts } = await import("./hr-dashboard.service.js");

const person = (id: string, workLocationId: string | null = null) => ({ id, name: id, designation: null, workLocationId, departmentName: null });

describe("dayCounts", () => {
  const day = "2027-03-02"; // a Tuesday
  const base = { workingDays: [1, 2, 3, 4, 5], holidays: [] as Array<{ date: string; name: string; workLocationId: string | null }>, records: new Map(), leave: new Map() };

  it("puts everybody in exactly one place, so nothing can go negative", () => {
    const people = ["a", "b", "c", "d", "e", "f", "g"].map((id) => person(id, id === "e" ? "chennai" : null));
    const c = dayCounts(people, day, {
      ...base,
      holidays: [{ date: day, name: "Local", workLocationId: "chennai" }],
      records: new Map([["a", "present"], ["b", "absent"], ["c", "half_day"]]),
      leave: new Map([["d", { halfDay: false, wfh: false }], ["f", { halfDay: false, wfh: true }]]),
    });
    expect(c).toEqual({ present: 1, halfDay: 1, absent: 1, onLeave: 1, workFromHome: 1, dayOff: 1, notMarked: 1 });
    expect(Object.values(c).reduce((n, v) => n + v, 0)).toBe(people.length);
  });

  it("counts a marked day before leave or holidays, and a weekly off as a day off", () => {
    const c = dayCounts([person("a"), person("b")], "2027-03-06", { ...base, records: new Map([["a", "present"]]), leave: new Map([["a", { halfDay: false, wfh: false }]]) });
    expect(c).toMatchObject({ present: 1, onLeave: 0, dayOff: 1, notMarked: 0 }); // the 6th is a Saturday
  });

  it("does not count somebody not yet marked as absent (HRMS did)", () => {
    expect(dayCounts([person("a")], day, base)).toMatchObject({ absent: 0, notMarked: 1 });
  });
});

describe("birthdaysIn", () => {
  it("lists the month's birthdays by day, without the year", () => {
    const list = birthdaysIn("2027-03", [
      { id: "1", name: "Late", designation: null, dateOfBirth: new Date("1990-03-28T00:00:00Z") },
      { id: "2", name: "Early", designation: "HR", dateOfBirth: new Date("2001-03-02T00:00:00Z") },
      { id: "3", name: "Other month", designation: null, dateOfBirth: new Date("1990-04-02T00:00:00Z") },
      { id: "4", name: "Unknown", designation: null, dateOfBirth: null },
    ]);
    expect(list).toEqual([{ id: "2", name: "Early", designation: "HR", day: 2 }, { id: "1", name: "Late", designation: null, day: 28 }]);
    expect(JSON.stringify(list)).not.toMatch(/1990|2001/);
  });
});
