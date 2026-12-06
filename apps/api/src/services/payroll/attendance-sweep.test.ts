import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, calculate, prepare } = vi.hoisted(() => ({ db: {
  hrmsPayrollEnrollment: { findMany: vi.fn() }, fieldDaySession: { findMany: vi.fn() }, verifiedWorkday: { findFirst: vi.fn() },
  payrollOutbox: { findFirst: vi.fn() }, hrmsPayrollConnection: { update: vi.fn() },
}, calculate: vi.fn(), prepare: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./workday-ledger.js', () => ({ calculateWorkday: calculate }));
vi.mock('./preparation.js', () => ({ preparePayrollSource: prepare }));
import { sweepAutomaticAttendance } from './attendance-sweep.js';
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
