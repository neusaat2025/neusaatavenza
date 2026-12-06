import { beforeEach, describe, expect, it, vi } from 'vitest';
import { segmentEvidenceHash, activityConfirmation, type ActivityDay } from './workday-activity.js';
const { db, approved } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(), fieldDaySession: { findFirst: vi.fn() },
  user: { findFirst: vi.fn() }, hrSettings: { findUnique: vi.fn() }, hrmsPayrollEnrollment: { findFirst: vi.fn() },
  fieldDayEvent: { findUnique: vi.fn(), create: vi.fn() },
}, approved: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./approved-workday-plan.js', () => ({ approvedWorkdayPlan: approved }));
const { confirmWorkActivity, confirmationInput } = await import('./confirm-activity.js');
const start = new Date('2026-09-15T04:00:00Z'), end = new Date('2026-09-15T06:00:00Z');
let day: ActivityDay & { workDate: Date };
function input() { return { clientMutationId: '5e856e7b-00de-4810-b2dc-2b0f8ecaf369', approvedRevisionId: 'rev1',
  segmentHash: segmentEvidenceHash(day), confirmed: true as const, summary: 'Completed product training' }; }
const submit = () => confirmWorkActivity('tenant', 'rep', 'day', input());
beforeEach(() => {
  vi.resetAllMocks();
  day = { id: 'day', tenantId: 'tenant', mrId: 'rep', workDate: new Date('2026-09-15'),
    segments: [{ id: 's1', sessionId: 'day', tenantId: 'tenant', mrId: 'rep', status: 'completed',
      startedAt: start, endedAt: end, effectiveEndAt: end, startClientMutationId: 'start', startSelfieId: 'selfie' }],
    events: [{ id: 'start', type: 'start', clientMutationId: 'start', occurredAt: start, receivedAt: start,
      payload: { selfieId: 'selfie', evidence: { capturedAt: start.toISOString(), lat: 12, lng: 77, accuracy: 10, isMocked: false } } }],
  } as unknown as typeof day;
  db.$transaction.mockImplementation(async fn => fn(db));
  db.fieldDaySession.findFirst.mockImplementation(async () => day);
  db.user.findFirst.mockResolvedValue({ id: 'rep', hrmsEmployeeId: null });
  db.hrmsPayrollEnrollment.findFirst.mockResolvedValue({ id: 'enrollment' });
  approved.mockResolvedValue({ eligible: true, approvedRevisionId: 'rev1', workType: 'training' });
  db.fieldDayEvent.create.mockImplementation(async ({ data }) => ({ id: 'confirmation', ...data }));
});
describe('explicit non-field completion', () => {
  it('keeps an adopted activity confirmation through routine checkout recovery', async () => {
    db.hrmsPayrollEnrollment.findFirst.mockResolvedValue({ connection: { attendancePolicyFrom: new Date('2026-09-01') } });
    day.events = []; day.segments[0]!.endedAt = null; day.segments[0]!.effectiveEndAt = null;
    await submit();
    const data = db.fieldDayEvent.create.mock.calls[0]![0].data;
    day.events.push({ id: 'confirmation', ...data } as any);
    day.segments[0]!.endedAt = end; day.segments[0]!.effectiveEndAt = end;
    expect(activityConfirmation(day, 'rev1')?.id).toBe('confirmation');
    expect(activityConfirmation(day, 'different-plan')).toBeNull();
  });
  it('persists an immutable owned statement but never marks attendance Present', async () => {
    const result = await submit();
    expect(result).toMatchObject({ id: 'confirmation', postingEnabled: false });
    expect(db.fieldDaySession.findFirst.mock.calls[0]![0].where).toEqual({ id: 'day', tenantId: 'tenant', mrId: 'rep' });
    expect(db.fieldDayEvent.create.mock.calls[0]![0].data.payload).toMatchObject({ confirmedById: 'rep', approvedRevisionId: 'rev1', summary: 'Completed product training' });
  });
  it('rejects another employee or tenant workday', async () => {
    db.fieldDaySession.findFirst.mockResolvedValue(null);
    await expect(submit()).rejects.toMatchObject({ statusCode: 404 });
  });
  it('requires effective-date enrollment', async () => {
    db.hrmsPayrollEnrollment.findFirst.mockResolvedValue(null);
    await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
    expect(db.fieldDayEvent.create).not.toHaveBeenCalled();
  });
  it.each([{ eligible: false }, { eligible: true, approvedRevisionId: 'rev2', workType: 'training' },
    { eligible: true, approvedRevisionId: 'rev1', workType: 'field' }])('refuses non-applicable approved plan %j', plan => {
    approved.mockResolvedValue(plan);
    return expect(submit()).rejects.toMatchObject({ statusCode: 409 });
  });
  it('requires real check-in evidence and explicit checkout', async () => {
    day.events = [];
    await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
  });
  it('rejects a stale check-in fingerprint', async () => {
    const request = { ...input(), segmentHash: 'a'.repeat(64) };
    await expect(confirmWorkActivity('tenant', 'rep', 'day', request)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('returns the original receipt on an identical network retry', async () => {
    await submit();
    const data = db.fieldDayEvent.create.mock.calls[0]![0].data;
    db.fieldDayEvent.findUnique.mockResolvedValue({ id: 'confirmation', ...data });
    await expect(submit()).resolves.toMatchObject({ id: 'confirmation' });
    expect(db.fieldDayEvent.create).toHaveBeenCalledTimes(1);
  });
  it('rejects altered retries instead of rewriting the statement', async () => {
    db.fieldDayEvent.findUnique.mockResolvedValue({ type: 'payroll_activity_confirmed', payload: {} });
    await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
  });
  it('requires an explicit true confirmation, bounded summary and retry key', () => {
    expect(confirmationInput.safeParse(input()).success).toBe(true);
    expect(confirmationInput.safeParse({ ...input(), confirmed: false }).success).toBe(false);
    expect(confirmationInput.safeParse({ ...input(), summary: '' }).success).toBe(false);
    expect(confirmationInput.safeParse({ ...input(), clientMutationId: '' }).success).toBe(false);
  });
});
