import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: { hrmsPayrollEnrollment: { findMany: vi.fn() }, tourPlan: { findFirst: vi.fn() },
  verifiedWorkday: { findFirst: vi.fn() }, user: { findFirst: vi.fn() }, unlockRequest: { findFirst: vi.fn() }, dcr: { findFirst: vi.fn() } } }));
vi.mock('../../db.js', () => ({ prisma: db }));
import { attendanceDeliveryGuard } from './attendance-delivery-guard.js';
const payload: any = { employeeId: 'employee', workDate: '2026-11-01', evidenceHash: 'hash', approvedPlan: { revision: 1 },
  attendanceAssessment: { dcr: { id: 'dcr', revision: 1, approvedById: 'manager', approvedAt: '2026-11-02T00:00:00Z' } } };
beforeEach(() => { vi.resetAllMocks(); db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep' }]);
  db.tourPlan.findFirst.mockResolvedValue({ id: 'plan' }); db.verifiedWorkday.findFirst.mockResolvedValue({ evidenceHash: 'hash' });
  db.user.findFirst.mockResolvedValue({ complianceStatus: 'CLEAR' }); db.dcr.findFirst.mockResolvedValue({ id: 'dcr' }); });
describe('queued attendance authorization', () => {
  it('allows the current approved basis and scopes every business lookup', async () => {
    await attendanceDeliveryGuard('tenant', 'connection', payload);
    expect(db.dcr.findFirst.mock.calls[0]![0].where).toMatchObject({ tenantId: 'tenant', repId: 'rep', status: 'approved', revision: 1 });
  });
  it('holds a reopened report before first delivery', async () => {
    db.dcr.findFirst.mockResolvedValue(null);
    await expect(attendanceDeliveryGuard('tenant', 'connection', payload)).rejects.toThrow('attendance_waiting_dcr');
  });
  it('holds an intervening evidence revision or withdrawn work plan', async () => {
    db.verifiedWorkday.findFirst.mockResolvedValue({ evidenceHash: 'new' });
    await expect(attendanceDeliveryGuard('tenant', 'connection', payload)).rejects.toThrow('attendance_requirements_not_met');
    db.tourPlan.findFirst.mockResolvedValue(null);
    await expect(attendanceDeliveryGuard('tenant', 'connection', payload)).rejects.toThrow('attendance_requirements_not_met');
  });
  it('honors a newly blocking compliance case', async () => {
    db.user.findFirst.mockResolvedValue({ currentCaseId: 'case', complianceStatus: 'BLOCKED_HRMS' });
    db.unlockRequest.findFirst.mockResolvedValue({ id: 'case' });
    await expect(attendanceDeliveryGuard('tenant', 'connection', payload)).rejects.toThrow('attendance_compliance_hold');
  });
  it('keeps legacy delivery unchanged', async () => {
    await attendanceDeliveryGuard('tenant', 'connection', { ...payload, attendanceAssessment: undefined });
    expect(db.hrmsPayrollEnrollment.findMany).not.toHaveBeenCalled();
  });
});
