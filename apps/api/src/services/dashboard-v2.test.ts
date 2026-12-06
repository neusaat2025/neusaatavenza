import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => {
  const db: Record<string, Record<string, ReturnType<typeof vi.fn>>> = {};
  for (const table of ['user', 'orgUnit', 'territory', 'tourPlan', 'approvedTourPlanRevision', 'visit', 'fieldDaySession', 'dcr', 'dcrRevision', 'repTarget', 'salesTarget', 'secondaryOrder', 'order', 'doctor', 'chemist', 'stockist', 'farm', 'tourPlanAmendment', 'expense', 'clientChangeRequest', 'stockRequest', 'detailingSession', 'rcpaEntry']) {
    db[table] = Object.fromEntries(['findFirst', 'findMany', 'aggregate', 'count', 'groupBy'].map(method => [method, vi.fn()]));
  }
  return { db, visible: vi.fn(), hqs: vi.fn(), access: vi.fn(), get: vi.fn(), set: vi.fn() };
});
vi.mock('../db.js', () => ({ prisma: f.db }));
vi.mock('../queues.js', () => ({ redis: { get: f.get, setex: f.set } }));
vi.mock('../lib/access-control.js', () => ({ visibleRepIds: f.visible, operationalTerritories: f.hqs }));
vi.mock('../routes/rbac.js', () => ({ resolveUserAccess: f.access, accessAtLeast: (level: string | undefined, minimum: string) => ['none', 'read', 'write', 'full'].indexOf(level ?? 'none') >= ['none', 'read', 'write', 'full'].indexOf(minimum) }));
vi.mock('./stock-requests.service.js', () => ({ actorFor: vi.fn(), allowedActions: vi.fn(), scopeWhere: vi.fn() }));
vi.mock('./reporting-approval.service.js', () => ({ reportingApprovalSubjectsForModules: async () => ({}) }));
vi.mock('./sales-target.service.js', () => ({ achievementStatusFilter: { status: { in: ['submitted', 'delivered'] } }, primaryTerritory: (u: { territoryId: string | null; territory: { name: string } | null }) => ({ id: u.territoryId, name: u.territory?.name ?? 'Unassigned' }), readTargetSettings: () => ({ periodType: 'monthly', fiscalStartMonth: 4 }) }));
import { dashboardContext, dashboardQuery, dashboardRead, roleDashboardEnabled, dashboardSectionState } from './dashboard-v2.js';
import { sourceHash } from './payroll/source-contract.js';
import { dashboardSales } from './dashboard-sales.js';
import { dashboardPeriod } from './dashboard-period.js';

const auth = { sub: 'manager', tenantId: 'tenant', role: 'manager' as const };
const employee = (id: string, role = 'mr', managerId: string | null = 'manager') => ({ id, name: id, role, managerId, designation: null, departmentName: null, accountStatus: 'ACTIVE', territoryId: 'hq', territory: { id: 'hq', name: 'HQ' }, territoryAssignments: [] });
beforeEach(() => {
  vi.resetAllMocks();
  for (const methods of Object.values(f.db)) {
    methods.findMany!.mockResolvedValue([]); methods.groupBy!.mockResolvedValue([]); methods.findFirst!.mockResolvedValue(null); methods.count!.mockResolvedValue(0);
    methods.aggregate!.mockResolvedValue({ _count: { _all: 0 }, _min: { createdAt: null }, _sum: { totalValue: 0 } });
  }
  f.get.mockResolvedValue(null); f.set.mockResolvedValue('OK');
  f.access.mockResolvedValue({ workspace: 'standard', permissions: { dashboard: 'read', visits: 'read', doctors: 'read', coverage: 'read', dcr: 'read', tour_plan: 'read', targets: 'read', sales_targets: 'read', secondary_orders: 'read', orders: 'read' } });
  f.db.user!.findFirst!.mockResolvedValue({ ...employee('manager', 'manager'), tenant: { settings: { features: { roleDashboards: true } }, accessScopeRevision: 1 } });
  f.db.user!.findMany!.mockImplementation(async ({ where }: { where: { id?: { in: string[] } } }) => [employee('manager', 'manager', null), employee('junior', 'manager'), employee('rep', 'mr', 'junior')].filter(p => !where.id || where.id.in.includes(p.id)));
  f.visible.mockResolvedValue(['junior', 'rep']); f.hqs.mockResolvedValue([{ id: 'hq', name: 'HQ' }]);
  f.db.territory!.findMany!.mockResolvedValue([{ id: 'hq', headquarterOrgUnitId: 'root' }]);
});
async function context(input: Record<string, unknown> = {}) { const c = await dashboardContext(auth, dashboardQuery.parse(input)); if (!c) throw new Error('Unexpected disabled dashboard'); return c; }
describe('role dashboard security and calculations', () => {
  it('hides HRMS-inactive people from workforce, filters and comparisons while retaining historical sales', async () => {
    const former={...employee('former','manager'),hrmsEmployeeId:'hrms-former',hrmsStatus:'inactive'};
    f.db.user!.findMany!.mockResolvedValue([former,employee('rep','mr','former')]);
    const c=await context();
    f.db.secondaryOrder!.groupBy!.mockResolvedValue([{repId:'former',orderDate:c.period.current.start,customerType:'doctor',_sum:{totalValue:100},_count:{_all:1}}]);
    const overview=await dashboardRead(c,'overview') as any;
    expect(overview.today.activeEmployees).toBe(1);
    expect(overview.options.employees.map((p:any)=>p.id)).toEqual(['rep']);
    expect(overview.options.teams).toEqual([]);
    const breakdown=await dashboardRead(c,'breakdown') as any;
    expect(breakdown.items.map((p:any)=>p.id)).toEqual(['rep']);
    const sales=await dashboardSales({...c,query:{...c.query,group:'branches'}});
    expect(sales.comparison.items.map(p=>p.id)).toEqual(['rep']);
    expect(sales.secondary?.current).toBe(100);
    expect(c.ids).toContain('former');
  });
  it('does not reuse a cached roster after HRMS deactivation',async()=>{
    f.db.user!.findMany!.mockResolvedValue([{...employee('rep'),hrmsEmployeeId:'hrms-rep',hrmsStatus:'active'}]);
    await dashboardRead(await context(),'overview');
    const first=f.set.mock.calls.at(-1)![0];
    f.db.user!.findMany!.mockResolvedValue([{...employee('rep'),hrmsEmployeeId:'hrms-rep',hrmsStatus:'inactive'}]);
    await dashboardRead(await context(),'overview');
    expect(f.set.mock.calls.at(-1)![0]).not.toBe(first);
  });
  it('extends sales breakdown rows without removing legacy call fields', async () => {
    const result=await dashboardRead(await context({section:'sales'}),'breakdown') as any;
    expect(result.items[0]).toMatchObject({calls:0,reach:0,plannedCalls:0,value:0,orderCount:0});
    expect(result.items[0]).toHaveProperty('targetPeriod');
  });
  it('retains additional previous-period days when complete months differ in length', async () => {
    const now=new Date('2026-03-15T06:00:00Z');
    const c={...await context({section:'sales',period:'last_month'}),now,period:dashboardPeriod('last_month',now,'Asia/Kolkata')};
    f.db.secondaryOrder!.groupBy!.mockResolvedValue([
      {repId:'rep',orderDate:new Date('2026-01-31T04:00:00Z'),customerType:'doctor',_sum:{totalValue:120},_count:{_all:1}},
      {repId:'rep',orderDate:new Date('2026-02-28T04:00:00Z'),customerType:'doctor',_sum:{totalValue:40},_count:{_all:1}},
    ]);
    const sales=await dashboardSales(c), series=sales.secondary!.series;
    expect(sales.secondary).toMatchObject({current:40,previous:120});
    expect(series.current).toHaveLength(28);expect(series.previous).toHaveLength(31);
    expect(series.alignedPrevious.reduce((sum,r)=>sum+(r.value??0),0)+series.previousRemainder.reduce((sum,r)=>sum+r.value,0)).toBe(120);
    expect(series.previousRemainder.at(-1)).toEqual({date:'2026-01-31',value:120});
  });
  it('compares eligible sales periods and keeps primary, secondary and order counts separate', async () => {
    const c = await context({ section:'sales' });
    f.db.order!.groupBy!.mockResolvedValue([{repId:'junior',orderDate:c.period.current.start,_sum:{totalValue:80.25},_count:{_all:2}}]);
    f.db.secondaryOrder!.groupBy!.mockResolvedValue([
      {repId:'rep',orderDate:c.period.current.start,customerType:'doctor',_sum:{totalValue:45.5},_count:{_all:3}},
      {repId:'rep',orderDate:c.period.previous.start,customerType:'chemist',_sum:{totalValue:20.25},_count:{_all:1}},
    ]);
    const sales = await dashboardSales(c);
    expect(sales.primary).toMatchObject({current:80.25,count:2,averageOrderValue:40.13});
    expect(sales.secondary).toMatchObject({current:45.5,previous:20.25,change:25.25,count:3});
    expect(sales.secondary!.series.current.reduce((sum,r)=>sum+r.value,0)).toBe(45.5);
    expect(sales.customerMix).toEqual([{type:'doctor',value:45.5,count:3}]);
    expect(f.db.secondaryOrder!.groupBy!.mock.calls[0]![0].where.repId.in).toEqual(['junior','rep']);
    expect(f.db.secondaryOrder!.groupBy!.mock.calls[0]![0].where.status.in).toContain('submitted');
  });
  it('excludes untargeted manager sales from achievement and counts each branch member once', async () => {
    const c = await context({section:'sales',group:'branches'});
    f.db.salesTarget!.findMany!.mockResolvedValue([{repId:'rep',amount:100}]);
    f.db.secondaryOrder!.groupBy!.mockResolvedValue([
      {repId:'rep',orderDate:c.period.current.start,customerType:'doctor',_sum:{totalValue:30},_count:{_all:1}},
      {repId:'junior',orderDate:c.period.current.start,customerType:null,_sum:{totalValue:70},_count:{_all:1}},
    ]);
    const sales = await dashboardSales(c);
    expect(sales.secondary!.current).toBe(100);
    expect(sales.target).toMatchObject({state:'available',amount:100,actual:30,percent:30,untargetedValue:70});
    expect(sales.target.cumulativeSeries!.at(-1)!.value).toBe(30);
    expect(sales.comparison.items).toHaveLength(1);
    expect(sales.comparison.items[0]).toMatchObject({value:100,achieved:30,target:100,headcount:2});
    expect(sales.customerMix).toContainEqual({type:'unknown',value:70,count:1});
  });
  it('suppresses incompatible target periods instead of prorating a target', async () => {
    const c=await context({section:'sales',period:'custom',from:'2026-01-01',to:'2026-02-28'});
    const sales=await dashboardSales(c);
    expect(sales.target.state).toBe('not_applicable'); expect(sales.target.actual).toBeNull();
    expect(f.db.salesTarget!.findMany).not.toHaveBeenCalled();
    expect(sales.secondary!.current).toBe(0);
  });
  it('sorts the complete scoped sales comparison before pagination', async () => {
    const c=await context({section:'sales',sort:'value',page:2});
    const people=Array.from({length:55},(_,i)=>employee(`rep${String(i).padStart(2,'0')}`));
    f.db.secondaryOrder!.groupBy!.mockResolvedValue(people.map((p,i)=>({repId:p.id,orderDate:c.period.current.start,customerType:'doctor',_sum:{totalValue:i},_count:{_all:1}})));
    const sales=await dashboardSales({...c,selected:people,people,ids:people.map(p=>p.id)} as any);
    expect(sales.comparison.total).toBe(55); expect(sales.comparison.items).toHaveLength(5);
    expect(sales.comparison.items[0]!.value).toBe(4);
  });
  it('keeps failures unavailable and never queries forbidden sales modules', async () => {
    const c=await context({section:'sales'});
    f.db.secondaryOrder!.groupBy!.mockRejectedValue(new Error('temporary'));
    const sales=await dashboardSales({...c,can:(m)=>m==='secondary_orders'});
    expect(sales.primary).toBeNull(); expect(sales.secondary).toBeNull();
    expect(sales.sectionStates).toMatchObject({primary:'not_permitted',secondary:'temporarily_unavailable',target:'not_permitted'});
    expect(f.db.order!.groupBy).not.toHaveBeenCalled(); expect(f.db.salesTarget!.findMany).not.toHaveBeenCalled();
  });
  it('adds bounded personal stop previews without coordinates or invented appointment times', async () => {
    const c=await context({view:'self'}), date=c.period.current.to;
    const ids=Array.from({length:12},(_,i)=>`d${i}`);
    const snapshot={protocolVersion:3,days:[{date,workType:'field',doctorIds:ids,stops:ids.map(id=>({entityType:'doctor',entityId:id,name:`Doctor ${id}`,latitude:12,longitude:78,geofenceRadiusMeters:200}))}]};
    f.db.tourPlan!.findMany!.mockResolvedValue([{id:'plan',repId:'manager',approvedRevision:1}]);
    f.db.approvedTourPlanRevision!.findMany!.mockResolvedValue([{tourPlanId:'plan',revision:1,snapshot,payloadHash:sourceHash(snapshot)}]);
    f.db.visit!.findMany!.mockResolvedValue([{repId:'manager',doctorId:'d0',chemistId:null,stockistId:null,farmId:null}]);
    const result=await dashboardRead(c,'overview') as any;
    expect(result.today.stops.total).toBe(12);expect(result.today.stops.items).toHaveLength(8);
    expect(result.today.stops.items[0]).toMatchObject({name:'Doctor d0',status:'completed',sequence:1});
    expect(JSON.stringify(result.today.stops)).not.toMatch(/latitude|longitude/); expect(result.today.stops.items[0].appointmentTime).toBeNull();
  });
  it('retains separate exact monetary series and approved planned calls in overview comparisons', async () => {
    const c=await context(),date=c.period.current.from;
    const snapshot={protocolVersion:3,days:[{date,workType:'field',doctorIds:['d1','d2'],chemistIds:[],stockistIds:[],farmIds:[]}]};
    f.db.tourPlan!.findMany!.mockResolvedValue([{id:'plan',repId:'rep',approvedRevision:1}]);
    f.db.approvedTourPlanRevision!.findMany!.mockResolvedValue([{tourPlanId:'plan',revision:1,snapshot,payloadHash:sourceHash(snapshot)}]);
    f.db.order!.groupBy!.mockResolvedValue([{orderDate:c.period.current.start,_sum:{totalValue:80.25},_count:{_all:1}}]);
    f.db.secondaryOrder!.findMany!.mockResolvedValue([{repId:'rep',orderDate:c.period.current.start,totalValue:45.5}]);
    const result=await dashboardRead(c,'performance') as any;
    expect(result.primaryOrders).toEqual({count:1,value:80.25});
    expect(result.salesSeries.reduce((s:number,r:any)=>s+(r.primary??0),0)).toBe(80.25);
    expect(result.salesSeries.reduce((s:number,r:any)=>s+(r.secondary??0),0)).toBe(45.5);
    expect(result.plannedSeries.reduce((s:number,r:any)=>s+r.value,0)).toBe(2);
    const branches=await dashboardRead(await context({group:'branches'}),'breakdown') as any;
    expect(branches.items[0].plannedCalls).toBe(2);
  });
  it('shows recorded stop outcomes and appointment times without inventing attendance evidence', async () => {
    const c=await context({view:'self'}),date=c.period.current.to;
    const snapshot={protocolVersion:3,days:[{date,workType:'field',doctorIds:['d0']}]};
    f.db.tourPlan!.findMany!.mockResolvedValue([{id:'plan',repId:'manager',approvedRevision:1}]);
    f.db.approvedTourPlanRevision!.findMany!.mockResolvedValue([{tourPlanId:'plan',revision:1,snapshot,payloadHash:sourceHash(snapshot)}]);
    f.db.fieldDaySession!.findMany!.mockResolvedValue([{mrId:'manager',status:'active',stops:[{entityType:'doctor',entityId:'d0',status:'skipped',plannedStartAt:new Date(`${date}T04:45:00Z`),order:1}]}]);
    const result=await dashboardRead({...c,can:module=>module==='my_day'||c.can(module)},'overview') as any;
    expect(result.today.stops.items[0]).toMatchObject({status:'skipped',appointmentTime:'10:15'});
  });
  it('distinguishes denied, unavailable, unconfigured and inapplicable sections', () => {
    expect(dashboardSectionState(false, true)).toBe('not_permitted');
    expect(dashboardSectionState(true, true, false)).toBe('temporarily_unavailable');
    expect(dashboardSectionState(true, false, false)).toBe('not_configured');
    expect(dashboardSectionState(true, false, true, false)).toBe('not_applicable');
    expect(dashboardSectionState(true, false)).toBe('available');
  });
  it('returns additive states for empty authorised data and failed data', async () => {
    const result = await dashboardRead(await context(), 'performance') as any;
    expect(result.sectionStates.coverage).toBe('not_configured');
    expect(result.sectionStates.callTarget).toBe('not_configured');
    expect(result.sectionStates.calls).toBe('available');
    expect(result.calls.current).toBe(0);
    expect(result.sectionStates.engagement).toBe('not_permitted');
  });
  it('defaults off and leaves warehouse dashboards alone', async () => {
    expect(roleDashboardEnabled({})).toBe(false);
    f.access.mockResolvedValue({ workspace: 'warehouse', permissions: { dashboard: 'read' } });
    expect(await dashboardContext(auth, dashboardQuery.parse({}))).toBeNull();
  });
  it('keeps manager self work separate and includes intermediate managers', async () => {
    expect((await context()).ids).toEqual(['junior', 'rep']);
    expect((await context({ view: 'self' })).ids).toEqual(['manager']);
    expect((await context({ teamId: 'junior' })).ids).toEqual(['junior', 'rep']);
  });
  it('does not misclassify a manager with only one or no reportees', async () => {
    f.visible.mockResolvedValue(['rep']); expect((await context()).view).toBe('team');
    f.visible.mockResolvedValue([]); expect((await context()).ids).toEqual([]);
  });
  it('derives senior-manager presentation from reporting links, never designation or headcount', async () => {
    const senior = await dashboardRead(await context(), 'overview') as any;
    expect(senior.hierarchy.presentation).toBe('branches');
    f.db.user!.findMany!.mockResolvedValue([employee('rep')]);
    const ordinary = await dashboardRead(await context(), 'overview') as any;
    expect(ordinary.hierarchy.presentation).toBe('team');
    const self = await dashboardRead(await context({ view: 'self' }), 'overview') as any;
    expect(self.hierarchy.presentation).toBe('individual');
  });
  it('MD designation does not grant organisation access; admins retain tenant-scoped organisation data', async () => {
    f.db.user!.findFirst!.mockResolvedValue({ ...employee('manager', 'manager'), designation: 'Managing Director',
      tenant: { settings: { features: { roleDashboards: true } }, accessScopeRevision: 1 } });
    await expect(context({ view: 'organisation' })).rejects.toMatchObject({ statusCode: 403 });
    f.db.user!.findFirst!.mockResolvedValue({ ...employee('manager', 'admin'), designation: 'Managing Director',
      tenant: { settings: { features: { roleDashboards: true } }, accessScopeRevision: 1 } });
    f.visible.mockResolvedValue(null);
    const result = await dashboardRead(await context({ view: 'organisation' }), 'overview') as any;
    expect(result.hierarchy.presentation).toBe('organisation');
    expect(result.identity.designation).toBe('Managing Director');
    expect(f.db.user!.findMany!.mock.calls.at(-1)![0].where.tenantId).toBe('tenant');
  });
  it('summarises all workforce states before truncating the visible today list', async () => {
    const people = Array.from({ length: 61 }, (_, i) => employee(`rep${i}`));
    f.db.user!.findMany!.mockResolvedValue(people);
    f.visible.mockResolvedValue(people.map(p => p.id));
    const result = await dashboardRead(await context(), 'overview') as any;
    expect(result.today.total).toBe(61);
    expect(result.today.workforce).toHaveLength(50);
    expect(result.today.workforceStates.reduce((n: number, row: any) => n + row.count, 0)).toBe(61);
  });
  it('excludes inactive employees from daily on-duty counts without deleting their historical scope', async () => {
    f.db.user!.findMany!.mockResolvedValue([employee('rep'), { ...employee('junior', 'manager'), accountStatus: 'INACTIVE' }]);
    f.db.fieldDaySession!.findMany!.mockResolvedValue([{ mrId: 'rep', status: 'active' }, { mrId: 'junior', status: 'active' }]);
    const c = await context();
    // The attendance module controls access to these states.
    const result = await dashboardRead({ ...c, can: (module: string) => module === 'attendance' || c.can(module) }, 'overview') as any;
    expect(result.today.activeEmployees).toBe(1);
    expect(result.today.onDuty).toBe(1);
    expect(c.ids).toContain('junior');
  });
  it('rejects unrelated employees, wrong Headquarters and invalid Route parents', async () => {
    await expect(context({ employeeId: 'unrelated' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(context({ territoryId: 'outside' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(context({ routeId: 'outside' })).rejects.toMatchObject({ statusCode: 400 });
    expect(f.db.user!.findMany!.mock.calls[0]![0].where.tenantId).toBe('tenant');
  });
  it('rejects unauthorised views and invalid date windows', async () => {
    await expect(context({ view: 'organisation' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(context({ period: 'custom', from: '2026-02-30', to: '2026-03-01' })).rejects.toMatchObject({ statusCode: 400 });
  });
  it('retains null targets and unavailable sections instead of manufactured zeroes', async () => {
    f.db.visit!.findMany!.mockRejectedValue(new Error('temporary outage'));
    const result = await dashboardRead(await context(), 'performance') as any;
    expect(result.calls).toBeNull(); expect(result.unavailable).toContain('calls');
    expect(result.callTarget.target).toBeNull(); expect(result.salesTarget.target).toBeNull();
    expect(result.coaching.some((x: any) => x.text.includes('fewer'))).toBe(false);
  });
  it('counts completed activity, unique clients, and targeted employees without averaging percentages', async () => {
    const c = await context();
    const visit = (id: string, repId: string) => ({ id, repId, scheduledAt: c.period.current.start, doctorId: 'doctor', chemistId: null, stockistId: null, farmId: null });
    f.db.visit!.findMany!.mockResolvedValue([visit('a', 'junior'), visit('b', 'rep')]);
    f.db.doctor!.findMany!.mockResolvedValue([{ id: 'doctor', name: 'Doctor', territoryId: 'hq', orgUnitId: null, latitude: 1, longitude: 1, tier: 'A' }]);
    f.db.repTarget!.findMany!.mockResolvedValue([{ mrId: 'rep', visitTarget: 10 }]);
    const result = await dashboardRead(c, 'performance') as any;
    expect(result.calls.current).toBe(2); expect(result.reach).toBe(1);
    expect(result.coverage.percent).toBe(100); expect(result.callTarget.actual).toBe(1); expect(result.callTarget.percent).toBe(10);
    expect(f.db.visit!.findMany!.mock.calls[0]![0].where.status).toBe('completed');
  });
  it('derives today from verified approved snapshots and never from arbitrary visit counts', async () => {
    const c = await context(); const date = c.period.current.to;
    const snapshot = { protocolVersion: 3, days: [{ date, workType: 'field', doctorIds: ['d'], chemistIds: [], stockistIds: [], farmIds: [], detailings: [] }] };
    f.db.tourPlan!.findMany!.mockResolvedValue([{ id: 'plan', repId: 'rep', approvedRevision: 1 }]);
    f.db.approvedTourPlanRevision!.findMany!.mockResolvedValue([{ tourPlanId: 'plan', revision: 1, snapshot, payloadHash: sourceHash(snapshot) }]);
    f.db.visit!.findMany!.mockResolvedValue([{ repId: 'rep', doctorId: 'd', chemistId: null, stockistId: null, farmId: null }, { repId: 'rep', doctorId: 'walkin', chemistId: null, stockistId: null, farmId: null }]);
    const result = await dashboardRead(c, 'overview') as any;
    expect(result.today).toMatchObject({ planned: 1, completed: 2, plannedCompleted: 1, additional: 1 });
  });
  it('keeps branch totals complete when the breakdown is paginated', async () => {
    const c = await context();
    const result = await dashboardRead(c, 'breakdown') as any;
    expect(result.total).toBe(2); expect(result.limit).toBe(50);
  });
  it('does not expose client data from modules without permission', async () => {
    f.access.mockResolvedValue({ workspace: 'standard', permissions: { dashboard: 'read' } });
    const result = await dashboardRead(await context(), 'performance') as any;
    expect(result.calls).toBeNull(); expect(result.coverage).toBeNull();
    expect(f.db.visit!.findMany).not.toHaveBeenCalled(); expect(f.db.doctor!.findMany).not.toHaveBeenCalled();
  });
  it('uses the real per-model client status fields for coverage and branch queries', async () => {
    f.access.mockResolvedValue({ workspace: 'standard', permissions: {
      dashboard: 'read', visits: 'read', coverage: 'read', doctors: 'read', chemists: 'read', stockists: 'read', farms: 'read',
    } });
    for (const table of ['doctor', 'chemist', 'stockist', 'farm']) {
      f.db[table]!.findMany!.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        // Mirror Prisma's runtime validation, which a loose mock otherwise misses.
        if ('active' in where || (table === 'doctor' && 'isActive' in where)) throw new Error('Unknown status argument');
        if (table !== 'doctor') expect(where.isActive).toBe(true);
        return [];
      });
    }
    const result = await dashboardRead(await context(), 'performance') as any;
    expect(result.unavailable).not.toContain('coverage');
    expect(result.coverage.assigned).toBe(0);
    const branches = await dashboardRead(await context({ group: 'branches' }), 'breakdown') as any;
    expect(branches.total).toBe(1);
    for (const table of ['doctor', 'chemist', 'stockist', 'farm']) {
      expect(f.db[table]!.findMany).toHaveBeenCalledTimes(2);
    }
  });
  it('treats a corrupt approval snapshot as unavailable instead of additional unplanned calls', async () => {
    f.db.tourPlan!.findMany!.mockResolvedValue([{ id: 'plan', repId: 'rep', approvedRevision: 1 }]);
    f.db.approvedTourPlanRevision!.findMany!.mockResolvedValue([{ tourPlanId: 'plan', revision: 1, snapshot: {}, payloadHash: 'invalid' }]);
    const result = await dashboardRead(await context(), 'overview') as any;
    expect(result.today.planned).toBeNull(); expect(result.today.additional).toBeNull();
    expect(result.unavailable).toContain('plans');
  });
  it('does not apply client placement filters to employee-owned activity or targets', async () => {
    await dashboardRead(await context({ territoryId: 'hq' }), 'performance');
    expect(f.db.doctor!.findMany!.mock.calls[0]![0].where.territoryId).toEqual({ in: ['hq'] });
    expect(f.db.visit!.findMany!.mock.calls[0]![0].where).not.toHaveProperty('territoryId');
    expect(f.db.repTarget!.findMany!.mock.calls[0]![0].where).not.toHaveProperty('territoryId');
  });
  it('uses independent tenant/actor/view cache keys', async () => {
    await dashboardRead(await context(), 'performance');
    await dashboardRead(await context({ view: 'self' }), 'performance');
    const keys = f.set.mock.calls.map(call => call[0]);
    expect(new Set(keys).size).toBe(2);
  });
  it('counts intermediate manager and rep once in a branch', async () => {
    const c = await context({ group: 'branches' });
    f.db.visit!.findMany!.mockResolvedValue(['junior', 'rep'].map((repId, i) => ({ id: `${i}`, repId, scheduledAt: c.period.current.start, doctorId: 'shared', chemistId: null, stockistId: null, farmId: null })));
    const result = await dashboardRead(c, 'breakdown') as any;
    expect(result.total).toBe(1); expect(result.items[0]).toMatchObject({ id: 'junior', headcount: 2, calls: 2, reach: 1 });
  });
  it('returns server-calculated target progress and correctly encoded currency guidance', async () => {
    f.db.salesTarget!.findMany!.mockResolvedValue([{ repId: 'rep', amount: 100 }]);
    const result = await dashboardRead(await context(), 'performance') as any;
    expect(result.salesTarget).toMatchObject({ target: 100, actual: 0, percent: 0, configured: 1 });
    expect(result.coaching.some((row: any) => row.text.startsWith('₹100 remains'))).toBe(true);
  });
});
