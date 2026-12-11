import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { orderDocumentHeader } from "../../order-branding.service.js";
import { HrError } from "../employees.service.js";
import { dayText, tenantToday } from "../leave.service.js";
import { payslipPassword, payslipPdf, payslipView, type PayslipCompany, type PayslipSource } from "./payslip-document.js";

/**
 * Payslips as people see them. HR sees any payslip. Everybody else sees only
 * their own, and only once it is paid. In HRMS the list did that, but a payslip
 * opened by its id was shown at any stage.
 */

const INCLUDE = {
  user: {
    select: {
      name: true, designation: true,
      employeeProfile: { select: { employeeCode: true, joiningDate: true, dateOfBirth: true, uanNumber: true, esiNumber: true, department: { select: { name: true } } } },
    },
  },
} satisfies Prisma.HrPayrollInclude;
type Row = Prisma.HrPayrollGetPayload<{ include: typeof INCLUDE }>;

/**
 * The company as its order documents show it: name, address, CIN and logo from
 * Settings → Branding. Payslips and every payroll email use this, so a company
 * that enters its legal name there sees it everywhere. With that name left
 * empty, the display name, then the registered name.
 */
export async function companyInfo(tenantId: string): Promise<PayslipCompany> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, settings: true } });
  const header = orderDocumentHeader(tenant);
  const title = (tenant?.settings as { branding?: { title?: unknown } } | null)?.branding?.title;
  const logo = /^data:image\/(?:png|jpeg);base64,(.+)$/.exec(header.logoDataUrl ?? "")?.[1];
  return {
    name: header.companyName.trim() || (typeof title === "string" && title.trim()) || tenant?.name || "Company",
    address: header.address, cin: header.cin, logo: logo ? Buffer.from(logo, "base64") : null,
  };
}

const sourceOf = (r: Row): PayslipSource => ({
  month: r.month, year: r.year, status: r.status,
  basicSalary: Number(r.basicSalary), hra: Number(r.hra), allowances: r.allowances as Record<string, number>, otAmount: Number(r.otAmount),
  grossSalary: Number(r.grossSalary), ctcGross: Number(r.ctcGross), pf: Number(r.pf), esi: Number(r.esi), professionalTax: Number(r.professionalTax),
  tds: Number(r.tds), otherDeductions: r.otherDeductions as Record<string, number>, totalDeductions: Number(r.totalDeductions), netSalary: Number(r.netSalary),
  employerPf: Number(r.employerPf), employerEsi: Number(r.employerEsi), totalWorkingDays: r.totalWorkingDays, daysWorked: Number(r.daysWorked),
  lossOfPayDays: Number(r.lossOfPayDays), compOffDays: Number(r.compOffDays),
  periodStart: dayText(r.periodStart), periodEnd: dayText(r.periodEnd), paymentDate: dayText(r.paymentDate),
});

const employeeOf = (r: Row) => ({
  name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null, designation: r.user.designation,
  department: r.user.employeeProfile?.department?.name ?? null, joiningDate: r.user.employeeProfile ? dayText(r.user.employeeProfile.joiningDate) : null,
  pfNumber: r.user.employeeProfile?.uanNumber ?? null, esiNumber: r.user.employeeProfile?.esiNumber ?? null,
});

/** With `ownerId`, only that person's, and only when paid. Anything else looks the same as missing. */
async function find(tenantId: string, id: string, ownerId: string | null): Promise<Row> {
  const row = await prisma.hrPayroll.findFirst({ where: { id, tenantId, ...(ownerId ? { userId: ownerId, status: "paid" } : {}) }, include: INCLUDE });
  if (!row) throw new HrError(404, "NOT_FOUND", "That payslip was not found.");
  return row;
}

async function toPdf(tenantId: string, row: Row, password?: string) {
  const [company, today] = await Promise.all([companyInfo(tenantId), tenantToday(prisma, tenantId)]);
  const view = payslipView(sourceOf(row));
  return {
    buffer: await payslipPdf(view, employeeOf(row), company, today, password), userId: row.userId,
    filename: `Payslip_${(row.user.employeeProfile?.employeeCode ?? "employee").replace(/[^A-Za-z0-9_-]/g, "_")}_${view.monthName}_${view.year}.pdf`,
  };
}

export async function payslipForHr(tenantId: string, id: string) {
  const row = await find(tenantId, id, null);
  return { id: row.id, status: row.status, employee: employeeOf(row), ...payslipView(sourceOf(row)) };
}
export const payslipPdfForHr = async (tenantId: string, id: string) => toPdf(tenantId, await find(tenantId, id, null));

/**
 * The locked PDF for the employee's "paid" email: their own payslip, paid, and
 * only with a date of birth on file to make the password. Null otherwise.
 */
export async function payslipPdfForEmail(tenantId: string, id: string, userId: string) {
  const row = await prisma.hrPayroll.findFirst({ where: { id, tenantId, userId, status: "paid" }, include: INCLUDE });
  const profile = row?.user.employeeProfile;
  if (!row || !profile?.dateOfBirth) return null;
  return toPdf(tenantId, row, payslipPassword(profile.employeeCode, profile.dateOfBirth));
}

export const MyPayslipQuery = z.object({ year: z.coerce.number().int().min(2020).max(2100).optional() });

export async function myPayslips(actor: AuthContext, { year }: z.output<typeof MyPayslipQuery>) {
  const own = { tenantId: actor.tenantId, userId: actor.sub, status: "paid" as const };
  const [rows, years] = await Promise.all([
    prisma.hrPayroll.findMany({
      where: { ...own, ...(year ? { year } : {}) }, orderBy: [{ year: "desc" }, { month: "desc" }], take: 120,
      select: { id: true, month: true, year: true, netSalary: true, paymentDate: true, daysWorked: true, totalWorkingDays: true },
    }),
    prisma.hrPayroll.groupBy({ by: ["year"], where: own, orderBy: { year: "desc" } }),
  ]);
  return {
    items: rows.map((r) => ({ ...r, netSalary: Number(r.netSalary), daysWorked: Number(r.daysWorked), paymentDate: dayText(r.paymentDate) })),
    years: years.map((y) => y.year),
  };
}

export async function myPayslip(actor: AuthContext, id: string) {
  const row = await find(actor.tenantId, id, actor.sub);
  return { id: row.id, employee: employeeOf(row), ...payslipView(sourceOf(row)) };
}
export const myPayslipPdf = async (actor: AuthContext, id: string) => toPdf(actor.tenantId, await find(actor.tenantId, id, actor.sub));
