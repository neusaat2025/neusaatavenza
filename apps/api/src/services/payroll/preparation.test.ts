import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, permission } = vi.hoisted(() => ({ db: { $transaction: vi.fn(), $executeRaw: vi.fn(),
  payrollIntegrationIncident: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() }, alert: { upsert: vi.fn() },
  payrollNotificationEvent:{upsert:vi.fn()},
}, permission: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('../../routes/rbac.js', () => ({ permissionFor: permission }));
const { preparePayrollSource, reconcilePreparationAlerts } = await import('./preparation.js');
const source = { tenantId: 'tenant', connectionId: 'conn', sourceType: 'workday', sourceId: 'day' };
beforeEach(() => { vi.resetAllMocks(); db.$transaction.mockImplementation(fn => fn(db)); });
describe('durable preparation incidents', () => {
  it('records a source failure without leaking exception messages or aborting the caller', async () => {
    expect(await preparePayrollSource(source, async () => { throw new Error('private employee payload'); })).toBe(false);
    expect(db.payrollIntegrationIncident.upsert.mock.calls[0]![0].create).toMatchObject({ ...source, reasonCode: 'workday_preparation_failed' });
    expect(JSON.stringify(db.payrollIntegrationIncident.upsert.mock.calls)).not.toContain('private');
  });
  it('retains one generation while unresolved and advances on a new failure after recovery', async () => {
    db.payrollIntegrationIncident.findUnique.mockResolvedValue({ status: 'open' });
    const fail = async () => { throw new Error('failure'); };
    await preparePayrollSource(source, fail);
    expect(db.payrollIntegrationIncident.upsert.mock.calls[0]![0].update.generation).toBeUndefined();
    db.payrollIntegrationIncident.findUnique.mockResolvedValue({ status: 'recovered' });
    await preparePayrollSource(source, fail);
    expect(db.payrollIntegrationIncident.upsert.mock.calls[1]![0].update.generation).toEqual({ increment: 1 });
  });
  it('records recovery after a successful retry independently of payroll payment', async () => {
    expect(await preparePayrollSource(source, async () => {})).toBe(true);
    expect(db.payrollIntegrationIncident.updateMany.mock.calls[0]![0]).toMatchObject({ where: { tenantId: 'tenant', status: 'open' }, data: { status: 'recovered' } });
    expect(db.payrollIntegrationIncident.upsert).not.toHaveBeenCalled();
  });
  it('deduplicates alerts by generation and does not notify ordinary employees', async () => {
    const incident = { id: 'incident', ...source, status: 'open', generation: 1, notifiedGeneration: 0, recoveredGeneration: 0, reasonCode: 'workday_preparation_failed' };
    db.payrollIntegrationIncident.findMany.mockResolvedValue([incident]);
    db.user.findMany.mockResolvedValue([{ id: 'admin', role: 'admin' }, { id: 'restricted', role: 'admin' }]);
    permission.mockResolvedValueOnce('full').mockResolvedValueOnce('read');
    await reconcilePreparationAlerts('tenant');
    expect(db.alert.upsert).toHaveBeenCalledOnce();
    expect(db.alert.upsert.mock.calls[0]![0].create.userId).toBe('admin');
    db.payrollIntegrationIncident.findMany.mockResolvedValue([{ ...incident, notifiedGeneration: 1 }]);
    await reconcilePreparationAlerts('tenant');
    expect(db.alert.upsert).toHaveBeenCalledOnce();
  });
  it('emits one recovery notification only for an incident previously notified', async () => {
    db.payrollIntegrationIncident.findMany.mockResolvedValue([{ id: 'incident', ...source, status: 'recovered', generation: 2,
      notifiedGeneration: 2, recoveredGeneration: 1 }]);
    db.user.findMany.mockResolvedValue([{ id: 'admin', role: 'admin' }]); permission.mockResolvedValue('full');
    await reconcilePreparationAlerts('tenant');
    expect(db.alert.upsert.mock.calls[0]![0].create.type).toBe('hrms.payroll.preparation.recovered');
    expect(db.payrollNotificationEvent.upsert.mock.calls[0]![0].create).toMatchObject({
      deliveredAt:expect.any(Date),lastError:'technical_preparation_inbox_only',
      deepLink:'/settings/integrations/payroll?section=history&connection=conn',
    });
    expect(db.payrollIntegrationIncident.updateMany.mock.calls[0]![0].data.recoveredGeneration).toBe(2);
  });
});
