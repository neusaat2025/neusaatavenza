import type { Prisma } from '@prisma/client';
import { sourceHash } from './source-contract.js';
import { snapshotSchema } from './approved-workday-plan.js';
import type { claimCalendar } from './travel-claim-calendar.js';

type CalendarDay = ReturnType<typeof claimCalendar>[number];
export type RouteRef = { routeId: string; name: string };
export type RouteFareRow = { id: string; routeId: string; amount: string; effectiveFrom: string };
export type DayCall = { visitId: string; client: string };
export type RouteDayReason = 'no_verified_calls' | 'client_without_route' | 'route_without_fare';
export type RouteDay = {
  date: string; status: string; verifiedMetres: number | null; workType: string | null;
  /** null until the day has accepted workday evidence. */
  paidBy: 'route' | 'km' | null;
  reason: RouteDayReason | null;
  fare: { fareId: string; routeId: string; routeName: string; amount: string; calls: number } | null;
  routes: Array<{ routeId: string; name: string; calls: number; amount: string | null; fareId: string | null }>;
  /** Planned/additional are null when no approved plan covers the date. */
  calls: { total: number; planned: number | null; additional: number | null };
  clientsWithoutRoute: string[];
  excludedCalls: Array<{ client: string; reason: string }>;
  plannedRoutesWithoutCalls: string[];
  /** Separate expenses on the same date that may already cover this journey. */
  otherTravelExpenses: Array<{ category: string; amount: string }>;
  evidenceHash: string;
};
export type RouteDayInput = {
  days: CalendarDay[];
  calls: Map<string, DayCall[]>;
  excluded?: Map<string, Array<{ client: string; reason: string }>>;
  plans?: Map<string, { workType: string; clients: string[] }>;
  expenses?: Map<string, Array<{ category: string; amount: string }>>;
  /** Client key ("doctor:id") to its Route. A client without one is absent. */
  placements: Map<string, RouteRef>;
  names?: Map<string, string>;
  fares: RouteFareRow[];
};
const cents = (amount: string) => Math.round(Number(amount) * 100);
export const clientKey = (type: string, id: string) => `${type}:${id}`;

/** The latest dated amount wins. An amount of zero ends the Route's fare. */
export function fareOn(fares: RouteFareRow[], routeId: string, date: string) {
  let current: RouteFareRow | null = null;
  for (const fare of fares) if (fare.routeId === routeId && fare.effectiveFrom <= date && (!current || fare.effectiveFrom > current.effectiveFrom)) current = fare;
  return current && cents(current.amount) > 0 ? current : null;
}

/** One fare pays for the whole day: the highest among the Routes actually called on.
 * With no usable fare, the day stays on verified kilometres and says why. */
export function computeRouteDays(input: RouteDayInput): RouteDay[] {
  const name = (key: string) => input.names?.get(key) ?? 'Unknown client';
  return input.days.map(day => {
    const seen = new Set<string>();
    const calls = (input.calls.get(day.date) ?? []).filter(c => !seen.has(c.visitId) && !!seen.add(c.visitId));
    const plan = input.plans?.get(day.date);
    const planned = new Set(plan?.clients ?? []);
    const routes = new Map<string, RouteDay['routes'][number]>();
    const unplaced = new Set<string>();
    for (const call of calls) {
      const route = input.placements.get(call.client);
      if (!route) { unplaced.add(name(call.client)); continue; }
      const row = routes.get(route.routeId);
      if (row) { row.calls++; continue; }
      const fare = fareOn(input.fares, route.routeId, day.date);
      routes.set(route.routeId, { routeId: route.routeId, name: route.name, calls: 1, amount: fare?.amount ?? null, fareId: fare?.id ?? null });
    }
    const ranked = [...routes.values()].sort((a, b) => cents(b.amount ?? '0') - cents(a.amount ?? '0') || b.calls - a.calls || (a.routeId < b.routeId ? -1 : 1));
    const best = ranked.find(r => r.fareId);
    const recorded = day.status === 'recorded';
    const plannedCalls = calls.filter(c => planned.has(c.client)).length;
    const missed = new Set([...planned].map(key => input.placements.get(key)).filter((r): r is RouteRef => !!r && !routes.has(r.routeId)).map(r => r.name));
    return {
      date: day.date, status: day.status, verifiedMetres: day.verifiedMetres, workType: plan?.workType ?? null,
      paidBy: !recorded ? null : best ? 'route' : 'km',
      reason: !recorded || best ? null : !calls.length ? 'no_verified_calls' : !routes.size ? 'client_without_route' : 'route_without_fare',
      fare: recorded && best ? { fareId: best.fareId!, routeId: best.routeId, routeName: best.name, amount: best.amount!, calls: best.calls } : null,
      routes: ranked,
      calls: { total: calls.length, planned: plan ? plannedCalls : null, additional: plan ? calls.length - plannedCalls : null },
      clientsWithoutRoute: [...unplaced].sort(),
      excludedCalls: input.excluded?.get(day.date) ?? [],
      plannedRoutesWithoutCalls: [...missed].sort(),
      otherTravelExpenses: input.expenses?.get(day.date) ?? [],
      evidenceHash: sourceHash(day.workdays),
    };
  });
}

/** While a claim is in review, a later fare or client-placement edit must not reprice it.
 * A day is reused only while its workday evidence is exactly what the employee submitted. */
export function reuseSubmittedRouteDays(current: RouteDay[], submitted: unknown): RouteDay[] {
  if (!Array.isArray(submitted)) return current;
  const saved = new Map((submitted as RouteDay[]).map(day => [day.date, day]));
  return current.map(day => {
    const old = saved.get(day.date);
    return old && old.evidenceHash === day.evidenceHash && old.status === day.status ? old : day;
  });
}

type Evidence = { visitEvidence?: { qualified?: Array<{ visitId: string; clientType: string; clientId: string }>; excluded?: Array<{ visitId: string; reason: string }> } | null } | null;
const push = <T>(map: Map<string, T[]>, key: string, ...values: T[]) => map.set(key, [...(map.get(key) ?? []), ...values]);
const OVERLAPPING_CATEGORIES = ['travel', 'travel_fares', 'daily_allowance'];

/** `workdays` are the latest revisions already chosen for the claim calendar. */
export async function loadRouteDays(
  db: Prisma.TransactionClient,
  claim: { tenantId: string; employeeId: string },
  period: { start: string; end: string },
  days: CalendarDay[],
  workdays: Array<{ workDate: Date; calculation: unknown }>,
): Promise<RouteDay[]> {
  const { tenantId, employeeId } = claim;
  const calls = new Map<string, DayCall[]>(), left = new Map<string, Array<{ visitId: string; reason: string }>>();
  for (const row of workdays) {
    const date = row.workDate.toISOString().slice(0, 10), evidence = (row.calculation as Evidence)?.visitEvidence;
    push(calls, date, ...(evidence?.qualified ?? []).map(v => ({ visitId: v.visitId, client: clientKey(v.clientType, v.clientId) })));
    push(left, date, ...(evidence?.excluded ?? []));
  }

  const months: string[] = [];
  for (let month = period.start.slice(0, 7); month <= period.end.slice(0, 7);) {
    months.push(month);
    const [y, m] = month.split('-').map(Number) as [number, number];
    month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  const tourPlans = await db.tourPlan.findMany({ where: { tenantId, repId: employeeId, month: { in: months }, approvedRevision: { gt: 0 } }, select: { id: true, approvedRevision: true } });
  const revisions = tourPlans.length ? await db.approvedTourPlanRevision.findMany({ where: { tenantId, OR: tourPlans.map(p => ({ tourPlanId: p.id, revision: p.approvedRevision })) }, select: { snapshot: true } }) : [];
  const plans = new Map<string, { workType: string; clients: string[] }>();
  for (const revision of revisions) {
    const parsed = snapshotSchema.safeParse(revision.snapshot);
    if (parsed.success) for (const day of parsed.data.days) plans.set(day.date, { workType: day.workType, clients: [
      ...day.doctorIds.map(id => clientKey('doctor', id)), ...day.chemistIds.map(id => clientKey('chemist', id)),
      ...day.stockistIds.map(id => clientKey('stockist', id)), ...day.farmIds.map(id => clientKey('farm', id)),
    ] });
  }

  const excludedIds = [...new Set([...left.values()].flat().map(v => v.visitId))];
  const named = { select: { name: true } } as const;
  const excludedVisits = excludedIds.length ? await db.visit.findMany({ where: { tenantId, repId: employeeId, id: { in: excludedIds } }, select: { id: true, doctor: named, chemist: named, stockist: named, farm: named } }) : [];
  const visitNames = new Map(excludedVisits.map(v => [v.id, (v.doctor ?? v.chemist ?? v.stockist ?? v.farm)?.name ?? 'Unknown client']));
  const excluded = new Map([...left].map(([date, rows]) => [date, rows.map(r => ({ client: visitNames.get(r.visitId) ?? 'Unknown client', reason: r.reason }))]));

  const keys = new Set([...[...calls.values()].flat().map(c => c.client), ...[...plans].filter(([date]) => date >= period.start && date <= period.end).flatMap(([, p]) => p.clients)]);
  const ids = (type: string) => [...keys].filter(k => k.startsWith(`${type}:`)).map(k => k.slice(type.length + 1));
  const select = { id: true, name: true, orgUnitId: true } as const;
  const where = (type: string) => ({ tenantId, id: { in: ids(type) } });
  const [doctors, chemists, stockists, farms, units, fareRows, expenseRows] = await Promise.all([
    db.doctor.findMany({ where: where('doctor'), select }), db.chemist.findMany({ where: where('chemist'), select }),
    db.stockist.findMany({ where: where('stockist'), select }), db.farm.findMany({ where: where('farm'), select }),
    db.orgUnit.findMany({ where: { tenantId }, select: { id: true, name: true, type: true, parentId: true } }),
    db.routeFare.findMany({ where: { tenantId, voidedAt: null, effectiveFrom: { lte: new Date(period.end) } } }),
    db.expense.findMany({ where: { tenantId, repId: employeeId, category: { in: OVERLAPPING_CATEGORIES }, status: { not: 'rejected' }, date: { gte: new Date(period.start), lt: new Date(Date.parse(period.end) + 86400000) } }, select: { date: true, category: true, amount: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
  ]);
  const byId = new Map(units.map(u => [u.id, u]));
  /** An Area belongs to the nearest Route above it. */
  const routeOf = (unitId: string | null): RouteRef | null => {
    const visited = new Set<string>();
    for (let unit = unitId ? byId.get(unitId) : undefined; unit && !visited.has(unit.id); unit = unit.parentId ? byId.get(unit.parentId) : undefined) {
      if (unit.type === 'zone') return { routeId: unit.id, name: unit.name };
      visited.add(unit.id);
    }
    return null;
  };
  const placements = new Map<string, RouteRef>(), names = new Map<string, string>();
  for (const [type, rows] of [['doctor', doctors], ['chemist', chemists], ['stockist', stockists], ['farm', farms]] as const) for (const row of rows) {
    names.set(clientKey(type, row.id), row.name);
    const route = routeOf(row.orgUnitId);
    if (route) placements.set(clientKey(type, row.id), route);
  }
  const expenses = new Map<string, Array<{ category: string; amount: string }>>();
  for (const row of expenseRows) push(expenses, row.date.toISOString().slice(0, 10), { category: row.category, amount: row.amount.toFixed(2) });
  return computeRouteDays({ days, calls, excluded, plans, expenses, placements, names,
    fares: fareRows.map(f => ({ id: f.id, routeId: f.orgUnitId, amount: f.amount.toFixed(2), effectiveFrom: f.effectiveFrom.toISOString().slice(0, 10) })) });
}

/** Current detection for an editable claim; the submitted Routes and fares once it is in review. */
export async function routeDaysForClaim(
  db: Prisma.TransactionClient,
  claim: { id: string; tenantId: string; employeeId: string; state?: string; revision?: number },
  period: { start: string; end: string },
  evidence: { days: CalendarDay[]; rows: Array<{ workDate: Date; calculation: unknown }> },
): Promise<RouteDay[]> {
  const current = await loadRouteDays(db, claim, period, evidence.days, evidence.rows);
  if (!claim.state || !claim.revision || ['draft', 'returned', 'rejected', 'withdrawn'].includes(claim.state)) return current;
  const submitted = await db.travelClaimRevision.findUnique({ where: { tenantId_claimId_revision: { tenantId: claim.tenantId, claimId: claim.id, revision: claim.revision } }, select: { snapshot: true } });
  return reuseSubmittedRouteDays(current, (submitted?.snapshot as { routeDays?: unknown } | null)?.routeDays);
}
