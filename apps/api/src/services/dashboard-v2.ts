import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db.js';
import { redis } from '../queues.js';
import { visibleRepIds, operationalTerritories, type AuthContext } from '../lib/access-control.js';
import { resolveUserAccess, accessAtLeast } from '../routes/rbac.js';
import { validTimezone } from './dcr-workflow.service.js';
import { dashboardPeriod, dateKey, branchMembers, comparison } from './dashboard-period.js';
import { snapshotSchema } from './payroll/approved-workday-plan.js';
import { sourceHash } from './payroll/source-contract.js';
import { reportingApprovalSubjectsForModules } from './reporting-approval.service.js';
import { actorFor as stockActor, allowedActions as stockActions, scopeWhere as stockScope } from './stock-requests.service.js';
import { achievementStatusFilter, primaryTerritory, readTargetSettings } from './sales-target.service.js';
import { periodFor } from './target-period.js';
import { UNIT_SELECT, quantityText, unitMetadata, type UnitMetadata } from './product-units.js';
import { dashboardSales } from './dashboard-sales.js';
import { dashboardEmployeeActive, dashboardWorkforce } from './dashboard-workforce.js';

export const dashboardQuery = z.object({
  view: z.enum(['self', 'team', 'organisation']).optional(),
  period: z.enum(['today', 'week', 'month', 'last_month', 'custom']).default('month'),
  from: z.string().optional(), to: z.string().optional(), teamId: z.string().optional(), employeeId: z.string().optional(),
  teamHeadquarterId: z.string().optional(), territoryId: z.string().optional(), routeId: z.string().optional(), areaId: z.string().optional(),
  clientType: z.enum(['doctor', 'chemist', 'stockist', 'farm']).optional(), category: z.enum(['A', 'B', 'C']).optional(),
  section: z.enum(['operations', 'sales', 'engagement', 'inventory']).default('operations'),
  group: z.enum(['employees', 'branches']).default('employees'), search: z.string().max(100).default(''), page: z.coerce.number().int().min(1).default(1),
  salesType: z.enum(['primary', 'secondary']).default('secondary'), sort: z.enum(['name', 'value', 'achievement']).default('name'),
});
export type DashboardQuery = z.infer<typeof dashboardQuery>;
export function roleDashboardEnabled(settings: unknown) { return (settings as { features?: { roleDashboards?: boolean } } | null)?.features?.roleDashboards === true; }
function fail(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode }); }
const modules = { doctor: 'doctors', chemist: 'chemists', stockist: 'stockists', farm: 'farms' } as const;
const inFlight = new Map<string, Promise<unknown>>();
const activeTenants = new Map<string, number>();
export function invalidateRoleDashboard(tenantId: string) {
  if ((activeTenants.get(tenantId) ?? 0) < Date.now()) return;
  // Independent of business transactions; cached data still has a short TTL if Redis is unavailable.
  void bounded(redis.setex(`dashboard:v2:epoch:${tenantId}`, 600, `${Date.now()}`));
}
async function bounded<T>(promise: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise.catch(() => null), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 150); })]); }
  finally { clearTimeout(timer); }
}
export async function dashboardContext(auth: AuthContext, query: DashboardQuery) {
  const [user, access] = await Promise.all([
    prisma.user.findFirst({ where: { id: auth.sub, tenantId: auth.tenantId, accountStatus: 'ACTIVE' }, include: { tenant: true } }), resolveUserAccess(auth),
  ]);
  if (!user || !dashboardEmployeeActive(user) || !accessAtLeast(access.permissions.dashboard, 'read')) fail(403, 'Dashboard access required');
  if (!roleDashboardEnabled(user.tenant.settings) || access.workspace === 'warehouse') return null;
  if (activeTenants.size > 500) activeTenants.delete(activeTenants.keys().next().value!);
  activeTenants.set(auth.tenantId, Date.now() + 600000);
  const actor = { ...auth, role: user.role };
  const admin = ['admin', 'super_admin'].includes(user.role);
  const views = admin ? ['organisation', 'self'] : user.role === 'manager' ? ['team', 'self'] : ['self'];
  const view = query.view ?? views[0]!;
  if (!views.includes(view)) fail(403, 'Dashboard view is not permitted');
  const visible = view === 'self' ? [auth.sub] : await visibleRepIds(actor);
  const people = await prisma.user.findMany({ where: { tenantId: auth.tenantId, ...(visible === null ? {} : { id: { in: visible } }) }, select: {
    id: true, name: true, role: true, designation: true, departmentName: true, managerId: true, accountStatus: true, hrmsEmployeeId: true, hrmsStatus: true, territoryId: true,
    territoryAssignments: { select: { territoryId: true, isPrimary: true, territory: { select: { id: true, name: true } } } },
    territory: { select: { id: true, name: true } },
  } });
  let selected = people;
  if (query.teamId) {
    if (!people.some(p => p.id === query.teamId)) fail(403, 'Team is outside your reporting scope');
    const branch = new Set(branchMembers(query.teamId, people)); selected = selected.filter(p => branch.has(p.id));
  }
  if (query.employeeId) {
    if (!selected.some(p => p.id === query.employeeId)) fail(403, 'Employee is outside the selected scope');
    selected = selected.filter(p => p.id === query.employeeId);
  }
  if (query.teamHeadquarterId) {
    if (!people.some(p => primaryTerritory(p).id === query.teamHeadquarterId)) fail(403, 'Team Headquarter is outside your reporting scope');
    selected = selected.filter(p => primaryTerritory(p).id === query.teamHeadquarterId);
  }
  const headquarters = await operationalTerritories(actor);
  if (query.territoryId && !headquarters.some(h => h.id === query.territoryId)) fail(403, 'Headquarter is outside your operational scope');
  const units = await prisma.orgUnit.findMany({ where: { tenantId: auth.tenantId, isActive: true, type: { in: ['hq', 'zone', 'area'] } }, select: { id: true, name: true, type: true, parentId: true } });
  const roots = await prisma.territory.findMany({ where: { tenantId: auth.tenantId, id: { in: headquarters.map(h => h.id) } }, select: { id: true, headquarterOrgUnitId: true } });
  const rootId = roots.find(h => h.id === query.territoryId)?.headquarterOrgUnitId;
  const routes = units.filter(u => u.type === 'zone' && u.parentId === rootId);
  if (query.routeId && (!rootId || !routes.some(u => u.id === query.routeId))) fail(400, 'Select a Route under the chosen Headquarter');
  const areas = units.filter(u => u.type === 'area' && u.parentId === query.routeId);
  if (query.areaId && (!query.routeId || !areas.some(u => u.id === query.areaId))) fail(400, 'Select an Area under the chosen Route');
  const now = new Date(), timezone = validTimezone(user.tenant.settings);
  let period: ReturnType<typeof dashboardPeriod>;
  try { period = dashboardPeriod(query.period, now, timezone, query.from, query.to); }
  catch { return fail(400, 'Choose valid dates, up to 12 months ending today or earlier'); }
  const can = (module: string, level: 'read' | 'write' | 'full' = 'read') => accessAtLeast(access.permissions[module], level);
  return { actor, user, admin, view, views, people, selected, ids: selected.map(p => p.id), headquarters, routes, areas, now, timezone, can, permissions: access.permissions,
    period, query };
}
export type DashboardContext = NonNullable<Awaited<ReturnType<typeof dashboardContext>>>;
type Context = DashboardContext;
export type DashboardSectionState = 'available' | 'not_permitted' | 'not_configured' | 'not_applicable' | 'temporarily_unavailable';
export function dashboardSectionState(allowed: boolean, failed: boolean, configured = true, applicable = true): DashboardSectionState {
  if (!allowed) return 'not_permitted';
  if (failed) return 'temporarily_unavailable';
  if (!applicable) return 'not_applicable';
  return configured ? 'available' : 'not_configured';
}
function meta(c: Context) {
  const branch = c.query.teamId ? new Set(branchMembers(c.query.teamId, c.people)) : null;
  const activePeople = dashboardWorkforce(c.people);
  const activeIds = new Set(activePeople.map(p => p.id));
  const managers = new Set(activePeople.map(p => p.managerId));
  const roots = activePeople.filter(p => !activeIds.has(p.managerId ?? ''));
  const hasBranches = activePeople.some(p => managers.has(p.id));
  return { version: 2, metricVersion: 1, enabled: true, generatedAt: c.now.toISOString(), timezone: c.timezone, scope: c.view,
  basis: 'Current authorised reporting hierarchy; recorded work dates', filters: c.query, period: c.period,
  identity: { name: c.user.name, designation: c.user.designation, departmentName: c.user.departmentName, role: c.user.role }, views: c.views,
  availableModules: ['my_day','attendance','visits','doctors','chemists','stockists','farms','coverage','dcr','tour_plan','targets','sales_targets','orders','secondary_orders','detailing','rcpa','inventory','samples','stock_requests','territories'].filter(module => c.can(module)),
  hierarchy: { presentation: c.view === 'self' ? 'individual' : c.admin ? 'organisation' : hasBranches ? 'branches' : 'team',
    activeEmployees: activePeople.length, branchCount: roots.length },
  options: { employees: activePeople.filter(p => !branch || branch.has(p.id)).map(p => ({ id: p.id, name: p.name, managerId: p.managerId, active: dashboardEmployeeActive(p) })),
    teams: activePeople.filter(p => activePeople.some(child => child.managerId === p.id)).map(p => ({ id: p.id, name: p.name })),
    teamHeadquarters: [...new Map(activePeople.map(p => { const h = primaryTerritory(p); return [h.id, h]; })).values()].filter(h => h.id),
    headquarters: c.headquarters.map(h => ({ id: h.id, name: h.name })), routes: c.routes, areas: c.areas } }; }

/** Permission/scope resolved before any cached value is considered. No shared tenant-only cache. */
export async function dashboardRead(c: Context, kind: 'overview' | 'performance' | 'breakdown'): Promise<unknown> {
  const epoch = await bounded(redis.get(`dashboard:v2:epoch:${c.actor.tenantId}`));
  const digest = createHash('sha256').update(JSON.stringify([c.actor, c.user.tenant.accessScopeRevision, c.permissions, c.ids, c.people.map(p=>[p.id,p.accountStatus,p.hrmsEmployeeId,p.hrmsStatus,p.managerId]), c.query, dateKey(c.now, c.timezone), epoch])).digest('hex');
  const key = `dashboard:v2:workforce3:${kind}:${digest}`;
  const cached = await bounded(redis.get(key));
  if (cached) { try { return JSON.parse(cached); } catch { /* invalid cache is a miss */ } }
  const running = inFlight.get(key); if (running) return running;
  const work = (async () => {
    let result: unknown;
    if (kind === 'performance' && c.query.section === 'sales') {
      // Reuse the scoped overview metrics already loaded by the dashboard. Keep
      // all legacy performance fields without repeating the operations queries.
      const query: DashboardQuery = { ...c.query, section:'operations', group:'employees', search:'', page:1, salesType:'secondary', sort:'name' };
      const base = await dashboardRead({...c, query}, 'performance') as Awaited<ReturnType<typeof performance>>;
      const sales = await dashboardSales(c);
      result = { ...base, ...meta(c), generatedAt:base.generatedAt, salesGeneratedAt:c.now.toISOString(), extras:{sales,basis:sales.basis} };
    } else result = kind === 'overview' ? await overview(c) : kind === 'performance' ? await performance(c) : await breakdown(c);
    void bounded(redis.setex(key, kind === 'overview' ? 30 : 300, JSON.stringify(result)));
    return result;
  })();
  inFlight.set(key, work);
  try { return await work; } finally { inFlight.delete(key); }
}

type PlanDay = z.infer<typeof snapshotSchema>['days'][number];
async function approvedDays(c: Context, from: string, to: string) {
  const plans = await prisma.tourPlan.findMany({ where: { tenantId: c.actor.tenantId, repId: { in: c.ids }, month: { gte: from.slice(0, 7), lte: to.slice(0, 7) }, approvedRevision: { gt: 0 } }, select: { id: true, repId: true, approvedRevision: true } });
  const revisions = plans.length ? await prisma.approvedTourPlanRevision.findMany({ where: { tenantId: c.actor.tenantId, OR: plans.map(p => ({ tourPlanId: p.id, revision: p.approvedRevision! })) }, select: { tourPlanId: true, revision: true, snapshot: true, payloadHash: true } }) : [];
  const days: Array<PlanDay & { repId: string }> = []; let invalid = 0;
  const byRevision = new Map(revisions.map(r => [`${r.tourPlanId}:${r.revision}`, r]));
  for (const plan of plans) {
    const revision = byRevision.get(`${plan.id}:${plan.approvedRevision}`);
    const parsed = snapshotSchema.safeParse(revision?.snapshot);
    if (!revision || !parsed.success || sourceHash(revision.snapshot) !== revision.payloadHash) { invalid++; continue; }
    for (const day of parsed.data.days) if (day.date >= from && day.date <= to) days.push({ ...day, repId: plan.repId });
  }
  return { days, invalid };
}
export function visitKey(v: { doctorId: string | null; chemistId: string | null; stockistId: string | null; farmId: string | null }) {
  for (const type of Object.keys(modules) as Array<keyof typeof modules>) { const id = v[`${type}Id`]; if (id) return `${type}:${id}`; }
  return null;
}
function dayKeys(day: PlanDay, can: Context['can']) {
  return Object.entries(modules).flatMap(([type, module]) => can(module) ? day[`${type}Ids` as 'doctorIds'].map(id => `${type}:${id}`) : []);
}
function permittedClients(c: Context) {
  return Object.entries(modules).filter(([, module]) => c.can(module)).map(([type]) => ({ [`${type}Id`]: { not: null } }));
}
async function overview(c: Context) {
  const unavailable: string[] = [];
  async function section<T>(name: string, allowed: boolean, fn: () => Promise<T>) {
    if (!allowed) return null;
    try { return await fn(); } catch { unavailable.push(name); return null; }
  }
  const today = dashboardPeriod('today', c.now, c.timezone), tenantId = c.actor.tenantId;
  const [plans, visits, sessions, queues] = await Promise.all([
    section('plans', c.can('tour_plan'), () => approvedDays(c, today.current.from, today.current.to)),
    section('visits', c.can('visits'), () => prisma.visit.findMany({ where: { tenantId, repId: { in: c.ids }, status: 'completed', OR: permittedClients(c), scheduledAt: { gte: today.current.start, lt: today.current.end } }, select: { repId: true, doctorId: true, chemistId: true, stockistId: true, farmId: true } })),
    section('attendance', c.can('my_day') || c.can('attendance'), () => prisma.fieldDaySession.findMany({ where: { tenantId, mrId: { in: c.ids }, workDate: today.current.dateStart }, select: { mrId: true, status: true, ...(c.view==='self'?{stops:{select:{entityType:true,entityId:true,status:true,plannedStartAt:true,order:true}}}:{}) } })),
    section('queues', true, () => dashboardQueues(c, unavailable)),
  ]);
  if (plans?.invalid) unavailable.push('plans');
  const workforce = c.selected.filter(p => dashboardEmployeeActive(p)).map(p => {
    const day = plans?.days.find(d => d.repId === p.id), completed = visits?.filter(v => v.repId === p.id) ?? [];
    const keys = day?.workType === 'field' ? dayKeys(day, c.can) : [];
    const done = new Set(completed.map(visitKey).filter(Boolean));
    const plannedCompleted = keys.filter(k => done.has(k)).length;
    return { id: p.id, name: p.name, workType: day?.workType ?? null, state: sessions === null ? 'Update unavailable' : sessions.find(s => s.mrId === p.id)?.status ?? 'not_started',
      planned: plans === null || plans.invalid ? null : keys.length, completed: visits === null ? null : completed.length, plannedCompleted,
      additional: Math.max(0, completed.length - plannedCompleted), next: day?.stops?.find(s => keys.includes(`${s.entityType}:${s.entityId}`) && !done.has(`${s.entityType}:${s.entityId}`))?.name ?? null };
  });
  const activeWorkforceIds = new Set(workforce.map(p => p.id));
  const personalDay = c.view === 'self' ? plans?.days.find(d => d.repId === c.actor.sub && d.workType === 'field') : null;
  const membership = personalDay ? dayKeys(personalDay, c.can) : [];
  const orderedKeys = personalDay?.stops?.map(s => `${s.entityType}:${s.entityId}`).filter(key => membership.includes(key)) ?? [];
  const personalKeys = [...new Set([...orderedKeys, ...membership])];
  const personalDone = new Set(visits?.map(visitKey).filter(Boolean));
  const stopNames = new Map(personalDay?.stops?.map(s => [`${s.entityType}:${s.entityId}`, s.name]) ?? []);
  const liveStops = sessions?.find(s=>s.mrId===c.actor.sub)?.stops ?? [];
  return { ...meta(c), unavailable, sectionStates: {
    plans: dashboardSectionState(c.can('tour_plan'), unavailable.includes('plans')),
    calls: dashboardSectionState(c.can('visits'), unavailable.includes('visits')),
    attendance: dashboardSectionState(c.can('my_day') || c.can('attendance'), unavailable.includes('attendance')),
    queues: dashboardSectionState(true, unavailable.some(key => !['plans', 'visits', 'attendance'].includes(key))),
  }, queues: queues ?? [], today: { date: today.current.from, activeEmployees: workforce.length,
    planned: plans === null || plans.invalid ? null : workforce.reduce((n, r) => n + (r.planned ?? 0), 0),
    completed: visits === null ? null : workforce.reduce((n, r) => n + (r.completed ?? 0), 0),
    plannedCompleted: visits === null || plans === null || plans.invalid ? null : workforce.reduce((n, r) => n + r.plannedCompleted, 0),
    additional: visits === null || plans === null || plans.invalid ? null : workforce.reduce((n, r) => n + r.additional, 0),
    onDuty: sessions?.filter(s => activeWorkforceIds.has(s.mrId) && ['active', 'paused'].includes(s.status)).length ?? null,
    workforceStates: [...workforce.reduce((groups, row) => {
      const key = `${row.workType ?? ''}:${row.state}`;
      const existing = groups.get(key);
      if (existing) existing.count++;
      else groups.set(key, { workType: row.workType, state: row.state, count: 1 });
      return groups;
    }, new Map<string, { workType: string | null; state: string; count: number }>()).values()],
    stops: c.view !== 'self' || plans === null || plans.invalid ? null : {
      total: personalKeys.length, path: c.can('my_day') ? '/my-day' : c.can('daily_plan') ? '/daily-plan' : '/tour-plan',
      items: personalKeys.slice(0, 8).map((key, index) => {
        const stop=liveStops.filter(s=>`${s.entityType}:${s.entityId}`===key).sort((a,b)=>a.order-b.order)[0];
        return { targetType: key.slice(0, key.indexOf(':')), targetId: key.slice(key.indexOf(':') + 1),
        name: stopNames.get(key) ?? null, sequence: index + 1,
        appointmentTime:stop?.plannedStartAt?new Intl.DateTimeFormat('en-GB',{timeZone:c.timezone,hour:'2-digit',minute:'2-digit'}).format(stop.plannedStartAt):null,
        status: stop && ['skipped','unsuccessful'].includes(stop.status) ? stop.status : visits === null ? 'unknown' : personalDone.has(key) ? 'completed' : stop && ['arrived','checked_in'].includes(stop.status) ? stop.status : 'planned' };
      }),
    }, workforce: workforce.slice(0, 50), total: workforce.length }, actions: [
      ...(c.can('my_day') ? [{ label: 'My Day', path: '/my-day' }] : []), ...(c.can('visits', 'write') ? [{ label: 'Log visit', path: '/visits/new' }] : []),
      ...(c.can('daily_plan') ? [{ label: 'Daily Plan', path: '/daily-plan' }] : []), ...(c.can('live') && c.view !== 'self' ? [{ label: 'Live Tracking', path: '/live' }] : []),
    ] };
}

async function dashboardQueues(c: Context, unavailable: string[]) {
  type Queue = { key: string; label: string; count: number; oldestAt: Date | null; path: string; kind: string };
  const rows: Queue[] = [], tenantId = c.actor.tenantId, self = c.actor.sub;
  async function add(key: string, label: string, path: string, kind: string, allowed: boolean, fn: () => Promise<{ _count: { _all: number }; _min: { createdAt: Date | null } }>) {
    if (!allowed) return;
    try { const value = await fn(); rows.push({ key, label, count: value._count._all, oldestAt: value._min.createdAt, path, kind }); }
    catch { unavailable.push(key); }
  }
  const agg = { _count: { _all: true as const }, _min: { createdAt: true as const } };
  const subjects = await reportingApprovalSubjectsForModules(tenantId, self, ['dcr', 'orders', ...Object.values(modules)].filter(module => c.can(module, 'full')));
  const descendants = subjects.dcr ?? [];
  await Promise.all([
    add('dcrAction', 'DCRs to complete', '/dcr?scope=mine&status=draft', 'action', c.can('dcr', 'write'), () => prisma.dcr.aggregate({ ...agg, where: { tenantId, repId: self, status: 'draft' } })),
    add('dcrReturned', 'DCRs returned for changes', '/dcr?scope=mine&status=rejected', 'action', c.can('dcr', 'write'), () => prisma.dcr.aggregate({ ...agg, where: { tenantId, repId: self, status: 'rejected' } })),
    add('dcrAmendments', 'DCR amendments awaiting review', '/dcr?scope=team&status=approved', 'review', c.actor.role === 'manager' && c.can('dcr', 'full'), () => prisma.dcrRevision.aggregate({ ...agg, where: { tenantId, kind: 'amendment', status: 'submitted', dcr: { repId: { not: self } }, OR: [{ currentApproverId: self }, { dcr: { repId: { in: descendants } } }] } })),
    add('dcrReview', c.admin ? 'DCRs needing reviewer assignment' : 'DCR approvals', c.admin ? '/dcr?scope=unassigned&status=submitted' : '/dcr?scope=assigned&status=submitted', 'review', c.can('dcr', 'full'), () => prisma.dcr.aggregate({ ...agg, where: { tenantId, repId: { not: self }, status: 'submitted', ...(c.admin ? { currentApproverId: null } : { OR: [{ currentApproverId: self }, { repId: { in: descendants } }] }) } })),
    add('dcrWaiting', 'DCRs awaiting approval', '/dcr?scope=mine&status=submitted', 'waiting', c.can('dcr'), () => prisma.dcr.aggregate({ ...agg, where: { tenantId, repId: self, status: 'submitted' } })),
    add('tourReview', 'Tour Plan approvals', '/tour-plan', 'review', c.can('tour_plan', 'full'), () => prisma.tourPlan.aggregate({ ...agg, where: { tenantId, repId: { not: self }, status: { in: ['submitted', 'revision_requested'] }, ...(c.admin ? {} : { currentApproverId: self }) } })),
    add('dayReview', 'Added-day approvals', '/tour-plan', 'review', c.can('tour_plan', 'full'), () => prisma.tourPlanAmendment.aggregate({ ...agg, where: { tenantId, repId: { not: self }, status: 'submitted', ...(c.admin ? {} : { currentApproverId: self }) } })),
    add('expenseReview', 'Expense approvals', '/expenses?scope=assigned', 'review', c.can('expenses', 'write'), () => prisma.expense.aggregate({ ...agg, where: { tenantId, repId: { not: self }, status: 'pending', currentApproverId: self } })),
    add('expenseWaiting', 'Expenses awaiting approval', '/expenses?scope=mine', 'waiting', c.can('expenses'), () => prisma.expense.aggregate({ ...agg, where: { tenantId, repId: self, status: 'pending' } })),
    add('tourAction', 'Tour Plans to finish', '/tour-plan', 'action', c.can('tour_plan', 'write'), () => prisma.tourPlan.aggregate({ ...agg, where: { tenantId, repId: self, month: { gte: dateKey(c.now, c.timezone).slice(0, 7) }, status: { in: ['draft', 'rejected', 'revising'] } } })),
    add('tourWaiting', 'Tour Plans awaiting approval', '/tour-plan', 'waiting', c.can('tour_plan'), () => prisma.tourPlan.aggregate({ ...agg, where: { tenantId, repId: self, status: { in: ['submitted', 'revision_requested'] } } })),
    add('addedDayAction', 'Returned added days', '/tour-plan', 'action', c.can('tour_plan', 'write'), () => prisma.tourPlanAmendment.aggregate({ ...agg, where: { tenantId, repId: self, status: 'returned' } })),
  ]);
  for (const [type, module] of Object.entries(modules)) {
    const reports = subjects[module] ?? [];
    await add(`${type}Review`, `${module[0]!.toUpperCase()}${module.slice(1)} approvals`, '/client-approvals?view=assigned', 'review', c.can(module, 'full') && c.can('client_approvals'), () => prisma.clientChangeRequest.aggregate({ ...agg, where: { tenantId, clientType: type, status: 'pending', submitterId: { not: self }, OR: [{ currentApproverId: self }, { submitterId: { in: reports } }] } }));
    await add(`${type}Returned`, `Returned ${module}`, '/client-approvals?view=mine&status=returned', 'action', c.can(module, 'write') && c.can('client_approvals'), () => prisma.clientChangeRequest.aggregate({ ...agg, where: { tenantId, clientType: type, status: 'returned', submitterId: self } }));
    await add(`${type}Waiting`, `${module} awaiting approval`, '/client-approvals?view=mine', 'waiting', c.can(module) && c.can('client_approvals'), () => prisma.clientChangeRequest.aggregate({ ...agg, where: { tenantId, clientType: type, status: 'pending', submitterId: self } }));
    await add(`${type}Resolution`, `${module} needing an approver`, '/client-approvals?view=resolution', 'review', c.admin && c.can(module, 'full') && c.can('client_approvals'), () => prisma.clientChangeRequest.aggregate({ ...agg, where: { tenantId, clientType: type, status: 'pending', currentApproverId: null, submitterId: { not: self } } }));
  }
  if (c.can('orders', 'full') && c.can('order_fulfilment')) {
    const reports = subjects.orders ?? [];
    await add('orderReview', 'Primary order approvals', '/order-fulfilment?view=assigned', 'review', true, () => prisma.order.aggregate({ ...agg, where: { tenantId, repId: { not: self }, approvalStatus: 'pending', OR: [{ currentApproverId: self }, { repId: { in: reports } }] } }));
    await add('orderResolution', 'Primary orders needing assignment', '/order-fulfilment?view=team&status=awaiting_approval', 'review', c.admin && c.can('order_fulfilment', 'full'), () => prisma.order.aggregate({ ...agg, where: { tenantId, repId: { not: self }, approvalStatus: 'admin_resolution' } }));
  }
  if (c.can('stock_requests')) {
    try {
      const actor = await stockActor(prisma, c.actor);
      const requests = await prisma.stockRequest.findMany({ where: { AND: [await stockScope(actor), { status: 'pending' }] } });
      const groups = new Map<string, typeof requests>();
      for (const request of requests) {
        const actions = await stockActions(actor, request);
        const view = actions.includes('resolve_product') ? 'catalogue' : actions.some(a => ['forward', 'approve'].includes(a)) ? 'assigned' : actions.includes('assign') && request.resolutionReason ? 'resolution' : null;
        if (view) groups.set(view, [...(groups.get(view) ?? []), request]);
      }
      for (const [view, eligible] of groups) rows.push({ key: `stockReview:${view}`, label: view === 'catalogue' ? 'Stock products needing setup' : view === 'resolution' ? 'Stock requests needing assignment' : 'Stock request decisions', count: eligible.length, oldestAt: eligible.map(r => r.submittedAt ?? r.createdAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null, path: `/stock-requests?view=${view}&status=pending`, kind: 'review' });
    } catch { unavailable.push('stockReview'); }
  }
  return rows.sort((a, b) => (a.oldestAt?.getTime() ?? Infinity) - (b.oldestAt?.getTime() ?? Infinity));
}

async function clients(c: Context) {
  const ownHqs = new Set(c.selected.filter(p => dashboardEmployeeActive(p)).flatMap(p => [...p.territoryAssignments.map(a => a.territoryId), ...(p.territoryId ? [p.territoryId] : [])]));
  const entireOrganisation = c.view === 'organisation' && !c.query.teamId && !c.query.employeeId && !c.query.teamHeadquarterId;
  const ids = c.headquarters.filter(h => entireOrganisation || ownHqs.has(h.id)).map(h => h.id);
  const where = { tenantId: c.actor.tenantId, territoryId: { in: c.query.territoryId ? ids.filter(id => id === c.query.territoryId) : ids },
    ...(c.query.areaId ? { orgUnitId: c.query.areaId } : c.query.routeId ? { orgUnitId: { in: [c.query.routeId, ...c.areas.map(a => a.id)] } } : {}) } satisfies Prisma.DoctorWhereInput;
  const select = { id: true, name: true, territoryId: true, orgUnitId: true, latitude: true, longitude: true };
  const result: Array<{ id: string; name: string; territoryId: string | null; type: string; tier: string | null; locationReady: boolean }> = [];
  for (const [type, module] of Object.entries(modules)) {
    if (!c.can(module) || c.query.clientType && c.query.clientType !== type || c.query.category && type !== 'doctor') continue;
    const items = type === 'doctor' ? await prisma.doctor.findMany({ where: { ...where, ...(c.query.category ? { tier: c.query.category } : {}) }, select: { ...select, tier: true } })
      : type === 'chemist' ? await prisma.chemist.findMany({ where: { ...where, isActive: true }, select }) : type === 'stockist' ? await prisma.stockist.findMany({ where: { ...where, isActive: true }, select }) : await prisma.farm.findMany({ where: { ...where, isActive: true }, select });
    result.push(...items.map(p => ({ ...p, type, tier: 'tier' in p ? String(p.tier) : null, locationReady: p.latitude !== null && p.longitude !== null })));
  }
  return result;
}

async function activity(c: Context) {
  const tenantId = c.actor.tenantId, w = c.period;
  return c.can('visits') ? prisma.visit.findMany({ where: { tenantId, repId: { in: c.ids }, status: 'completed', scheduledAt: { gte: w.previous.start, lt: w.current.end },
    OR: Object.entries(modules).filter(([, module]) => c.can(module)).map(([type]) => ({ [`${type}Id`]: { not: null } })) },
    select: { id: true, repId: true, scheduledAt: true, doctorId: true, chemistId: true, stockistId: true, farmId: true } }) : null;
}
async function performance(c: Context) {
  const unavailable: string[] = [];
  async function safe<T>(name: string, allowed: boolean, fn: () => Promise<T>) { if (!allowed) return null; try { return await fn(); } catch { unavailable.push(name); return null; } }
  const tenantId = c.actor.tenantId, w = c.period, scoped = { tenantId, repId: { in: c.ids } };
  const [visits, universe, dcrs, callTargets, salesTargets, orders, primary, plans, setup] = await Promise.all([
    safe('calls', c.can('visits'), () => activity(c)), safe('coverage', c.can('coverage'), () => clients(c)),
    safe('dcr', c.can('dcr'), () => prisma.dcr.findMany({ where: { ...scoped, date: { gte: w.current.dateStart, lt: w.current.dateEnd } }, select: { status: true, submissionDueAt: true, submissionSource: true } })),
    safe('callTargets', c.can('targets'), () => prisma.repTarget.findMany({ where: { tenantId, mrId: { in: c.ids }, month: w.current.from.slice(0, 7) } })),
    safe('salesTargets', c.can('sales_targets'), () => {
      const settings = readTargetSettings(c.user.tenant.settings), period = periodFor(settings.periodType, w.current.start, settings.fiscalStartMonth);
      return prisma.salesTarget.findMany({ where: { tenantId, repId: { in: c.selected.filter(p => p.role === 'mr').map(p => p.id) }, periodType: period.type, periodKey: period.key } }).then(rows => ({ rows, period }));
    }),
    safe('secondaryOrders', c.can('secondary_orders'), () => prisma.secondaryOrder.findMany({ where: { ...scoped, orderDate: { gte: w.previous.start, lt: w.current.end }, ...achievementStatusFilter }, select: { repId: true, orderDate: true, totalValue: true } })),
    safe('primaryOrders', c.can('orders'), () => prisma.order.groupBy({ by:['orderDate'], where: { ...scoped, orderDate: { gte: w.previous.start, lt: w.current.end }, status: { notIn: ['draft', 'cancelled'] }, approvalStatus: { notIn: ['rejected', 'returned'] } }, _sum:{totalValue:true}, _count:{_all:true} })),
    safe('plannedCompletion', c.can('tour_plan'), () => approvedDays(c, w.current.from, w.current.to)),
    safe('headquarterSetup', c.admin && c.can('territories'), () => prisma.territory.count({ where: { tenantId, isActive: true, readiness: { not: 'ready' } } })),
  ]);
  const current = visits?.filter(v => v.scheduledAt >= w.current.start && v.scheduledAt < w.current.end) ?? [];
  const previous = visits?.filter(v => v.scheduledAt >= w.previous.start && v.scheduledAt < w.previous.end) ?? [];
  const completedByDay = new Map<string, Set<string>>();
  for (const v of current) {
    const key = `${v.repId}:${dateKey(v.scheduledAt, c.timezone)}`;
    const clients = completedByDay.get(key) ?? new Set<string>();
    const client = visitKey(v); if (client) clients.add(client); completedByDay.set(key, clients);
  }
  let planned = 0, fulfilled = 0;
  for (const day of plans?.days ?? []) {
    if (day.workType !== 'field') continue;
    const keys = dayKeys(day, c.can); planned += keys.length;
    const completed = completedByDay.get(`${day.repId}:${day.date}`);
    fulfilled += keys.filter(key => completed?.has(key)).length;
  }
  const clientKeys = universe ? new Set(universe.map(p => `${p.type}:${p.id}`)) : null;
  const currentKeys = new Set(current.map(visitKey).filter(Boolean));
  const filterActive = !!(c.query.territoryId || c.query.routeId || c.query.areaId || c.query.clientType || c.query.category);
  const filteredCalls = filterActive ? current.filter(v => clientKeys?.has(visitKey(v)!)) : current;
  const byType = Object.keys(modules).filter(t => c.can(modules[t as keyof typeof modules])).map(type => {
    const assigned = universe?.filter(p => p.type === type) ?? [];
    const covered = assigned.filter(p => currentKeys.has(`${type}:${p.id}`)).length;
    return { type, assigned: universe === null ? null : assigned.length, covered: visits === null || universe === null ? null : covered,
      percent: assigned.length && visits ? Math.round(covered / assigned.length * 100) : null };
  });
  const targetRows = callTargets?.filter(t => t.visitTarget > 0) ?? [];
  const targetIds = new Set(targetRows.map(t => t.mrId)), callTarget = targetRows.reduce((n, t) => n + t.visitTarget, 0);
  const monthly = ['month', 'last_month'].includes(w.kind);
  const targetActual = current.filter(v => targetIds.has(v.repId)).length;
  const eligibleSales = salesTargets?.rows.filter(t => Number(t.amount) > 0) ?? [], saleIds = new Set(eligibleSales.map(t => t.repId));
  const targetPeriod = salesTargets?.period;
  const targetSales = targetPeriod && orders ? await safe('salesAchievement', true, () => prisma.secondaryOrder.aggregate({ where: { tenantId, repId: { in: [...saleIds] }, orderDate: { gte: targetPeriod.start, lt: new Date(Math.min(targetPeriod.end.getTime(), c.now.getTime())) }, ...achievementStatusFilter }, _sum: { totalValue: true } })) : null;
  const salesValue = orders?.filter(o => o.orderDate >= w.current.start && o.orderDate < w.current.end).reduce((n, o) => n + Number(o.totalValue), 0) ?? null;
  const previousSales = orders?.filter(o => o.orderDate >= w.previous.start && o.orderDate < w.previous.end).reduce((n, o) => n + Number(o.totalValue), 0) ?? null;
  const series = new Map<string, number>();
  for (let d = w.current.dateStart.getTime(); d < w.current.dateEnd.getTime(); d += 86400000) series.set(new Date(d).toISOString().slice(0, 10), 0);
  for (const v of current) { const key = dateKey(v.scheduledAt, c.timezone); series.set(key, (series.get(key) ?? 0) + 1); }
  const plannedSeries = new Map([...series.keys()].map(key => [key, 0]));
  for (const day of plans?.days ?? []) if (day.workType === 'field') plannedSeries.set(day.date, (plannedSeries.get(day.date) ?? 0) + dayKeys(day, c.can).length);
  const salesSeries = [...series.keys()].map(date => ({ date, primary: primary === null ? null : 0 as number | null, secondary: orders === null ? null : 0 as number | null }));
  const salesDays = new Map(salesSeries.map(row => [row.date, row]));
  for (const row of primary ?? []) { if (row.orderDate < w.current.start || row.orderDate >= w.current.end) continue; const bucket = salesDays.get(dateKey(row.orderDate, c.timezone)); if (bucket && bucket.primary !== null) bucket.primary += Number(row._sum.totalValue ?? 0); }
  for (const row of orders ?? []) { const bucket = salesDays.get(dateKey(row.orderDate, c.timezone)); if (bucket && bucket.secondary !== null) bucket.secondary += Number(row.totalValue); }
  const covered = universe?.filter(p => currentKeys.has(`${p.type}:${p.id}`)).length ?? null;
  const coaching: Array<{ text: string; positive: boolean; path: string }> = [];
  if (universe && visits && covered !== null && universe.length > covered) coaching.push({ text: `${universe.length - covered} assigned clients have not been visited in this period.`, positive: false, path: '/coverage' });
  if (visits && current.length > previous.length) coaching.push({ text: `Completed calls increased by ${current.length - previous.length} against the comparable period.`, positive: true, path: '/visits' });
  if (visits && previous.length > current.length) coaching.push({ text: `${previous.length - current.length} fewer completed calls than the comparable period. Review the call trend.`, positive: false, path: '/visits' });
  const draft = dcrs?.filter(d => ['draft', 'rejected'].includes(d.status)).length;
  if (draft) coaching.push({ text: `${draft} reports in this period need attention.`, positive: false, path: '/dcr' });
  if (universe?.length && covered === universe.length) coaching.push({ text: 'Every client in the current assigned universe was reached in this period.', positive: true, path: '/coverage' });
  const saleTarget = eligibleSales.reduce((n, t) => n + Number(t.amount), 0), achieved = targetSales ? Number(targetSales._sum.totalValue ?? 0) : null;
  if (saleTarget > 0 && achieved !== null) coaching.push({ text: achieved >= saleTarget ? 'The configured secondary-sales target has been reached.' : `₹${Math.round(saleTarget - achieved).toLocaleString('en-IN')} remains against the configured secondary-sales target (${targetPeriod!.label}).`, positive: achieved >= saleTarget, path: '/sales-targets' });
  const extras = c.query.section === 'operations' ? null : await dashboardExtras(c, unavailable);
  const failed = (...keys: string[]) => keys.some(key => unavailable.includes(key));
  return { ...meta(c), unavailable, sectionStates: {
    calls: dashboardSectionState(c.can('visits'), failed('calls')),
    reach: dashboardSectionState(c.can('visits'), failed('calls')),
    coverage: dashboardSectionState(c.can('coverage') && c.can('visits'), failed('coverage', 'calls'), (universe?.length ?? 0) > 0),
    dcr: dashboardSectionState(c.can('dcr'), failed('dcr')),
    callTarget: dashboardSectionState(c.can('targets') && c.can('visits'), failed('callTargets', 'calls'), targetRows.length > 0, monthly),
    salesTarget: dashboardSectionState(c.can('sales_targets') && c.can('secondary_orders'), failed('salesTargets', 'salesAchievement', 'secondaryOrders'), eligibleSales.length > 0, !!targetPeriod && periodFor(readTargetSettings(c.user.tenant.settings).periodType, new Date(w.current.end.getTime()-1), readTargetSettings(c.user.tenant.settings).fiscalStartMonth).key === targetPeriod.key),
    plannedCompletion: dashboardSectionState(c.can('tour_plan') && c.can('visits'), failed('plannedCompletion', 'calls') || !!plans?.invalid, planned > 0),
    sales: dashboardSectionState(c.can('orders') || c.can('secondary_orders'), failed('primaryOrders', 'secondaryOrders')),
    primaryOrders: dashboardSectionState(c.can('orders'), failed('primaryOrders')),
    secondaryOrders: dashboardSectionState(c.can('secondary_orders'), failed('secondaryOrders')),
    engagement: dashboardSectionState(c.can('detailing') || c.can('rcpa'), failed('engagement')),
  },
    calls: visits === null ? null : comparison(current.length, previous.length), reach: visits === null ? null : currentKeys.size,
    series: visits === null ? null : [...series].map(([date, value]) => ({ date, value })),
    plannedSeries: plans === null || plans.invalid ? null : [...plannedSeries].map(([date, value]) => ({ date, value })),
    salesSeries: c.can('orders') || c.can('secondary_orders') ? salesSeries : null,
    plannedCompletion: plans === null || plans.invalid || visits === null ? null : { planned, completed: fulfilled, additional: Math.max(0, current.length - fulfilled), percent: planned ? Math.round(fulfilled / planned * 100) : null },
    callTarget: callTargets === null ? { reason: 'Call targets unavailable or not permitted', target: null, actual: null, configured: null, percent: null } : !monthly ? { reason: 'Call targets apply to complete calendar months or month-to-date', target: null, actual: null, configured: targetRows.length, percent: null } : { target: callTarget || null, actual: visits && callTarget ? targetActual : null, configured: targetRows.length, percent: visits && callTarget ? Math.round(targetActual / callTarget * 1000) / 10 : null },
    salesTarget: { target: saleTarget || null, actual: achieved, configured: salesTargets === null ? null : eligibleSales.length, percent: saleTarget > 0 && achieved !== null ? Math.round(achieved / saleTarget * 1000) / 10 : null, period: targetPeriod ?? null },
    exceptions: c.admin ? { headquartersAwaitingSetup: setup, clientsAwaitingLocation: universe?.filter(p => !p.locationReady).length ?? null, missingCallTargets: callTargets === null ? null : c.selected.filter(p => dashboardEmployeeActive(p) && !targetIds.has(p.id)).length, missingSalesTargets: salesTargets === null ? null : c.selected.filter(p => dashboardEmployeeActive(p) && p.role === 'mr' && !saleIds.has(p.id)).length } : null,
    secondaryOrders: salesValue === null || previousSales === null ? null : comparison(salesValue, previousSales),
    primaryOrders: primary ? { count: primary.filter(r=>r.orderDate>=w.current.start&&r.orderDate<w.current.end).reduce((sum,row)=>sum+row._count._all,0), value: primary.filter(r=>r.orderDate>=w.current.start&&r.orderDate<w.current.end).reduce((sum, row) => sum + Number(row._sum.totalValue ?? 0), 0) } : null,
    primaryComparison: primary === null ? null : comparison(primary.filter(r=>r.orderDate>=w.current.start&&r.orderDate<w.current.end).reduce((sum,r)=>sum+Number(r._sum.totalValue??0),0), primary.filter(r=>r.orderDate>=w.previous.start&&r.orderDate<w.previous.end).reduce((sum,r)=>sum+Number(r._sum.totalValue??0),0)),
    coverage: universe === null || visits === null ? null : { assigned: universe.length, covered, percent: universe.length ? Math.round(covered! / universe.length * 100) : null, byType,
      calls: filteredCalls.length, missingLocation: universe.filter(p => !p.locationReady).length, basis: 'Current assigned client universe; client placement filters apply only here',
      byCategory: ['A', 'B', 'C'].map(category => { const group = universe.filter(p => p.type === 'doctor' && p.tier === category); return { category, assigned: group.length, covered: group.filter(p => currentKeys.has(`doctor:${p.id}`)).length }; }) },
    dcr: dcrs === null ? null : { statuses: Object.fromEntries(['draft', 'submitted', 'approved', 'rejected', 'not_required'].map(s => [s, dcrs.filter(d => d.status === s).length])),
      overdue: dcrs.filter(d => ['draft', 'rejected'].includes(d.status) && d.submissionDueAt && d.submissionDueAt < c.now).length,
      automatic: dcrs.filter(d => d.submissionSource === 'automatic').length },
    coaching: [...coaching.filter(x => !x.positive).slice(0, 3), ...coaching.filter(x => x.positive).slice(0, 3)],
    extras,
  };
}

async function breakdown(c: Context) {
  const w = c.period, tenantId = c.actor.tenantId;
  const settings = readTargetSettings(c.user.tenant.settings), targetPeriod = periodFor(settings.periodType, w.current.start, settings.fiscalStartMonth);
  const [visits, universe, targets, sales, dcrs, plans] = await Promise.all([
    activity(c), c.can('coverage') && c.can('visits') ? clients(c) : null,
    c.can('sales_targets') ? prisma.salesTarget.findMany({ where: { tenantId, repId: { in: c.selected.filter(p => p.role === 'mr').map(p => p.id) }, periodType: targetPeriod.type, periodKey: targetPeriod.key } }) : null,
    c.can('sales_targets') && c.can('secondary_orders') ? prisma.secondaryOrder.groupBy({ by: ['repId'], where: { tenantId, repId: { in: c.ids }, orderDate: { gte: targetPeriod.start, lt: new Date(Math.min(targetPeriod.end.getTime(), c.now.getTime())) }, ...achievementStatusFilter }, _sum: { totalValue: true } }) : null,
    c.can('dcr') ? prisma.dcr.groupBy({ by: ['repId'], where: { tenantId, repId: { in: c.ids }, status: 'submitted' }, _count: { _all: true } }) : null,
    c.can('tour_plan') ? approvedDays(c, w.current.from, w.current.to) : null,
  ]);
  const current = visits?.filter(v => v.scheduledAt >= w.current.start && v.scheduledAt < w.current.end) ?? [];
  const workforce=dashboardWorkforce(c.selected), activeIds=new Set(workforce.map(p=>p.id));
  const roots = workforce.filter(p => !activeIds.has(p.managerId ?? ''));
  const subjects = c.query.group === 'branches' ? roots : workforce;
  const rows = subjects.map(p => {
    const members = c.query.group === 'branches' ? branchMembers(p.id, c.selected) : [p.id];
    const actual = current.filter(v => members.includes(v.repId));
    const assignedHqs = new Set(c.selected.filter(u => members.includes(u.id) && dashboardEmployeeActive(u)).flatMap(u => [...u.territoryAssignments.map(a => a.territoryId), ...(u.territoryId ? [u.territoryId] : [])]));
    const assigned = universe?.filter(u => u.territoryId && assignedHqs.has(u.territoryId));
    const reached = new Set(actual.map(visitKey).filter(Boolean));
    const covered = assigned?.filter(u => reached.has(`${u.type}:${u.id}`)).length ?? null;
    const eligible = targets?.filter(t => members.includes(t.repId) && Number(t.amount) > 0) ?? [];
    const target = eligible.reduce((n, t) => n + Number(t.amount), 0);
    const actualSales = sales?.filter(s => eligible.some(t => t.repId === s.repId)).reduce((n, s) => n + Number(s._sum.totalValue ?? 0), 0) ?? null;
    return { id: p.id, name: p.name, designation: p.designation, active: dashboardEmployeeActive(p), headcount: c.selected.filter(u => members.includes(u.id) && dashboardEmployeeActive(u)).length,
      hasReportees: dashboardWorkforce(c.people).some(child => child.managerId === p.id),
      calls: visits === null ? null : actual.length,
      plannedCalls: plans === null || plans.invalid ? null : plans.days.filter(day => members.includes(day.repId) && day.workType === 'field').reduce((sum, day) => sum + dayKeys(day, c.can).length, 0),
      reach: visits === null ? null : reached.size, headquarter: primaryTerritory(p).name,
      coverage: visits && assigned ? { covered, assigned: assigned.length, percent: assigned.length ? Math.round(covered! / assigned.length * 100) : null } : null,
      target: target || null, achieved: actualSales, targetPeriod: targetPeriod.label, configured: eligible.length,
      awaitingDcrReview: dcrs?.filter(d => members.includes(d.repId)).reduce((n, d) => n + d._count._all, 0) ?? null };
  }).filter(p => p.name.toLowerCase().includes(c.query.search.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  if (c.query.section === 'sales') {
    const sales=await dashboardSales(c), byId=new Map(rows.map(row=>[row.id,row]));
    return {...meta(c), ...sales.comparison, items:sales.comparison.items.map(row=>({...byId.get(row.id),...row})), sectionStates:sales.sectionStates};
  }
  return { ...meta(c), items: rows.slice((c.query.page - 1) * 50, c.query.page * 50), total: rows.length, page: c.query.page, limit: 50 };
}

async function dashboardExtras(c: Context, unavailable: string[]) {
  const tenantId = c.actor.tenantId, win = c.period.current, scoped = { tenantId, repId: { in: c.ids } };
  try {
    if (c.query.section === 'sales') return { sales: await dashboardSales(c), basis: 'Eligible primary and secondary order values remain separate.' };
    if (c.query.section === 'engagement') {
      const [sessions, rcpa, planned] = await Promise.all([
        c.can('detailing') ? prisma.detailingSession.findMany({ where: { ...scoped, OR: [{ visitId: null, occurredAt: { gte: win.start, lt: win.end } }, { visit: { scheduledAt: { gte: win.start, lt: win.end } } }] }, select: { repId: true, assetId: true, targetType: true, doctorId: true, chemistId: true, stockistId: true, farmId: true, status: true, source: true, occurredAt: true, secondsViewed: true, visit: { select: { scheduledAt: true } } }, orderBy: { occurredAt: 'asc' } }) : null,
        c.can('rcpa') ? prisma.rcpaEntry.count({ where: { ...scoped, createdAt: { gte: win.start, lt: win.end } } }) : null,
        c.can('detailing') && c.can('tour_plan') ? approvedDays(c, win.from, win.to) : null,
      ]);
      const plannedKeys = new Set(planned?.days.flatMap(d => d.detailings.filter(x => c.can(modules[x.targetType])).map(x => `${d.repId}:${d.date}:${x.targetType}:${x.targetId}:${x.assetId}`)) ?? []);
      const fulfilled = new Set<string>(); let presented = 0, skipped = 0, additional = 0, repeated = 0, standalone = 0;
      const groups = new Map<string, { status: string; source: string; _count: { _all: number }; _sum: { secondsViewed: number } }>();
      for (const session of sessions ?? []) {
        const key = visitKey(session); if (!key || !c.can(modules[session.targetType as keyof typeof modules] ?? 'none')) continue;
        const groupKey = `${session.source}:${session.status}`;
        const group = groups.get(groupKey) ?? { status: session.status, source: session.source, _count: { _all: 0 }, _sum: { secondsViewed: 0 } };
        group._count._all++; if (session.status === 'presented') group._sum.secondsViewed += session.secondsViewed; groups.set(groupKey, group);
        if (!session.visit) { if (session.status === 'presented') standalone++; continue; }
        const planKey = `${session.repId}:${dateKey(session.visit.scheduledAt, c.timezone)}:${key}:${session.assetId}`;
        if (plannedKeys.has(planKey) && !fulfilled.has(planKey)) { fulfilled.add(planKey); if (session.status === 'presented') presented++; else skipped++; }
        else if (session.status === 'presented') { if (fulfilled.has(planKey)) repeated++; else additional++; }
      }
      return { sessions: sessions === null ? null : [...groups.values()], rcpa,
        detailing: planned === null || planned.invalid || sessions === null ? null : { planned: plannedKeys.size, presented, skipped, unresolved: plannedKeys.size - fulfilled.size, additional, repeated, standalone },
        basis: 'Visit-linked activity uses the visit work date; standalone uses occurredAt. Skips do not count as engagement.' };
    }
    if (c.query.section === 'inventory') {
      const hqIds = c.headquarters.map(h => h.id);
      const [stock, reservations, issued, reports, batches, pending] = await Promise.all([
        c.can('samples') ? prisma.territorySampleStock.findMany({ where: { tenantId, territoryId: { in: hqIds } }, include: { product: { select: { name: true, ...UNIT_SELECT } }, batch: { select: { expiryDate: true } } } }) : null,
        c.can('samples') ? prisma.samplePlan.findMany({ where: { tenantId, territoryId: { in: hqIds }, repId: { in: c.ids }, fulfilledAt: null, plannedDate: { gte: win.dateStart, lt: win.dateEnd }, OR: [{ tourPlanId: null }, { tourPlan: { status: 'approved' } }] }, select: { productId: true, plannedQty: true, unitSnapshot: true, product: { select: { name: true } } } }) : null,
        c.can('samples') ? prisma.sample.findMany({ where: { tenantId, visit: { repId: { in: c.ids }, status: 'completed', scheduledAt: { gte: win.start, lt: win.end } } }, select: { productId: true, quantity: true, unitSnapshot: true, product: { select: { name: true } }, visit: { select: { repId: true, scheduledAt: true } } } }) : null,
        c.can('samples') && c.can('dcr') ? prisma.dcr.findMany({ where: { ...scoped, status: 'approved', date: { gte: win.dateStart, lt: win.dateEnd } }, select: { repId: true, date: true } }) : null,
        c.can('inventory') ? prisma.productBatch.findMany({ where: { tenantId, availableQty: { gt: 0 }, expiryDate: { lte: new Date(c.now.getTime() + 90 * 86400000) } }, select: { id: true, batchNo: true, expiryDate: true, availableQty: true, unitSnapshot: true, product: { select: { name: true } } }, orderBy: { expiryDate: 'asc' } }) : null,
        c.can('stock_requests') ? prisma.stockRequestMovement.groupBy({ by: ['state'], where: { tenantId, request: { territoryId: { in: hqIds }, OR: [{ createdById: { in: c.ids } }, { requestedForUserId: { in: c.ids } }] } }, _count: { _all: true } }) : null,
      ]);
      const approved = new Set(reports?.map(r => `${r.repId}:${r.date.toISOString().slice(0, 10)}`) ?? []);
      const movements = new Map<string, { name: string; unit: ReturnType<typeof unitMetadata>; reserved: number; issued: number; approved: number | null }>();
      const rowFor = (productId: string, name: string, snapshot: unknown) => {
        const unit = unitMetadata((snapshot ?? {}) as UnitMetadata), key = `${productId}:${JSON.stringify(unit)}`;
        let row = movements.get(key); if (!row) { row = { name, unit, reserved: 0, issued: 0, approved: reports === null ? null : 0 }; movements.set(key, row); } return row;
      };
      for (const r of reservations ?? []) rowFor(r.productId, r.product.name, r.unitSnapshot).reserved += r.plannedQty;
      for (const r of issued ?? []) { const row = rowFor(r.productId, r.product.name, r.unitSnapshot); row.issued += r.quantity; if (row.approved !== null && approved.has(`${r.visit.repId}:${dateKey(r.visit.scheduledAt, c.timezone)}`)) row.approved += r.quantity; }
      return { stock: stock?.map(s => ({ ...s, quantityLabel: quantityText(s.onHand, s.product) })) ?? null,
        samples: [...movements.values()].map(r => ({ ...r, reservedLabel: quantityText(r.reserved, r.unit), issuedLabel: quantityText(r.issued, r.unit), approvedLabel: r.approved === null ? 'Unavailable' : quantityText(r.approved, r.unit) })),
        expiring: batches?.map(b => ({ ...b, quantityLabel: quantityText(b.availableQty, (b.unitSnapshot ?? {}) as UnitMetadata) })) ?? null, pending,
        basis: 'Current stock and expiry exposure; reservations and issued/approved samples use the selected period. Historical quantities use their saved unit definitions.' };
    }
    return { basis: 'Primary and secondary orders remain separate. Target achievement uses existing secondary-sales rules.' };
  } catch { unavailable.push(c.query.section); return null; }
}
