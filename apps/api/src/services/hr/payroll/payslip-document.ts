import { randomBytes } from "node:crypto";
import PDFDocument from "pdfkit";
import { round2 } from "./payroll-calculation.js";

/**
 * The payslip and its PDF, moved from HRMS. Same sections and order.
 *
 * Changed, none of which changes pay:
 *  - other deductions, such as loans, are listed. Without them the rows would
 *    not add up to the total;
 *  - Total Earnings includes the overtime listed above it. HRMS left it out, so
 *    earnings less deductions did not give the net salary;
 *  - the amount in words includes paise, and says "Only" once;
 *  - "CTC" is now "gross salary", because the amount leaves out what the
 *    employer adds;
 *  - long names wrap and long payslips continue on another page.
 *
 * The PDF's built-in font has no rupee sign (so "Rs.", as in HRMS) and cannot
 * print Indian scripts.
 */

export interface PayslipSource {
  month: number; year: number; status: string;
  basicSalary: number; hra: number; allowances: Record<string, number>; otAmount: number; grossSalary: number; ctcGross: number;
  pf: number; esi: number; professionalTax: number; tds: number; otherDeductions: Record<string, number>; totalDeductions: number;
  netSalary: number; employerPf: number; employerEsi: number;
  totalWorkingDays: number; daysWorked: number; lossOfPayDays: number; compOffDays: number;
  periodStart: string; periodEnd: string; paymentDate: string;
}
export interface PayslipEmployee {
  name: string; employeeCode: string | null; designation: string | null; department: string | null;
  joiningDate: string | null; pfNumber: string | null; esiNumber: string | null;
}
export interface PayslipCompany { name: string; address: string; cin: string; logo: Buffer | null }
export interface PayslipLine { label: string; amount: number }

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen",
  "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function words(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` and ${words(n % 100)}` : ""}`;
  if (n < 100_000) return `${words(Math.floor(n / 1000))} Thousand${n % 1000 ? ` ${words(n % 1000)}` : ""}`;
  if (n < 10_000_000) return `${words(Math.floor(n / 100_000))} Lakh${n % 100_000 ? ` ${words(n % 100_000)}` : ""}`;
  return `${words(Math.floor(n / 10_000_000))} Crore${n % 10_000_000 ? ` ${words(n % 10_000_000)}` : ""}`;
}

export function amountInWords(amount: number): string {
  const total = Math.round(Math.abs(amount) * 100);
  const rupees = Math.floor(total / 100), paise = total % 100;
  return `${rupees ? `Rupees ${words(rupees)}` : "Zero Rupees"}${paise ? ` and ${words(paise)} Paise` : ""} Only`;
}

/** Everything printed, so the screen and the PDF always show the same thing. */
export function payslipView(p: PayslipSource) {
  const line = (label: string, amount: number): PayslipLine => ({ label, amount });
  const named = (amounts: Record<string, number>) => Object.entries(amounts).map(([k, v]) => line(k.charAt(0).toUpperCase() + k.slice(1), Number(v) || 0));
  const earnings = [
    line("Basic Salary", p.basicSalary), line("House Rent Allowance", p.hra), ...named(p.allowances),
    ...(p.otAmount > 0 ? [line("Overtime Pay", p.otAmount)] : []),
  ];
  const deductions = [
    line("Provident Fund (Employee)", p.pf), line("ESI (Employee)", p.esi), line("Professional Tax", p.professionalTax), line("TDS / Income Tax", p.tds),
    ...named(p.otherDeductions),
  ].filter((d) => d.amount > 0);
  return {
    monthName: MONTHS[p.month - 1]!, year: p.year, periodStart: p.periodStart, periodEnd: p.periodEnd, paymentDate: p.paymentDate,
    earnings, totalEarnings: round2(p.grossSalary + p.otAmount), deductions, totalDeductions: p.totalDeductions,
    netSalary: p.netSalary, netInWords: amountInWords(p.netSalary),
    employer: { pf: p.employerPf, esi: p.employerEsi }, fullMonthGross: p.ctcGross,
    days: { total: p.totalWorkingDays, paid: p.daysWorked, unpaid: p.lossOfPayDays, compOff: p.compOffDays },
  };
}
export type PayslipView = ReturnType<typeof payslipView>;

export const rupees = (value: number) => (value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** In UTC, because it is a date and not a moment: the server's time zone must not move it. */
export const printDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

const BLACK = "#111827", GRAY = "#6b7280", LIGHT = "#9ca3af", RULE = "#d1d5db";

/**
 * The password of an emailed payslip: the employee ID, then the date of birth
 * as DDMMYYYY (AV0012 born 15 March 1990: AV001215031990). The date is a
 * calendar date, so it is read in UTC and never shifts with the server's zone.
 */
export function payslipPassword(employeeCode: string, dateOfBirth: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${employeeCode.trim().toUpperCase()}${two(dateOfBirth.getUTCDate())}${two(dateOfBirth.getUTCMonth() + 1)}${dateOfBirth.getUTCFullYear()}`;
}

/**
 * `printedOn` is today in the company's time zone. With `password` the file is
 * locked (AES-256): it opens only with that password, and can then be printed.
 * Downloads from the screens are not locked; the person has already signed in.
 */
export function payslipPdf(view: PayslipView, employee: PayslipEmployee, company: PayslipCompany, printedOn: string, password?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const lock = password
      ? { userPassword: password, ownerPassword: randomBytes(24).toString("hex"), pdfVersion: "1.7ext3" as const, permissions: { printing: "highResolution" as const } }
      : {};
    const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `Payslip ${view.monthName} ${view.year}` }, ...lock });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 50, width = doc.page.width - 100, right = left + width, half = width / 2, middle = left + half;
    let y = 50;
    const rule = (color = RULE, thick = 0.5) => doc.moveTo(left, y).lineTo(right, y).strokeColor(color).lineWidth(thick).stroke();
    const style = (bold: boolean, size: number, color = BLACK) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
    const room = (needed: number) => {
      if (y + needed <= doc.page.height - 50) return;
      doc.addPage();
      y = 50;
    };
    const centred = (text: string, bold: boolean, size: number, color: string, gap: number) => {
      style(bold, size, color);
      const height = doc.heightOfString(text, { width });
      doc.text(text, left, y, { width, align: "center" });
      y += height + gap;
    };

    if (company.logo) {
      try {
        const image = (doc as unknown as { openImage(b: Buffer): { width: number; height: number } }).openImage(company.logo);
        const scale = Math.min(180 / image.width, 45 / image.height);
        doc.image(company.logo, left + (width - image.width * scale) / 2, y, { width: image.width * scale, height: image.height * scale });
        y += image.height * scale + 10;
      } catch {
        // As in HRMS, a logo that cannot be read is left out.
      }
    }
    centred(company.name.toUpperCase(), true, 16, BLACK, 3);
    if (company.address) centred(company.address.replace(/\s+/g, " "), false, 8, GRAY, 3);
    if (company.cin) centred(`CIN: ${company.cin}`, false, 7, LIGHT, 2);
    y += 4;
    rule(BLACK, 1.5);
    y += 4;
    rule();
    y += 12;
    centred("PAYSLIP", true, 12, BLACK, 3);
    centred(`For the month of ${view.monthName} ${view.year}`, false, 9, GRAY, 2);
    const cycle = `${printDate(view.periodStart)} to ${printDate(view.periodEnd)}`;
    centred(`Pay cycle: ${cycle}`, false, 8, GRAY, 8);
    rule();
    y += 8;

    const details: Array<[string, string]> = [
      ["Employee Name", employee.name], ["Employee ID", employee.employeeCode ?? "-"],
      ["Designation", employee.designation ?? "-"], ["Department", employee.department ?? "-"],
      ["Date of Joining", employee.joiningDate ? printDate(employee.joiningDate) : "-"], ["Pay Period", cycle],
      ["PF Number", employee.pfNumber ?? "-"], ["ESI Number", employee.esiNumber ?? "-"],
      ["Working Days", `${view.days.total} (calendar)`], ["Days Paid", String(view.days.paid)],
      ["LOP Days", String(view.days.unpaid)], ["Payment Date", printDate(view.paymentDate)],
    ];
    const label = 85;
    for (let i = 0; i < details.length; i += 2) {
      const pair = [details[i]!, details[i + 1]!];
      style(true, 8);
      const height = Math.max(...pair.map(([, v]) => doc.heightOfString(v, { width: half - label - 8 })));
      pair.forEach(([name, value], column) => {
        const x = left + column * half;
        style(false, 8, GRAY).text(name, x, y, { width: label });
        style(true, 8).text(value, x + label, y, { width: half - label - 8 });
      });
      y += height + 7;
    }
    y += 2;
    rule();
    y += 10;

    const amount = 80, text = half - amount - 20;
    const sides = [left, middle + 10] as const;
    const amountAt = [middle - 10 - amount, right - amount] as const;
    const heading = () => {
      style(true, 9);
      (["EARNINGS", "DEDUCTIONS"] as const).forEach((t, i) => {
        doc.text(t, sides[i]!, y, { width: text });
        doc.text("AMOUNT (Rs.)", amountAt[i]!, y, { width: amount, align: "right" });
      });
      y += 14;
      rule();
      y += 6;
    };
    heading();
    for (let i = 0; i < Math.max(view.earnings.length, view.deductions.length); i++) {
      const pair = [view.earnings[i], view.deductions[i]];
      style(false, 8);
      const height = Math.max(...pair.map((l) => (l ? doc.heightOfString(l.label, { width: text }) : 0)));
      if (y + height + 6 > doc.page.height - 50) {
        doc.addPage();
        y = 50;
        heading();
      }
      style(false, 8);
      pair.forEach((l, side) => {
        if (!l) return;
        doc.text(l.label, sides[side]!, y, { width: text });
        doc.text(rupees(l.amount), amountAt[side]!, y, { width: amount, align: "right" });
      });
      y += height + 6;
    }

    // Kept together, so the totals are never apart from the net salary.
    room(190);
    y += 2;
    rule();
    y += 6;
    style(true, 9);
    ([["Total Earnings", view.totalEarnings], ["Total Deductions", view.totalDeductions]] as const).forEach(([t, v], i) => {
      doc.text(t, sides[i]!, y, { width: text });
      doc.text(rupees(v), amountAt[i]!, y, { width: amount, align: "right" });
    });
    y += 14;
    rule(BLACK, 1);
    if (view.fullMonthGross > 0) {
      y += 12;
      style(true, 8, GRAY).text(
        `Full-month gross salary: Rs. ${rupees(view.fullMonthGross)}    |    For a year: Rs. ${rupees(round2(view.fullMonthGross * 12))}`, left, y, { width },
      );
      y += 8;
    }
    y += 12;
    style(true, 11).text("NET SALARY PAYABLE", left, y, { width: half });
    doc.text(`Rs. ${rupees(view.netSalary)}`, middle, y, { width: half, align: "right" });
    y += 20;
    style(false, 8, GRAY);
    const inWords = `Amount in words: ${view.netInWords}`;
    doc.text(inWords, left, y, { width });
    y += doc.heightOfString(inWords, { width }) + 12;
    rule();
    y += 8;
    style(false, 7, LIGHT).text("Employer Contributions (not deducted from salary):", left, y, { width });
    y += 12;
    doc.text(`PF (Employer): Rs. ${rupees(view.employer.pf)}     |     ESI (Employer): Rs. ${rupees(view.employer.esi)}`, left, y, { width });
    y += 22;
    rule();
    y += 8;
    centred("This is a system-generated payslip and does not require a signature.", false, 7, LIGHT, 3);
    centred(`Generated on ${printDate(printedOn)}`, false, 7, LIGHT, 0);
    doc.end();
  });
}
