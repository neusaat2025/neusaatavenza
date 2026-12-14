// The emailed payslip PDF is each company's choice (2026-12-11): the Settings
// tab offers it, saves it with the rest, and names the people who would get no
// PDF because their date of birth is missing (no date, no password).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "payroll-settings.tsx"), "utf8");

describe("payroll settings: emailed payslip PDF", () => {
  it("offers the switch and saves it with the other settings", () => {
    expect(source).toMatch(/checked=\{form\.emailPayslipPdf\}/);
    expect(source).toMatch(/emailPayslipPdf: form\.emailPayslipPdf/);
    expect(source).toContain("date of birth");
  });

  it("lists the people who have no date of birth on file", () => {
    expect(source).toContain("saved.withoutBirthDate");
  });
});

describe("payroll settings: tax on one-off pay (2026-12-14)", () => {
  it("offers at once or spread and saves it with the other settings", () => {
    expect(source).toMatch(/checked=\{form\.oneOffTax === value\}/);
    expect(source).toMatch(/oneOffTax: form\.oneOffTax/);
    expect(source).toContain("Spread over the rest of the financial year");
  });
});
