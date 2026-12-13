import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, calculate, prepare, checkFieldDayOf } = vi.hoisted(() => ({ db: {
  hrmsPayrollEnrollment: { findMany: vi.fn(), findFirst: vi.fn() }, fieldDaySession: { findMany: vi.fn(), findUnique: vi.fn() }, tourPlan: { findFirst: vi.fn() }, verifiedWorkday: { findFirst: vi.fn() },
  payrollOutbox: { findFirst: vi.fn() }, hrmsPayrollConnection: { update: vi.fn() },
}, calculate: vi.fn(), prepare: vi.fn(), checkFieldDayOf: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./workday-ledger.js', () => ({ calculateWorkday: calculate }));
vi.mock('./preparation.js', () => ({ preparePayrollSource: prepare }));
vi.mock('../hr/field-attendance-sweep.js', () => ({ checkFieldDayOf }));
import { refreshAttendanceForPlan, sweepAutomaticAttendance } from './attendance-sweep.js';
const connection = { id: 'connection', tenantId: 'tenant', attendancePolicyFrom: new Date('2026-11-01'), attendanceSweepCursor: null };
const day = { id: 'day', mrId: 'rep', workDate: new Date('2026-11-01') };
beforeEach(() => { vi.resetAllMocks(); db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'employee', effectiveFrom: new Date('2026-10-01') }]);
  db.fieldDaySession.findMany.mockResolvedValue([day]); prepare.mockImplementation(async (_source, task) => { try { await task(); return true; } catch { return false; } }); });
describe('durable automatic attendance sweep', () => {
  it('leaves unadopted connections alone', async () => {
    await sweepAutomaticAttendance({ ...connection, attendancePolicyFrom: null }); expect(calculate).not.toHaveBeenCalled();
  });
  it('resumes the persisted cursor after a worker restart and clears it after completion', async () => {
    await sweepAutomaticAttendance({ ...connection, attendanceSweepCursor: 'previous-batch' });
    expect(db.fieldDaySession.findMany.mock.calls[0]![0].where).toMatchObject({ tenantId: 'tenant', id: { gt: 'previous-batch' }, workDate: { gte: connection.attendancePolicyFrom } });
    expect(calculate).toHaveBeenCalledWith('tenant', 'day');
    expect(db.hrmsPayrollConnection.update).toHaveBeenCalledWith({ where: { id: 'connection' }, data: { attendanceSweepCursor: null } });
  });
  it('continues past one failed source and retries it on the next pass', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([day, { ...day, id: 'second' }]); calculate.mockRejectedValueOnce(new Error('VPS unavailable'));
    await sweepAutomaticAttendance(connection); await sweepAutomaticAttendance(connection);
    expect(calculate.mock.calls.map(c => c[1])).toEqual(['day', 'second', 'day', 'second']);
  });
  it('preserves received legacy days instead of replaying attendance or payments', async () => {
    db.verifiedWorkday.findFirst.mockResolvedValue({ calculation: {} }); db.payrollOutbox.findFirst.mockResolvedValue({ id: 'receipt' });
    await sweepAutomaticAttendance(connection); expect(calculate).not.toHaveBeenCalled();
  });
});

describe('approving a tour plan re-checks days already worked', () => {
  it('re-checks every worked day of the plan month for that rep, not other months or people', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ repId: 'rep', month: '2026-12' });
    db.fieldDaySession.findMany.mockResolvedValue([{ workDate: new Date('2026-12-11') }, { workDate: new Date('2026-12-13') }]);
    checkFieldDayOf.mockResolvedValue(true);
    await refreshAttendanceForPlan('tenant', 'plan');
    expect(db.tourPlan.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant', id: 'plan' } }));
    expect(db.fieldDaySession.findMany.mock.calls[0]![0].where).toEqual({ tenantId: 'tenant', mrId: 'rep',
      workDate: { gte: new Date('2026-12-01T00:00:00Z'), lt: new Date('2027-01-01T00:00:00Z') } });
    expect(checkFieldDayOf.mock.calls).toEqual([['tenant', 'rep', new Date('2026-12-11')], ['tenant', 'rep', new Date('2026-12-13')]]);
  });
  it('recalculates the day for HRMS when built-in field attendance does not cover it', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ repId: 'rep', month: '2026-11' });
    db.fieldDaySession.findMany.mockResolvedValue([{ workDate: new Date('2026-11-05') }]);
    checkFieldDayOf.mockResolvedValue(false);
    db.hrmsPayrollEnrollment.findFirst.mockResolvedValue({ connectionId: 'connection' });
    db.fieldDaySession.findUnique.mockResolvedValue({ id: 'day' });
    await refreshAttendanceForPlan('tenant', 'plan');
    expect(prepare.mock.calls[0]![0]).toEqual({ tenantId: 'tenant', connectionId: 'connection', sourceType: 'workday', sourceId: 'day' });
    expect(calculate).toHaveBeenCalledWith('tenant', 'day');
  });
  it('one failing day does not stop the rest, and a missing plan does nothing', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ repId: 'rep', month: '2026-12' });
    db.fieldDaySession.findMany.mockResolvedValue([{ workDate: new Date('2026-12-11') }, { workDate: new Date('2026-12-12') }]);
    checkFieldDayOf.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(true);
    await refreshAttendanceForPlan('tenant', 'plan');
    expect(checkFieldDayOf).toHaveBeenCalledTimes(2);
    db.tourPlan.findFirst.mockResolvedValue(null); checkFieldDayOf.mockClear();
    await refreshAttendanceForPlan('tenant', 'gone');
    expect(checkFieldDayOf).not.toHaveBeenCalled();
  });
});
