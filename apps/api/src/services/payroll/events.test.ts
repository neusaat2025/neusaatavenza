/**
 * The history must never be the reason a run fails, and must not be the reason
 * a failure disappears either.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => ({ db: {
  payrollIntegrationEvent: { create: vi.fn(), deleteMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
} as Record<string, any> }));
vi.mock('../../db.js', () => ({ prisma: db }));
const { recordPayrollEvent, trimPayrollEvents, lastPayrollEvent, listPayrollEvents, EVENT_RETENTION_DAYS } = await import('./events.js');

beforeEach(() => { vi.clearAllMocks(); db.payrollIntegrationEvent.create.mockResolvedValue({}); });

describe('integration history', () => {
  it('records a failed run, which previously left no trace at all', async () => {
    await recordPayrollEvent({ tenantId: 't1', kind: 'configuration_import', status: 'failed',
      message: '2 HRMS employee(s) have no Avenza user', actorId: 'admin-1' });
    expect(db.payrollIntegrationEvent.create.mock.calls[0]![0].data).toMatchObject({
      tenantId: 't1', kind: 'configuration_import', status: 'failed', actorId: 'admin-1' });
  });

  it('never breaks the run it is describing', async () => {
    db.payrollIntegrationEvent.create.mockRejectedValue(new Error('table missing'));
    await expect(recordPayrollEvent({ tenantId: 't1', kind: 'delivery', status: 'success', message: 'Sent 3 items' }))
      .resolves.toBeUndefined();
  });

  it('keeps a long message inside its column', async () => {
    await recordPayrollEvent({ tenantId: 't1', kind: 'sync_now', status: 'failed', message: 'x'.repeat(900) });
    expect(db.payrollIntegrationEvent.create.mock.calls[0]![0].data.message).toHaveLength(500);
  });

  it('trims history beyond the retention window', async () => {
    db.payrollIntegrationEvent.deleteMany.mockResolvedValue({ count: 7 });
    expect(await trimPayrollEvents('t1', new Date('2026-10-04T00:00:00Z'))).toBe(7);
    const cutoff = db.payrollIntegrationEvent.deleteMany.mock.calls[0]![0].where.createdAt.lt as Date;
    expect(cutoff).toEqual(new Date(+new Date('2026-10-04T00:00:00Z') - EVENT_RETENTION_DAYS * 86400000));
  });

  it('degrades instead of taking the health card down before its migration runs', async () => {
    // An unguarded read returned 500 for the whole Connection health card on a
    // server where `prisma migrate deploy` had not been run yet.
    const pending = Object.assign(new Error('table does not exist'), { code: 'P2021' });
    db.payrollIntegrationEvent.findFirst.mockRejectedValue(pending);
    db.payrollIntegrationEvent.findMany.mockRejectedValue(pending);
    db.payrollIntegrationEvent.count.mockRejectedValue(pending);
    db.payrollIntegrationEvent.deleteMany.mockRejectedValue(pending);
    await expect(lastPayrollEvent('t1', 'configuration_import')).resolves.toBeNull();
    await expect(listPayrollEvents('t1', {})).resolves.toEqual({ items: [], total: 0, pending: true });
    await expect(trimPayrollEvents('t1')).resolves.toBe(0);
  });

  it('still surfaces a real database failure', async () => {
    db.payrollIntegrationEvent.findFirst.mockRejectedValue(Object.assign(new Error('connection lost'), { code: '08006' }));
    await expect(lastPayrollEvent('t1', 'configuration_import')).rejects.toThrow('connection lost');
  });
});
