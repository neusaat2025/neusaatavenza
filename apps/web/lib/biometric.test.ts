import { describe, expect, it } from "vitest";
import { isQuiet, readMappingCsv } from "./biometric";

const HEAD = "Device code,Employee code,First day";

describe("readMappingCsv", () => {
  it("keeps leading zeroes, and handles quotes, blank lines, extra columns and any order", () => {
    expect(readMappingCsv(`﻿${HEAD}\r\n0007,EMP-1,2026-12-01\r\n\r\n"A,""1""",EMP-2,2026-12-02`)).toEqual([
      { code: "0007", employeeCode: "EMP-1", fromDate: "2026-12-01" },
      { code: 'A,"1"', employeeCode: "EMP-2", fromDate: "2026-12-02" },
    ]);
    expect(readMappingCsv("Name,first day,employee code,device code\nX,2026-12-01,E1,01")).toEqual([{ code: "01", employeeCode: "E1", fromDate: "2026-12-01" }]);
  });

  it("says what is wrong", () => {
    expect(() => readMappingCsv("")).toThrow(/headings/);
    expect(() => readMappingCsv("Code,Employee\n1,2")).toThrow(/headings/);
    expect(() => readMappingCsv(HEAD)).toThrow(/no rows/);
    expect(() => readMappingCsv(`${HEAD}\n1,E1,01/12/2026`)).toThrow(/Row 2: write the first day/);
    expect(() => readMappingCsv(`${HEAD}\n1,E1,2026-12-01\n,E2,2026-12-01`)).toThrow(/Row 3: enter both/);
    expect(() => readMappingCsv(`${HEAD}\n"1,E1,2026-12-01`)).toThrow(/not closed/);
    expect(() => readMappingCsv([HEAD, ...Array(1001).fill("1,E1,2026-12-01")].join("\n"))).toThrow(/1,000/);
  });
});

describe("isQuiet", () => {
  it("warns only about a connection that is on and has been silent for an hour", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(isQuiet({ status: "active", lastSeenAt: null }, now)).toBe(true);
    expect(isQuiet({ status: "active", lastSeenAt: "2026-12-01T10:59:00Z" }, now)).toBe(true);
    expect(isQuiet({ status: "active", lastSeenAt: "2026-12-01T11:30:00Z" }, now)).toBe(false);
    expect(isQuiet({ status: "paused", lastSeenAt: null }, now)).toBe(false);
  });
});
