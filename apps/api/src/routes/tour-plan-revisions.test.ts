import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  tourPlan: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
  user: { findFirst: vi.fn() },
  doctor: { findMany: vi.fn() }, chemist: { findMany: vi.fn() },
  stockist: { findMany: vi.fn() }, farm: { findMany: vi.fn() },
  approvedTourPlanRevision: { create: vi.fn() }, approvalStep: { create: vi.fn() },
  tourPlanDay: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  tenant: { findUnique: vi.fn() },
  samplePlan: { findMany: vi.fn() },
  detailingPlan: { findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  detailingAsset: { count: vi.fn() },
  tourPlanAmendment: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  notification: { create: vi.fn() },
} }));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../queues.js', () => ({ enqueueAudit: vi.fn(), notificationsQueue: { add: vi.fn() } }));
vi.mock('../services/approval-routing.service.js', async importOriginal => ({
  ...await importOriginal<typeof import('../services/approval-routing.service.js')>(),
  initialApprover: vi.fn(async () => 'manager'),
}));
vi.mock('../services/reporting-approval.service.js', () => ({
  reportingApprovalSubjects: vi.fn(), canReviewDescendant: vi.fn(),
}));
vi.mock('../services/maps.service.js', () => ({ optimizeRoute: vi.fn(), geocode: vi.fn(), haversineKm: vi.fn() }));
vi.mock('../services/tour-plan-routes.service.js', () => ({ materialiseRoutesForPlan: vi.fn() }));
vi.mock('../services/sample-stock.service.js', () => ({
  validatePlanAgainstShelf: vi.fn(),
  todayStart: vi.fn(() => new Date('2026-10-24T00:00:00.000Z')),
  reservePlanCapacity: vi.fn(async () => []),
}));
const { tourPlanRoutes } = await import('./tour-plan.js');
const { initialApprover } = await import('../services/approval-routing.service.js');
const { reportingApprovalSubjects, canReviewDescendant } = await import('../services/reporting-approval.service.js');
const { notificationsQueue } = await import('../queues.js');
beforeEach(() => {
  vi.resetAllMocks(); db.$transaction.mockImplementation(async fn => fn(db));
  vi.mocked(notificationsQueue.add).mockResolvedValue({} as any);
  vi.mocked(initialApprover).mockResolvedValue('manager');
  db.tourPlan.findFirst.mockResolvedValue(null); db.tourPlanDay.findMany.mockResolvedValue([]);
  db.tourPlan.findMany.mockResolvedValue([]);
  vi.mocked(reportingApprovalSubjects).mockResolvedValue([]);
  vi.mocked(canReviewDescendant).mockResolvedValue(false);
  db.samplePlan.findMany.mockResolvedValue([]);
  db.detailingPlan.findMany.mockResolvedValue([]);
  db.detailingAsset.count.mockResolvedValue(0);
  db.tourPlanAmendment.findMany.mockResolvedValue([]);
  db.tourPlanAmendment.create.mockResolvedValue({ id: 'amendment', version: 1, status: 'submitted' });
  db.notification.create.mockResolvedValue({ id: 'notification' });
  db.tenant.findUnique.mockResolvedValue({ settings: { timezone: 'Asia/Kolkata' } });
  db.tourPlan.create.mockResolvedValue({ id: 'plan' }); db.tourPlan.update.mockResolvedValue({ id: 'plan' });
  db.tourPlan.findUniqueOrThrow.mockResolvedValue({ id: 'plan', status: 'draft', days: [], version: 1 });
});

describe('tour-plan reporting manager compatibility', () => {
  async function request(url: string, role = 'manager', payload?: object) {
    const app = Fastify();
    const authenticate = async (req: any) => { req.user = { tenantId: 'tenant', sub: 'manager', role }; };
    app.decorate('authenticate', authenticate); app.decorate('requireRole', () => authenticate);
    await app.register(tourPlanRoutes);
    try { return await app.inject({ method: payload === undefined ? 'GET' : 'PATCH', url, payload }); }
    finally { await app.close(); }
  }

  it('lists assigned plans and authorized reporting subjects with tenant and pending-state filters', async () => {
    vi.mocked(reportingApprovalSubjects).mockResolvedValue(['direct-report', 'indirect-report']);
    expect((await request('/pending')).statusCode).toBe(200);
    expect(reportingApprovalSubjects).toHaveBeenCalledWith('tenant', 'manager', 'tour_plan');
    expect(db.tourPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      tenantId: 'tenant', repId: { not: 'manager' }, status: { in: ['submitted', 'revision_requested'] },
      OR: [{ currentApproverId: 'manager' }, { repId: { in: ['direct-report', 'indirect-report'] } }],
    } }));
  });

  it('keeps unrelated staff out when reporting approval permission is unavailable', async () => {
    expect((await request('/pending')).statusCode).toBe(200);
    expect(db.tourPlan.findMany.mock.calls[0]![0].where.OR).toEqual([
      { currentApproverId: 'manager' }, { repId: { in: [] } },
    ]);
  });

  it.each(['admin', 'super_admin'])('preserves the %s pending queue', async role => {
    expect((await request('/pending', role)).statusCode).toBe(200);
    expect(db.tourPlan.findMany.mock.calls[0]![0].where).toEqual({ tenantId: 'tenant', status: { in: ['submitted', 'revision_requested'] } });
    expect(reportingApprovalSubjects).not.toHaveBeenCalled();
  });

  function submittedPlan() {
    const plan = { id: 'plan', tenantId: 'tenant', repId: 'direct-report', month: '2026-11',
      status: 'submitted', currentApproverId: 'previous-manager', version: 3, approvedRevision: 0 };
    db.tourPlan.findFirst.mockResolvedValue(plan);
    db.user.findFirst.mockResolvedValue({ id: 'manager', role: 'manager', hrmsEmployeeId: null });
    db.detailingPlan.findFirst.mockResolvedValue(null);
    for (const model of [db.doctor, db.chemist, db.stockist, db.farm]) model.findMany.mockResolvedValue([]);
    db.tourPlan.update.mockImplementation(async ({ data }) => ({ ...plan, ...data, version: 4, approvedRevision: 1 }));
  }

  it('accepts the older app empty approval body for a current reporting manager', async () => {
    submittedPlan();
    vi.mocked(canReviewDescendant).mockResolvedValue(true);
    const response = await request('/plan/approve', 'manager', {});
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ id: 'plan', status: 'approved', month: '2026-11' });
    expect(canReviewDescendant).toHaveBeenCalledWith('tenant', 'manager', 'direct-report', 'tour_plan', db);
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      actorId: 'manager', fromUserId: 'previous-manager', action: 'approved',
    }) }));
  });

  it('still refuses approval from an unrelated manager using the same old app body', async () => {
    submittedPlan();
    const response = await request('/plan/approve', 'manager', {});
    expect(response.statusCode).toBe(403);
    expect(response.json().message).toBe('This plan is assigned to another reviewer.');
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
});
async function save(days: unknown[]) {
  const app = Fastify();
  const authenticate = async (req: any) => { req.user = { tenantId: 'tenant', sub: 'rep', role: 'mr' }; };
  app.decorate('authenticate', authenticate); app.decorate('requireRole', () => authenticate);
  await app.register(tourPlanRoutes);
  try { return await app.inject({ method: 'POST', url: '/', payload: { month: '2026-09', days } }); }
  finally { await app.close(); }
}
describe('tour-plan save gates', () => {
  it.each(['field', 'office', 'meeting', 'training', 'travel'])('saves %s under the existing plan endpoint', async workType => {
    expect((await save([{ date: '2026-09-15', workType }])).statusCode).toBe(200);
    expect(db.tourPlanDay.createMany.mock.calls[0]![0].data[0]).toMatchObject({ tenantId: 'tenant', tourPlanId: 'plan', workType });
  });
  it.each(['submitted', 'approved', 'revision_requested'])('does not silently reopen a %s plan', async status => {
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', status });
    expect((await save([])).statusCode).toBe(409);
    expect(db.tourPlanDay.deleteMany).not.toHaveBeenCalled();
  });
  it('rechecks the row if approval occurs while save waits for the lock', async () => {
    db.tourPlan.findFirst.mockResolvedValueOnce({ id: 'plan', status: 'draft' })
      .mockResolvedValueOnce({ id: 'plan', status: 'approved' });
    expect((await save([])).statusCode).toBe(409);
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it('preserves the existing ability to resave a legacy rejected plan as draft', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', status: 'rejected' });
    expect((await save([{ date: '2026-09-15', workType: 'office' }])).statusCode).toBe(200);
    expect(db.tourPlan.update.mock.calls[0]![0].data.status).toBe('draft');
  });
  it('refuses a newly entered leave day without deleting existing days', async () => {
    expect((await save([{ date: '2026-09-15', workType: 'leave' }])).statusCode).toBe(400);
    expect(db.tourPlanDay.deleteMany).not.toHaveBeenCalled();
  });
  it('rejects duplicate dates before opening a write transaction', async () => {
    expect((await save([{ date: '2026-09-15' }, { date: '2026-09-15' }])).statusCode).toBe(400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('returns past_day_locked when a revision changes an approved historical date', async () => {
    db.tourPlan.findFirst.mockResolvedValue({
      id: 'plan', tenantId: 'tenant', repId: 'rep', month: '2026-09',
      status: 'revising', version: 4, approvedRevision: 1,
    });
    db.tourPlanDay.findMany.mockResolvedValue([{
      date: new Date('2026-09-15T00:00:00.000Z'), workType: 'office', territoryId: null,
      doctorIds: [], chemistIds: [], stockistIds: [], farmIds: [], routeOrder: [],
      estimatedKm: null, jointWithId: null, notes: 'Original administration',
    }]);

    const response = await save([{ date: '2026-09-15', workType: 'office', notes: 'Changed administration' }]);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'past_day_locked', dates: ['2026-09-15'] });
    expect(db.tourPlan.update).not.toHaveBeenCalled();
    expect(db.tourPlanDay.deleteMany).not.toHaveBeenCalled();
  });
});

describe('approved-plan added days', () => {
  async function addDay(featureEnabled: boolean) {
    db.tenant.findUnique.mockResolvedValue({
      settings: { timezone: 'Asia/Kolkata', features: { tourPlanDayAmendments: featureEnabled } },
    });
    db.tourPlan.findFirst.mockResolvedValue({
      id: 'plan', tenantId: 'tenant', repId: 'rep', month: '2099-11',
      status: 'approved', version: 7, approvedRevision: 2, days: [],
    });
    const app = Fastify();
    const authenticate = async (req: any) => { req.user = { tenantId: 'tenant', sub: 'rep', role: 'mr' }; };
    app.decorate('authenticate', authenticate); app.decorate('requireRole', () => authenticate);
    await app.register(tourPlanRoutes);
    try {
      return await app.inject({ method: 'POST', url: '/plan/amendments', payload: {
        expectedVersion: 7,
        days: [{ date: '2099-11-15', workType: 'office', notes: 'Monthly administration' }],
      } });
    } finally { await app.close(); }
  }

  it('leaves the approved month untouched and queues only the new blank date', async () => {
    const response = await addDay(true);
    expect(response.statusCode, response.body).toBe(201);
    expect(db.tourPlanAmendment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tourPlanId: 'plan', repId: 'rep', status: 'submitted', currentApproverId: 'manager' }),
    }));
    expect(db.tourPlanDay.createMany).not.toHaveBeenCalled();
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });

  it('stays unavailable until the tenant feature is enabled', async () => {
    const response = await addDay(false);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: 'feature_disabled' });
    expect(db.tourPlanAmendment.create).not.toHaveBeenCalled();
  });
});
