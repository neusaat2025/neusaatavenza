import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => {
  const db: any = {
    $queryRaw: vi.fn(), verifiedWorkday: { findFirst: vi.fn() },
    workdayAttendanceReview: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() }, notification: { updateMany: vi.fn() },
    alert: { updateMany: vi.fn() }, payrollNotificationEvent: { create: vi.fn(), updateMany: vi.fn() },
    payrollOutbox: { findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    hrmsPayrollConnection: { findFirst: vi.fn() },
  };
  db.$transaction = vi.fn(async (task: any) => task(db));
  return { db };
});

vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('../../routes/rbac.js', () => ({ permissionFor: vi.fn().mockResolvedValue('read') }));
vi.mock('./notifications.js', () => ({ recordPayrollNotification: vi.fn() }));
vi.mock('./workday-outbox.js', () => ({ releaseApprovedWorkday: vi.fn() }));

const { decideAttendanceReview, ensureAttendanceReview } = await import('./attendance-review.js');

const input = { tenantId: 'tenant', reviewId: 'review', actorId: 'actor', action: 'approve' as const,
  comment: 'Evidence checked', mutationId: '11111111-1111-4111-8111-111111111111' };
const review = (overrides: Record<string, unknown> = {}) => ({ id: 'review', tenantId: 'tenant', repId: 'rep',
  currentReviewerId: 'actor', status: 'pending', decisionMutationId: null, verifiedWorkdayId: 'day',
  workday: { id: 'day', evidenceHash: 'hash', workDate: new Date('2026-10-10') }, ...overrides });

beforeEach(() => { vi.resetAllMocks(); db.$transaction.mockImplementation(async (task: any) => task(db)); db.workdayAttendanceReview.update.mockResolvedValue({ id: 'review', status: 'approved' }); });

describe('attendance review assignment boundary', () => {
  it('retires open technical requests and queued notifications while preserving completed decisions', async () => {
    db.workdayAttendanceReview.findMany.mockResolvedValue([{ id: 'old-request', status: 'pending' }, { id: 'returned-decision', status: 'returned' }]);
    await ensureAttendanceReview(db, { id: 'new-day', tenantId: 'tenant', sessionId: 'session', calculation: { attendanceDecision: { policyVersion: 1 } } } as any);
    expect(db.workdayAttendanceReview.findMany.mock.calls[0][0].where.status).toEqual({ in: ['pending', 'returned'] });
    expect(db.workdayAttendanceReview.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'superseded', currentReviewerId: null }) }));
    expect(db.workdayAttendanceReview.updateMany.mock.calls[0][0].where.id.in).toEqual(['old-request']);
    expect(db.payrollNotificationEvent.updateMany).toHaveBeenCalled();
    expect(db.notification.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ pushStatus: 'cancelled' }) }));
    expect(db.workdayAttendanceReview.create).not.toHaveBeenCalled();
  });
  it('prevents an old client from approving a retired automatic-attendance request', async () => {
    db.workdayAttendanceReview.findFirst.mockResolvedValue(review());
    db.verifiedWorkday.findFirst.mockResolvedValue({ calculation: { attendanceDecision: { policyVersion: 1 } } });
    await expect(decideAttendanceReview(input)).rejects.toMatchObject({ statusCode: 409 });
    expect(db.workdayAttendanceReview.update).not.toHaveBeenCalled();
  });
  it('rejects self-review even when legacy data assigned the employee', async () => {
    db.workdayAttendanceReview.findFirst.mockResolvedValue(review({ repId: 'actor' }));
    await expect(decideAttendanceReview(input)).rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN', statusCode: 403 });
    expect(db.workdayAttendanceReview.update).not.toHaveBeenCalled();
  });

  it('rejects an administrator or manager who is not the assigned reviewer', async () => {
    db.workdayAttendanceReview.findFirst.mockResolvedValue(review({ currentReviewerId: 'someone-else' }));
    await expect(decideAttendanceReview(input)).rejects.toMatchObject({ code: 'REVIEW_NOT_ASSIGNED', statusCode: 403 });
    expect(db.workdayAttendanceReview.update).not.toHaveBeenCalled();
  });

  it('allows the assigned next-level reviewer', async () => {
    db.workdayAttendanceReview.findFirst.mockResolvedValue(review());
    await expect(decideAttendanceReview(input)).resolves.toMatchObject({ status: 'approved' });
    expect(db.workdayAttendanceReview.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ decidedById: 'actor', currentReviewerId: null }) }));
  });
});
