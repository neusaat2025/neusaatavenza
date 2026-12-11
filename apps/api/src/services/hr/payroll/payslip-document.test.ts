import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { payrollCase } from "./golden/cases.js";
import { calculatePayroll, round2 } from "./payroll-calculation.js";
import { amountInWords, payslipPassword, payslipPdf, payslipView, printDate, type PayslipSource } from "./payslip-document.js";

const source = (over: Partial<PayslipSource> = {}): PayslipSource => ({
  month: 6, year: 2026, status: "paid", basicSalary: 18000, hra: 9000, allowances: { "special allowance": 500.5 }, otAmount: 1875, grossSalary: 27500.5, ctcGross: 30000,
  pf: 1800, esi: 0, professionalTax: 180, tds: 0, otherDeductions: { "Loan Recovery": 2000 }, totalDeductions: 3980, netSalary: 25395.5, employerPf: 1800, employerEsi: 0,
  totalWorkingDays: 30, daysWorked: 27, lossOfPayDays: 3, compOffDays: 0, periodStart: "2026-06-01", periodEnd: "2026-06-30", paymentDate: "2026-06-30", ...over,
});
const sum = (lines: Array<{ amount: number }>) => round2(lines.reduce((total, l) => total + l.amount, 0));
const employee = { name: "Asha Rao", employeeCode: "E1", designation: "Executive", department: "Sales", joiningDate: "2020-01-01", pfNumber: "100200300", esiNumber: null };
const company = { name: "Demo Pharma", address: "12 MG Road\nPune", cin: "U24239MH2010PTC201234", logo: null };
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe("what a payslip shows", () => {
  it("lists other deductions and overtime, and leaves out deductions of nothing", () => {
    const view = payslipView(source());
    expect(view.earnings.map((l) => `${l.label} ${l.amount}`)).toEqual(["Basic Salary 18000", "House Rent Allowance 9000", "Special allowance 500.5", "Overtime Pay 1875"]);
    expect(view.deductions.map((l) => `${l.label} ${l.amount}`)).toEqual(["Provident Fund (Employee) 1800", "Professional Tax 180", "Loan Recovery 2000"]);
    expect(view).toMatchObject({ totalEarnings: 29375.5, totalDeductions: 3980, netSalary: 25395.5 });
  });

  it("always adds up: the lines give the totals, and the totals give the net salary", () => {
    const answers = JSON.parse(readFileSync(new URL("./golden/answers.json", import.meta.url), "utf8")) as { payslips: Array<{ error?: string }> };
    let checked = 0, withLoan = 0, withOvertime = 0;
    for (let i = 0; i < answers.payslips.length; i++) {
      if (answers.payslips[i]!.error) continue;
      const { overtime, ...c } = payrollCase(i);
      let slip;
      try {
        slip = calculatePayroll({ ...c, overtime: [{ hours: overtime.totalOtHours, rate: overtime.otRate }] });
      } catch {
        continue; // refused because the loan is more than the pay
      }
      const { compOffDaysGranted, notes: _n, ...rest } = slip;
      const view = payslipView({ ...rest, status: "paid", compOffDays: compOffDaysGranted });
      expect(sum(view.earnings), `earnings of case ${i}`).toBeCloseTo(view.totalEarnings, 2);
      expect(sum(view.deductions), `deductions of case ${i}`).toBeCloseTo(view.totalDeductions, 2);
      expect(view.totalEarnings - view.totalDeductions, `net of case ${i}`).toBeCloseTo(view.netSalary, 2);
      checked++;
      if (view.deductions.some((d) => d.label === "Loan Recovery")) withLoan++;
      if (view.earnings.some((e) => e.label === "Overtime Pay")) withOvertime++;
    }
    expect(checked).toBeGreaterThan(2500);
    expect(Math.min(withLoan, withOvertime)).toBeGreaterThan(500);
  });

  it("writes the amount in words, with paise, and says Only once", () => {
    expect(amountInWords(0)).toBe("Zero Rupees Only");
    expect(amountInWords(24895)).toBe("Rupees Twenty Four Thousand Eight Hundred and Ninety Five Only");
    expect(amountInWords(1234567.5)).toBe("Rupees Twelve Lakh Thirty Four Thousand Five Hundred and Sixty Seven and Fifty Paise Only");
    expect(amountInWords(123456789.01)).toBe("Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred and Eighty Nine and One Paise Only");
    expect(amountInWords(0.07)).toBe("Zero Rupees and Seven Paise Only");
    expect(amountInWords(99.999)).toBe("Rupees One Hundred Only"); // rounds up to a whole rupee
    expect(amountInWords(1.15)).toContain("Fifteen Paise"); // 1.15 * 100 is 114.99999999999999
  });

  it("prints the same date wherever the server is", () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["America/New_York", "Asia/Kolkata", "UTC"]) {
        process.env.TZ = tz;
        expect(printDate("2026-06-01"), tz).toMatch(/^0?1 Jun 2026$/);
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("the payslip PDF", () => {
  it("fits on one page normally, and continues instead of losing lines", async () => {
    const one = await payslipPdf(payslipView(source()), employee, company, "2026-07-01");
    expect(one.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(one)).toBe(1);
    const allowances = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Allowance number ${i} with a long name that has to wrap onto a second line`, 10]));
    expect(pages(await payslipPdf(payslipView(source({ allowances })), employee, company, "2026-07-01"))).toBeGreaterThan(1);
  });

  it("leaves out a logo it cannot read", async () => {
    expect(pages(await payslipPdf(payslipView(source()), employee, { ...company, logo: Buffer.from("not an image") }, "2026-07-01"))).toBe(1);
  });

  // A payslip emailed to the employee can be locked (2026-12-11): a forwarded or
  // misdelivered email then shows nothing without the password.
  it("locks the PDF with AES-256 only when a password is given", async () => {
    const plain = (await payslipPdf(payslipView(source()), employee, company, "2026-07-01")).toString("latin1");
    expect(plain).not.toContain("/Encrypt");
    const locked = (await payslipPdf(payslipView(source()), employee, company, "2026-07-01", "E115031990")).toString("latin1");
    expect(locked.startsWith("%PDF-")).toBe(true);
    expect(locked).toContain("/Encrypt");
    expect(locked).toMatch(/\/V 5\b/); // AES-256
  });

  it("makes the password from the employee ID and date of birth, the same wherever the server is", () => {
    expect(payslipPassword("AV0012", new Date("1990-03-15T00:00:00Z"))).toBe("AV001215031990");
    expect(payslipPassword("av-7", new Date("2001-12-01T00:00:00Z"))).toBe("AV-701122001");
  });
});
