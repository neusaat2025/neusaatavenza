import type { TourPlan } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, permissionFor } = vi.hoisted(() => ({ permissionFor: vi.fn(), db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(), tourPlan: { findFirst: vi.fn(), update: vi.fn() },
  user: { findFirst: vi.fn(), findMany: vi.fn() }, tourPlanDay: { findMany: vi.fn() },
  doctor: { findMany: vi.fn() }, chemist: { findMany: vi.fn() },
  stockist: { findMany: vi.fn() }, farm: { findMany: vi.fn() },
  samplePlan: { findMany: vi.fn() },
  detailingPlan: { findFirst: vi.fn(), findMany: vi.fn() },
  approvedTourPlanRevision: { create: vi.fn() }, approvalStep: { create: vi.fn() },
} }));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../routes/rbac.js', () => ({ permissionFor, accessAtLeast: (actual: string, required: string) => actual === required }));
const { transitionTourPlan } = await import('./tour-plan-revisions.service.js');
const actor = { sub: 'manager', tenantId: 'tenant', role: 'manager' };
const submitted = { id: 'plan', tenantId: 'tenant', repId: 'rep', month: '2026-09',
  version: 3, approvedRevision: 0, status: 'submitted', currentApproverId: 'manager' } as TourPlan;
const approval = { status: 'approved' as const, approvedAt: new Date('2026-09-15T09:00:00Z'),
  approverId: 'manager', currentApproverId: null, approverComment: 'Approved' };
const day = { date: new Date('2026-09-15'), workType: 'field', territoryId: 'territory',
  doctorIds: ['doctor'], chemistIds: [], stockistIds: [], farmIds: [], jointWithId: null, notes: null,
  estimatedKm: 999, routeOrder: ['doctor'] };
beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async fn => fn(db));
  db.tourPlan.findFirst.mockResolvedValue(submitted);
  db.user.findFirst.mockResolvedValue({ id: 'manager', role: 'manager', managerId: null, hrmsEmployeeId: null,
    accountStatus: 'ACTIVE', complianceStatus: 'CLEAR' });
  db.user.findMany.mockResolvedValue([]);
  permissionFor.mockResolvedValue('full');
  db.tourPlanDay.findMany.mockResolvedValue([day]);
  db.samplePlan.findMany.mockResolvedValue([]);
  db.detailingPlan.findFirst.mockResolvedValue(null);
  db.detailingPlan.findMany.mockResolvedValue([]);
  db.doctor.findMany.mockResolvedValue([{ id: 'doctor', name: 'Dr Test', latitude: 18.5, longitude: 73.8, geofenceRadiusMeters: 100 }]);
  db.chemist.findMany.mockResolvedValue([]);
  db.stockist.findMany.mockResolvedValue([]);
  db.farm.findMany.mockResolvedValue([]);
  db.tourPlan.update.mockImplementation(async ({ data }) => ({ ...submitted, ...data,
    version: 4, approvedRevision: data.approvedRevision ? 1 : 0 }));
});
const approve = () => transitionTourPlan({ actor, expected: submitted, action: 'approve', data: approval });

describe('immutable approved tour-plan revisions', () => {
  it('locks the tenant row, signs day evidence and records history in one transaction', async () => {
    await approve();
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.tourPlan.update.mock.invocationCallOrder[0]!);
    const args = db.approvedTourPlanRevision.create.mock.calls[0]![0].data;
    expect(args).toMatchObject({ tenantId: 'tenant', tourPlanId: 'plan', repId: 'rep', revision: 1, planVersion: 4, approvedById: 'manager' });
    expect(args.snapshot.days[0]).toMatchObject({ date: '2026-09-15', workType: 'field', doctorIds: ['doctor'] });
    expect(args.snapshot.protocolVersion).toBe(3);
    expect(args.snapshot.days[0].samples).toEqual([]);
    expect(args.snapshot.days[0].detailings).toEqual([]);
    expect(args.snapshot.days[0]).not.toHaveProperty('estimatedKm');
    expect(args.snapshot.days[0]).not.toHaveProperty('routeOrder');
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'approved', fromUserId: 'manager' }) }));
  });
  it('refuses concurrent edits before signing a snapshot', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, version: 4 });
    await expect(approve()).rejects.toMatchObject({ statusCode: 409 });
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it('requires a declared purpose before approving a non-field workday', async () => {
    db.tourPlanDay.findMany.mockResolvedValue([{ ...day, workType: 'training', notes: '  ' }]);
    await expect(approve()).rejects.toMatchObject({ statusCode: 400 });
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it.each(['draft', 'approved', 'revising', 'rejected'] as const)('cannot approve a %s plan', async status => {
    const expected = { ...submitted, status };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    await expect(transitionTourPlan({ actor, expected, action: 'approve', data: approval })).rejects.toMatchObject({ statusCode: 409 });
  });
  it('blocks a different manager even if they can see the employee', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, currentApproverId: 'other-manager' });
    await expect(approve()).rejects.toMatchObject({ statusCode: 403 });
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it.each(['previous-manager', null])('lets the current reporting manager approve with saved reviewer %s', async currentApproverId => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, currentApproverId });
    db.user.findMany.mockResolvedValueOnce([{ id: 'rep' }]).mockResolvedValueOnce([]);
    await approve();
    expect(permissionFor).toHaveBeenCalledWith('tenant', 'manager', 'tour_plan');
    expect(db.user.findMany).toHaveBeenCalledWith({ where: { tenantId: 'tenant', managerId: { in: ['manager'] } }, select: { id: true } });
    expect(db.approvedTourPlanRevision.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ approvedById: 'manager' }) }));
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'manager', fromUserId: currentApproverId, toUserId: null }) }));
  });
  it('allows a higher reporting manager using the same full-access rule as DCR', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, currentApproverId: 'junior-manager' });
    db.user.findMany.mockResolvedValueOnce([{ id: 'junior-manager' }]).mockResolvedValueOnce([{ id: 'rep' }]).mockResolvedValueOnce([]);
    await approve();
    expect(db.tourPlan.update).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['reject', 'submitted', 'revising'],
    ['grant_revision', 'revision_requested', 'revising'],
    ['deny_revision', 'revision_requested', 'approved'],
  ] as const)('uses reporting authority for %s without creating an approval snapshot', async (action, status, nextStatus) => {
    const expected = { ...submitted, status, currentApproverId: 'previous-manager' };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    db.user.findMany.mockResolvedValueOnce([{ id: 'rep' }]).mockResolvedValueOnce([]);
    await transitionTourPlan({ actor, expected, action, data: { status: nextStatus, currentApproverId: null } });
    expect(db.tourPlan.update).toHaveBeenCalledTimes(1);
    expect(db.approvedTourPlanRevision.create).not.toHaveBeenCalled();
  });
  it('does not use reporting authority without full tour-plan permission', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, currentApproverId: 'other-manager' });
    permissionFor.mockResolvedValue('read');
    db.user.findMany.mockResolvedValue([{ id: 'rep' }]);
    await expect(approve()).rejects.toMatchObject({ statusCode: 403 });
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it('rechecks reporting eligibility in the transaction rather than trusting the client', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...submitted, currentApproverId: 'other-manager' });
    db.user.findFirst.mockResolvedValueOnce({ id: 'manager', role: 'manager' })
      .mockResolvedValueOnce({ role: 'manager', accountStatus: 'ACTIVE', complianceStatus: 'LOCKED', hrmsEmployeeId: null });
    await expect(approve()).rejects.toMatchObject({ statusCode: 403 });
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.tourPlan.update).not.toHaveBeenCalled();
  });
  it('blocks self-review including admins', async () => {
    db.user.findFirst.mockResolvedValue({ id: 'rep', role: 'admin' });
    await expect(transitionTourPlan({ actor: { ...actor, sub: 'rep', role: 'admin' }, expected: submitted,
      action: 'approve', data: approval })).rejects.toMatchObject({ statusCode: 403 });
    expect(db.user.findMany).not.toHaveBeenCalled();
  });
  it('revalidates active HRMS status', async () => {
    db.user.findFirst.mockResolvedValue({ id: 'manager', role: 'manager', hrmsEmployeeId: 'hrms-id', hrmsStatus: 'inactive' });
    await expect(approve()).rejects.toMatchObject({ statusCode: 403 });
  });
  it('keeps old snapshots when a revision is granted', async () => {
    const expected = { ...submitted, status: 'revision_requested' as const, approvedRevision: 1 };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    await transitionTourPlan({ actor, expected, action: 'grant_revision', data: { status: 'revising', currentApproverId: null } });
    expect(db.approvedTourPlanRevision.create).not.toHaveBeenCalled();
    expect(db.tourPlan.update.mock.calls[0]![0].data).not.toHaveProperty('approvedRevision');
  });
  it('denial of a revision request does not falsely sign another approval', async () => {
    const expected = { ...submitted, status: 'revision_requested' as const, approvedRevision: 1 };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    await transitionTourPlan({ actor, expected, action: 'deny_revision', data: { status: 'approved', currentApproverId: null } });
    expect(db.approvedTourPlanRevision.create).not.toHaveBeenCalled();
  });
  it('does not auto-approve if a reporting manager was added concurrently', async () => {
    const expected = { ...submitted, repId: 'manager', status: 'draft' as const };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    db.user.findFirst.mockResolvedValue({ id: 'manager', role: 'manager', managerId: 'head' });
    await expect(transitionTourPlan({ actor, expected, action: 'auto_approve', data: approval })).rejects.toMatchObject({ statusCode: 409 });
  });
  it('propagates a snapshot write failure so the transaction cannot commit', async () => {
    db.approvedTourPlanRevision.create.mockRejectedValue(new Error('storage failed'));
    await expect(approve()).rejects.toThrow('storage failed');
    expect(db.approvalStep.create).not.toHaveBeenCalled();
  });
  it('merges approved added days before signing the next immutable revision', async () => {
    const expected = { ...submitted, status: 'approved' as const, approvedRevision: 1 };
    db.tourPlan.findFirst.mockResolvedValue(expected);
    const merge = vi.fn(async () => {
      db.tourPlanDay.findMany.mockResolvedValue([
        day,
        { ...day, date: new Date('2026-09-16'), doctorIds: [] },
      ]);
    });

    await transitionTourPlan({
      actor,
      expected,
      action: 'approve_add_days',
      data: { ...approval, status: 'approved' },
      mutateBeforeSnapshot: merge,
    });

    expect(merge).toHaveBeenCalledTimes(1);
    expect(merge.mock.invocationCallOrder[0]).toBeLessThan(db.tourPlan.update.mock.invocationCallOrder[0]!);
    expect(db.approvedTourPlanRevision.create.mock.calls[0]![0].data.snapshot.days).toHaveLength(2);
  });
});
