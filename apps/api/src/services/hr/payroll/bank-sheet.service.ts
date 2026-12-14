import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { prisma } from "../../../db.js";
import { PiiKeyMissingError, decryptPii } from "../../../lib/pii.js";
import { HrError } from "../employees.service.js";
import { companyInfo } from "./payslips.service.js";
import { round2 } from "./payroll-calculation.js";
import { rupees } from "./payslip-document.js";
import { monthName } from "./pay-lock.js";

/**
 * The bank transfer sheet (HRMS `payroll/export`), as Excel or PDF with the same
 * columns.
 *
 * Two things differ, to protect money and account numbers:
 *  - `include` chooses approved or already paid payslips. HRMS always listed
 *    both, so a sheet made after some people were paid listed them again;
 *  - it can only be downloaded. HRMS could email everybody's account numbers to
 *    any address typed in.
 */

const month = z.coerce.number().int().min(1).max(12);
const year = z.coerce.number().int().min(2020).max(2100);
const include = z.enum(["approved", "paid", "all"]).default("approved");
export const BankSheet = z
  .object({ month, year, include, userIds: z.array(z.string().min(1).max(64)).min(1).max(5000).optional(), format: z.enum(["excel", "pdf"]).default("excel") })
  .strict();
export const BankCheck = z.object({ month, year, include });

const STATUSES = { approved: ["processed"], paid: ["paid"], all: ["processed", "paid"] } as const;

async function findRows(tenantId: string, input: Pick<z.output<typeof BankSheet>, "month" | "year" | "include" | "userIds">) {
  return prisma.hrPayroll.findMany({
    where: {
      tenantId, month: input.month, year: input.year, status: { in: [...STATUSES[input.include]] }, ...(input.userIds ? { userId: { in: input.userIds } } : {}),
    },
    select: {
      userId: true, netSalary: true,
      user: {
        select: {
          name: true,
          employeeProfile: { select: { employeeCode: true, bankName: true, bankBranch: true, bankIfsc: true, bankAccountEnc: true } },
        },
      },
    },
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
  });
}

/** Who cannot be paid by bank transfer yet. Account numbers are not opened for this. */
export async function checkBankDetails(tenantId: string, input: z.output<typeof BankCheck>) {
  const rows = await findRows(tenantId, input);
  return {
    people: rows.length, total: round2(rows.reduce((sum, r) => sum + Number(r.netSalary), 0)),
    missing: rows.filter((r) => !r.user.employeeProfile?.bankAccountEnc || !r.user.employeeProfile.bankIfsc)
      .map((r) => ({ id: r.userId, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null })),
  };
}

export async function bankSheet(tenantId: string, input: z.output<typeof BankSheet>) {
  const found = await findRows(tenantId, input);
  if (!found.length) throw new HrError(404, "NOTHING_TO_PAY", `There are no ${input.include === "paid" ? "paid" : input.include === "approved" ? "approved" : "approved or paid"} payslips for ${monthName(input)}.`);

  const unreadable: string[] = [];
  const rows = found.map((r) => {
    const p = r.user.employeeProfile;
    let account = "";
    if (p?.bankAccountEnc) {
      try {
        account = decryptPii(p.bankAccountEnc, { tenantId, userId: r.userId, field: "bankAccount" });
      } catch (e) {
        if (e instanceof PiiKeyMissingError) throw e;
        unreadable.push(r.user.name);
      }
    }
    return [r.user.name, account || "—", p?.bankName || "—", p?.bankBranch || "—", p?.bankIfsc || "—", Number(r.netSalary)] as const;
  });
  // Never a sheet with a wrong or empty account in place of a real one.
  if (unreadable.length) {
    throw new HrError(409, "BANK_DETAILS_UNREADABLE", `The saved bank account of ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : ""} cannot be read. Enter it again on the employee's record.`);
  }
  const { name: company } = await companyInfo(tenantId);
  const title = monthName(input);
  const buffer = input.format === "pdf" ? await pdf(rows, company, title) : await excel(rows, company, title);
  return {
    buffer, people: rows.length,
    filename: `Bank_Transfer_${title.replace(" ", "_")}.${input.format === "pdf" ? "pdf" : "xlsx"}`,
    type: input.format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}

/**
 * Approved travel claims and expenses waiting to be paid outside the payslip,
 * one row a person, in the same layout as the salary sheet. Paying is still
 * recorded with "Mark paid".
 */
export async function claimsPayoutSheet(tenantId: string) {
  const lines = await prisma.hrPayLine.findMany({ where: { tenantId, state: "allocated", targetMonth: null, paidVia: null }, select: { userId: true, amount: true } });
  const totals = new Map<string, number>();
  for (const l of lines) totals.set(l.userId, round2((totals.get(l.userId) ?? 0) + Number(l.amount)));
  return transferSheet(tenantId, totals, {
    title: "Claims and expenses", filename: "Claims_Payout.xlsx", nothing: "No approved claims or expenses are waiting to be paid separately.",
  });
}

/** A bank transfer sheet (Excel) for amounts by person, paid outside payroll. */
export async function transferSheet(tenantId: string, totals: Map<string, number>, text: { title: string; filename: string; nothing: string }) {
  const payable = [...totals].filter(([, amount]) => amount > 0);
  if (!payable.length) throw new HrError(404, "NOTHING_TO_PAY", text.nothing);
  const people = await prisma.user.findMany({
    where: { tenantId, id: { in: payable.map(([id]) => id) } },
    select: { id: true, name: true, employeeProfile: { select: { bankName: true, bankBranch: true, bankIfsc: true, bankAccountEnc: true } } },
    orderBy: { name: "asc" },
  });
  const unreadable: string[] = [];
  const rows = people.map((u) => {
    const p = u.employeeProfile;
    let account = "";
    if (p?.bankAccountEnc) {
      try { account = decryptPii(p.bankAccountEnc, { tenantId, userId: u.id, field: "bankAccount" }); } catch (e) {
        if (e instanceof PiiKeyMissingError) throw e;
        unreadable.push(u.name);
      }
    }
    return [u.name, account || "—", p?.bankName || "—", p?.bankBranch || "—", p?.bankIfsc || "—", totals.get(u.id)!] as const;
  });
  if (unreadable.length) {
    throw new HrError(409, "BANK_DETAILS_UNREADABLE", `The saved bank account of ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : ""} cannot be read. Enter it again on the employee's record.`);
  }
  const { name: company } = await companyInfo(tenantId);
  return {
    buffer: await excel(rows, company, text.title), people: rows.length,
    filename: text.filename, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}

type Row = readonly [name: string, account: string, bank: string, branch: string, ifsc: string, amount: number];
const HEADERS = ["S.NO", "Beneficiary Name", "Account No.", "Bank Name", "Branch", "IFSC Code", "NEFT Amount", "AMOUNT"];
const totalOf = (rows: readonly Row[]) => round2(rows.reduce((sum, r) => sum + r[5], 0));

async function excel(rows: readonly Row[], company: string, title: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = company;
  const sheet = workbook.addWorksheet("Bank Transfer");
  sheet.mergeCells("A1", "H1");
  const heading = sheet.getCell("A1");
  heading.value = `${company} — Bank Transfer Sheet — ${title}`;
  heading.font = { bold: true, size: 14 };
  heading.alignment = { horizontal: "center" };
  sheet.addRow(HEADERS).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
    cell.alignment = { horizontal: "center" };
    cell.border = { bottom: { style: "thin" } };
  });
  // Account numbers are text, so Excel keeps leading zeros and every digit.
  rows.forEach((r, i) => sheet.addRow([i + 1, ...r, r[5]]));
  const total = totalOf(rows);
  sheet.addRow(["", "TOTAL", "", "", "", "", total, total]).eachCell((cell) => { cell.font = { bold: true }; });
  [6, 28, 22, 22, 22, 16, 16, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  sheet.getColumn(3).numFmt = "@";
  for (const column of [7, 8]) sheet.getColumn(column).numFmt = "#,##0.00";
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function pdf(rows: readonly Row[], company: string, title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 40 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const left = 40, width = doc.page.width - 80;
    const widths = [36, 150, 115, 115, 110, 80, 78, 77];
    const at = widths.map((_, i) => left + widths.slice(0, i).reduce((a, b) => a + b, 0));
    let y = 40;
    const rule = () => doc.moveTo(left, y).lineTo(left + width, y).strokeColor("#111827").lineWidth(0.5).stroke();
    const cells = (values: string[], bold: boolean) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(7).fillColor("#111827");
      const height = Math.max(...values.map((v, i) => doc.heightOfString(v || " ", { width: widths[i]! - 6 })));
      if (y + height > doc.page.height - 50) {
        doc.addPage();
        y = 40;
        if (!bold) header();
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(7);
      }
      values.forEach((v, i) => doc.text(v, at[i]!, y, { width: widths[i]! - 6, align: i >= 6 ? "right" : "left" }));
      y += height + 5;
    };
    const header = () => {
      cells(HEADERS, true);
      rule();
      y += 4;
    };
    doc.font("Helvetica-Bold").fontSize(14).fillColor("#111827").text(company, left, y, { width, align: "center" });
    y += doc.heightOfString(company, { width }) + 2;
    doc.font("Helvetica").fontSize(10).fillColor("#6b7280").text(`Bank Transfer Sheet — ${title}`, left, y, { width, align: "center" });
    y += 22;
    header();
    rows.forEach((r, i) => cells([String(i + 1), r[0], r[1], r[2], r[3], r[4], rupees(r[5]), rupees(r[5])], false));
    rule();
    y += 5;
    const total = rupees(totalOf(rows));
    cells(["", "TOTAL", "", "", "", "", total, total], true);
    doc.end();
  });
}
