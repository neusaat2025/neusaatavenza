import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ tick: null as (() => void) | null,
  db: { hrmsPayrollConnection: { findMany: vi.fn(), update: vi.fn() }, payrollOutbox: { updateMany: vi.fn(), count: vi.fn() },
    payrollIntegrationIncident: { findMany: vi.fn() } },
  calculate: vi.fn(), coverage: vi.fn(),
  expenses: vi.fn(), workdays: vi.fn(), deliver: vi.fn(), settlement:vi.fn(), alerts: vi.fn(), preparationAlerts: vi.fn(), prepare: vi.fn(),
  supersede: vi.fn(), backlog: vi.fn(),
}));
vi.mock('node-cron', () => ({ default: { schedule: (_cron: string, tick: () => void) => { mocks.tick = tick; return { stop: vi.fn() }; } } }));
vi.mock('../db.js', () => ({ prisma: mocks.db }));
vi.mock('../services/payroll/settlement.js',()=>({reconcilePayrollSettlement:mocks.settlement}));
vi.mock('../services/field-day.service.js', () => ({ workDateFor: () => new Date('2026-09-15') }));
vi.mock('../services/payroll/workday-refresh.js', () => ({ refreshEnrolledWorkdays: mocks.workdays }));
vi.mock('../services/payroll/workday-ledger.js', () => ({ calculateWorkday: mocks.calculate }));
vi.mock('../services/payroll/coverage.js', () => ({ alertCoverageGaps: mocks.coverage }));
vi.mock('../services/payroll/preparation.js', () => ({ preparePayrollSource: mocks.prepare, reconcilePreparationAlerts: mocks.preparationAlerts }));
vi.mock('../services/payroll/delivery.js', () => ({ deliverPayrollOutbox: mocks.deliver, reconcileExpenseOutbox: mocks.expenses,
  reconcileIntegrationAlerts: mocks.alerts, supersedeOlderOutboxRevisions: mocks.supersede, releaseApprovedBacklog: mocks.backlog,
  retryablePayrollHold: { OR: [{ lastErrorCode: { startsWith: 'hrms_' } }, { lastErrorCode: 'secure_hrms_url_required' }] } }));
const { startHrmsPayrollWorker } = await import('./hrms-payroll.worker.js');
const connection = { id: 'conn', tenantId: 'tenant', timezone: 'UTC', lastRunDate: null,
  enrollments: [{ effectiveFrom: new Date('2026-08-01') }] };
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-15T04:00:00Z'));
  vi.stubEnv('HRMS_PAYROLL_SHADOW_SYNC_ENABLED', 'true');
  vi.stubEnv('HRMS_PAYROLL_SYNC_ENABLED','false');
  mocks.db.hrmsPayrollConnection.findMany.mockResolvedValue([connection]);
  mocks.expenses.mockResolvedValue(true); mocks.workdays.mockResolvedValue({ failures: [] });
  mocks.prepare.mockImplementation(async (_source, task) => { try { await task(); return true; } catch { return false; } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
async function tick() { const worker = startHrmsPayrollWorker(); mocks.tick!(); await worker.close(); }
describe('HRMS daily recovery worker', () => {
  it('finishes the night even when one workday cannot be prepared, and still delivers', async () => {
    mocks.workdays.mockResolvedValue({ failures: ['older-day'] });
    await tick();
    expect(mocks.deliver).toHaveBeenCalledWith('conn');
    // One bad day no longer re-runs the whole scan every five minutes: it
    // stays an open incident and is retried on its own.
    expect(mocks.db.hrmsPayrollConnection.update).toHaveBeenCalledWith({ where: { id: 'conn' }, data: { lastRunDate: '2026-09-15' } });
    expect(mocks.preparationAlerts).toHaveBeenCalledWith('tenant');
    expect(mocks.coverage).toHaveBeenCalledWith('tenant', new Date('2026-09-15'));
  });
  it('isolates an expense-list failure from workday preparation and delivery', async () => {
    mocks.expenses.mockRejectedValue(new Error('database scan failed'));
    await tick();
    expect(mocks.workdays).toHaveBeenCalledOnce();
    expect(mocks.deliver).toHaveBeenCalledOnce();
    expect(mocks.settlement).toHaveBeenCalledWith('conn');
  });
  it('after the nightly run, retries only the days that failed', async () => {
    mocks.db.hrmsPayrollConnection.findMany.mockResolvedValue([{ ...connection, lastRunDate: '2026-09-15' }]);
    mocks.db.payrollIntegrationIncident.findMany.mockResolvedValue([{ sourceType: 'workday', sourceId: 'session-7' }]);
    await tick();
    expect(mocks.workdays).not.toHaveBeenCalled();
    expect(mocks.calculate).toHaveBeenCalledWith('tenant', 'session-7');
    expect(mocks.deliver).toHaveBeenCalledOnce();
  });
  it('re-runs the scan when the scan itself failed', async () => {
    mocks.db.hrmsPayrollConnection.findMany.mockResolvedValue([{ ...connection, lastRunDate: '2026-09-15' }]);
    mocks.db.payrollIntegrationIncident.findMany.mockResolvedValue([{ sourceType: 'workday_scan', sourceId: 'conn' }]);
    await tick();
    expect(mocks.db.hrmsPayrollConnection.update).toHaveBeenCalledWith({ where: { id: 'conn' }, data: { lastRunDate: null } });
  });
  it('says so in the log when delivery is blocked by a connection mismatch', async () => {
    mocks.db.payrollOutbox.count.mockResolvedValue(3);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await tick();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('delivery blocked'), 'conn', { items: 3 });
    warn.mockRestore();
  });
  it('limits the nightly recalculation of old days to those HRMS does not have yet', async () => {
    await tick();
    expect(mocks.workdays.mock.calls[0]![0].skipReceivedBefore).toEqual(new Date(+new Date('2026-09-15') - 45 * 86400000));
  });
  it('reconciles enrollment history rather than only yesterday', async () => {
    await tick();
    expect(mocks.workdays.mock.calls[0]![0]).toMatchObject({ from: new Date('2026-08-01'), to: new Date('2026-09-14') });
    expect(mocks.db.hrmsPayrollConnection.update).toHaveBeenCalledWith({ where: { id: 'conn' }, data: { lastRunDate: '2026-09-15' } });
    expect(mocks.db.payrollOutbox.updateMany.mock.calls[0]![0].where.OR).toContainEqual({ lastErrorCode: { startsWith: 'hrms_' } });
  });
  it('supersedes old revisions and sends pending approvals once a day, without blocking delivery', async () => {
    mocks.backlog.mockRejectedValue(new Error('backlog failed'));
    await tick();
    expect(mocks.supersede).toHaveBeenCalledWith('conn');
    expect(mocks.deliver).toHaveBeenCalledWith('conn');
  });
  it('does not run the daily scan twice but keeps delivering unresolved sources', async () => {
    mocks.db.hrmsPayrollConnection.findMany.mockResolvedValue([{ ...connection, lastRunDate: '2026-09-15' }]);
    mocks.db.payrollIntegrationIncident.findMany.mockResolvedValue([]);
    await tick();
    expect(mocks.workdays).not.toHaveBeenCalled(); expect(mocks.expenses).not.toHaveBeenCalled();
    expect(mocks.deliver).toHaveBeenCalledOnce();
  });
  it('remains opt-in and does not touch storage when the flag is off', async () => {
    vi.stubEnv('HRMS_PAYROLL_SHADOW_SYNC_ENABLED', 'false'); await tick();
    expect(mocks.db.hrmsPayrollConnection.findMany).not.toHaveBeenCalled();
  });
});
