import { beforeEach, describe, expect, it, vi } from 'vitest';
const { user, permissionFor } = vi.hoisted(() => ({ user: { findFirst: vi.fn(), findMany: vi.fn() }, permissionFor: vi.fn() }));
vi.mock('../db.js', () => ({ prisma: { user } }));
vi.mock('../routes/rbac.js', () => ({ permissionFor, accessAtLeast: (a: string, b: string) => a === b }));
import { canReviewDescendant, reportingApprovalSubjects, reportingApprovalSubjectsForModules } from './reporting-approval.service.js';
describe('reporting approval authority', () => {
  beforeEach(() => { vi.resetAllMocks(); permissionFor.mockResolvedValue('full'); user.findFirst.mockResolvedValue({ role: 'manager', accountStatus: 'ACTIVE', complianceStatus: 'CLEAR', hrmsEmployeeId: null }); });
  it('includes direct and indirect reports and terminates cycles', async () => {
    user.findMany.mockResolvedValueOnce([{ id: 'junior' }]).mockResolvedValueOnce([{ id: 'rep' }]).mockResolvedValueOnce([{ id: 'boss' }]);
    expect(await reportingApprovalSubjects('tenant', 'boss', 'dcr')).toEqual(['junior', 'rep']);
  });
  it('excludes unrelated staff and self', async () => {
    user.findMany.mockResolvedValue([]);
    expect(await canReviewDescendant('tenant', 'boss', 'other', 'dcr')).toBe(false);
    expect(await canReviewDescendant('tenant', 'boss', 'boss', 'dcr')).toBe(false);
  });
  it('requires active employment and full module permission', async () => {
    permissionFor.mockResolvedValue('read');
    expect(await reportingApprovalSubjects('tenant', 'boss', 'dcr')).toEqual([]);
    permissionFor.mockResolvedValue('full');
    user.findFirst.mockResolvedValue({ role: 'manager', accountStatus: 'ACTIVE', complianceStatus: 'CLEAR', hrmsEmployeeId: 'hr', hrmsStatus: 'inactive' });
    expect(await reportingApprovalSubjects('tenant', 'boss', 'dcr')).toEqual([]);
    expect(user.findMany).not.toHaveBeenCalled();
  });
  it('walks once for multiple queues while retaining separate module permissions', async () => {
    permissionFor.mockImplementation(async (_tenant, _role, module) => module === 'orders' ? 'read' : 'full');
    user.findMany.mockResolvedValueOnce([{ id: 'rep' }]).mockResolvedValueOnce([]);
    expect(await reportingApprovalSubjectsForModules('tenant', 'boss', ['dcr', 'doctors', 'orders'])).toEqual({ dcr: ['rep'], doctors: ['rep'], orders: [] });
    expect(user.findFirst).toHaveBeenCalledTimes(1);
    expect(user.findMany).toHaveBeenCalledTimes(2);
  });
});
