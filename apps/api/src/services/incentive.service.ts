import { Prisma, type IncentiveScheme } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { visibleRepIds, type AuthContext } from "../lib/access-control.js";
import { Rules, computePayout, type RepMeasures } from "./incentive-rules.js";
import { productAchievement, totalAchievement } from "./sales-target-detail.service.js";
import { targetSettings } from "./sales-target.service.js";
import { allocateIncentive, paymentStatusFor, syncIncentivesPaid } from "./hr/payroll/expense-payroll.service.js";
import { agentPaymentStatusFor } from "./hr/payroll/agent-payouts.service.js";
import { lockPay } from "./hr/payroll/pay-lock.js";
import { TARGET_PERIOD_TYPES, periodFromKey, type TargetPeriod, type TargetPeriodType } from "./target-period.js";

/**
 * Incentives (Pro, with Sales Targets).
 *
 * People with Sales Targets "full" build schemes, work out payouts, adjust them
 * with a note, approve or reject them once the period is over, and mark them
 * paid. Everybody else with the module sees the payouts in their scope: managers
 * their reporting line, reps their own, plus an estimate for schemes still open.
 *
 * Payouts are always worked out by the server from the same figures the Sales
 * Targets board shows, and recomputing leaves approved, rejected and paid
 * payouts alone. A scheme's rules are fixed once its first payout is approved.
 */

export class IncentiveError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message); }
}

const PeriodType = z.enum(TARGET_PERIOD_TYPES as unknown as [TargetPeriodType, ...TargetPeriodType[]]);
const SchemeFields = {
  name: z.string().trim().min(2, "Give the scheme a name").max(120),
  description: z.string().trim().max(1000).transform((v) => v || null).nullable().optional(),
  rules: Rules,
};
export const CreateScheme = z.object({ ...SchemeFields, periodType: PeriodType, periodKey: z.string().trim().min(4).max(20) }).strict();
export const UpdateScheme = z.object({ name: SchemeFields.name.optional(), description: SchemeFields.description, rules: Rules.optional() }).strict();
export const SchemeStatus = z.object({ status: z.enum(["draft", "active", "archived"]) }).strict();
export const AdjustPayout = z
  .object({ amount: z.number().min(-10_000_000).max(10_000_000), note: z.string().trim().min(3, "Say why").max(500) })
  .strict();
export const DecidePayouts = z
  .object({ ids: z.array(z.string().min(1).max(64)).min(1).max(2000), decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(500).optional() })
  .strict()
  .refine((v) => v.decision === "approved" || (v.note ?? "").length >= 3, { path: ["note"], message: "Give a reason for rejecting" });
export const MarkPaid = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(2000), reference: z.string().trim().min(2, "Give a payment reference").max(120) }).strict();

const num = (v: unknown) => Number(v ?? 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ---------------------------------------------------------------- schemes */

async function periodOf(tenantId: string, periodType: TargetPeriodType, periodKey: string): Promise<TargetPeriod> {
  const settings = await targetSettings(tenantId);
  const period = periodFromKey(periodKey, settings.fiscalStartMonth);
  if (!period || period.type !== periodType) throw new IncentiveError(400, "BAD_PERIOD", "Choose a valid period for this kind of scheme.", { field: "periodKey" });
  return period;
}

/** Products and reps named in the rules must belong to this company. */
async function assertRuleReferences(tenantId: string, rules: Rules) {
  const productIds = [...new Set(rules.components.flatMap((c) => (c.kind === "product_units" ? [c.productId] : [])))];
  if (productIds.length && (await prisma.product.count({ where: { tenantId, id: { in: productIds } } })) !== productIds.length) {
    throw new IncentiveError(400, "UNKNOWN_PRODUCT", "One of the products was not found.", { field: "rules" });
  }
  const repIds = [...new Set(rules.eligibleRepIds)];
  if (repIds.length && (await prisma.user.count({ where: { tenantId, id: { in: repIds }, role: "mr" } })) !== repIds.length) {
    throw new IncentiveError(400, "UNKNOWN_REP", "One of the chosen reps was not found.", { field: "rules" });
  }
}

const presentScheme = (s: IncentiveScheme & { _count?: { payouts: number } }) => ({
  id: s.id, name: s.name, description: s.description, periodType: s.periodType, periodKey: s.periodKey,
  periodStart: s.periodStart, periodEnd: s.periodEnd, status: s.status, rules: s.rules as unknown as Rules, locked: !!s.lockedAt,
  payouts: s._count?.payouts ?? undefined, createdAt: s.createdAt, updatedAt: s.updatedAt,
});
export type SchemeView = ReturnType<typeof presentScheme>;

export async function listSchemes(tenantId: string, manager: boolean) {
  const rows = await prisma.incentiveScheme.findMany({
    // Drafts are for the people building them.
    where: { tenantId, ...(manager ? {} : { status: { not: "draft" } }) },
    include: { _count: { select: { payouts: true } } },
    orderBy: [{ periodStart: "desc" }, { name: "asc" }],
    take: 200,
  });
  return rows.map(presentScheme);
}

async function loadScheme(tenantId: string, id: string, manager = true) {
  const s = await prisma.incentiveScheme.findFirst({ where: { id, tenantId, ...(manager ? {} : { status: { not: "draft" } }) } });
  if (!s) throw new IncentiveError(404, "NOT_FOUND", "That scheme was not found.");
  return s;
}

export async function getScheme(tenantId: string, id: string, manager: boolean) {
  return presentScheme(await loadScheme(tenantId, id, manager));
}

export async function createScheme(actor: AuthContext, input: z.output<typeof CreateScheme>) {
  const period = await periodOf(actor.tenantId, input.periodType, input.periodKey);
  await assertRuleReferences(actor.tenantId, input.rules);
  const s = await prisma.incentiveScheme.create({
    data: {
      tenantId: actor.tenantId, name: input.name, description: input.description ?? null, periodType: period.type, periodKey: period.key,
      periodStart: period.start, periodEnd: period.end, rules: input.rules as unknown as Prisma.InputJsonValue, createdById: actor.sub,
    },
  });
  return presentScheme(s);
}

export async function updateScheme(actor: AuthContext, id: string, input: z.output<typeof UpdateScheme>) {
  const s = await loadScheme(actor.tenantId, id);
  if (input.rules) {
    if (s.lockedAt) throw new IncentiveError(409, "LOCKED", "A payout from this scheme has been approved, so its rules can no longer change.");
    await assertRuleReferences(actor.tenantId, input.rules);
  }
  const saved = await prisma.incentiveScheme.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.rules ? { rules: input.rules as unknown as Prisma.InputJsonValue } : {}),
    },
  });
  // New rules make payouts not yet decided out of date; they are worked out again.
  if (input.rules) await prisma.incentivePayout.deleteMany({ where: { schemeId: id, status: "computed" } });
  return presentScheme(saved);
}

export async function setSchemeStatus(actor: AuthContext, id: string, status: z.infer<typeof SchemeStatus>["status"]) {
  const s = await loadScheme(actor.tenantId, id);
  if (status === "draft" && (s.lockedAt || (await prisma.incentivePayout.count({ where: { schemeId: id } })) > 0)) {
    throw new IncentiveError(409, "HAS_PAYOUTS", "This scheme has payouts, so it cannot go back to draft.");
  }
  return presentScheme(await prisma.incentiveScheme.update({ where: { id }, data: { status } }));
}

export async function deleteScheme(actor: AuthContext, id: string) {
  const s = await loadScheme(actor.tenantId, id);
  if (s.status !== "draft") throw new IncentiveError(409, "NOT_DRAFT", "Only a draft scheme can be deleted. Archive it instead.");
  await prisma.incentiveScheme.delete({ where: { id } });
}

/* ------------------------------------------------------------- measuring */

/** Reps the scheme covers: chosen ones, or every rep working now or with a target in the period. */
async function repsFor(scheme: IncentiveScheme, rules: Rules, onlyIds?: string[] | null) {
  const withTarget = await prisma.salesTarget.findMany({
    where: { tenantId: scheme.tenantId, periodType: scheme.periodType, periodKey: scheme.periodKey }, select: { repId: true },
  });
  const reps = await prisma.user.findMany({
    where: {
      tenantId: scheme.tenantId, role: "mr",
      OR: [{ accountStatus: "ACTIVE" }, { id: { in: withTarget.map((t) => t.repId) } }],
      ...(rules.eligibleRepIds.length ? { id: { in: rules.eligibleRepIds } } : {}),
    },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return onlyIds ? reps.filter((r) => onlyIds.includes(r.id)) : reps;
}

async function measure(scheme: IncentiveScheme, rules: Rules, repIds: string[]): Promise<Map<string, RepMeasures>> {
  const period: TargetPeriod = { type: scheme.periodType as TargetPeriodType, key: scheme.periodKey, start: scheme.periodStart, end: scheme.periodEnd, label: scheme.periodKey };
  const needUnits = rules.components.some((c) => c.kind === "product_units");
  const [targets, sales, units, visits] = await Promise.all([
    prisma.salesTarget.findMany({ where: { tenantId: scheme.tenantId, periodType: scheme.periodType, periodKey: scheme.periodKey, repId: { in: repIds } }, select: { repId: true, amount: true } }),
    totalAchievement(prisma as never, scheme.tenantId, "rep", period, repIds),
    needUnits ? productAchievement(prisma as never, scheme.tenantId, "rep", period, repIds) : Promise.resolve(new Map()),
    prisma.visit.groupBy({
      by: ["repId"], where: { tenantId: scheme.tenantId, repId: { in: repIds }, status: "completed", completedAt: { gte: scheme.periodStart, lt: scheme.periodEnd } }, _count: { _all: true },
    }),
  ]);
  const targetOf = new Map(targets.map((t) => [t.repId, num(t.amount)]));
  const visitsOf = new Map(visits.map((v) => [v.repId, v._count._all]));
  return new Map(repIds.map((id) => {
    const s = sales.get(id);
    const byProduct = units.get(id) as Map<string, { units: number }> | undefined;
    return [id, {
      target: targetOf.get(id) ?? 0, sales: s?.amount ?? 0, orders: s?.orders ?? 0, completedVisits: visitsOf.get(id) ?? 0,
      units: new Map([...(byProduct ?? new Map()).entries()].map(([pid, a]) => [pid, a.units])),
    }];
  }));
}

async function productNames(tenantId: string, rules: Rules) {
  const ids = rules.components.flatMap((c) => (c.kind === "product_units" ? [c.productId] : []));
  const rows = ids.length ? await prisma.product.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return (id: string) => names.get(id) ?? "Product";
}

/* ---------------------------------------------------------------- payouts */

/** Work out every covered rep's payout, keeping decided ones as they are. */
export async function computePayouts(actor: AuthContext, schemeId: string) {
  const scheme = await loadScheme(actor.tenantId, schemeId);
  if (scheme.status !== "active") throw new IncentiveError(409, "NOT_ACTIVE", "Make the scheme active before working out payouts.");
  const rules = Rules.parse(scheme.rules);
  const reps = await repsFor(scheme, rules);
  const [measures, name] = await Promise.all([measure(scheme, rules, reps.map((r) => r.id)), productNames(actor.tenantId, rules)]);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${schemeId}:incentive`}))`;
    const decided = new Set((await tx.incentivePayout.findMany({ where: { schemeId, status: { not: "computed" } }, select: { repId: true } })).map((p) => p.repId));
    let written = 0;
    for (const rep of reps) {
      if (decided.has(rep.id)) continue;
      const m = measures.get(rep.id)!;
      const result = computePayout(rules, m, name);
      const existing = await tx.incentivePayout.findUnique({ where: { schemeId_repId: { schemeId, repId: rep.id } }, select: { adjustment: true } });
      const adjustment = num(existing?.adjustment);
      const data = {
        measures: { target: m.target, sales: m.sales, orders: m.orders, completedVisits: m.completedVisits, achievementPct: result.achievementPct, capped: result.capped } as Prisma.InputJsonValue,
        components: result.components as unknown as Prisma.InputJsonValue,
        qualified: result.qualified, reason: result.reason, gross: result.gross, net: round2(result.gross + adjustment), computedAt: new Date(),
      };
      await tx.incentivePayout.upsert({
        where: { schemeId_repId: { schemeId, repId: rep.id } },
        create: { tenantId: actor.tenantId, schemeId, repId: rep.id, ...data },
        update: data,
      });
      written++;
    }
    return { computed: written, keptDecided: decided.size, finished: new Date() >= scheme.periodEnd };
  });
}

const PAYOUT_INCLUDE = { rep: { select: { id: true, name: true } } } as const;
type PayoutRow = Prisma.IncentivePayoutGetPayload<{ include: typeof PAYOUT_INCLUDE }>;
const presentPayout = (p: PayoutRow) => ({
  id: p.id, schemeId: p.schemeId, rep: p.rep, measures: p.measures, components: p.components, qualified: p.qualified, reason: p.reason,
  gross: num(p.gross), adjustment: num(p.adjustment), adjustmentNote: p.adjustmentNote, net: num(p.net), status: p.status,
  decisionNote: p.decisionNote, decidedAt: p.decidedAt, paidAt: p.paidAt, paidReference: p.paidReference, computedAt: p.computedAt,
});
export type PayoutView = ReturnType<typeof presentPayout>;

/** Payouts in the caller's scope: everyone for an admin, the reporting line for a manager, their own for a rep. */
export async function listPayouts(actor: AuthContext, schemeId: string, manager: boolean) {
  await loadScheme(actor.tenantId, schemeId, manager);
  const scope = manager ? null : await visibleRepIds(actor, { includeSelf: true });
  const rows = await prisma.incentivePayout.findMany({
    where: { tenantId: actor.tenantId, schemeId, ...(scope ? { repId: { in: scope } } : {}) },
    include: PAYOUT_INCLUDE, orderBy: [{ rep: { name: "asc" } }, { id: "asc" }],
  });
  const payment = await incentivePayment(actor.tenantId, rows.map((r) => r.id));
  const items = rows.map((r) => ({ ...presentPayout(r), payment: payment.get(r.id) ?? null }));
  const total = (k: "gross" | "net") => round2(items.reduce((n, p) => n + (p.status === "rejected" ? 0 : p[k]), 0));
  return { items, totals: { gross: total("gross"), net: total("net"), reps: items.length } };
}

async function payoutFor(actor: AuthContext, id: string) {
  const p = await prisma.incentivePayout.findFirst({ where: { id, tenantId: actor.tenantId }, include: { scheme: true } });
  if (!p) throw new IncentiveError(404, "NOT_FOUND", "That payout was not found.");
  return p;
}

export async function adjustPayout(actor: AuthContext, id: string, input: z.infer<typeof AdjustPayout>) {
  const p = await payoutFor(actor, id);
  if (p.repId === actor.sub) throw new IncentiveError(403, "OWN_PAYOUT", "Somebody else must change your own payout.");
  if (p.status !== "computed") throw new IncentiveError(409, "ALREADY_DECIDED", "This payout has been decided, so it can no longer be changed.");
  if (num(p.gross) + input.amount < 0) throw new IncentiveError(400, "BELOW_ZERO", "A payout cannot go below zero.", { field: "amount" });
  const saved = await prisma.incentivePayout.update({
    where: { id }, data: { adjustment: input.amount, adjustmentNote: input.note, net: round2(num(p.gross) + input.amount) }, include: PAYOUT_INCLUDE,
  });
  return presentPayout(saved);
}

/** Approve or reject many at once. All or nothing, and only once the period is over. */
export async function decidePayouts(actor: AuthContext, input: z.infer<typeof DecidePayouts>) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.incentivePayout.findMany({ where: { id: { in: input.ids }, tenantId: actor.tenantId }, include: { scheme: true } });
    if (rows.length !== new Set(input.ids).size) throw new IncentiveError(404, "NOT_FOUND", "One of those payouts was not found.");
    const now = new Date();
    for (const p of rows) {
      if (p.repId === actor.sub) throw new IncentiveError(403, "OWN_PAYOUT", "Somebody else must decide your own payout.");
      if (p.status !== "computed") throw new IncentiveError(409, "ALREADY_DECIDED", "One of those payouts has already been decided.");
      if (now < p.scheme.periodEnd) throw new IncentiveError(409, "PERIOD_OPEN", "Payouts can be decided once the period is over. Until then they are estimates.");
    }
    await tx.incentivePayout.updateMany({
      where: { id: { in: input.ids } }, data: { status: input.decision, decidedById: actor.sub, decidedAt: now, decisionNote: input.note || null },
    });
    if (input.decision === "approved") {
      await tx.incentiveScheme.updateMany({ where: { id: { in: [...new Set(rows.map((r) => r.schemeId))] }, lockedAt: null }, data: { lockedAt: now } });
      // Where the company pays through the built-in payroll, the approval
      // puts each payout in the pay ledger (payslip or separate payment).
      for (const r of [...rows].sort((a, b) => a.repId.localeCompare(b.repId) || a.id.localeCompare(b.id))) await allocateIncentive(tx, actor.tenantId, r.id, actor.sub);
    }
    return rows.map((r) => ({ id: r.id, repId: r.repId, net: num(r.net), scheme: r.scheme.name, periodKey: r.scheme.periodKey }));
  });
}

export async function markPaid(actor: AuthContext, input: z.infer<typeof MarkPaid>) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.incentivePayout.findMany({ where: { id: { in: input.ids }, tenantId: actor.tenantId }, include: { scheme: { select: { name: true, periodKey: true } } } });
    if (rows.length !== new Set(input.ids).size) throw new IncentiveError(404, "NOT_FOUND", "One of those payouts was not found.");
    if (rows.some((r) => r.status !== "approved")) throw new IncentiveError(409, "NOT_APPROVED", "Only approved payouts can be marked paid.");
    if (await tx.hrAgentPayout.count({ where: { tenantId: actor.tenantId, incentivePayoutId: { in: input.ids } } })) {
      throw new IncentiveError(409, "AGENT_PAYOUT", "Some of those are commission agents' payouts, paid after TDS from People › Agent payouts.");
    }
    // A payout in a payroll month is paid with the payslip, never twice. One
    // waiting to be paid separately (or held) is paid here, in both places.
    const lines = await tx.hrPayLine.findMany({ where: { tenantId: actor.tenantId, sourceType: "incentive", sourceId: { in: input.ids }, state: { not: "void" } } });
    if (lines.some((l) => l.targetMonth !== null || l.payrollId || l.state === "included")) {
      throw new IncentiveError(409, "PAID_THROUGH_PAYROLL", "Some of those payouts are paid through payroll, with the payslip. Leave them to payroll.");
    }
    if (lines.some((l) => l.state === "paid")) throw new IncentiveError(409, "ALREADY_PAID", "Some of those payouts are already paid.");
    for (const userId of [...new Set(lines.map((l) => l.userId))].sort()) await lockPay(tx, userId);
    if (lines.length) {
      await tx.hrPayLine.updateMany({
        where: { id: { in: lines.map((l) => l.id) } },
        data: { state: "paid", paidVia: "external", paidAt: new Date(), paidRef: input.reference, decidedById: actor.sub, heldReason: null },
      });
      await syncIncentivesPaid(tx, actor.tenantId, input.ids);
    }
    await tx.incentivePayout.updateMany({ where: { id: { in: input.ids }, status: "approved" }, data: { status: "paid", paidAt: new Date(), paidReference: input.reference } });
    return rows.map((r) => ({ id: r.id, repId: r.repId, net: num(r.net), scheme: r.scheme.name, periodKey: r.scheme.periodKey }));
  });
}

/**
 * A rep's own incentives: decided payouts, and an estimate for every active
 * scheme that covers them and is still open, worked out live and not stored.
 */
/** Where each payout is paid: payroll for employees, the agent payout (after TDS) for agents. */
async function incentivePayment(tenantId: string, ids: string[]) {
  const [payroll, agent] = await Promise.all([paymentStatusFor(tenantId, "incentive", ids), agentPaymentStatusFor(tenantId, ids)]);
  return new Map<string, { state: string; label: string; amount: number }>([...payroll, ...agent]);
}

export async function myIncentives(actor: AuthContext) {
  const { tenantId, sub } = actor;
  const [payouts, open] = await Promise.all([
    prisma.incentivePayout.findMany({
      where: { tenantId, repId: sub, status: { in: ["approved", "paid"] } }, include: { ...PAYOUT_INCLUDE, scheme: { select: { name: true, periodKey: true } } },
      orderBy: { computedAt: "desc" }, take: 50,
    }),
    prisma.incentiveScheme.findMany({ where: { tenantId, status: "active", periodEnd: { gt: new Date() } }, orderBy: { periodStart: "asc" } }),
  ]);
  const estimates = [];
  for (const scheme of open) {
    const rules = Rules.parse(scheme.rules);
    if ((await repsFor(scheme, rules, [sub])).length === 0) continue;
    const [m, name] = await Promise.all([measure(scheme, rules, [sub]), productNames(tenantId, rules)]);
    estimates.push({ scheme: presentScheme(scheme), measures: m.get(sub) && { ...m.get(sub)!, units: undefined }, result: computePayout(rules, m.get(sub)!, name) });
  }
  const payment = await incentivePayment(tenantId, payouts.map((p) => p.id));
  return { estimates, payouts: payouts.map((p) => ({ ...presentPayout(p), scheme: p.scheme, payment: payment.get(p.id) ?? null })) };
}
