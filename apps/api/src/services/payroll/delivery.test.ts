import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sourceHash } from './source-contract.js';
const { db, attendanceGuard } = vi.hoisted(() => ({ attendanceGuard: vi.fn(), db: {
  hrmsPayrollConnection: { findUnique: vi.fn() }, hrmsIntegration: { findUnique: vi.fn() },
  payrollOutbox: { findMany: vi.fn(), updateMany: vi.fn() },
} }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./attendance-delivery-guard.js', () => ({ attendanceDeliveryGuard: attendanceGuard }));
const { deliverPayrollOutbox, payrollAlertText, payrollEndpoint, retryAt, transportFailure } = await import('./delivery.js');
const payload = { protocolVersion: 1, sourceType: 'expense', sourceId: 'e1', revision: 1,
  employeeId: '11111111-1111-4111-8111-111111111111', expenseDate: '2026-09-01', categoryCode: 'meals',
  amount: '100.25', currency: 'INR', approvedAt: '2026-09-01T08:00:00.000Z', approvedById: 'manager', receiptReference: null };
const row = { id: 'old-failure', sourceType: 'expense', sourceId: 'e1', revision: 1, payload,
  payloadHash: sourceHash(payload), attempts: 40, lastErrorCode: 'hrms_transport_unavailable' };
const now = new Date('2026-09-15T00:00:00Z');
function withConfiguration(sender: ReturnType<typeof vi.fn>): typeof fetch {
  return vi.fn(async (url, options) => String(url).endsWith('/configuration')
    ? new Response(JSON.stringify({ protocolVersion: 1, connectionId: 'external', mode: 'shadow' }))
    : sender(url, options)) as typeof fetch;
}
beforeEach(() => {
  vi.resetAllMocks();
  db.hrmsPayrollConnection.findUnique.mockResolvedValue({ id: 'connection', externalId: 'external', tenantId: 'tenant', mode: 'shadow' });
  db.hrmsIntegration.findUnique.mockResolvedValue({ isEnabled: true, baseUrl: 'https://hrms.example/api/employees', apiKey: 'not-a-real-key' });
  db.payrollOutbox.findMany.mockResolvedValue([row]);
  db.payrollOutbox.updateMany.mockResolvedValue({ count: 1 });
});
describe('durable payroll delivery', () => {
  it('checks receiver capability again at delivery and holds without an approval workaround', async () => {
    const source = { protocolVersion: 1, sourceType: 'workday', sourceId: `${payload.employeeId}:2026-09-14`, revision: 1,
      employeeId: payload.employeeId, workDate: '2026-09-14', workType: 'training',
      approvedPlan: { id: 'plan', revision: 1, payloadHash: 'a'.repeat(64), approvedById: 'manager', approvedAt: '2026-09-13T00:00:00.000Z' },
      evidenceHash: 'b'.repeat(64), calculationVersion: 1, verifiedMetres: 0, actualMinutes: 0, verifiedCheckin: false, closed: false,
      completedVisits: 0, activityConfirmed: true, integrityReviewRequired: true,
      attendanceAssessment: { policyVersion: 1, workDate: '2026-09-14', workType: 'training', evidenceRevision: 1,
        recordedSession: true, completedCalls: 0, verifiedMetres: 0, activityConfirmed: true, blockingCaseIds: [], dcr: null,
        diagnostics: ['checkout_incomplete'], durationFinalized: false } };
    db.payrollOutbox.findMany.mockResolvedValue([{ ...row, sourceType: 'workday', payload: source, payloadHash: sourceHash(source) }]);
    const send = vi.fn();
    await deliverPayrollOutbox('connection', now, withConfiguration(send));
    expect(send).not.toHaveBeenCalled();
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'held', lastErrorCode: 'attendance_receiver_update_required' });
    expect(attendanceGuard).not.toHaveBeenCalled();
  });
  it('records technical recovery when delivery succeeds but a pilot hold remains', async () => {
    const receipt={sourceId:row.sourceId,revision:row.revision,payloadHash:row.payloadHash,receiptId:'receipt',status:'held',reasonCode:'shadow_mode'};
    await deliverPayrollOutbox('connection',now,withConfiguration(vi.fn().mockResolvedValue(new Response(JSON.stringify({results:[receipt]})))));
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({status:'held',lastErrorCode:'shadow_mode',recoveredAt:now});
  });
  it('retries a temporary per-source receiver failure without treating the whole batch as accepted', async () => {
    const receipt = { sourceId: row.sourceId, revision: 1, payloadHash: row.payloadHash,
      status: 'rejected', reasonCode: 'hrms_source_temporarily_unavailable' };
    await deliverPayrollOutbox('connection', now, withConfiguration(vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [receipt] })))));
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'retry', receiptId: null });
  });
  it('sends a verified workday to its own endpoint and validates the exact receipt', async () => {
    const employeeId = payload.employeeId;
    const source = { protocolVersion: 1, sourceType: 'workday', sourceId: `${employeeId}:2026-09-14`, revision: 1,
      employeeId, workDate: '2026-09-14', workType: 'training', approvedPlan: { id: 'plan1', revision: 1,
        payloadHash: 'a'.repeat(64), approvedById: 'manager', approvedAt: '2026-09-13T08:00:00.000Z' },
      evidenceHash: 'b'.repeat(64), calculationVersion: 1, verifiedMetres: 0, actualMinutes: 120, verifiedCheckin: true,
      closed: true, completedVisits: 0, activityConfirmed: true, integrityReviewRequired: false };
    const hash = sourceHash(source);
    db.payrollOutbox.findMany.mockResolvedValue([{ ...row, sourceType: 'workday', sourceId: source.sourceId, payload: source, payloadHash: hash }]);
    const send = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [{ sourceId: source.sourceId, revision: 1,
      payloadHash: hash, receiptId: 'workday-receipt', status: 'held', reasonCode: 'shadow_mode' }] })));
    await deliverPayrollOutbox('connection', now, withConfiguration(send));
    expect(String(send.mock.calls[0]![0])).toBe('https://hrms.example/api/integrations/avenza/workdays/batch');
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'held', receiptId: 'workday-receipt', lastErrorCode: 'shadow_mode' });
  });
  it('does not expire a source after its retry budget and never filters to yesterday', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    await deliverPayrollOutbox('connection', now, withConfiguration(fetcher));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(db.payrollOutbox.findMany.mock.calls[0]![0].where.createdAt).toBeUndefined();
    const update = db.payrollOutbox.updateMany.mock.calls[1]![0];
    expect(update.data).toMatchObject({ status: 'retry', leaseUntil: null, lastErrorCode: 'hrms_transport_unavailable' });
    expect(update.data.nextAttemptAt).toEqual(new Date(+now + 360 * 60000));
  });
  it('only acknowledges a matching receipt; HTTP 200 alone is insufficient', async () => {
    await deliverPayrollOutbox('connection', now, withConfiguration(vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })))));
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'retry', lastErrorCode: 'invalid_hrms_receipt' });
  });
  it('accepts an exact receipt without marking the source paid', async () => {
    const receipt = { sourceId: row.sourceId, revision: 1, payloadHash: row.payloadHash, receiptId: 'r1', status: 'accepted' };
    await deliverPayrollOutbox('connection', now, withConfiguration(vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [receipt] })))));
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'accepted', receiptId: 'r1', recoveredAt: now });
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data.settlementStatus).toBeUndefined();
  });
  it('does not send a source already leased by another worker', async () => {
    db.payrollOutbox.updateMany.mockResolvedValue({ count: 0 });
    const fetcher = vi.fn();
    await deliverPayrollOutbox('connection', now, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('holds expired credentials without exposing tokens in errors', async () => {
    await deliverPayrollOutbox('connection', now, withConfiguration(vi.fn().mockResolvedValue(new Response('', { status: 401 }))));
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'held', lastErrorCode: 'hrms_http_401' });
  });
  it('refuses a live connection while release gates remain incomplete', async () => {
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({ mode: 'live' });
    const fetcher = vi.fn();
    await deliverPayrollOutbox('connection', now, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('never sends expense data to a differently bound HRMS connection', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ protocolVersion: 1, connectionId: 'other', mode: 'shadow' })));
    await deliverPayrollOutbox('connection', now, fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1].method).toBeUndefined();
    expect(db.payrollOutbox.updateMany.mock.calls[1]![0].data).toMatchObject({ status: 'held', lastErrorCode: 'hrms_connection_identity_mismatch' });
  });
  it('uses HTTPS with the intended API path', () => {
    expect(payrollEndpoint('https://hrms.example/api/employees', 'expenses/batch').toString()).toBe('https://hrms.example/api/integrations/avenza/expenses/batch');
    expect(() => payrollEndpoint('http://hrms.example', 'expenses/batch')).toThrow();
    expect(() => payrollEndpoint('https://user:password@hrms.example', 'expenses/batch')).toThrow();
  });
  it('caps delay, not retry count', () => {
    expect(+retryAt(100000, now) - +now).toBe(21600000);
    expect(transportFailure(503)).toBe('retry');
    expect(transportFailure(429)).toBe('retry');
    expect(transportFailure(400)).toBe('held');
  });
});

describe('what admins are told about a held payroll item', () => {
  it('names the problem and the place to fix it, not the raw code', () => {
    expect(payrollAlertText('journey_overlap_review_required', 'expense')).toMatchObject({ title: 'Travel claim needs a journey review' });
    expect(payrollAlertText('category_mapping_required', 'expense').body).toMatch(/payslip component in HRMS/);
    expect(payrollAlertText('hrms_http_503', 'workday')).toMatchObject({ title: 'HRMS could not be reached' });
    expect(payrollAlertText('something_new').body).toBe('something new. Review Payroll integration.');
  });
});

describe('a live connection without the rollout flag', () => {
  it('says so in the log instead of returning silently, and sends nothing', async () => {
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({ id: 'conn', mode: 'live' });
    vi.stubEnv('HRMS_PAYROLL_SYNC_ENABLED', 'false');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sender = vi.fn();
    await deliverPayrollOutbox('conn', now, sender as never);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HRMS_PAYROLL_SYNC_ENABLED is not set'), 'conn');
    expect(sender).not.toHaveBeenCalled();
    warn.mockRestore();
    vi.unstubAllEnvs();
  });
});
