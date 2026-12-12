import ExcelJS from "exceljs";
import { z } from "zod";
import { prisma } from "../../../db.js";
import { PiiKeyMissingError, decryptPii } from "../../../lib/pii.js";
import { HrError } from "../employees.service.js";
import { companyInfo } from "./payslips.service.js";
import { round2 } from "./payroll-calculation.js";
import { monthName } from "./pay-lock.js";
import { loadPaySettings } from "./payroll-settings.service.js";

/**
 * Monthly statutory registers: PF, ESI, professional tax and TDS, one row a
 * person, from approved or paid payslips only (owner's decision 2026-12-03).
 *
 * HRMS had none. These only list what payroll already saved on each payslip;
 * nothing is worked out again, so they always agree with the payslips. In
 * particular the employer's PF is shown as payroll saved it, not split into
 * pension and PF: that split (for the EPFO ECR file) is a statutory
 * calculation for the company's CA to confirm first.
 *
 * On screen PAN shows its last four characters; the download has it in full,
 * so it needs full access, as the bank sheet does.
 */

export const KINDS = ["pf", "esi", "pt", "tds"] as const;
export type Kind = (typeof KINDS)[number];
const month = z.coerce.number().int().min(1).max(12);
const year = z.coerce.number().int().min(2020).max(2100);
const include = z.enum(["approved", "paid", "all"]).default("all");
export const RegisterQuery = z.object({ kind: z.enum(KINDS), month, year, include }).strict();
export const RegisterDownload = z.object({ kind: z.enum(KINDS), month, year, include, format: z.enum(["excel", "csv"]).default("excel") }).strict();

const STATUSES = { approved: ["processed"], paid: ["paid"], all: ["processed", "paid"] } as const;
const TITLE: Record<Kind, string> = { pf: "PF register", esi: "ESI register", pt: "Professional tax register", tds: "TDS register" };

type Column = { key: string; header: string; type?: "money" | "days" | "text" };
const COLUMNS: Record<Kind, Column[]> = {
  pf: [
    { key: "pfWages", header: "PF wages", type: "money" }, { key: "gross", header: "Gross salary", type: "money" },
    { key: "daysWorked", header: "Days worked", type: "days" }, { key: "unpaidDays", header: "Unpaid days", type: "days" },
    { key: "employee", header: "Employee PF", type: "money" }, { key: "employer", header: "Employer PF", type: "money" }, { key: "total", header: "Total PF", type: "money" },
  ],
  esi: [
    { key: "gross", header: "Gross salary", type: "money" }, { key: "overtime", header: "Overtime", type: "money" },
    { key: "daysWorked", header: "Days worked", type: "days" },
    { key: "employee", header: "Employee ESI", type: "money" }, { key: "employer", header: "Employer ESI", type: "money" }, { key: "total", header: "Total ESI", type: "money" },
  ],
  pt: [{ key: "gross", header: "Gross salary", type: "money" }, { key: "state", header: "State (address)", type: "text" }, { key: "employee", header: "Professional tax", type: "money" }],
  tds: [{ key: "gross", header: "Gross salary", type: "money" }, { key: "overtime", header: "Overtime", type: "money" }, { key: "employee", header: "TDS", type: "money" }],
};
const ID_HEADER: Record<Kind, string | null> = { pf: "UAN", esi: "ESI number", pt: null, tds: "PAN" };

async function findPayslips(tenantId: string, q: { kind: Kind; month: number; year: number; include: keyof typeof STATUSES }) {
  const amount = q.kind === "pf" ? { OR: [{ pf: { gt: 0 } }, { employerPf: { gt: 0 } }] }
    : q.kind === "esi" ? { OR: [{ esi: { gt: 0 } }, { employerEsi: { gt: 0 } }] }
      : q.kind === "pt" ? { professionalTax: { gt: 0 } } : { tds: { gt: 0 } };
  const rows = await prisma.hrPayroll.findMany({
    where: { tenantId, month: q.month, year: q.year, status: { in: [...STATUSES[q.include]] }, ...amount },
    select: {
      userId: true, status: true, basicSalary: true, pfWages: true, grossSalary: true, otAmount: true, daysWorked: true, lossOfPayDays: true,
      pf: true, employerPf: true, esi: true, employerEsi: true, professionalTax: true, tds: true,
      user: { select: { name: true, employeeProfile: { select: { employeeCode: true, uanNumber: true, esiNumber: true, panLast4: true, panEnc: true, state: true } } } },
    },
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
  });
  // Payslips from before 2026-12-12 did not keep their PF wage: PF was then on basic up to the company's limit.
  const limit = rows.some((r) => r.pfWages === null) ? (await loadPaySettings(prisma, tenantId)).statutory.pf.ceilingBasic : 0;
  return rows.map((r) => ({ ...r, pfWagesShown: r.pfWages !== null ? Number(r.pfWages) : Math.min(Number(r.basicSalary), limit) }));
}
type Payslip = Awaited<ReturnType<typeof findPayslips>>[number];

function values(kind: Kind, p: Payslip): Record<string, number | string | null> {
  const n = (d: { toString(): string }) => Number(d);
  switch (kind) {
    case "pf": return { pfWages: p.pfWagesShown, gross: n(p.grossSalary), daysWorked: n(p.daysWorked), unpaidDays: n(p.lossOfPayDays), employee: n(p.pf), employer: n(p.employerPf), total: round2(n(p.pf) + n(p.employerPf)) };
    case "esi": return { gross: n(p.grossSalary), overtime: n(p.otAmount), daysWorked: n(p.daysWorked), employee: n(p.esi), employer: n(p.employerEsi), total: round2(n(p.esi) + n(p.employerEsi)) };
    case "pt": return { gross: n(p.grossSalary), state: p.user.employeeProfile?.state ?? null, employee: n(p.professionalTax) };
    case "tds": return { gross: n(p.grossSalary), overtime: n(p.otAmount), employee: n(p.tds) };
  }
}

/** The register's own number for the person, as it may be shown on screen (PAN masked). */
function shownId(kind: Kind, p: Payslip): string | null {
  const e = p.user.employeeProfile;
  if (kind === "pf") return e?.uanNumber || null;
  if (kind === "esi") return e?.esiNumber || null;
  if (kind === "tds") return e?.panLast4 ? `••••••${e.panLast4}` : null;
  return null;
}

function totalsOf(kind: Kind, rows: Array<Record<string, number | string | null>>) {
  return Object.fromEntries(COLUMNS[kind].filter((c) => c.type !== "text").map((c) => [c.key, round2(rows.reduce((t, r) => t + Number(r[c.key] ?? 0), 0))]));
}

export async function statutoryRegister(tenantId: string, q: z.output<typeof RegisterQuery>) {
  const found = await findPayslips(tenantId, q);
  const rows = found.map((p) => ({
    userId: p.userId, name: p.user.name, employeeCode: p.user.employeeProfile?.employeeCode ?? null, number: shownId(q.kind, p), payslip: p.status === "paid" ? "paid" : "approved",
    ...values(q.kind, p),
  }));
  const idHeader = ID_HEADER[q.kind];
  return {
    kind: q.kind, title: TITLE[q.kind], month: q.month, year: q.year, period: monthName(q), include: q.include,
    numberHeader: idHeader, columns: COLUMNS[q.kind], rows, totals: totalsOf(q.kind, rows),
    // Deducted, but the number the filing needs is not on the employee's record.
    missingNumber: idHeader ? rows.filter((r) => !r.number).map((r) => ({ userId: r.userId, name: r.name, employeeCode: r.employeeCode })) : [],
  };
}

export async function statutoryRegisterFile(tenantId: string, q: z.output<typeof RegisterDownload>) {
  const found = await findPayslips(tenantId, q);
  if (!found.length) throw new HrError(404, "NOTHING_TO_LIST", `No ${q.include === "paid" ? "paid" : q.include === "approved" ? "approved" : "approved or paid"} payslips for ${monthName(q)} have ${q.kind === "pt" ? "professional tax" : q.kind.toUpperCase()} in them.`);
  const unreadable: string[] = [];
  const idHeader = ID_HEADER[q.kind];
  const rows = found.map((p, i) => {
    let number = shownId(q.kind, p) ?? "";
    if (q.kind === "tds") {
      number = "";
      const enc = p.user.employeeProfile?.panEnc;
      if (enc) {
        try {
          number = decryptPii(enc, { tenantId, userId: p.userId, field: "pan" });
        } catch (e) {
          if (e instanceof PiiKeyMissingError) throw e;
          unreadable.push(p.user.name);
        }
      }
    }
    const v = values(q.kind, p);
    return [i + 1, p.user.employeeProfile?.employeeCode ?? "", p.user.name, ...(idHeader ? [number] : []), ...COLUMNS[q.kind].map((c) => v[c.key] ?? "")];
  });
  // Never a register with a wrong or empty PAN in place of a saved one.
  if (unreadable.length) {
    throw new HrError(409, "PAN_UNREADABLE", `The saved PAN of ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : ""} cannot be read. Enter it again on the employee's record.`);
  }
  const headers = ["S.No", "Employee ID", "Name", ...(idHeader ? [idHeader] : []), ...COLUMNS[q.kind].map((c) => c.header)];
  const totals = totalsOf(q.kind, found.map((p) => values(q.kind, p)));
  const totalRow = ["", "", "TOTAL", ...(idHeader ? [""] : []), ...COLUMNS[q.kind].map((c) => (c.type === "text" ? "" : totals[c.key]))];
  const { name: company } = await companyInfo(tenantId);
  const period = monthName(q);
  const base = `${TITLE[q.kind].replace(/ /g, "_")}_${period.replace(" ", "_")}`;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = company;
  const sheet = workbook.addWorksheet(TITLE[q.kind]);
  if (q.format === "excel") {
    sheet.addRow([`${company} — ${TITLE[q.kind]} — ${period}`]).font = { bold: true, size: 13 };
  }
  sheet.addRow(headers).font = { bold: true };
  rows.forEach((r) => sheet.addRow(r));
  sheet.addRow(totalRow).font = { bold: true };
  if (q.format === "csv") return { buffer: Buffer.from(await workbook.csv.writeBuffer()), people: rows.length, filename: `${base}.csv`, type: "text/csv; charset=utf-8" };
  headers.forEach((h, i) => {
    const col = sheet.getColumn(i + 1);
    col.width = i === 0 ? 6 : i === 2 ? 28 : Math.max(14, h.length + 2);
    const c = COLUMNS[q.kind][i - (idHeader ? 4 : 3)];
    if (c?.type === "money") col.numFmt = "#,##0.00";
  });
  // UAN, ESI numbers and PAN stay text, so no digit is lost.
  if (idHeader) sheet.getColumn(4).numFmt = "@";
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()), people: rows.length, filename: `${base}.xlsx`,
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}
