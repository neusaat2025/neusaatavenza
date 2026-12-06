import { prisma } from '../db.js';
import { achievementStatusFilter, readTargetSettings } from './sales-target.service.js';
import { periodFor } from './target-period.js';
import { branchMembers, comparison, dateKey } from './dashboard-period.js';
import { dashboardEmployeeActive, dashboardWorkforce } from './dashboard-workforce.js';
import type { DashboardContext } from './dashboard-v2.js';

const primaryStatus = { status: { notIn: ['draft', 'cancelled'] as ['draft', 'cancelled'] }, approvalStatus: { notIn: ['rejected', 'returned'] } };
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
type Row = { repId: string; orderDate: Date; customerType?: string | null; _sum: { totalValue: unknown }; _count: { _all: number } };
const value = (rows: Row[]) => round(rows.reduce((sum, r) => sum + Number(r._sum.totalValue ?? 0), 0));
const count = (rows: Row[]) => rows.reduce((sum, r) => sum + r._count._all, 0);
function days(from: string, to: string) {
  const result: string[] = [];
  for (let d = Date.parse(from); d <= Date.parse(to); d += 86400000) result.push(new Date(d).toISOString().slice(0, 10));
  return result;
}

/** Grouped reads only; permissions and the employee scope are resolved by the caller. */
export async function dashboardSales(c: DashboardContext) {
  const w = c.period, tenantId = c.actor.tenantId, scope = { tenantId, repId: { in: c.ids } };
  const settings = readTargetSettings(c.user.tenant.settings);
  const targetPeriod = periodFor(settings.periodType, w.current.start, settings.fiscalStartMonth);
  const endPeriod = periodFor(settings.periodType, new Date(w.current.end.getTime() - 1), settings.fiscalStartMonth);
  const applicable = targetPeriod.key === endPeriod.key;
  const targetAllowed = c.can('sales_targets') && c.can('secondary_orders');
  const errors: string[] = [];
  async function safe<T>(key: string, allowed: boolean, fn: () => Promise<T>): Promise<T | null> {
    if (!allowed) return null;
    try { return await fn(); } catch { errors.push(key); return null; }
  }
  const orderDate = { gte: w.previous.start, lt: w.current.end };
  const [primary, secondary, targets, targetOrders] = await Promise.all([
    safe('primary', c.can('orders'), () => prisma.order.groupBy({ by: ['repId', 'orderDate'], where: { ...scope, orderDate, ...primaryStatus }, _sum: { totalValue: true }, _count: { _all: true } })),
    safe('secondary', c.can('secondary_orders'), () => prisma.secondaryOrder.groupBy({ by: ['repId', 'orderDate', 'customerType'], where: { ...scope, orderDate, ...achievementStatusFilter }, _sum: { totalValue: true }, _count: { _all: true } })),
    safe('targets', targetAllowed && applicable, () => prisma.salesTarget.findMany({ where: { tenantId, repId: { in: c.selected.filter(p => p.role === 'mr').map(p => p.id) }, periodType: targetPeriod.type, periodKey: targetPeriod.key }, select: { repId: true, amount: true } })),
    safe('achievement', targetAllowed && applicable, () => prisma.secondaryOrder.groupBy({ by: ['repId', 'orderDate'], where: { ...scope, ...achievementStatusFilter, orderDate: { gte: targetPeriod.start, lt: new Date(Math.min(targetPeriod.end.getTime(), c.now.getTime())) } }, _sum: { totalValue: true }, _count: { _all: true } })),
  ]);
  const current = (rows: Row[]) => rows.filter(r => r.orderDate >= w.current.start && r.orderDate < w.current.end);
  const previous = (rows: Row[]) => rows.filter(r => r.orderDate >= w.previous.start && r.orderDate < w.previous.end);
  const targetRows = targets?.filter(t => Number(t.amount) > 0) ?? [], targetIds = new Set(targetRows.map(t => t.repId));
  const target = round(targetRows.reduce((sum, t) => sum + Number(t.amount), 0));
  const achieved = targetOrders === null ? null : value(targetOrders.filter(r => targetIds.has(r.repId)));
  const targetState = !targetAllowed ? 'not_permitted' : !applicable ? 'not_applicable' : targets === null || targetOrders === null ? 'temporarily_unavailable' : target === 0 ? 'not_configured' : 'available';
  const currentDays = days(w.current.from, w.current.to), previousDays = days(w.previous.from, w.previous.to);
  function series(rows: Row[]) {
    const a = new Map(currentDays.map(d => [d, 0])), b = new Map(previousDays.map(d => [d, 0]));
    for (const row of current(rows)) { const key = dateKey(row.orderDate, c.timezone); a.set(key, round((a.get(key) ?? 0) + Number(row._sum.totalValue ?? 0))); }
    for (const row of previous(rows)) { const key = dateKey(row.orderDate, c.timezone); b.set(key, round((b.get(key) ?? 0) + Number(row._sum.totalValue ?? 0))); }
    return { previousRemainder: previousDays.slice(currentDays.length).map(date=>({date,value:b.get(date)!})), current: [...a].map(([date, value]) => ({ date, value })), previous: [...b].map(([date, value]) => ({ date, value })), alignedPrevious: currentDays.map((date, i) => ({ date, sourceDate: previousDays[i] ?? null, value: previousDays[i] ? b.get(previousDays[i]!)! : null })) };
  }
  const summary = (rows: Row[] | null) => rows === null ? null : ({ ...comparison(value(current(rows)), value(previous(rows))), count: count(current(rows)), previousCount: count(previous(rows)), averageOrderValue: count(current(rows)) ? round(value(current(rows)) / count(current(rows))) : null, series: series(rows) });
  const mix = new Map<string, { type: string; value: number; count: number }>();
  for (const row of current(secondary ?? [])) {
    const type = ['doctor', 'chemist', 'stockist', 'farm'].includes(row.customerType ?? '') && c.can(({ doctor: 'doctors', chemist: 'chemists', stockist: 'stockists', farm: 'farms' } as Record<string, string>)[row.customerType!]!) ? row.customerType! : 'unknown';
    const item = mix.get(type) ?? { type, value: 0, count: 0 }; item.value = round(item.value + Number(row._sum.totalValue ?? 0)); item.count += row._count._all; mix.set(type, item);
  }
  let cumulative = 0;
  const cumulativeByDay = new Map<string, number>();
  for (const row of targetOrders ?? []) if (targetIds.has(row.repId)) { const key = dateKey(row.orderDate, c.timezone); cumulativeByDay.set(key, round((cumulativeByDay.get(key) ?? 0) + Number(row._sum.totalValue ?? 0))); }
  const cumulativeSeries = targetState === 'available' ? days(dateKey(targetPeriod.start, c.timezone), dateKey(new Date(Math.min(targetPeriod.end.getTime(), c.now.getTime()) - 1), c.timezone)).map(date => ({ date, value: cumulative = round(cumulative + (cumulativeByDay.get(date) ?? 0)) })) : null;
  const type = c.query.salesType === 'primary' && c.can('orders') || !c.can('secondary_orders') ? 'primary' : 'secondary';
  const selectedRows = type === 'primary' ? primary : secondary;
  const workforce=dashboardWorkforce(c.selected), activeIds=new Set(workforce.map(p=>p.id));
  const roots = workforce.filter(p => !activeIds.has(p.managerId ?? ''));
  const subjects = c.query.group === 'branches' ? roots : workforce;
  const items = subjects.map(p => {
    const members = new Set(c.query.group === 'branches' ? branchMembers(p.id, c.selected) : [p.id]);
    const ownTargets = targetRows.filter(t => members.has(t.repId)), amount = round(ownTargets.reduce((sum, t) => sum + Number(t.amount), 0));
    const actual = targetOrders === null ? null : value(targetOrders.filter(r => members.has(r.repId) && targetIds.has(r.repId)));
    return { id: p.id, name: p.name, designation: p.designation, active: dashboardEmployeeActive(p), headcount: c.selected.filter(u => members.has(u.id) && dashboardEmployeeActive(u)).length, hasReportees: dashboardWorkforce(c.people).some(u => u.managerId === p.id),
      value: selectedRows === null ? null : value(current(selectedRows).filter(r => members.has(r.repId))), orderCount: selectedRows === null ? null : count(current(selectedRows).filter(r => members.has(r.repId))),
      target: targetState === 'available' && amount > 0 && type === 'secondary' ? amount : null, achieved: targetState === 'available' && type === 'secondary' ? actual : null, configured: ownTargets.length,
      percent: targetState === 'available' && amount > 0 && actual !== null && type === 'secondary' ? round(actual / amount * 100) : null };
  }).filter(p => p.name.toLowerCase().includes(c.query.search.trim().toLowerCase()));
  items.sort((a, b) => (c.query.sort === 'value' ? (b.value ?? -1) - (a.value ?? -1) : c.query.sort === 'achievement' ? (b.percent ?? -1) - (a.percent ?? -1) : 0) || a.name.localeCompare(b.name));
  const observations = [];
  const selectedSummary = summary(selectedRows);
  if (selectedSummary && selectedSummary.previous > 0 && selectedSummary.change !== 0) observations.push({ text: `${type === 'secondary' ? 'Secondary sales' : 'Primary order value'} ${selectedSummary.change > 0 ? 'increased' : 'decreased'} by ₹${Math.abs(selectedSummary.change).toLocaleString('en-IN')} against the comparable period.`, path: type === 'secondary' ? '/secondary-orders' : '/orders' });
  if (targetState === 'available' && achieved !== null) observations.push({ text: `₹${Math.max(0, round(target - achieved)).toLocaleString('en-IN')} remains against the configured ${targetPeriod.label} secondary-sales target.`, path: '/sales-targets' });
  const eligible = c.selected.filter(p => p.role === 'mr').length;
  const missingActiveTargets = c.selected.filter(p => p.role === 'mr' && dashboardEmployeeActive(p) && !targetIds.has(p.id)).length;
  if (targetAllowed && applicable && targets !== null && missingActiveTargets > 0) observations.push({ text: `${missingActiveTargets} eligible active employees have no sales target for ${targetPeriod.label}.`, path: '/sales-targets' });
  return { generatedAt: c.now.toISOString(), primary: summary(primary), secondary: summary(secondary), customerMix: secondary === null ? null : [...mix.values()],
    target: { state: targetState, reason: !applicable ? 'Selected dates span more than one configured target period.' : null, amount: target || null, actual: targetState === 'available' ? achieved : null, remaining: targetState === 'available' && achieved !== null ? Math.max(0, round(target - achieved)) : null, percent: targetState === 'available' && achieved !== null ? round(achieved / target * 100) : null,
      configured: targets === null ? null : targetRows.length, eligible, period: { ...targetPeriod, from: dateKey(targetPeriod.start, c.timezone), to: dateKey(new Date(targetPeriod.end.getTime() - 1), c.timezone) }, cumulativeSeries,
      untargetedValue: secondary === null || targets === null ? null : value(current(secondary).filter(r => !targetIds.has(r.repId))) },
    comparison: { valueMaximum: Math.max(0, ...items.map(row => row.value ?? 0)), items: items.slice((c.query.page - 1) * 50, c.query.page * 50), total: items.length, page: c.query.page, limit: 50, type, group: c.query.group },
    observations: observations.slice(0, 3), sectionStates: { primary: !c.can('orders') ? 'not_permitted' : primary === null ? 'temporarily_unavailable' : 'available', secondary: !c.can('secondary_orders') ? 'not_permitted' : secondary === null ? 'temporarily_unavailable' : 'available', target: targetState }, errors,
    basis: 'Eligible order value; primary and secondary remain separate. Target achievement includes only employees with configured targets.' };
}
