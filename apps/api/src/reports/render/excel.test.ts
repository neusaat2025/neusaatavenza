/**
 * The generic workbook renderer.
 *
 * Worth testing on its own because a report that queries perfectly and then
 * produces a file Excel refuses to open passes every other test in the suite.
 */
import { describe, expect, it } from "vitest";

import { describePeriod, renderWorkbook, sheetName } from "./excel.js";
import type { ReportDefinition, ReportFilters } from "../types.js";

const FILTERS: ReportFilters = {
  from: new Date("2026-08-01T00:00:00.000Z"),
  to: new Date("2026-09-01T00:00:00.000Z"),
};

const META = {
  generatedBy: "Asha Nair",
  generatedAt: new Date("2026-08-26T04:30:00.000Z"),
  filters: FILTERS,
};

function def(over: Partial<ReportDefinition> = {}): ReportDefinition {
  return {
    id: "t",
    name: "Visit Register",
    description: "Every call in the period.",
    category: "activity",
    keywords: [],
    formats: ["xlsx"],
    defaultFormat: "xlsx",
    filters: ["month"],
    audience: ["manager"],
    scopeBy: "rep",
    columns: [
      { key: "rep", header: "Rep" },
      { key: "calls", header: "Calls", type: "number" },
      { key: "value", header: "POB Value", type: "money" },
      { key: "on", header: "Date", type: "date" },
    ],
    run: async () => [],
    ...over,
  };
}

const ROWS = [
  { rep: "Asha Nair", calls: 12, value: 4520.5, on: new Date("2026-08-04T00:00:00.000Z") },
  { rep: "Vikram Rao", calls: 9, value: 0, on: null },
];

describe("the data sheet", () => {
  it("starts the table at A1 so a pivot range is clean", () => {
    // A merged title band above the header is the usual way this gets broken.
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(sheet.getCell("A1").value).toBe("Rep");
    expect(sheet.getCell("A2").value).toBe("Asha Nair");
  });

  it("writes numbers as numbers, not text", () => {
    // Text digits are the classic reason a customer's SUM returns zero.
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(sheet.getCell("B2").value).toBe(12);
    expect(sheet.getCell("C2").value).toBe(4520.5);
  });

  it("gives money the rupee format", () => {
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(sheet.getCell("C2").numFmt).toContain("₹");
  });

  it("renders dates in en-IN rather than as a locale-dependent Excel date", () => {
    // A real Excel date displays in the opening machine's locale, so a report
    // mailed to a UK office silently becomes mm/dd.
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(String(sheet.getCell("D2").value)).toMatch(/04 Aug 2026/);
  });

  it("shows an em dash for a missing value rather than a blank cell", () => {
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(sheet.getCell("D3").value).toBe("—");
  });

  it("freezes the header so a long register stays readable", () => {
    const sheet = renderWorkbook(def(), ROWS, META).worksheets[0]!;

    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
  });

  it("adds no autofilter to an empty report", () => {
    // An autofilter over a header with no rows beneath it is what Excel flags
    // as a repairable-file error.
    const sheet = renderWorkbook(def(), [], META).worksheets[0]!;

    // ExcelJS reports an unset autofilter as null rather than undefined.
    expect(sheet.autoFilter).toBeFalsy();
  });
});

describe("the report info sheet", () => {
  it("records who generated it, when, and over what period", () => {
    const info = renderWorkbook(def(), ROWS, META).getWorksheet("Report Info")!;
    const text = info
      .getSheetValues()
      .map((r) => (Array.isArray(r) ? r.join(" ") : ""))
      .join("\n");

    expect(text).toContain("Asha Nair");
    expect(text).toContain("Visit Register");
    expect(text).toContain("2");
  });
});

describe("sheet names", () => {
  it("strips the characters Excel forbids", () => {
    // A name containing these produces a file Excel refuses to open, which reads
    // to a customer as a corrupt download rather than a naming problem.
    expect(sheetName("TP vs DCR: plan/actual [v2]")).not.toMatch(/[\\/?*[\]:]/);
  });

  it("caps the length at Excel's limit", () => {
    expect(sheetName("x".repeat(60))).toHaveLength(31);
  });
});

describe("describing the period", () => {
  it("names the month when the caller filtered by month", () => {
    expect(describePeriod({ ...FILTERS, month: "2026-08" })).toBe("August 2026");
  });

  it("shows the last included day, not the exclusive bound", () => {
    // `to` is exclusive, so printing it directly would claim the report covers
    // a day it does not.
    expect(describePeriod(FILTERS)).toContain("31 Aug 2026");
  });
});
