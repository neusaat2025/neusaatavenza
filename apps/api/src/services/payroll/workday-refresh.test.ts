import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, calculate, prepare } = vi.hoisted(() => ({ db: {
  hrmsPayrollEnrollment: { findMany: vi.fn() }, fieldDaySession: { findMany: vi.fn() }, payrollOutbox: { findMany: vi.fn() },
}, calculate: vi.fn(), prepare: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./workday-ledger.js', () => ({ calculateWorkday: calculate }));
vi.mock('./preparation.js', () => ({ preparePayrollSource: prepare }));
const { refreshEnrolledWorkdays } = await import('./workday-refresh.js');
const input = { tenantId: 'tenant', connectionId: 'conn', from: new Date('2026-09-01'), to: new Date('2026-09-15') };
beforeEach(() => {
  vi.resetAllMocks();
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', effectiveFrom: input.from, effectiveTo: null }]);
  prepare.mockImplementation(async (_source, task) => { try { await task(); return true; } catch { return false; } });
});
describe('bounded workday reconciliation', () => {
  it('continues after a failed older day and retains it in the failure result', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([{ id: 'old-failure' }, { id: 'valid' }]);
    calculate.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({});
    expect(await refreshEnrolledWorkdays(input)).toEqual({ successful: 1, failures: ['old-failure'], skipped: 0, truncated: false });
    expect(calculate).toHaveBeenLastCalledWith('tenant', 'valid');
  });
  it('uses a cursor after 100 days instead of dropping older history', async () => {
    db.fieldDaySession.findMany.mockResolvedValueOnce(Array.from({ length: 100 }, (_, n) => ({ id: `day${n}` }))).mockResolvedValueOnce([{ id: 'last' }]);
    expect((await refreshEnrolledWorkdays(input)).successful).toBe(101);
    expect(db.fieldDaySession.findMany.mock.calls[1]![0]).toMatchObject({ cursor: { id: 'day99' }, skip: 1 });
  });
  it('restricts refresh to caller-visible representatives and enrollment dates', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([]);
    await refreshEnrolledWorkdays({ ...input, repIds: ['rep'] });
    expect(db.hrmsPayrollEnrollment.findMany.mock.calls[0]![0].where).toMatchObject({ tenantId: 'tenant', connectionId: 'conn', repId: { in: ['rep'] } });
    expect(db.fieldDaySession.findMany.mock.calls[0]![0].where).toMatchObject({ tenantId: 'tenant', OR: [{ mrId: 'rep', workDate: { gte: input.from } }] });
  });
  it('never queries all employees when the visible/enrolled population is empty', async () => {
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([]);
    expect(await refreshEnrolledWorkdays({ ...input, repIds: [] })).toEqual({ successful: 0, failures: [], skipped: 0, truncated: false });
    expect(db.fieldDaySession.findMany).not.toHaveBeenCalled();
  });
  it('skips older days HRMS already has, but still prepares older days it does not', async () => {
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'emp', effectiveFrom: input.from, effectiveTo: null }]);
    db.fieldDaySession.findMany.mockResolvedValue([
      { id: 'old-received', mrId: 'rep', workDate: new Date('2026-09-02') },
      { id: 'old-missed', mrId: 'rep', workDate: new Date('2026-09-03') },
      { id: 'recent', mrId: 'rep', workDate: new Date('2026-09-14') },
    ]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-02' }]);
    const result = await refreshEnrolledWorkdays({ ...input, skipReceivedBefore: new Date('2026-09-10') });
    expect(result).toMatchObject({ successful: 2, skipped: 1 });
    expect(calculate.mock.calls.map(c => c[1])).toEqual(['old-missed', 'recent']);
    expect(db.payrollOutbox.findMany.mock.calls[0]![0].where.sourceId).toEqual({ in: ['emp:2026-09-02', 'emp:2026-09-03'] });
  });
  it('bounds an interactive refresh and explicitly reports truncation', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([{ id: 'one' }]);
    expect((await refreshEnrolledWorkdays({ ...input, maxRows: 1 })).truncated).toBe(true);
    expect(db.fieldDaySession.findMany.mock.calls[0]![0].take).toBe(1);
  });
});
