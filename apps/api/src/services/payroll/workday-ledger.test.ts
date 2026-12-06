import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sourceHash } from './source-contract.js';
import { segmentEvidenceHash } from './workday-activity.js';
const { db } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(), fieldDaySession: { findFirstOrThrow: vi.fn() },
  verifiedWorkday: { findUnique: vi.fn(), findFirst: vi.fn(), aggregate: vi.fn(), create: vi.fn() },
  user: { findFirst: vi.fn() }, dcr: { findUnique: vi.fn() }, notification: { updateMany: vi.fn() },
  tourPlan: { findFirst: vi.fn() }, approvedTourPlanRevision: { findUnique: vi.fn() },
  visit: { findMany: vi.fn() }, hrSettings: { findUnique: vi.fn() }, hrmsPayrollEnrollment: { findMany: vi.fn() }, payrollOutbox: { upsert: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  workdayAttendanceReview: { findUnique: vi.fn() },
} }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('./attendance-review.js', () => ({ ensureAttendanceReview: vi.fn() }));
vi.mock('./field-evidence.js', () => ({ storedGapBridges: vi.fn().mockResolvedValue(new Map()) }));
vi.mock('../notification-inbox.service.js', () => ({ createInboxNotification: vi.fn() }));
vi.mock('../../routes/rbac.js', () => ({ permissionFor: vi.fn() }));
const { calculateWorkday } = await import('./workday-ledger.js');
const day = { id: 'day', tenantId: 'tenant', mrId: 'rep', workDate: new Date('2026-09-14'), simplifiedTrack: null, points: [], events: [], segments: [
  { id: 'one', status: 'completed', startedAt: new Date('2026-09-14T04:00:00Z'), endedAt: new Date('2026-09-14T06:00:00Z'), effectiveEndAt: new Date('2026-09-14T06:00:00Z') },
  { id: 'two', status: 'completed', startedAt: new Date('2026-09-14T07:00:00Z'), endedAt: new Date('2026-09-14T08:00:00Z'), effectiveEndAt: new Date('2026-09-14T08:00:00Z') },
] };
beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async fn => fn(db));
  db.fieldDaySession.findFirstOrThrow.mockResolvedValue(day);
  db.verifiedWorkday.findUnique.mockResolvedValue(null);
  db.verifiedWorkday.aggregate.mockResolvedValue({ _max: { revision: null } });
  db.verifiedWorkday.create.mockImplementation(async ({ data }) => data);
  db.visit.findMany.mockResolvedValue([]);
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([]);
});
describe('shadow workday revisions', () => {
  it('sends an approved field DCR with technical warnings without reopening attendance approval on replay', async () => {
    const snapshot = { protocolVersion: 1, days: [{ date: '2026-09-14', workType: 'field' }] };
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', version: 1, status: 'approved', approvedRevision: 1 });
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ id: 'plan-rev', repId: 'rep', month: '2026-09', revision: 1, snapshot,
      payloadHash: sourceHash(snapshot), approvedById: 'manager', approvedAt: new Date('2026-09-13') });
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connectionId: 'conn', hrmsEmployeeId: '11111111-1111-4111-8111-111111111111', connection: {
      tenantId: 'tenant', attendancePolicyFrom: new Date('2026-09-01'), configuration: { capabilities: ['approved-work-attendance-v1'] } } }]);
    const segment = { ...day.segments[0]!, endedAt: null, effectiveEndAt: null, status: 'active' };
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue({ ...day, timezone: 'Asia/Kolkata', segments: [segment], points: [0, 1].map(n => ({
      sequence: n + 1, segmentId: 'one', lat: 12 + n * 0.01, lng: 77, accuracy: 10, isMocked: false,
      capturedAt: new Date(+segment.startedAt + n * 120000), receivedAt: new Date(+segment.startedAt + n * 120000) })) });
    db.dcr.findUnique.mockResolvedValue({ id: 'dcr', status: 'approved', revision: 1, approvedById: 'manager', approvedAt: new Date('2026-09-15'),
      revisions: [{ id: 'dcr-base', revision: 1, kind: 'submission', visitIds: ['visit'], snapshot: {}, decidedById: 'manager', decidedAt: new Date('2026-09-15') }] });
    db.visit.findMany.mockResolvedValue([{ id: 'visit', tenantId: 'tenant', repId: 'rep', status: 'completed', visitType: 'doctor',
      scheduledAt: new Date('2026-09-14T05:00:00Z'), completedAt: new Date('2026-09-14T05:01:00Z'), doctor: { tenantId: 'tenant' }, integrity: null }]);
    db.payrollOutbox.upsert.mockResolvedValue({ id: 'outbox', status: 'pending', receiptId: null, payload: {} });
    const first = await calculateWorkday('tenant', 'day');
    expect(first?.attendanceStatus).toBe('eligible');
    const payload = db.payrollOutbox.upsert.mock.calls[0]![0].create.payload;
    expect(payload.attendanceAssessment).toMatchObject({ completedCalls: 1, durationFinalized: false, dcr: { id: 'dcr' } });
    expect(payload).not.toHaveProperty('managerApproval');
    db.verifiedWorkday.findUnique.mockResolvedValue(first); db.verifiedWorkday.findFirst.mockResolvedValue(first);
    await calculateWorkday('tenant', 'day');
    expect(db.verifiedWorkday.create).toHaveBeenCalledTimes(1);
  });
  it('qualifies field attendance from verified travel and an unplanned visit, then returns to review if the visit is flagged', async () => {
    const segment = { ...day.segments[0]!, tenantId: 'tenant', mrId: 'rep', sessionId: 'day', startClientMutationId: 'start', startSelfieId: 'selfie' };
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue({ ...day, segments: [segment], events: [{ id: 'start', type: 'start', clientMutationId: 'start',
      occurredAt: segment.startedAt, receivedAt: segment.startedAt,
      payload: { selfieId: 'selfie', evidence: { capturedAt: segment.startedAt.toISOString(), lat: 12, lng: 77, accuracy: 10, isMocked: false } } }],
      points: [0, 1].map(n => ({ sequence: n + 1, segmentId: 'one', lat: 12 + n * 0.01, lng: 77, accuracy: 10,
        isMocked: false, capturedAt: new Date(+segment.startedAt + n * 120000), receivedAt: new Date(+segment.startedAt + n * 120000) })) });
    const snapshot = { protocolVersion: 1, days: [{ date: '2026-09-14', workType: 'field' }] };
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', version: 4, status: 'approved', approvedRevision: 1 });
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ id: 'rev1', repId: 'rep', month: '2026-09', revision: 1, snapshot,
      payloadHash: sourceHash(snapshot), approvedById: 'manager', approvedAt: new Date('2026-09-13') });
    const time = new Date('2026-09-14T05:00:00Z');
    const visit = { id: 'visit', tenantId: 'tenant', repId: 'rep', status: 'completed', visitType: 'doctor',
      scheduledAt: time, completedAt: time, createdAt: time, doctor: { id: 'doctor', tenantId: 'tenant' },
      integrity: { tenantId: 'tenant', visitId: 'visit', fraudScore: 0, flags: [], clearedBy: null,
        rawPayload: { capturedAt: time.toISOString(), latitude: 12, longitude: 77, accuracy: 10, gpsAgeMs: 0, isMocked: false } } };
    db.visit.findMany.mockResolvedValue([visit]);
    const eligible = await calculateWorkday('tenant', 'day');
    expect(eligible?.attendanceStatus).toBe('eligible');
    expect(eligible?.verifiedMetres).toBeGreaterThan(1000);
    expect(eligible?.reasons).toEqual([]);
    db.visit.findMany.mockResolvedValue([{ ...visit, integrity: { ...visit.integrity, fraudScore: 70, flags: ['speed_implausible'] } }]);
    const held = await calculateWorkday('tenant', 'day');
    expect(held?.attendanceStatus).toBe('review');
    expect(held?.reasons).toContain('visit_integrity_review_required');
    expect(held?.evidenceHash).not.toBe(eligible?.evidenceHash);
  });
  it('excludes checkout breaks from actual time', async () => {
    expect((await calculateWorkday('tenant', 'day'))?.actualMinutes).toBe(180);
  });
  it('never infers full attendance from an empty or mutable plan', async () => {
    const result = await calculateWorkday('tenant', 'day');
    expect(result?.attendanceStatus).toBe('review');
    expect(result?.reasons).toContain('approved_plan_required');
    expect(result?.retentionHold).toBe(true);
  });
  it('keeps evidence identity stable when live counters/ORM timestamps change', async () => {
    const first = await calculateWorkday('tenant', 'day');
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue({ ...day,
      segments: day.segments.map(s => ({ ...s, updatedAt: new Date(), distanceKm: 1234 })) });
    expect((await calculateWorkday('tenant', 'day'))?.evidenceHash).toBe(first?.evidenceHash);
  });
  it('never estimates historical payable distance from an archived route', async () => {
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue({ ...day, simplifiedTrack: [[0,0],[1,1]] });
    expect(await calculateWorkday('tenant', 'day')).toBeNull();
    expect(db.verifiedWorkday.create).not.toHaveBeenCalled();
  });

  it('recalculates when the plan changes even with identical GPS evidence', async () => {
    const first = await calculateWorkday('tenant', 'day');
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', version: 5, status: 'revision_requested' });
    const changed = await calculateWorkday('tenant', 'day');
    expect(changed?.evidenceHash).not.toBe(first?.evidenceHash);
    expect(changed?.reasons).toContain('plan_not_approved');
  });

  it('requires non-field confirmation but no visit or kilometre minimum and never invents eight actual hours', async () => {
    const segment = { ...day.segments[0]!, tenantId: 'tenant', mrId: 'rep', sessionId: 'day', startClientMutationId: 'start', startSelfieId: 'selfie' };
    const evidence = { ...day, segments: [segment], events: [{ id: 'start', type: 'start', clientMutationId: 'start',
      occurredAt: segment.startedAt, receivedAt: segment.startedAt,
      payload: { selfieId: 'selfie', evidence: { capturedAt: segment.startedAt.toISOString(), lat: 12, lng: 77, accuracy: 10, isMocked: false } } }] };
    const snapshot = { protocolVersion: 1, days: [{ date: '2026-09-14', workType: 'training' }] };
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue(evidence);
    db.tourPlan.findFirst.mockResolvedValue({ id: 'plan', version: 4, status: 'approved', approvedRevision: 1 });
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ id: 'rev1', repId: 'rep', month: '2026-09', revision: 1, snapshot, payloadHash: sourceHash(snapshot) });
    const pending = await calculateWorkday('tenant', 'day');
    expect(pending?.reasons).toContain('activity_confirmation_required');
    db.fieldDaySession.findFirstOrThrow.mockResolvedValue({ ...evidence, events: [...evidence.events,
      { id: 'confirmation', type: 'payroll_activity_confirmed', payload: { confirmedById: 'rep', approvedRevisionId: 'rev1', segmentHash: segmentEvidenceHash(evidence as any) } }] });
    const result = await calculateWorkday('tenant', 'day');
    expect(result?.attendanceStatus).toBe('eligible');
    expect(result?.verifiedMetres).toBe(0);
    expect(result?.actualMinutes).toBe(120);
    expect(result?.reasons).toEqual([]);
    expect(result?.evidenceHash).not.toBe(pending?.evidenceHash);
  });
});
