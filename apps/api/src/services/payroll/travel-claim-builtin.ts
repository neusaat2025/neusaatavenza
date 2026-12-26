import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { builtInPayActive, gradeRatesFor } from '../hr/payroll/expense-payroll.service.js';
import { holdReason, periodOf, rateOn, treatmentSchema, type GradeRate, type Treatment } from '../hr/payroll/pay-lines.js';
import { resolvePayrollPeriod, type PayrollCycle } from '../hr/payroll/payroll-calculation.js';
import { loadPaySettings } from '../hr/payroll/payroll-settings.service.js';
import { tenantToday, tenantZone } from '../hr/leave.service.js';
import { claimCalendar } from './travel-claim-calendar.js';
import { validateTravelClaimDraft } from './travel-claim-draft.js';
import { claimPeriod } from './travel-claim-periods.js';
import { sourceHash } from './source-contract.js';
import { routeDaysForClaim } from './travel-claim-route-days.js';

/**
 * Period travel claims for companies on the built-in payroll. The claim flow,
 * screens and approval stages are the ones used with an external HRMS; only
 * the periods and the price come from here: pay months from the company's pay
 * cycle, km at the grade rate on each day, a daily allowance per field day,
 * and expenses as claimed (as HRMS prices them, travel-claim-quote.ts there).
 */

/** Stands in for an HRMS connection in the saved period: there is none. */
export const BUILTIN_CONNECTION = '00000000-0000-0000-0000-000000000000';
export const isBuiltinClaim = (claim: { connectionId: string | null }) => claim.connectionId === null;

type Db = Prisma.TransactionClient;
const fail = (message: string, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const hex64 = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pad = (n: number) => String(n).padStart(2, '0');

/** This pay month and the two before it, newest first. */
export function builtinPeriodsFor(input: { today: string; cycle: PayrollCycle | null; timezone: string }) {
  const now = periodOf(input.today, input.cycle);
  const configurationHash = hex64({ provider: 'builtin', cycle: input.cycle ?? null, timezone: input.timezone });
  return [0, 1, 2].map((back) => {
    const index = now.year * 12 + now.month - 1 - back;
    const year = Math.floor(index / 12), month = (index % 12) + 1;
    const { periodStartIso: start, periodEndIso: end } = resolvePayrollPeriod(month, year, [1, 2, 3, 4, 5], input.cycle);
    return claimPeriod.parse({
      id: `builtin-${year}-${pad(month)}`, connectionId: BUILTIN_CONNECTION, year, month, start, end, timezone: input.timezone,
      configurationHash, opensOn: start, closesOn: null, submissionsEnabled: true,
    });
  });
}

export async function builtinPeriods(db: Db, tenantId: string) {
  const [settings, today, timezone] = await Promise.all([loadPaySettings(db, tenantId), tenantToday(db, tenantId), tenantZone(db, tenantId)]);
  return builtinPeriodsFor({ today, cycle: settings.cycle, timezone });
}

type Line =
  | { id: string; date: string; kind: 'mileage'; metres: number; evidenceHash: string }
  | { id: string; date: string; kind: 'additional_mileage'; metres: number; comment: string }
  | { id: string; date: string; kind: 'route_fare'; amount: string; routeId: string; routeName: string; fareId: string; calls: number; evidenceHash: string }
  | { id: string; date: string; kind: 'expense'; category: string; amount: string; comment: string };
export interface BuiltinMapping { componentId: string | null; componentName: string; treatment: Treatment; ok: boolean }

const money = (n: number) => (Math.round((n + Number.EPSILON) * 100) / 100).toFixed(2);

/** The price, in the shape of an HRMS quotation so the claim screens show it unchanged. */
export function priceBuiltinClaim(input: {
  gradeId: string | null; rates: GradeRate[]; mappings: Record<string, BuiltinMapping | undefined>; lines: Line[];
  periodHash: string; requestHash: string; employeeId: string; periodId: string;
}) {
  const blockers: { lineId: string | null; code: string }[] = [];
  if (!input.gradeId && input.lines.some((l) => l.kind === 'mileage' || l.kind === 'additional_mileage')) blockers.push({ lineId: null, code: 'grade_required' });
  const out: Array<{ id: string; date: string; amount: string; componentId: string | null; componentName: string; treatment: Treatment; rateId: null; gradeId: string | null; ratePerKm: string | null; mapping: string }> = [];
  const add = (id: string, date: string, mapping: string, amount: number, ratePerKm: number | null) => {
    const m = input.mappings[mapping];
    if (!m?.ok) blockers.push({ lineId: id, code: 'component_mapping_required' });
    out.push({
      id, date, amount: money(amount), componentId: m?.componentId ?? null, componentName: m?.componentName ?? mapping,
      treatment: m?.treatment ?? { incomeTax: false, pf: false, esi: false, professionalTax: false }, rateId: null, gradeId: input.gradeId,
      ratePerKm: ratePerKm === null ? null : ratePerKm.toFixed(4), mapping,
    });
  };
  const allowanceDays: string[] = [];
  for (const l of input.lines) {
    if (l.kind === 'expense') { add(l.id, l.date, `expense:${l.category}`, Number(l.amount), null); continue; }
    if (l.kind === 'route_fare') {
      // The fare replaces that day's km, in the same payroll component. It is still a field day, so any daily allowance stays.
      add(l.id, l.date, 'mileage', Number(l.amount), null);
      if ((rateOn(input.rates, input.gradeId, l.date)?.dailyAllowance ?? 0) > 0) allowanceDays.push(l.date);
      continue;
    }
    if (!input.gradeId) continue;
    const rate = rateOn(input.rates, input.gradeId, l.date);
    if (!rate) { blockers.push({ lineId: l.id, code: 'rate_missing' }); continue; }
    // Unrounded metres; the line is rounded to paise (HRMS).
    add(l.id, l.date, 'mileage', (l.metres / 1000) * rate.ratePerKm, rate.ratePerKm);
    if (l.kind === 'mileage' && rate.dailyAllowance > 0) allowanceDays.push(l.date);
  }
  for (const date of allowanceDays) add(`da:${date}`, date, 'daily_allowance', rateOn(input.rates, input.gradeId, date)!.dailyAllowance, null);
  const total = out.reduce((n, l) => n + Math.round(Number(l.amount) * 100), 0) / 100;
  const pricing = {
    protocolVersion: 1 as const, provider: 'builtin' as const, connectionId: BUILTIN_CONNECTION, employeeId: input.employeeId, periodId: input.periodId,
    mode: 'live' as const, cutoverDate: null, requestHash: input.requestHash, periodHash: input.periodHash, configurationVersion: 1, currency: 'INR' as const,
    totalAmount: total.toFixed(2), lines: out,
  };
  return { ...pricing, blockers, submissionEnabled: true, quoteHash: sourceHash(pricing) };
}
export type BuiltinQuote = ReturnType<typeof priceBuiltinClaim>;

/** Evidence for a built-in claim: verified field days, extra km and expenses, from server records only. */
export async function builtinClaimEvidence(db: Db, claim: { id: string; tenantId: string; employeeId: string; periodSnapshot: unknown; draft: unknown; state?: string; revision?: number }) {
  const period = claimPeriod.parse(claim.periodSnapshot), draft = validateTravelClaimDraft(claim.draft, period);
  const employee = await db.user.findFirst({ where: { tenantId: claim.tenantId, id: claim.employeeId, accountStatus: 'ACTIVE' }, select: { id: true, employeeProfile: { select: { status: true, gradeId: true } } } });
  if (!employee?.employeeProfile || employee.employeeProfile.status !== 'active') throw fail('An active HR employee record is required');
  const workdays = await builtinWorkdays(db, claim), { days } = workdays;
  if (days.some((d) => d.workdays.length && d.status !== 'recorded')) throw fail('Resolve travel evidence before requesting a quotation');
  const routeDays = draft.method === 'route' ? await routeDaysForClaim(db, claim, period, workdays) : null;
  const fareDays = new Map((routeDays ?? []).filter((d) => d.paidBy === 'route').map((d) => [d.date, d]));
  const conflict = draft.adjustments.find((l) => fareDays.has(l.date));
  if (conflict) throw fail(`Remove the additional kilometres on ${conflict.date}: a route fare already pays for that day`);
  const lines: Line[] = [
    ...[...fareDays.values()].map((d) => ({ id: `route:${d.date}`, date: d.date, kind: 'route_fare' as const, amount: d.fare!.amount, routeId: d.fare!.routeId, routeName: d.fare!.routeName, fareId: d.fare!.fareId, calls: d.fare!.calls, evidenceHash: d.evidenceHash })),
    ...days.filter((d) => d.status === 'recorded' && (d.verifiedMetres ?? 0) > 0 && !fareDays.has(d.date)).map((d) => ({ id: `day:${d.date}`, date: d.date, kind: 'mileage' as const, metres: d.verifiedMetres!, evidenceHash: sourceHash(d.workdays) })),
    ...draft.adjustments.map((l) => ({ id: l.id, date: l.date, kind: 'additional_mileage' as const, metres: l.metres, comment: l.reason })),
    ...draft.expenses.map((l) => ({ id: l.id, date: l.date, kind: 'expense' as const, category: l.category, amount: l.amount, comment: l.comment })),
  ];
  if ([...draft.adjustments, ...draft.expenses].some((l) => l.attachmentId)) throw fail('Claim attachments are not supported yet');
  const request = { protocolVersion: 1 as const, employeeId: claim.employeeId, periodId: period.id, lines };
  return { period, draft, days, request, ...(routeDays ? { routeDays } : {}), gradeId: employee.employeeProfile.gradeId, evidenceHash: sourceHash({ period, draft, days, request }) };
}

/** Every day of the period counts: there is no HRMS enrollment. */
export async function builtinCalendar(db: Db, claim: { tenantId: string; employeeId: string; periodSnapshot: unknown }) {
  return (await builtinWorkdays(db, claim)).days;
}

/** Day-by-day Route detection for display, as previewRouteDays does with an external HRMS. */
export async function builtinRouteDays(db: Db, claim: { id: string; tenantId: string; employeeId: string; periodSnapshot: unknown; state?: string; revision?: number }) {
  return routeDaysForClaim(db, claim, claimPeriod.parse(claim.periodSnapshot), await builtinWorkdays(db, claim));
}

async function builtinWorkdays(db: Db, claim: { tenantId: string; employeeId: string; periodSnapshot: unknown }) {
  const period = claimPeriod.parse(claim.periodSnapshot);
  const rows = await db.verifiedWorkday.findMany({ where: { tenantId: claim.tenantId, repId: claim.employeeId, workDate: { gte: new Date(period.start), lte: new Date(period.end) } }, orderBy: [{ workDate: 'asc' }, { revision: 'desc' }], include: { attendanceReview: true } });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!latest.has(row.sessionId)) latest.set(row.sessionId, row);
  const workdays = [...latest.values()].map((d) => ({ id: d.id, date: d.workDate.toISOString().slice(0, 10), sessionId: d.sessionId, revision: d.revision, verifiedMetres: d.verifiedMetres, reasons: d.reasons, attendanceStatus: d.attendanceStatus, reviewStatus: d.attendanceReview?.status ?? null }));
  return { rows: [...latest.values()], days: claimCalendar(period, workdays, [{ from: period.start, to: null }]) };
}

export async function builtinQuote(db: Db, tenantId: string, evidence: Awaited<ReturnType<typeof builtinClaimEvidence>>) {
  if (!(await builtInPayActive(db, tenantId))) throw fail('Travel claims are paid through an external HRMS for this company');
  const sources = new Set(['mileage', 'daily_allowance', ...evidence.request.lines.filter((l) => l.kind === 'expense').map((l) => `expense:${(l as { category: string }).category}`)]);
  const rows = await db.hrPayMapping.findMany({ where: { tenantId, source: { in: [...sources] } }, include: { component: true } });
  const mappings: Record<string, BuiltinMapping> = {};
  for (const m of rows) {
    const reason = holdReason({ componentId: m.componentId, componentActive: !!m.component?.isActive, componentVariable: !!m.component?.variable, outsidePayroll: m.outsidePayroll, confirmed: m.confirmed, treatment: m.treatment });
    mappings[m.source] = {
      componentId: m.componentId, componentName: m.component?.name ?? (m.outsidePayroll ? 'Paid outside payroll' : m.source),
      treatment: treatmentSchema.safeParse(m.treatment).success ? (m.treatment as Treatment) : { incomeTax: false, pf: false, esi: false, professionalTax: false }, ok: reason === null,
    };
  }
  return priceBuiltinClaim({
    gradeId: evidence.gradeId, rates: await gradeRatesFor(db, tenantId, evidence.gradeId), mappings, lines: evidence.request.lines,
    periodHash: evidence.period.configurationHash, requestHash: sourceHash(evidence.request), employeeId: evidence.request.employeeId, periodId: evidence.period.id,
  });
}

/** An approved revision's price, by mapping, for the payments ledger. */
export function amountsByMapping(quote: { lines: Array<{ amount: string; mapping?: string }> }) {
  const out: Record<string, number> = {};
  for (const l of quote.lines) if (l.mapping) out[l.mapping] = Math.round(((out[l.mapping] ?? 0) + Number(l.amount)) * 100) / 100;
  return out;
}
