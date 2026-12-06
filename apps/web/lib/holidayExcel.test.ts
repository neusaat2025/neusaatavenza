import { describe, expect, it } from "vitest";
import { parseHolidayDate, toHolidays } from "./holidayExcel";

describe("holiday upload", () => {
  it("reads the date styles people type, day first", () => {
    expect(parseHolidayDate("2027-01-26")).toBe("2027-01-26");
    expect(parseHolidayDate("26/01/2027")).toBe("2027-01-26");
    expect(parseHolidayDate(" 5-3-2027 ")).toBe("2027-03-05");
  });

  it("refuses dates that are not real or not clear", () => {
    for (const bad of ["", "2027-02-30", "31/04/2027", "01/26/2027", "1/26/27", "26 Jan", "46048"]) {
      expect(parseHolidayDate(bad), bad).toBeNull();
    }
  });

  it("skips empty rows, defaults the type, and names the row with a problem", () => {
    const row = (Date: string, Holiday: string, Type = "", Notes = "") => ({ Date, Holiday, Type, Notes });
    const ok = toHolidays([row("2027-01-26", "Republic Day"), row("", ""), row("15/08/2027", "Independence Day", "PUBLIC", "National")], [2, 3, 4]);
    expect(ok).toEqual({
      errors: [],
      holidays: [
        { date: "2027-01-26", name: "Republic Day", type: "public", description: null },
        { date: "2027-08-15", name: "Independence Day", type: "public", description: "National" },
      ],
    });
    expect(toHolidays([row("soon", "Holi", "fun"), row("2027-05-01", "")], [7, 9]).errors.map((e) => e.split(":")[0])).toEqual(["Row 7", "Row 7", "Row 9"]);
  });
});
