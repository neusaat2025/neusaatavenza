import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, authority, notify } = vi.hoisted(() => ({
  db: {
    unlockRequest: { findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
    accessReviewStep: { update: vi.fn(), updateMany: vi.fn() },
    accessCaseEvent: { create: vi.fn() }, user: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    tenant: { findUnique: vi.fn() }, $executeRaw: vi.fn(),
    notification: { updateMany: vi.fn() }, hrmsAccessDelivery: { upsert: vi.fn() }, refreshToken: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  }, authority: vi.fn(), notify: vi.fn(),
}));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../routes/notifications.js', () => ({ appendNotification: notify }));
vi.mock('../routes/integrations.js', () => ({ deactivateHrmsEmployeeDetailed: vi.fn(), fetchHrmsReactivationStatus: vi.fn(), submitHrmsRestorationInterest: vi.fn() }));
vi.mock('./notification-recipients.service.js', () => ({ resolveNotificationRecipients: vi.fn() }));
vi.mock('./email.service.js', () => ({ EmailService: { send: vi.fn() } }));
vi.mock('./reporting-approval.service.js', () => ({ closeApprovalNotifications: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./access-case-authority.js', async importOriginal => ({
  ...await importOriginal<typeof import('./access-case-authority.js')>(), accessCaseReviewContext: authority,
}));
// Avoid loading the HTTP permission module through the real action evaluator.
vi.mock('../routes/rbac.js', () => ({ permissionFor: vi.fn(), accessAtLeast: vi.fn() }));
import { decideAccessCase, ensureReviewSteps } from './account-access.service.js';

const review = { id: 'case-id', caseId: 'PR-test', tenantId: 't', repId: 'rep', status: 'PENDING',
  version: 3, currentStage: 1, currentApproverId: 'manager',
  reviewSteps: [{ id: 'step1', level: 1, approverId: 'manager', status: 'PENDING', label: 'Manager review' },
    { id: 'step2', level: 2, approverId: 'final-admin', status: 'PENDING', label: 'Final administrator review' }] };
const input = { tenantId: 't', actorId: 'admin', actorRole: 'admin', caseId: 'PR-test',
  action: 'CLEAR' as const, reason: 'Evidence reviewed', version: 3 };
beforeEach(() => {
  vi.clearAllMocks();
  authority.mockImplementation(async (tenantId, actorId) => ({ tenantId, actorId, eligible: true,
    admin: actorId === 'admin', reportingIds: actorId === 'boss' ? ['manager', 'rep'] : [] }));
  db.unlockRequest.findFirst.mockResolvedValue(review);
  db.unlockRequest.updateMany.mockResolvedValue({ count: 1 });
  db.unlockRequest.findUniqueOrThrow.mockResolvedValue({ ...review, status: 'CLOSED' });
  db.user.findUnique.mockResolvedValue({ id: 'rep', name: 'Employee', managerId: 'manager', hrmsEmployeeId: 'hr', hrmsStatus: 'active' });
  db.user.findMany.mockResolvedValue([]);
  db.user.findFirst.mockResolvedValue({ id: 'admin', role: 'admin', managerId: null });
  db.tenant.findUnique.mockResolvedValue({ settings: {} });
  db.$transaction.mockImplementation(async callback => callback(db));
  notify.mockResolvedValue(undefined);
});
describe('case decisions by higher reviewers', () => {
  it('allows an admin to clear at stage one and records the actual actor', async () => {
    await decideAccessCase(input);
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountStatus: 'ACTIVE' }) }));
    expect(db.accessReviewStep.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SUPERSEDED' }) }));
    expect(db.accessCaseEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      actorId: 'admin', metadata: expect.objectContaining({ assignedApproverId: 'manager', actedBy: 'admin', authority: 'administrator' }),
    }) }));
    expect(db.hrmsAccessDelivery.upsert).not.toHaveBeenCalled();
  });
  it('preserves durable HRMS deactivation for an administrative block', async () => {
    await decideAccessCase({ ...input, action: 'BLOCK' });
    expect(db.hrmsAccessDelivery.upsert).toHaveBeenCalledTimes(1);
    expect(db.refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });
  it('allows a higher manager to forward the current step without impersonation', async () => {
    await decideAccessCase({ ...input, actorId: 'boss', actorRole: 'manager', action: 'FORWARD', recommendation: 'CLEAR' });
    expect(db.unlockRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      currentStage: 2, currentApproverId: 'final-admin', reviewedBy: 'boss',
    }) }));
    expect(db.accessCaseEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'boss' }) }));
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it('does not allow managers to finalize or unrelated reviewers to forward', async () => {
    await expect(decideAccessCase({ ...input, actorId: 'boss', actorRole: 'manager' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(decideAccessCase({ ...input, actorId: 'other', actorRole: 'manager', action: 'FORWARD' })).rejects.toMatchObject({ statusCode: 403 });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects self-review and HRMS-inactive restoration', async () => {
    await expect(decideAccessCase({ ...input, actorId: 'rep' })).rejects.toMatchObject({ code: 'self_review' });
    db.user.findUnique.mockResolvedValue({ id: 'rep', hrmsEmployeeId: 'hr', hrmsStatus: 'inactive' });
    await expect(decideAccessCase(input)).rejects.toMatchObject({ code: 'hrms_reactivation_required' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects stale versions and loses a concurrent decision safely', async () => {
    await expect(decideAccessCase({ ...input, version: 2 })).rejects.toMatchObject({ code: 'case_version_conflict' });
    db.unlockRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(decideAccessCase(input)).rejects.toMatchObject({ code: 'case_version_conflict' });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.accessCaseEvent.create).not.toHaveBeenCalled();
  });
  it('scopes legacy lookup by tenant before any initialization', async () => {
    db.unlockRequest.findFirst.mockResolvedValue(null);
    await expect(decideAccessCase(input)).rejects.toMatchObject({ code: 'not_found' });
    expect(db.unlockRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't', caseId: 'PR-test' } }));
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('does not reset a legacy case finalized while its steps were being initialized', async () => {
    db.unlockRequest.findFirst.mockResolvedValueOnce({ ...review, reviewSteps: [] })
      .mockResolvedValueOnce({ ...review, status: 'CLOSED', reviewSteps: [] });
    expect(await ensureReviewSteps('t', 'PR-test')).toMatchObject({ status: 'CLOSED' });
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.unlockRequest.updateMany).not.toHaveBeenCalled();
    expect(db.accessReviewStep.update).not.toHaveBeenCalled();
  });
});
