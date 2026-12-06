import { beforeEach, describe, expect, it, vi } from 'vitest';
const { user, permissionFor } = vi.hoisted(() => ({
  user: { findFirst: vi.fn(), findMany: vi.fn() }, permissionFor: vi.fn(),
}));
vi.mock('../db.js', () => ({ prisma: { user } }));
vi.mock('../routes/rbac.js', () => ({ permissionFor, accessAtLeast: (value: string) => value === 'full' }));
import { accessCaseActions, accessCaseReviewContext } from './access-case-authority.js';

const review = { tenantId: 't', repId: 'rep', status: 'PENDING', currentStage: 1, currentApproverId: 'manager',
  reviewSteps: [{ level: 1, approverId: 'manager', status: 'PENDING' }, { level: 2, approverId: 'admin', status: 'PENDING' }] };
beforeEach(() => {
  vi.resetAllMocks();
  user.findFirst.mockResolvedValue({ role: 'manager', accountStatus: 'ACTIVE', complianceStatus: 'CLEAR', hrmsEmployeeId: null });
  user.findMany.mockImplementation(async ({ where }: any) => where.managerId.in.includes('director') ? [{ id: 'boss' }]
    : where.managerId.in.includes('boss') ? [{ id: 'manager' }]
    : where.managerId.in.includes('manager') ? [{ id: 'rep' }] : []);
  permissionFor.mockResolvedValue('full');
});
describe('access case review authority', () => {
  it('allows the assigned reviewer and every reporting ancestor to forward', async () => {
    expect(accessCaseActions(await accessCaseReviewContext('t', 'manager'), review)).toEqual(['FORWARD']);
    expect(accessCaseActions(await accessCaseReviewContext('t', 'boss'), review)).toEqual(['FORWARD']);
    expect(accessCaseActions(await accessCaseReviewContext('t', 'director'), review)).toEqual(['FORWARD']);
  });
  it('denies an unrelated manager and a subordinate of the assigned reviewer', async () => {
    expect(accessCaseActions(await accessCaseReviewContext('t', 'unrelated'), review)).toEqual([]);
    expect(accessCaseActions(await accessCaseReviewContext('t', 'rep'), review)).toEqual([]);
  });
  it.each(['admin', 'super_admin'])('allows %s to finalize at the first stage', async role => {
    user.findFirst.mockResolvedValue({ role, accountStatus: 'ACTIVE', complianceStatus: 'CLEAR' });
    expect(accessCaseActions(await accessCaseReviewContext('t', role), review)).toEqual(['FORWARD', 'CLEAR', 'BLOCK']);
    expect(accessCaseActions(await accessCaseReviewContext('t', 'rep'), review)).toEqual([]);
  });
  it('does not allow a previous manager to act after forwarding to an unrelated compliance reviewer', async () => {
    const forwarded = { ...review, currentStage: 2, currentApproverId: 'compliance',
      reviewSteps: [{ level: 1, approverId: 'manager', status: 'FORWARDED' },
        { level: 2, approverId: 'compliance', status: 'PENDING' }, { level: 3, approverId: 'admin', status: 'PENDING' }] };
    expect(accessCaseActions(await accessCaseReviewContext('t', 'boss'), forwarded)).toEqual([]);
  });
  it('denies inactive, restricted and HRMS-inactive reviewers', async () => {
    for (const extra of [{ accountStatus: 'LOCKED' }, { complianceStatus: 'UNDER_REVIEW' }, { hrmsEmployeeId: 'hr', hrmsStatus: 'inactive' }]) {
      user.findFirst.mockResolvedValue({ role: 'admin', accountStatus: 'ACTIVE', complianceStatus: 'CLEAR', ...extra });
      expect(accessCaseActions(await accessCaseReviewContext('t', 'admin'), review)).toEqual([]);
    }
  });
  it('requires Full Compliance permission even for an assigned reviewer', async () => {
    permissionFor.mockResolvedValue('read');
    expect(accessCaseActions(await accessCaseReviewContext('t', 'manager'), review)).toEqual([]);
  });
  it('denies another tenant, closed cases and inconsistent assignments', async () => {
    const authority = await accessCaseReviewContext('t', 'manager');
    for (const extra of [{ tenantId: 'other' }, { status: 'CLOSED' }, { currentApproverId: 'someone-else' }]) {
      expect(accessCaseActions(authority, { ...review, ...extra })).toEqual([]);
    }
  });
});
