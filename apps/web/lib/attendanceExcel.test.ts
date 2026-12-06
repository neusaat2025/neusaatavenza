import { describe, expect, it } from "vitest";
import { datesBetween, normaliseTime, parseStatus, toUploadRows } from "./attendanceExcel";

const people = [
  { id: "u1", name: "Anu", employeeCode: "EMP-0001", joiningDate: "2020-01-01", exitDate: null },
  { id: "u2", name: "Bala", employeeCode: "EMP-0002", joiningDate: "2020-01-01", exitDate: null },
];
const row = (code: string, date: string, status: string, checkIn = "", checkOut = "") =>
  ({ "Employee code": code, Name: "x", Date: date, Day: "Monday", Status: status, "Check in": checkIn, "Check out": checkOut });

describe("attendance Excel", () => {
  it("reads the ways people type times", () => {
    expect(["09:30", "9:30", "0930", "930", "9.30", "09:30:00", "9:30 am", "9:30 PM", "12:15 AM", "12:15 PM"].map(normaliseTime))
      .toEqual(["09:30", "09:30", "09:30", "09:30", "09:30", "09:30", "09:30", "21:30", "00:15", "12:15"]);
    expect(normaliseTime("25:00")).toBe("25:00"); // left for the server to refuse, with its message
    expect(normaliseTime(" ")).toBe("");
  });

  it("reads statuses loosely", () => {
    expect(["present", "Half day", "half-day", "ON LEAVE", "holiday"].map(parseStatus)).toEqual(["present", "half_day", "half_day", "on_leave", "holiday"]);
    expect(parseStatus("late")).toBeNull();
  });

  it("lists the days of a range", () => {
    expect(datesBetween("2027-02-27", "2027-03-02")).toEqual(["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"]);
  });

  it("turns rows into days, skipping rows with no status", () => {
    const parsed = toUploadRows(
      [row("emp-0001", "2027-03-01", "Present", "9:00", "6:00 PM"), row("EMP-0002", "2027-03-01", ""), row("EMP-0002", "01/03/2027", "absent")],
      [2, 3, 4], people, "2027-03-01", "2027-03-07",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { userId: "u1", date: "2027-03-01", status: "present", checkIn: "09:00", checkOut: "18:00" },
      { userId: "u2", date: "2027-03-01", status: "absent", checkIn: null, checkOut: null },
    ]);
    expect(parsed.rowNumbers).toEqual([2, 4]);
  });

  it("names every row that cannot be read", () => {
    const parsed = toUploadRows(
      [row("EMP-9999", "2027-03-01", "present"), row("EMP-0001", "2027-04-01", "late")],
      [5, 9], people, "2027-03-01", "2027-03-07",
    );
    expect(parsed.errors).toEqual([
      'Row 5: employee code "EMP-9999" is not one you can mark.',
      "Row 9: the date must be between 2027-03-01 and 2027-03-07; the status must be one of present, absent, half_day, on_leave, holiday.",
    ]);
    expect(toUploadRows([row("EMP-0001", "2027-03-01", "")], [2], people, "2027-03-01", "2027-03-07").errors[0]).toMatch(/No row has a status/);
  });
});
