import { HrPaymentDayRule, HrPfWageBasis, type HrPayrollSettings } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { actsForCompany } from "../custom-roles.js";
import { HrError } from "../employees.service.js";
import { lockComponents } from "./ctc.service.js";
import { activeRegimes } from "./tax.service.js";
import { DEFAULT_STATUTORY_RULES, NO_VARIABLE_PAYMENTS, PayrollCalculationError, calculatePayroll, type PayrollCycle, type StatutoryRules } from "./payroll-calculation.js";

/** HRMS "payroll_cycle", "statutory_rules" and the payroll approver, with the HRMS limits. */

const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const rate = z.number().min(0).max(100).refine(twoDecimals, "Use up to 2 decimals");
const limit = z.number().min(0).max(10_000_000).refine(twoDecimals, "Use up to 2 decimals");
const cycle = z.object({
  enabled: z.boolean(),
  // Up to 28, so every month has the day.
  cutoffDay: z.number().int().min(1).max(28),
  paymentDayRule: z.nativeEnum(HrPaymentDayRule),
  paymentFixedDay: z.number().int().min(1).max(28),
  paymentOffsetDays: z.number().int().min(0).max(60),
}).strict();
const pf = z.object({ enabled: z.boolean(), employeeRate: rate, employerRate: rate, ceilingBasic: limit, wageBasis: z.nativeEnum(HrPfWageBasis).optional() }).strict();
const esi = z.object({ enabled: z.boolean(), employeeRate: rate, employerRate: rate, grossThreshold: limit }).strict();
export const SavePayrollSettings = z
  .object({ cycle, pf, esi, approverId: z.string().min(1).max(64).nullable(), emailPayslipPdf: z.boolean(), oneOffTax: z.enum(["at_once", "spread"]) })
  .partial().strict();

type Db = Pick<typeof prisma, "hrPayrollSettings">;
export interface PaySettings { cycle: PayrollCycle; statutory: StatutoryRules; approverId: string | null; emailPayslipPdf: boolean; oneOffTax: "at_once" | "spread" }

const read = (s: HrPayrollSettings | null): PaySettings => !s ? {
  cycle: { enabled: false, cutoffDay: 25, paymentDayRule: "last_working_day", paymentFixedDay: 1, paymentOffsetDays: 5 },
  statutory: { ...structuredClone(DEFAULT_STATUTORY_RULES), pf: { ...DEFAULT_STATUTORY_RULES.pf, wageBasis: "basic" } }, approverId: null, emailPayslipPdf: false, oneOffTax: "at_once",
} : {
  cycle: {
    enabled: s.customCycle, cutoffDay: s.cutoffDay, paymentDayRule: s.paymentDayRule, paymentFixedDay: s.paymentFixedDay, paymentOffsetDays: s.paymentOffsetDays,
  },
  statutory: {
    pf: { enabled: s.pfEnabled, employeeRate: Number(s.pfEmployeeRate), employerRate: Number(s.pfEmployerRate), ceilingBasic: Number(s.pfCeilingBasic), wageBasis: s.pfWageBasis },
    esi: { enabled: s.esiEnabled, employeeRate: Number(s.esiEmployeeRate), employerRate: Number(s.esiEmployerRate), grossThreshold: Number(s.esiGrossThreshold) },
  },
  approverId: s.approverId,
  emailPayslipPdf: s.emailPayslipPdf,
  oneOffTax: s.oneOffTax,
};

export const loadPaySettings = async (db: Db, tenantId: string) => read(await db.hrPayrollSettings.findUnique({ where: { tenantId } }));

/** The company owner, or the chosen approver. As in HRMS, other people with payroll access can only send it for approval. */
export const canApprovePayroll = (actor: AuthContext, settings: PaySettings) =>
  actor.role === "super_admin" || (!!settings.approverId && settings.approverId === actor.sub);

export async function getPayrollSettings(actor: AuthContext) {
  const { tenantId } = actor;
  const settings = await loadPaySettings(prisma, tenantId);
  const approver = settings.approverId
    ? await prisma.user.findFirst({ where: { id: settings.approverId, tenantId }, select: { id: true, name: true, accountStatus: true } })
    : null;
  // With the PDF emailed, people without a date of birth get no attachment, so HR is shown who they are.
  const withoutBirthDate = settings.emailPayslipPdf
    ? await prisma.employeeProfile.findMany({
      where: { tenantId, dateOfBirth: null, status: "active", user: { accountStatus: "ACTIVE" } },
      select: { userId: true, employeeCode: true, user: { select: { name: true } } }, orderBy: { employeeCode: "asc" }, take: 100,
    })
    : [];
  return {
    cycle: settings.cycle, ...settings.statutory, canApprove: canApprovePayroll(actor, settings),
    approver: approver && { id: approver.id, name: approver.name, active: approver.accountStatus === "ACTIVE" },
    emailPayslipPdf: settings.emailPayslipPdf,
    oneOffTax: settings.oneOffTax,
    withoutBirthDate: withoutBirthDate.map((p) => ({ id: p.userId, name: p.user.name, employeeCode: p.employeeCode })),
    // Without an active financial year with slabs, income tax falls back to the built-in 2025-26 new regime.
    taxSetUp: !!(await activeRegimes(prisma, tenantId))?.some((r) => r.slabs?.length),
  };
}

export async function savePayrollSettings(actor: AuthContext, input: z.output<typeof SavePayrollSettings>) {
  const { tenantId, sub } = actor;
  if (input.approverId) {
    const user = await prisma.user.findFirst({ where: { id: input.approverId, tenantId, accountStatus: "ACTIVE" }, select: { id: true, role: true } });
    if (!user) throw new HrError(400, "UNKNOWN_USER", "Choose an active person in your organisation.", { field: "approverId" });
    // Otherwise nobody but the owner could approve, and nothing would say why.
    if (!(await actsForCompany({ ...actor, sub: user.id, role: user.role }, "hr_payroll", "write"))) {
      throw new HrError(400, "APPROVER_NEEDS_ACCESS", "Give this person an HR role that can change payroll first.", { field: "approverId" });
    }
  }
  await prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    const data = {
      ...(input.cycle && {
        customCycle: input.cycle.enabled, cutoffDay: input.cycle.cutoffDay, paymentDayRule: input.cycle.paymentDayRule,
        paymentFixedDay: input.cycle.paymentFixedDay, paymentOffsetDays: input.cycle.paymentOffsetDays,
      }),
      ...(input.pf && {
        pfEnabled: input.pf.enabled, pfEmployeeRate: input.pf.employeeRate, pfEmployerRate: input.pf.employerRate, pfCeilingBasic: input.pf.ceilingBasic,
        ...(input.pf.wageBasis && { pfWageBasis: input.pf.wageBasis }),
      }),
      ...(input.esi && { esiEnabled: input.esi.enabled, esiEmployeeRate: input.esi.employeeRate, esiEmployerRate: input.esi.employerRate, esiGrossThreshold: input.esi.grossThreshold }),
      ...(input.approverId !== undefined && { approverId: input.approverId }),
      ...(input.emailPayslipPdf !== undefined && { emailPayslipPdf: input.emailPayslipPdf }),
      ...(input.oneOffTax !== undefined && { oneOffTax: input.oneOffTax }),
      updatedById: sub,
    };
    await tx.hrPayrollSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
    // As in HRMS: new salaries use the new percentages, and saved salaries stay as they are.
    const rates: Array<[string, number | undefined]> = [
      ["EMP_PF", input.pf?.employerRate], ["PF", input.pf?.employeeRate], ["EMP_ESI", input.esi?.employerRate], ["ESI", input.esi?.employeeRate],
    ];
    for (const [code, defaultValue] of rates) {
      if (defaultValue !== undefined) await tx.hrCtcComponent.updateMany({ where: { tenantId, code }, data: { defaultValue } });
    }
  });
  return getPayrollSettings(actor);
}

/**
 * Each employee's PF for a full month on basic and on wages under the Code, so
 * HR sees what a change of basis does before saving it. Worked out by payroll's
 * own calculation, with the company's current rates and ceiling.
 */
export async function pfWagePreview(tenantId: string) {
  const settings = await loadPaySettings(prisma, tenantId);
  const rows = await prisma.hrEmployeeCtc.findMany({
    where: { tenantId, effectiveTo: null, user: { accountStatus: "ACTIVE", employeeProfile: { status: { not: "terminated" }, employmentType: { not: "wage" } } } },
    include: { component: { select: { code: true, name: true, type: true, codeWages: true } }, user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } } },
    orderBy: [{ userId: "asc" }, { id: "asc" }], take: 20_000,
  });
  const people = new Map<string, { name: string; employeeCode: string | null; components: Parameters<typeof calculatePayroll>[0]["components"] }>();
  for (const r of rows) {
    const p = people.get(r.userId) ?? { name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null, components: [] };
    p.components.push({ component_code: r.component.code, component_name: r.component.name, component_type: r.component.type, amount: r.amount.toFixed(2), code_wages: r.component.codeWages });
    people.set(r.userId, p);
  }
  const pfOn = (components: Parameters<typeof calculatePayroll>[0]["components"], wageBasis: HrPfWageBasis, name: string) => {
    const slip = calculatePayroll({
      month: 1, year: 2026, employee: { name, code: "" }, components, cycle: null, attendance: null, holidays: 0, alwaysUseAttendance: false,
      statutory: { ...settings.statutory, pf: { ...settings.statutory.pf, wageBasis } }, overtime: [], compOffDays: 0, variable: NO_VARIABLE_PAYMENTS,
      tax: { declaration: null, regimes: null },
    });
    return { pf: slip.pf, employerPf: slip.employerPf };
  };
  type Pf = { pf: number; employerPf: number };
  const out: Array<{ userId: string; name: string; employeeCode: string | null; basic: Pf; code: Pf; change: number }> = [];
  // A salary payroll would refuse (say, deductions over the pay) is listed, not worked out.
  const problems: Array<{ userId: string; name: string; employeeCode: string | null; message: string }> = [];
  for (const [userId, p] of people) {
    if (!p.components.some((c) => c.component_type === "earning" && Number(c.amount) > 0)) continue;
    try {
      const basic = pfOn(p.components, "basic", p.name), code = pfOn(p.components, "code", p.name);
      out.push({ userId, name: p.name, employeeCode: p.employeeCode, basic, code, change: Math.round((code.pf - basic.pf) * 100) / 100 });
    } catch (e) {
      if (!(e instanceof PayrollCalculationError)) throw e;
      problems.push({ userId, name: p.name, employeeCode: p.employeeCode, message: e.message });
    }
  }
  out.sort((a, b) => (a.employeeCode ?? a.name).localeCompare(b.employeeCode ?? b.name));
  const total = (k: "basic" | "code", f: "pf" | "employerPf") => Math.round(out.reduce((sum, r) => sum + r[k][f], 0) * 100) / 100;
  return {
    current: settings.statutory.pf.wageBasis ?? "basic", ceiling: settings.statutory.pf.ceilingBasic, rows: out, problems,
    totals: { basic: { pf: total("basic", "pf"), employerPf: total("basic", "employerPf") }, code: { pf: total("code", "pf"), employerPf: total("code", "employerPf") } },
  };
}
