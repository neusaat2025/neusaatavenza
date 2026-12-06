import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { db, visible, refresh, decide, reassign } = vi.hoisted(() => ({ db: {
  user:{findFirst:vi.fn(),findMany:vi.fn()},payrollOutbox:{findMany:vi.fn(),count:vi.fn(),findFirst:vi.fn()},payrollSettlementEvent:{findMany:vi.fn()},expense:{findFirst:vi.fn(),findMany:vi.fn()},
  hrSettings: { findUnique: vi.fn() }, hrmsPayrollConnection: { findMany: vi.fn() }, payrollIntegrationIncident: { findMany: vi.fn(), count: vi.fn() },
  workdayAttendanceReview: { findFirst: vi.fn() }, verifiedWorkday: { findFirst: vi.fn(), findMany: vi.fn() },
}, visible: vi.fn(), refresh: vi.fn(), decide: vi.fn(), reassign: vi.fn() }));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('./rbac.js',()=>({permissionFor:vi.fn().mockResolvedValue('write')}));
const {permissionFor}=await import('./rbac.js');
vi.mock('../lib/access-control.js', () => ({ visibleRepIds: visible }));
vi.mock('../services/payroll/workday-refresh.js', () => ({ refreshEnrolledWorkdays: refresh }));
vi.mock('../services/payroll/workday-ledger.js', () => ({ calculateWorkday: vi.fn() }));
vi.mock('../services/payroll/attendance-review.js', () => ({ decideAttendanceReview: decide, reassignAttendanceReview: reassign }));
vi.mock('../services/payroll/delivery.js', () => ({ retryablePayrollHold: {} }));
vi.mock('../services/payroll/confirm-activity.js', () => ({ confirmationInput: {}, confirmWorkActivity: vi.fn() }));
const { payrollIntegrationRoutes } = await import('./payroll-integration.js');
const apps: ReturnType<typeof Fastify>[] = [];
beforeEach(() => {
  vi.resetAllMocks(); visible.mockResolvedValue(['rep']);
  vi.mocked(permissionFor).mockResolvedValue('write');
  db.hrmsPayrollConnection.findMany.mockResolvedValue([{ id: 'conn' }]);
  refresh.mockResolvedValue({ successful: 1, failures: [], truncated: false });
  db.expense.findMany.mockResolvedValue([]);
});
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });
async function appFor(role = 'mr') {
  const app = Fastify(); apps.push(app);
  app.addHook('preHandler', async req => { req.user = { tenantId: 'tenant', sub: 'rep', role } as any; });
  app.decorate('requirePermission', (module: string) => async (_req: any, reply: any) => {
    if (await permissionFor('tenant', role, module) === 'none') return reply.code(403).send({ error: 'Forbidden' });
  });
  app.decorate('requireRole', (roles: string[]) => async (_req: any, reply: any) => {
    if (!roles.includes(role)) return reply.code(403).send({ error: 'Forbidden' });
  });
  await app.register(payrollIntegrationRoutes, { prefix: '/payroll-integration' }); return app;
}
describe('payroll evidence refresh authorization', () => {
  it('allows only the assigned reviewer to decide attendance evidence', async () => {
    const app = await appFor('manager');
    visible.mockResolvedValue(['subordinate']);
    db.workdayAttendanceReview.findFirst.mockResolvedValue({ id: 'review', repId: 'subordinate',
      currentReviewerId: 'rep', status: 'pending' });
    decide.mockResolvedValue({ id: 'review', status: 'approved' });
    const response = await app.inject({ method: 'POST', url: '/payroll-integration/workdays/workday/review', payload: {
      action: 'approve', comment: 'Evidence checked', mutationId: '11111111-1111-4111-8111-111111111111' } });
    expect(response.statusCode).toBe(200);
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ reviewId: 'review', actorId: 'rep', action: 'approve' }));
    db.workdayAttendanceReview.findFirst.mockResolvedValue({ id: 'review', repId: 'subordinate',
      currentReviewerId: 'another-manager', status: 'pending' });
    expect((await app.inject({ method: 'POST', url: '/payroll-integration/workdays/workday/review', payload: {
      action: 'reject', comment: 'Evidence mismatch', mutationId: '22222222-2222-4222-8222-222222222222' } })).statusCode).toBe(403);
  });
  it('forbids self-review even when a stale assignment points to the employee', async () => {
    const app = await appFor('admin');
    visible.mockResolvedValue(['rep']);
    db.workdayAttendanceReview.findFirst.mockResolvedValue({ id: 'review', repId: 'rep',
      currentReviewerId: 'rep', status: 'pending' });
    const response = await app.inject({ method: 'POST', url: '/payroll-integration/workdays/workday/review', payload: {
      action: 'approve', comment: 'Evidence checked', mutationId: '33333333-3333-4333-8333-333333333333' } });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: 'SELF_REVIEW_FORBIDDEN' });
    expect(decide).not.toHaveBeenCalled();
  });
  it.each(['/payments', '/payments/record'])('denies %s when payroll access is disabled despite expense access', async path => {
    vi.mocked(permissionFor).mockImplementation(async (_tenant, _role, module) => module === 'payroll_status' ? 'none' : 'full');
    const app = await appFor();
    expect((await app.inject(`/payroll-integration${path}`)).statusCode).toBe(403);
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.payrollOutbox.findMany).not.toHaveBeenCalled();
    expect(db.payrollOutbox.findFirst).not.toHaveBeenCalled();
  });
  it('scopes employee payments by tenant and stable HRMS identity',async()=>{
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'employee'});db.payrollOutbox.findMany.mockResolvedValue([]);db.payrollOutbox.count.mockResolvedValue(0);
    expect((await app.inject('/payroll-integration/payments?page=2')).statusCode).toBe(200);
    expect(db.payrollOutbox.findMany.mock.calls[0]![0]).toMatchObject({skip:50,take:50,where:{tenantId:'tenant',sourceType:{in:['expense','workday']},payload:{path:['employeeId'],equals:'employee'}}});
  });
  it('returns employee-friendly monthly statements without superseded revisions',async()=>{
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'employee'});
    db.payrollOutbox.findMany.mockResolvedValue([
      {id:'new',sourceType:'expense',sourceId:'claim',revision:2,status:'accepted',lastErrorCode:null,
        payload:{employeeId:'employee',expenseDate:'2026-10-05',amount:'120.00',categoryCode:'meals'},
        financialState:{state:'paid',sourceDate:'2026-10-05',totalAmount:'120.00',paidAmount:'120.00',entries:[]},
        createdAt:new Date('2026-10-05'),updatedAt:new Date('2026-10-10')},
      {id:'old',sourceType:'expense',sourceId:'claim',revision:1,status:'superseded',lastErrorCode:null,
        payload:{employeeId:'employee',expenseDate:'2026-10-05',amount:'100.00',categoryCode:'meals'},financialState:null,
        createdAt:new Date('2026-10-05'),updatedAt:new Date('2026-10-06')},
    ]);
    const response=await app.inject('/payroll-integration/payments/summary');
    expect(response.statusCode).toBe(200);
    expect(response.json().periods[0]).toMatchObject({period:'2026-10',status:'paid',eligibleAmount:120,paidAmount:120});
    expect(response.json().periods[0].contributions).toHaveLength(1);
  });
  it('returns an explanatory empty result without querying payroll for an unlinked account',async()=>{
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:null});
    const response=await app.inject('/payroll-integration/payments');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({items:[],total:0,hrmsLinked:false});
    expect(db.payrollOutbox.findMany).not.toHaveBeenCalled();
    expect(db.payrollOutbox.count).not.toHaveBeenCalled();
  });
  it('explains when the payroll settlement migration has not been deployed',async()=>{
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'employee'});
    db.payrollOutbox.findMany.mockRejectedValue(Object.assign(new Error('missing column'),{code:'P2022'}));
    db.payrollOutbox.count.mockResolvedValue(0);
    const response=await app.inject('/payroll-integration/payments');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({error:'payroll_storage_not_ready'});
  });
  it('does not load history or offer corrections for an unauthorized direct record',async()=>{
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'employee'});db.payrollOutbox.findFirst.mockResolvedValue(null);
    expect((await app.inject('/payroll-integration/payments/other-employee')).statusCode).toBe(404);
    expect(db.payrollSettlementEvent.findMany).not.toHaveBeenCalled();expect(db.expense.findFirst).not.toHaveBeenCalled();
  });
  it('does not expose expense sources to a travel-only user',async()=>{
    vi.mocked(permissionFor).mockImplementation(async(_tenant,_role,module)=>['travel_attendance','payroll_status'].includes(module)?'read':'none');
    const app=await appFor();db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'employee'});db.payrollOutbox.findMany.mockResolvedValue([]);db.payrollOutbox.count.mockResolvedValue(0);
    await app.inject('/payroll-integration/payments');expect(db.payrollOutbox.findMany.mock.calls[0]![0].where.sourceType).toEqual({in:['workday']});
  });
  it('refreshes only the visible employee scope', async () => {
    const app = await appFor();
    const res = await app.inject({ method: 'POST', url: '/payroll-integration/workdays/refresh', payload: { from: '2026-09-01', to: '2026-09-15' } });
    expect(res.statusCode).toBe(200);
    expect(refresh.mock.calls[0]![0]).toMatchObject({ tenantId: 'tenant', connectionId: 'conn', repIds: ['rep'], maxRows: 100 });
  });
  it('rejects an explicit colleague outside the reporting scope', async () => {
    const app = await appFor();
    const res = await app.inject({ method: 'POST', url: '/payroll-integration/workdays/refresh', payload: { from: '2026-09-01', to: '2026-09-15', repId: 'other' } });
    expect(res.statusCode).toBe(403); expect(refresh).not.toHaveBeenCalled();
  });
  it.each([{ from: '2026-02-30', to: '2026-03-01' }, { from: '2026-01-01', to: '2026-09-15' }])('rejects invalid/unbounded ranges %o', async payload => {
    const app = await appFor();
    expect((await app.inject({ method: 'POST', url: '/payroll-integration/workdays/refresh', payload })).statusCode).toBe(400);
    expect(refresh).not.toHaveBeenCalled();
  });
  it('does not reveal administrator incidents to representatives', async () => {
    const app = await appFor();
    expect((await app.inject({ method: 'GET', url: '/payroll-integration/incidents' })).statusCode).toBe(403);
    expect(db.payrollIntegrationIncident.findMany).not.toHaveBeenCalled();
  });
  it('scopes and paginates administrator incidents', async () => {
    const app = await appFor('admin'); db.payrollIntegrationIncident.findMany.mockResolvedValue([]); db.payrollIntegrationIncident.count.mockResolvedValue(0);
    expect((await app.inject({ method: 'GET', url: '/payroll-integration/incidents?page=2' })).statusCode).toBe(200);
    expect(db.payrollIntegrationIncident.findMany.mock.calls[0]![0]).toMatchObject({ where: { tenantId: 'tenant', status: 'open' }, take: 50, skip: 50 });
  });
});
