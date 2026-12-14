import { Prisma, type HrPayLine } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { isFeatureEnabled } from "../../entitlements/entitlements.service.js";
import { EXPENSE_CATEGORY_CATALOGUE, categoryCode } from "../../payroll/source-contract.js";
import { HrError } from "../employees.service.js";
import { dayText, tenantToday, toDate } from "../leave.service.js";
import { lockComponents } from "./ctc.service.js";
import { creditAgentPayout } from "./agent-payouts.service.js";
import { lockPay } from "./pay-lock.js";
import {
  NO_TREATMENT, choosePayMonth, correctionPlan, holdReason, lineFingerprint, rateOn, treatmentSchema, variableFromLines,
  type GradeRate, type Treatment,
} from "./pay-lines.js";
import { NO_VARIABLE_PAYMENTS, type VariablePayments } from "./payroll-calculation.js";
import { loadPaySettings } from "./payroll-settings.service.js";

/**
 * Approved travel claims and expenses paid through the built-in payroll, as
 * HRMS pays them for Avenza (`neusaathrms/backend/src/modules/avenza`): km and
 * daily allowance by grade, each source mapped to a variable earning with its
 * tax and statutory treatment, a payments ledger, and the month chosen by the
 * pay cycle. Companies on the external HRMS add-on keep that path instead.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/* ---------------------------------------------------------------- sources */

export const MAPPING_SOURCES = [
  { source: "mileage", label: "Travel by km" },
  { source: "daily_allowance", label: "Daily allowance (per field day)" },
  ...EXPENSE_CATEGORY_CATALOGUE.map((c) => ({ source: `expense:${c.code}`, label: `Expense: ${c.label}` })),
  // Incentive and commission payouts. Split by how often they are paid because
  // ESI counts pay at intervals of two months or less as wages, and not longer.
  { source: "incentive:monthly", label: "Incentive or commission, monthly schemes" },
  { source: "incentive:periodic", label: "Incentive, quarterly or yearly schemes" },
] as const;
const SOURCE_KEYS = new Set<string>(MAPPING_SOURCES.map((s) => s.source));
const labelOf = (source: string) => MAPPING_SOURCES.find((s) => s.source === source)?.label ?? source;

export const HOLD_TEXT: Record<string, string> = {
  mapping_required: "No payroll component is chosen for it.",
  treatment_not_confirmed: "Its tax and statutory treatment is not confirmed.",
  component_inactive: "Its payroll component is inactive.",
  component_not_variable: "Its payroll component is part of salaries, not paid from claims.",
  no_employee_record: "The person has no HR employee record.",
  no_open_month: "No open payroll month was found.",
  unknown_category: "The expense category is not one payroll knows.",
  agent: "The person is a commission agent, paid outside payroll.",
};

/**
 * Defaults offered by "Set up defaults". Reimbursements are not wages. An
 * incentive is taxable pay; the ticks suggested for it follow the research in
 * the 2026-12-14 plan (ESI on monthly pay only, PF left to the 50% rule), and
 * stay unconfirmed until HR confirms them with the CA.
 */
const DEFAULT_COMPONENTS: ReadonlyArray<{ code: string; name: string; sources: readonly string[]; taxable?: boolean; treatment?: Record<string, Treatment> }> = [
  { code: "MILEAGE", name: "Travel reimbursement (km)", sources: ["mileage"] },
  { code: "DA", name: "Daily allowance", sources: ["daily_allowance", "expense:daily_allowance"] },
  { code: "EXP_REIMB", name: "Expense reimbursement", sources: EXPENSE_CATEGORY_CATALOGUE.filter((c) => c.code !== "daily_allowance").map((c) => `expense:${c.code}`) },
  {
    code: "INCENTIVE", name: "Sales incentive", sources: ["incentive:monthly", "incentive:periodic"], taxable: true,
    treatment: {
      "incentive:monthly": { incomeTax: true, pf: false, esi: true, professionalTax: true },
      "incentive:periodic": { incomeTax: true, pf: false, esi: false, professionalTax: true },
    },
  },
];

/* --------------------------------------------------------------- settings */

export interface ExpensePayState {
  payoutMode: "separate" | "payslip"; inclusionOffsetDays: number; version: number;
  /** An external HRMS is connected, so it pays travel and expenses instead. */
  externalHrms: boolean;
  /** This company's built-in payroll pays approved claims (in the payslip or separately). */
  active: boolean;
}

export async function externalHrmsConnected(db: Db, tenantId: string) {
  return (await db.hrmsPayrollConnection.count({ where: { tenantId, mode: { in: ["shadow", "live"] } } })) > 0;
}

/** Cheap first: the plan, then an external HRMS. Nothing else is read for companies without built-in payroll. */
export async function builtInPayActive(db: Db, tenantId: string) {
  return (await isFeatureEnabled(tenantId, "hrms.payroll")) && !(await externalHrmsConnected(db, tenantId));
}

export async function loadExpensePayState(db: Db, tenantId: string): Promise<ExpensePayState> {
  const [s, externalHrms, payroll] = await Promise.all([
    db.hrExpensePayrollSettings.findUnique({ where: { tenantId } }), externalHrmsConnected(db, tenantId), isFeatureEnabled(tenantId, "hrms.payroll"),
  ]);
  return {
    payoutMode: s?.payoutMode ?? "separate", inclusionOffsetDays: s?.inclusionOffsetDays ?? 0, version: s?.version ?? 0,
    externalHrms, active: payroll && !externalHrms,
  };
}

const money = (max: number) => z.number().min(0).max(max).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use up to 2 decimals");
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD").refine((v) => dayText(toDate(v)) === v, "Not a valid date");

export const SaveExpensePaySettings = z.object({
  payoutMode: z.enum(["separate", "payslip"]),
  inclusionOffsetDays: z.number().int().min(-31).max(90),
}).partial().strict();
export const AddTravelRate = z.object({
  gradeId: z.string().min(1).max(64),
  ratePerKm: z.number().positive().max(1000).refine((v) => Math.abs(v * 10_000 - Math.round(v * 10_000)) < 1e-6, "Use up to 4 decimals"),
  dailyAllowance: money(100_000),
  effectiveFrom: isoDay,
}).strict();
export const SavePayMapping = z.object({
  source: z.string().refine((s) => SOURCE_KEYS.has(s), "Unknown source"),
  componentId: z.string().min(1).max(64).nullable(),
  outsidePayroll: z.boolean(),
  treatment: treatmentSchema,
  notes: z.string().trim().max(1000).nullable(),
  confirmed: z.boolean(),
}).strict();

async function bumpVersion(tx: Tx, tenantId: string, actorId: string) {
  await tx.hrExpensePayrollSettings.upsert({
    where: { tenantId }, create: { tenantId, updatedById: actorId, version: 1 }, update: { version: { increment: 1 }, updatedById: actorId },
  });
}

/** Everything the settings page shows. */
export async function getExpensePayroll(actor: AuthContext) {
  const { tenantId } = actor;
  const [state, grades, components, mappings, held, waiting] = await Promise.all([
    loadExpensePayState(prisma, tenantId),
    prisma.hrGrade.findMany({
      where: { tenantId }, orderBy: [{ level: "asc" }, { name: "asc" }],
      include: { travelRates: { orderBy: { effectiveFrom: "desc" } }, _count: { select: { employees: true } } },
    }),
    prisma.hrCtcComponent.findMany({ where: { tenantId, type: "earning" }, orderBy: [{ displayOrder: "asc" }, { name: "asc" }] }),
    prisma.hrPayMapping.findMany({ where: { tenantId } }),
    prisma.hrPayLine.groupBy({ by: ["heldReason"], where: { tenantId, state: "held" }, _count: { _all: true }, _sum: { amount: true } }),
    prisma.hrPayLine.aggregate({ where: { tenantId, state: "allocated", targetMonth: null, paidVia: null }, _count: { _all: true }, _sum: { amount: true } }),
  ]);
  const bySource = new Map(mappings.map((m) => [m.source, m]));
  return {
    ...state,
    grades: grades.map((g) => ({
      id: g.id, name: g.name, level: g.level, isActive: g.isActive, employees: g._count.employees,
      rates: g.travelRates.map((r) => ({
        id: r.id, ratePerKm: Number(r.ratePerKm), dailyAllowance: Number(r.dailyAllowance), effectiveFrom: dayText(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayText(r.effectiveTo) : null,
      })),
    })),
    components: components.map((c) => ({ id: c.id, code: c.code, name: c.name, variable: c.variable, isActive: c.isActive, isTaxable: c.isTaxable })),
    mappings: MAPPING_SOURCES.map(({ source, label }) => {
      const m = bySource.get(source);
      return {
        source, label, componentId: m?.componentId ?? null, outsidePayroll: m?.outsidePayroll ?? false,
        treatment: treatmentSchema.safeParse(m?.treatment).success ? (m!.treatment as Treatment) : NO_TREATMENT,
        notes: m?.notes ?? null, confirmed: m?.confirmed ?? false, confirmedAt: m?.confirmedAt ?? null,
      };
    }),
    held: held.map((h) => ({ reason: h.heldReason ?? "mapping_required", message: HOLD_TEXT[h.heldReason ?? "mapping_required"] ?? h.heldReason, count: h._count._all, amount: Number(h._sum.amount ?? 0) })),
    toPaySeparately: { count: waiting._count._all, amount: Number(waiting._sum.amount ?? 0) },
  };
}

export async function saveExpensePaySettings(actor: AuthContext, input: z.output<typeof SaveExpensePaySettings>) {
  const { tenantId, sub } = actor;
  await prisma.$transaction(async (tx) => {
    await tx.hrExpensePayrollSettings.upsert({
      where: { tenantId }, create: { tenantId, ...input, updatedById: sub, version: 1 }, update: { ...input, version: { increment: 1 }, updatedById: sub },
    });
    // Lines waiting for separate payment move to a payroll month, and back.
    if (input.payoutMode) await retarget(tx, tenantId, input.payoutMode);
  });
  await releaseHeld(actor);
  return getExpensePayroll(actor);
}

/** A new rate from a date. History is never edited: the current rate ends the day before (HRMS). */
export async function addTravelRate(actor: AuthContext, input: z.output<typeof AddTravelRate>) {
  const { tenantId, sub } = actor;
  await prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    const grade = await tx.hrGrade.findFirst({ where: { id: input.gradeId, tenantId } });
    if (!grade) throw new HrError(404, "NOT_FOUND", "That grade was not found.");
    const latest = await tx.hrGradeTravelRate.findFirst({ where: { tenantId, gradeId: grade.id }, orderBy: { effectiveFrom: "desc" } });
    if (latest && dayText(latest.effectiveFrom) >= input.effectiveFrom) {
      throw new HrError(409, "RATE_HISTORY", `${grade.name} already has a rate from ${dayText(latest.effectiveFrom)}. A new rate must start after it.`, { field: "effectiveFrom" });
    }
    if (latest) await tx.hrGradeTravelRate.update({ where: { id: latest.id }, data: { effectiveTo: new Date(toDate(input.effectiveFrom).getTime() - 86_400_000) } });
    await tx.hrGradeTravelRate.create({
      data: { tenantId, gradeId: grade.id, ratePerKm: input.ratePerKm, dailyAllowance: input.dailyAllowance, effectiveFrom: toDate(input.effectiveFrom), createdById: sub },
    });
    await bumpVersion(tx, tenantId, sub);
  });
  return getExpensePayroll(actor);
}

export async function savePayMapping(actor: AuthContext, input: z.output<typeof SavePayMapping>) {
  const { tenantId, sub } = actor;
  if (input.componentId && input.outsidePayroll) throw new HrError(400, "CHOOSE_ONE", "Choose a component or pay it outside payroll, not both.", { field: "componentId" });
  await prisma.$transaction(async (tx) => {
    if (input.componentId) {
      const c = await tx.hrCtcComponent.findFirst({ where: { id: input.componentId, tenantId } });
      if (!c) throw new HrError(404, "NOT_FOUND", "That component was not found.", { field: "componentId" });
      if (!c.variable || c.type !== "earning") throw new HrError(400, "NOT_VARIABLE", `${c.name} is part of salaries. Choose a component marked "Paid from claims".`, { field: "componentId" });
    }
    if (input.confirmed && !input.componentId && !input.outsidePayroll) throw new HrError(400, "COMPONENT_REQUIRED", "Choose a component, or pay it outside payroll, before confirming.", { field: "componentId" });
    const before = await tx.hrPayMapping.findUnique({ where: { tenantId_source: { tenantId, source: input.source } } });
    const sameAsConfirmed = before?.confirmed && input.confirmed && before.componentId === input.componentId && before.outsidePayroll === input.outsidePayroll
      && JSON.stringify(before.treatment) === JSON.stringify(input.treatment);
    const data = {
      componentId: input.componentId, outsidePayroll: input.outsidePayroll, treatment: input.treatment, notes: input.notes, confirmed: input.confirmed,
      ...(input.confirmed ? (sameAsConfirmed ? {} : { confirmedById: sub, confirmedAt: new Date() }) : { confirmedById: null, confirmedAt: null }),
    };
    await tx.hrPayMapping.upsert({ where: { tenantId_source: { tenantId, source: input.source } }, create: { tenantId, source: input.source, ...data }, update: data });
    await bumpVersion(tx, tenantId, sub);
  });
  await releaseHeld(actor);
  return getExpensePayroll(actor);
}

/** Variable earnings for km, daily allowance and expenses, mapped but not confirmed: HR confirms the treatment. */
export async function setUpExpensePayDefaults(actor: AuthContext) {
  const { tenantId, sub } = actor;
  await prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    const have = await tx.hrCtcComponent.findMany({ where: { tenantId } });
    let order = Math.max(0, ...have.map((c) => c.displayOrder)) + 10;
    for (const d of DEFAULT_COMPONENTS) {
      let c = have.find((h) => h.code === d.code) ?? null;
      if (c && !c.variable) continue; // A salary component with that code: leave it, HR maps by hand.
      c ??= await tx.hrCtcComponent.create({
        data: { tenantId, code: d.code, name: d.name, type: "earning", calculationType: "fixed", isTaxable: d.taxable ?? false, codeWages: false, variable: true, displayOrder: order += 10 },
      });
      for (const source of d.sources) {
        const exists = await tx.hrPayMapping.findUnique({ where: { tenantId_source: { tenantId, source } } });
        if (!exists) await tx.hrPayMapping.create({ data: { tenantId, source, componentId: c.id, treatment: d.treatment?.[source] ?? NO_TREATMENT, confirmed: false } });
      }
    }
    await bumpVersion(tx, tenantId, sub);
  });
  return getExpensePayroll(actor);
}

/* ------------------------------------------------------------- allocation */

interface Mapping { componentId: string | null; componentName: string | null; outsidePayroll: boolean; treatment: unknown; reason: string | null }

async function mappingFor(tx: Tx, tenantId: string, source: string): Promise<Mapping> {
  const m = await tx.hrPayMapping.findUnique({ where: { tenantId_source: { tenantId, source } }, include: { component: true } });
  const reason = holdReason(m && {
    componentId: m.componentId, componentActive: !!m.component?.isActive, componentVariable: !!m.component?.variable,
    outsidePayroll: m.outsidePayroll, confirmed: m.confirmed, treatment: m.treatment,
  });
  return { componentId: m?.componentId ?? null, componentName: m?.component?.name ?? null, outsidePayroll: !!m?.outsidePayroll, treatment: m?.treatment ?? NO_TREATMENT, reason };
}

/** The pay month for a line, or null to pay it separately. */
async function targetFor(tx: Tx, tenantId: string, userId: string, approvedOn: string, state: ExpensePayState, outside: boolean) {
  if (outside || state.payoutMode !== "payslip") return { month: null, year: null, reason: null };
  // A commission agent has no payslip: their claims and expenses are paid separately.
  const basis = await tx.employeeProfile.findFirst({ where: { tenantId, userId }, select: { payBasis: true } });
  if (basis?.payBasis === "agent") return { month: null, year: null, reason: null };
  const [settings, today, payrolls] = await Promise.all([
    loadPaySettings(tx, tenantId), tenantToday(tx, tenantId),
    tx.hrPayroll.findMany({ where: { tenantId, userId }, select: { month: true, year: true, status: true } }),
  ]);
  const chosen = choosePayMonth({ today, approvedOn: approvedOn > today ? today : approvedOn, cycle: settings.cycle, offsetDays: state.inclusionOffsetDays, payrolls });
  return chosen ? { ...chosen, reason: null } : { month: null, year: null, reason: "no_open_month" };
}

export type PaySourceType = "travel_claim" | "expense" | "incentive";

export interface PaySource {
  tenantId: string; userId: string; sourceType: PaySourceType; sourceId: string; revision: number;
  sourceDate: string; approvedOn: string; actorId: string | null;
  /** Rupees by mapping source; a missing mapping means nothing for it in this revision. */
  amounts: Record<string, number>;
  detail?: Record<string, unknown>;
  /** Set when the source cannot be paid at all, such as an unknown expense category. */
  holdAll?: string;
}

/**
 * Called in the approval transaction. A first approval pays the amounts; a
 * corrected revision voids lines not in a locked payslip and pays only the
 * difference of what locked payslips already hold (HRMS).
 */
export async function allocatePaySource(tx: Tx, src: PaySource) {
  const state = await loadExpensePayState(tx, src.tenantId);
  if (!state.active) return { allocated: 0 };
  await lockPay(tx, src.userId);
  const previous = await tx.hrPayLine.findMany({ where: { tenantId: src.tenantId, sourceType: src.sourceType, sourceId: src.sourceId, state: { not: "void" } } });
  if (previous.some((l) => l.revision >= src.revision)) return { allocated: 0 }; // Already done: a retry.
  const locked = await lockedIds(tx, previous);
  const plan = correctionPlan(previous.map((l) => ({ id: l.id, mapping: l.mapping, amount: Number(l.amount), locked: locked.has(l.id) })), src.amounts);
  if (plan.voidIds.length) {
    await tx.hrPayLine.updateMany({ where: { id: { in: plan.voidIds } }, data: { state: "void", reason: `Replaced by revision ${src.revision}`, payrollId: null } });
  }
  const person = await tx.employeeProfile.findFirst({ where: { tenantId: src.tenantId, userId: src.userId }, select: { userId: true } });
  let allocated = 0;
  for (const [mapping, amount] of Object.entries(plan.amounts)) {
    const m = await mappingFor(tx, src.tenantId, mapping);
    const where = await targetFor(tx, src.tenantId, src.userId, src.approvedOn, state, m.outsidePayroll);
    const reason = src.holdAll ?? (person ? null : "no_employee_record") ?? m.reason ?? where.reason;
    await tx.hrPayLine.create({
      data: {
        tenantId: src.tenantId, userId: src.userId, sourceType: src.sourceType, sourceId: src.sourceId, revision: src.revision, mapping,
        componentId: m.componentId, componentName: m.componentName ?? labelOf(mapping), amount, treatment: (treatmentSchema.safeParse(m.treatment).success ? m.treatment : NO_TREATMENT) as Prisma.InputJsonValue,
        sourceDate: toDate(src.sourceDate), state: reason ? "held" : "allocated", heldReason: reason,
        targetMonth: reason ? null : where.month, targetYear: reason ? null : where.year,
        decidedById: src.actorId, detail: (src.detail?.[mapping] ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
    allocated++;
  }
  return { allocated };
}

/** Lines that a reviewed, approved or paid payslip holds, or that were paid separately. */
async function lockedIds(tx: Tx, lines: HrPayLine[]) {
  const payrollIds = [...new Set(lines.map((l) => l.payrollId).filter((v): v is string => !!v))];
  const closed = new Set((await tx.hrPayroll.findMany({ where: { id: { in: payrollIds }, status: { in: ["reviewed", "processed", "paid"] } }, select: { id: true } })).map((p) => p.id));
  return new Set(lines.filter((l) => l.state === "paid" || (l.payrollId && closed.has(l.payrollId))).map((l) => l.id));
}

/**
 * An approved incentive or commission payout. Monthly schemes and longer ones
 * map separately (ESI). Commission agents are never paid through payroll.
 */
export async function allocateIncentive(tx: Tx, tenantId: string, payoutId: string, actorId: string | null) {
  if (!(await builtInPayActive(tx, tenantId))) return { allocated: 0 };
  const p = await tx.incentivePayout.findFirstOrThrow({ where: { id: payoutId, tenantId }, include: { scheme: true } });
  const net = Number(p.net);
  if (p.status !== "approved" || net <= 0) return { allocated: 0 };
  const profile = await tx.employeeProfile.findFirst({ where: { tenantId, userId: p.repId }, select: { payBasis: true } });
  // Agents are not employees: their payout is credited with TDS on commission, outside payroll.
  if (profile?.payBasis === "agent") {
    const r = await creditAgentPayout(tx, tenantId, p.id, actorId);
    return { allocated: 0, agent: r.credited };
  }
  const lastDay = dayText(new Date(p.scheme.periodEnd.getTime() - 86_400_000));
  const approvedOn = p.decidedAt ? await tenantToday(tx, tenantId, p.decidedAt) : lastDay;
  return allocatePaySource(tx, {
    tenantId, userId: p.repId, sourceType: "incentive", sourceId: p.id, revision: 1, sourceDate: lastDay, approvedOn, actorId,
    amounts: { [p.scheme.periodType === "monthly" ? "incentive:monthly" : "incentive:periodic"]: net },
    detail: { scheme: p.scheme.name, periodKey: p.scheme.periodKey },
  });
}

/** Payouts whose every line is paid become paid in Incentives too, with where they were paid. */
export async function syncIncentivesPaid(tx: Tx, tenantId: string, payoutIds: string[]) {
  if (!payoutIds.length) return;
  const lines = await tx.hrPayLine.findMany({ where: { tenantId, sourceType: "incentive", sourceId: { in: payoutIds }, state: { not: "void" } } });
  for (const id of new Set(payoutIds)) {
    const own = lines.filter((l) => l.sourceId === id);
    if (!own.length || !own.every((l) => l.state === "paid")) continue;
    const s = summarise(own);
    await tx.incentivePayout.updateMany({
      where: { id, tenantId, status: "approved" },
      data: { status: "paid", paidAt: s.paidAt ? new Date(s.paidAt) : new Date(), paidReference: own.at(-1)?.paidRef ?? s.label },
    });
  }
}

/** An approved expense revision. Its category's mapping pays it. */
export async function allocateExpense(tx: Tx, tenantId: string, expenseId: string, actorId: string | null) {
  if (!(await builtInPayActive(tx, tenantId))) return { allocated: 0 };
  const e = await tx.expense.findFirstOrThrow({ where: { id: expenseId, tenantId } });
  const code = categoryCode(e.category);
  const day = dayText(e.date);
  const approvedOn = e.approvedAt ? await tenantToday(tx, tenantId, e.approvedAt) : day;
  return allocatePaySource(tx, {
    tenantId, userId: e.repId, sourceType: "expense", sourceId: e.id, revision: e.revision, sourceDate: day, approvedOn, actorId,
    amounts: { [code ? `expense:${code}` : "expense:misc"]: Number(e.amount) },
    holdAll: code ? undefined : "unknown_category",
  });
}

/** Retries held lines after a mapping, rate or setting changed. A held line is never paid until its mapping is confirmed. */
export async function releaseHeld(actor: AuthContext) {
  const { tenantId } = actor;
  const state = await loadExpensePayState(prisma, tenantId);
  if (!state.active) return { released: 0 };
  const held = await prisma.hrPayLine.findMany({ where: { tenantId, state: "held", heldReason: { not: "unknown_category" } }, take: 500, orderBy: { createdAt: "asc" } });
  let released = 0;
  for (const line of held) {
    await prisma.$transaction(async (tx) => {
      await lockPay(tx, line.userId);
      const fresh = await tx.hrPayLine.findUnique({ where: { id: line.id } });
      if (fresh?.state !== "held") return;
      const m = await mappingFor(tx, tenantId, line.mapping);
      const person = await tx.employeeProfile.findFirst({ where: { tenantId, userId: line.userId }, select: { userId: true } });
      const where = await targetFor(tx, tenantId, line.userId, dayText(line.createdAt), state, m.outsidePayroll);
      const reason = (person ? null : "no_employee_record") ?? m.reason ?? where.reason;
      if (reason) {
        if (reason !== line.heldReason) await tx.hrPayLine.update({ where: { id: line.id }, data: { heldReason: reason } });
        return;
      }
      await tx.hrPayLine.update({
        where: { id: line.id },
        data: {
          state: "allocated", heldReason: null, componentId: m.componentId, componentName: m.componentName ?? labelOf(line.mapping),
          treatment: m.treatment as Prisma.InputJsonValue, targetMonth: where.month, targetYear: where.year, decidedById: actor.sub,
        },
      });
      released++;
    });
  }
  return { released };
}

/** After the payout choice changes: waiting lines move to a payroll month, or back to separate payment. */
async function retarget(tx: Tx, tenantId: string, mode: "separate" | "payslip") {
  if (mode === "separate") {
    await tx.hrPayLine.updateMany({ where: { tenantId, state: "allocated", payrollId: null }, data: { targetMonth: null, targetYear: null } });
    return;
  }
  const state = { ...(await loadExpensePayState(tx, tenantId)), payoutMode: "payslip" as const };
  const waiting = await tx.hrPayLine.findMany({ where: { tenantId, state: "allocated", targetMonth: null, paidVia: null } });
  for (const line of waiting) {
    const m = await tx.hrPayMapping.findUnique({ where: { tenantId_source: { tenantId, source: line.mapping } } });
    if (m?.outsidePayroll) continue;
    const where = await targetFor(tx, tenantId, line.userId, dayText(line.createdAt), state, false);
    await tx.hrPayLine.update({ where: { id: line.id }, data: where.reason ? { state: "held", heldReason: where.reason } : { targetMonth: where.month, targetYear: where.year } });
  }
}

/* ---------------------------------------------------------------- payroll */

const PAYABLE = { in: ["allocated", "included"] as ("allocated" | "included")[] };

/** The lines for one person's month, and what they add to the payslip. */
export async function variableFor(db: Db, tenantId: string, userId: string, month: number, year: number): Promise<{ variable: VariablePayments; lineIds: string[]; fingerprint: string }> {
  const lines = await db.hrPayLine.findMany({ where: { tenantId, userId, targetMonth: month, targetYear: year, state: PAYABLE }, orderBy: { id: "asc" } });
  if (!lines.length) return { variable: NO_VARIABLE_PAYMENTS, lineIds: [], fingerprint: lineFingerprint([]) };
  // Taxable payments already in approved or paid payslips this financial year (April to March).
  const fyStart = month >= 4 ? year * 12 + 3 : (year - 1) * 12 + 3;
  const earlier = await db.hrPayLine.findMany({
    where: { tenantId, userId, state: { in: ["included", "paid"] }, paidVia: { not: "external" }, payrollId: { not: null }, NOT: { targetMonth: month, targetYear: year } },
    select: { amount: true, treatment: true, targetMonth: true, targetYear: true, payrollId: true },
  });
  const approved = new Set((await db.hrPayroll.findMany({ where: { id: { in: earlier.map((l) => l.payrollId!) }, status: { in: ["processed", "paid"] } }, select: { id: true } })).map((p) => p.id));
  const ytd = earlier
    .filter((l) => approved.has(l.payrollId!) && (l.treatment as Treatment).incomeTax && l.targetYear! * 12 + l.targetMonth! - 1 >= fyStart && l.targetYear! * 12 + l.targetMonth! - 1 < year * 12 + month - 1)
    .reduce((s, l) => s + Number(l.amount), 0);
  return {
    variable: variableFromLines(lines.map((l) => ({ componentName: l.componentName, amount: Number(l.amount), treatment: treatmentSchema.parse(l.treatment), mapping: l.mapping })), ytd),
    lineIds: lines.map((l) => l.id),
    fingerprint: lineFingerprint(lines.map((l) => ({ id: l.id, revision: l.revision, amount: l.amount.toFixed(2) }))),
  };
}

/** After generating: the payslip holds these lines. Lines it held before and no longer does go back. */
export async function markIncluded(tx: Tx, payrollId: string, lineIds: string[]) {
  await tx.hrPayLine.updateMany({ where: { payrollId, id: { notIn: lineIds }, state: "included" }, data: { state: "allocated", payrollId: null } });
  if (lineIds.length) await tx.hrPayLine.updateMany({ where: { id: { in: lineIds } }, data: { state: "included", payrollId } });
}

/** The fingerprint now, to compare with the one a payslip kept. */
export async function currentFingerprint(db: Db, tenantId: string, userId: string, month: number, year: number) {
  return (await variableFor(db, tenantId, userId, month, year)).fingerprint;
}

/** Paid payslips pay their lines; cancelled ones let them go to the next run. */
export async function payslipsMoved(tx: Tx, payrollIds: string[], status: string) {
  if (!payrollIds.length) return;
  if (status === "paid") {
    const incentives = await tx.hrPayLine.findMany({ where: { payrollId: { in: payrollIds }, state: "included", sourceType: "incentive" }, select: { tenantId: true, sourceId: true } });
    await tx.hrPayLine.updateMany({ where: { payrollId: { in: payrollIds }, state: "included" }, data: { state: "paid", paidVia: "payslip", paidAt: new Date() } });
    if (incentives.length) await syncIncentivesPaid(tx, incentives[0]!.tenantId, incentives.map((l) => l.sourceId));
  } else if (status === "cancelled") {
    await tx.hrPayLine.updateMany({ where: { payrollId: { in: payrollIds }, state: "included" }, data: { state: "allocated", payrollId: null } });
  }
}

/** Payslips holding claim payments: once approved they are never reopened; corrections go to a later month (HRMS). */
export async function payslipsWithLines(tx: Tx, payrollIds: string[]) {
  const rows = await tx.hrPayLine.findMany({ where: { payrollId: { in: payrollIds }, state: { in: ["included", "paid"] } }, select: { payrollId: true }, distinct: ["payrollId"] });
  return new Set(rows.map((r) => r.payrollId!));
}

/* -------------------------------------------------------------- separate */

export const PayoutQuery = z.object({ state: z.enum(["waiting", "paid", "held"]).default("waiting") });
export const MarkPaid = z.object({
  lineIds: z.array(z.string().min(1).max(64)).min(1).max(500),
  paidOn: isoDay,
  reference: z.string().trim().min(1, "Give the payment reference").max(200),
}).strict();

/** Approved claims and expenses paid outside the payslip. */
export async function listPayouts(tenantId: string, input: z.output<typeof PayoutQuery>) {
  const where: Prisma.HrPayLineWhereInput = input.state === "held" ? { tenantId, state: "held" }
    : input.state === "paid" ? { tenantId, state: "paid", paidVia: "external" }
    : { tenantId, state: "allocated", targetMonth: null, paidVia: null };
  const lines = await prisma.hrPayLine.findMany({ where, orderBy: [{ userId: "asc" }, { sourceDate: "asc" }], take: 1000 });
  const people = new Map((await prisma.user.findMany({
    where: { tenantId, id: { in: [...new Set(lines.map((l) => l.userId))] } },
    select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } },
  })).map((u) => [u.id, u]));
  return {
    items: lines.map((l) => ({
      id: l.id, userId: l.userId, name: people.get(l.userId)?.name ?? "", employeeCode: people.get(l.userId)?.employeeProfile?.employeeCode ?? "",
      sourceType: l.sourceType, sourceId: l.sourceId, revision: l.revision, mapping: l.mapping, label: labelOf(l.mapping), componentName: l.componentName,
      amount: Number(l.amount), sourceDate: dayText(l.sourceDate), state: l.state, heldReason: l.heldReason,
      heldMessage: l.heldReason ? HOLD_TEXT[l.heldReason] ?? l.heldReason : null, paidAt: l.paidAt, paidRef: l.paidRef,
      targetMonth: l.targetMonth, targetYear: l.targetYear,
    })),
    total: Math.round(lines.reduce((s, l) => s + Number(l.amount), 0) * 100) / 100,
  };
}

/** Records a payment made outside payroll. These lines are never put in a payslip. */
export async function markPaidSeparately(actor: AuthContext, input: z.output<typeof MarkPaid>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const lines = await tx.hrPayLine.findMany({ where: { tenantId, id: { in: input.lineIds } } });
    if (lines.length !== new Set(input.lineIds).size) throw new HrError(404, "NOT_FOUND", "Some of those payments were not found.");
    for (const userId of [...new Set(lines.map((l) => l.userId))].sort()) await lockPay(tx, userId);
    const fresh = await tx.hrPayLine.findMany({ where: { id: { in: input.lineIds } } });
    const notWaiting = fresh.filter((l) => l.state !== "allocated" || l.payrollId || l.targetMonth !== null);
    if (notWaiting.length) throw new HrError(409, "NOT_WAITING", "Some of those payments are held, already paid or in a payroll month. Refresh and try again.");
    if (fresh.some((l) => l.userId === sub) && actor.role !== "super_admin") throw new HrError(403, "OWN_PAYMENT", "You cannot mark your own claims as paid. Ask the company owner.");
    const { count } = await tx.hrPayLine.updateMany({
      where: { id: { in: input.lineIds } },
      data: { state: "paid", paidVia: "external", paidAt: toDate(input.paidOn), paidRef: input.reference, decidedById: sub },
    });
    await syncIncentivesPaid(tx, tenantId, fresh.filter((l) => l.sourceType === "incentive").map((l) => l.sourceId));
    return { paid: count, users: [...new Set(fresh.map((l) => l.userId))], sources: fresh.map((l) => ({ sourceType: l.sourceType, sourceId: l.sourceId })) };
  });
}

/** For the expense and claim screens: how each source was paid. */
export async function paymentStatusFor(tenantId: string, sourceType: PaySourceType, sourceIds: string[]) {
  // Only companies with payroll ever have these lines (the plan check is cached).
  if (!sourceIds.length || !(await isFeatureEnabled(tenantId, "hrms.payroll"))) return new Map<string, PaymentStatus>();
  const lines = await prisma.hrPayLine.findMany({ where: { tenantId, sourceType, sourceId: { in: sourceIds }, state: { not: "void" } }, orderBy: { revision: "asc" } });
  const out = new Map<string, PaymentStatus>();
  for (const id of sourceIds) {
    const own = lines.filter((l) => l.sourceId === id);
    if (!own.length) continue;
    out.set(id, summarise(own));
  }
  return out;
}

export interface PaymentStatus { state: "held" | "waiting" | "in_payroll" | "paid"; label: string; amount: number; month: number | null; year: number | null; paidAt: string | null }

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function summarise(lines: HrPayLine[]): PaymentStatus {
  const amount = Math.round(lines.reduce((s, l) => s + Number(l.amount), 0) * 100) / 100;
  const last = lines[lines.length - 1]!;
  const monthText = (l: HrPayLine) => (l.targetMonth ? `${MONTHS[l.targetMonth - 1]} ${l.targetYear}` : "");
  if (lines.some((l) => l.state === "held")) return { state: "held", label: "Waiting for HR to set up payment", amount, month: null, year: null, paidAt: null };
  if (lines.every((l) => l.state === "paid")) {
    return {
      state: "paid", label: last.paidVia === "payslip" ? `Paid in the ${monthText(last)} payslip` : `Paid on ${last.paidAt ? dayText(last.paidAt) : ""}`,
      amount, month: last.targetMonth, year: last.targetYear, paidAt: last.paidAt ? last.paidAt.toISOString() : null,
    };
  }
  if (last.targetMonth) return { state: "in_payroll", label: `To be paid in the ${monthText(last)} payslip`, amount, month: last.targetMonth, year: last.targetYear, paidAt: null };
  return { state: "waiting", label: "Approved, waiting for payment", amount, month: null, year: null, paidAt: null };
}

/** Exposed for tests and the travel claim quote. */
export async function gradeRatesFor(db: Db, tenantId: string, gradeId: string | null): Promise<GradeRate[]> {
  if (!gradeId) return [];
  return (await db.hrGradeTravelRate.findMany({ where: { tenantId, gradeId } })).map((r) => ({
    gradeId: r.gradeId, ratePerKm: Number(r.ratePerKm), dailyAllowance: Number(r.dailyAllowance), effectiveFrom: dayText(r.effectiveFrom), effectiveTo: r.effectiveTo ? dayText(r.effectiveTo) : null,
  }));
}
export { rateOn };
