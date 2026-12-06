import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueWorkdayRevision, releaseApprovedWorkday, MANAGER_APPROVAL_CAPABILITY } from './workday-outbox.js';
import { sourceHash, workdayContribution, workdayQualifies, workdayQualifiesForMileage } from './source-contract.js';
import { ATTENDANCE_ASSESSMENT_CAPABILITY } from './attendance-assessment-contract.js';

const tx = { hrmsPayrollEnrollment: { findMany: vi.fn() },
  workdayAttendanceReview: { findUnique: vi.fn() },
  payrollOutbox: { upsert: vi.fn(), update: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  verifiedWorkday: { aggregate: vi.fn(), findUnique: vi.fn(), create: vi.fn() } };
const employeeId = '11111111-1111-4111-8111-111111111111';
const day = { tenantId: 'tenant', repId: 'rep', sessionId: 'day', workDate: new Date('2026-09-14'), revision: 1,
  evidenceHash: 'a'.repeat(64), verifiedMetres: 999.9999, actualMinutes: 180, calculation: {
    policyVersion: 1, requiresReview: false,
    planEvidence: { eligible: true, approvedRevisionId: 'approved1', approvedRevision: 1, payloadHash: 'b'.repeat(64),
      approvedById: 'manager', approvedAt: '2026-09-13T08:00:00.000Z', workType: 'field' },
    activityEvidence: { verifiedCheckin: true, closed: true, confirmationId: null },
    visitEvidence: { completedVisits: 1, requiresReview: false },
  } };
beforeEach(() => {
  vi.resetAllMocks();
  tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connectionId: 'conn', hrmsEmployeeId: employeeId,
    connection: { tenantId: 'tenant' } }]);
  tx.workdayAttendanceReview.findUnique.mockResolvedValue(null);
  tx.payrollOutbox.upsert.mockResolvedValue({ id: 'outbox', status: 'pending', receiptId: null, lastErrorCode: null, payload: {} });
  tx.payrollOutbox.findFirst.mockResolvedValue(null);
});
const approvedReview = { id: 'review1', status: 'approved', decidedById: 'manager', decidedAt: new Date('2026-09-15T08:00:00.000Z') };
const withCapability = () => tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connectionId: 'conn', hrmsEmployeeId: employeeId,
  connection: { tenantId: 'tenant', configuration: { capabilities: [MANAGER_APPROVAL_CAPABILITY] } } }]);
describe('workday outbox identity and boundaries', () => {
  it.each([true, false])('negotiates automatic attendance without fabricating manager approval (capability=%s)', async capable => {
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connectionId: 'conn', hrmsEmployeeId: employeeId,
      connection: { tenantId: 'tenant', configuration: { capabilities: capable ? [ATTENDANCE_ASSESSMENT_CAPABILITY] : [] } } }]);
    tx.workdayAttendanceReview.findUnique.mockResolvedValue(approvedReview);
    const automatic = { ...day, verifiedMetres: 1000, attendanceStatus: 'eligible', calculation: { ...day.calculation,
      requiresReview: true, activityEvidence: { ...day.calculation.activityEvidence, closed: false },
      attendanceDecision: { policyVersion: 1, status: 'ready', reasons: [], diagnostics: ['checkout_incomplete'], durationFinalized: false,
        assessment: { policyVersion: 1, workDate: '2026-09-14', workType: 'field', evidenceRevision: 1,
          recordedSession: true, completedCalls: 1, verifiedMetres: 1000, activityConfirmed: false, blockingCaseIds: [],
          diagnostics: ['checkout_incomplete'], durationFinalized: false,
          dcr: { id: 'dcr', revision: 1, approvedById: 'manager', approvedAt: '2026-09-15T08:00:00.000Z', snapshotHash: 'c'.repeat(64) } } } } };
    await enqueueWorkdayRevision(tx as any, automatic as any);
    const created = tx.payrollOutbox.upsert.mock.calls[0]![0].create;
    expect(created).toMatchObject({ status: capable ? 'pending' : 'held', lastErrorCode: capable ? null : 'attendance_receiver_update_required' });
    expect(created.payload).not.toHaveProperty('managerApproval');
    const parsed = workdayContribution.parse(created.payload);
    expect(workdayQualifies(parsed)).toBe(true);
    expect(workdayQualifiesForMileage(parsed)).toBe(false);
    expect(workdayContribution.safeParse({ ...created.payload, managerApproval: { reviewId: 'old', approvedById: 'manager', approvedAt: '2026-09-15T08:00:00.000Z' } }).success).toBe(false);
    expect(workdayContribution.safeParse({ ...created.payload, revision: 2 }).success).toBe(false);
  });
  it.each(['2026-09-14','2026-09-01'])('marks attendance-only mileage on and after the claim cutover %s',async cutoverDate=>{
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'conn',hrmsEmployeeId:employeeId,connection:{tenantId:'tenant',configuration:{capabilities:['travel-claim-live-v1'],claimFinance:{mode:'shadow',cutoverDate}}}}]);
    await enqueueWorkdayRevision(tx as any,day as any);
    const payload=tx.payrollOutbox.upsert.mock.calls[0]![0].create.payload;
    expect(payload.mileagePaymentMode).toBe('claim');
    expect(payload.actualMinutes).toBe(day.actualMinutes);
    expect(payload.verifiedMetres).toBe(day.verifiedMetres);
    expect(workdayContribution.safeParse(payload).success).toBe(true);
  });
  it('leaves daily mileage before the claim cutover unchanged',async()=>{
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'conn',hrmsEmployeeId:employeeId,connection:{tenantId:'tenant',configuration:{capabilities:['travel-claim-live-v1'],claimFinance:{mode:'live',cutoverDate:'2026-09-15'}}}}]);
    await enqueueWorkdayRevision(tx as any,day as any);
    expect(tx.payrollOutbox.upsert.mock.calls[0]![0].create.payload).not.toHaveProperty('mileagePaymentMode');
  });
  it('keeps unrounded evidence and excludes raw GPS/client identifiers', async () => {
    await enqueueWorkdayRevision(tx as any, day as any);
    const data = tx.payrollOutbox.upsert.mock.calls[0]![0].create;
    expect(workdayContribution.safeParse(data.payload).success).toBe(true);
    expect(data.payload.sourceId).toBe(`${employeeId}:2026-09-14`);
    expect(data.payload.verifiedMetres).toBe(999.9999);
    expect(data.payloadHash).toBe(sourceHash(data.payload));
    expect(data.payload.approvedPlan).toMatchObject({ id: 'approved1', approvedById: 'manager' });
    expect(data.payload.latitude).toBeUndefined();
    expect(data.payload.visitIds).toBeUndefined();
    expect(tx.payrollOutbox.upsert.mock.calls[0]![0].update).toEqual({});
  });
  it('never queues an unapproved or legacy plan', async () => {
    await enqueueWorkdayRevision(tx as any, { ...day, calculation: { ...day.calculation, planEvidence: { eligible: false } } } as any);
    expect(tx.payrollOutbox.upsert).not.toHaveBeenCalled();
    expect(tx.hrmsPayrollEnrollment.findMany).not.toHaveBeenCalled();
  });
  it('holds overlapping enrollment instead of sending two contributions', async () => {
    const e = { connectionId: 'conn', hrmsEmployeeId: employeeId, connection: { tenantId: 'tenant' } };
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([e, { ...e, connectionId: 'other' }]);
    await enqueueWorkdayRevision(tx as any, day as any);
    expect(tx.payrollOutbox.upsert).toHaveBeenCalledOnce();
    expect(tx.payrollOutbox.upsert.mock.calls[0]![0].create).toMatchObject({ status: 'held', lastErrorCode: 'overlapping_payroll_enrollment' });
  });
  it('holds review-required evidence until its assigned review is approved', async () => {
    tx.workdayAttendanceReview.findUnique.mockResolvedValue({ status: 'pending' });
    await enqueueWorkdayRevision(tx as any, { ...day, attendanceStatus: 'review' } as any);
    expect(tx.payrollOutbox.upsert.mock.calls[0]![0].create).toMatchObject({
      status: 'held', lastErrorCode: 'workday_evidence_review_required' });
  });
  it('releases only the attendance-review hold after approval', async () => {
    tx.workdayAttendanceReview.findUnique.mockResolvedValue(approvedReview);
    tx.payrollOutbox.upsert.mockResolvedValue({ id: 'outbox', status: 'held', receiptId: null,
      lastErrorCode: 'workday_evidence_review_required' });
    await enqueueWorkdayRevision(tx as any, { ...day, attendanceStatus: 'review' } as any);
    expect(tx.payrollOutbox.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'pending', lastErrorCode: null }) }));
  });
  it('rejects a cross-tenant connection', async () => {
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connection: { tenantId: 'other' } }]);
    await expect(enqueueWorkdayRevision(tx as any, day as any)).rejects.toThrow('connection_scope_mismatch');
  });
  it('does not export non-enrolled days', async () => {
    tx.hrmsPayrollEnrollment.findMany.mockResolvedValue([]);
    await enqueueWorkdayRevision(tx as any, day as any);
    expect(tx.payrollOutbox.upsert).not.toHaveBeenCalled();
  });
  it('prevents changing source identity and rejects extra/raw payload fields', async () => {
    await enqueueWorkdayRevision(tx as any, day as any);
    const p = tx.payrollOutbox.upsert.mock.calls[0]![0].create.payload;
    for (const changes of [{ sourceId: 'different' }, { actualMinutes: 1441 }, { verifiedMetres: -1 }, { latitude: 12 }, { workType: 'leave' }]) {
      expect(workdayContribution.safeParse({ ...p, ...changes }).success).toBe(false);
    }
  });

  it('carries the manager approval to HRMS once HRMS can take it', async () => {
    withCapability();
    tx.workdayAttendanceReview.findUnique.mockResolvedValue(approvedReview);
    tx.payrollOutbox.upsert.mockResolvedValue({ id: 'outbox', status: 'held', receiptId: null, payloadHash: 'old',
      lastErrorCode: 'workday_evidence_review_required', payload: {} });
    await enqueueWorkdayRevision(tx as any, { ...day, attendanceStatus: 'review' } as any);
    const payload = tx.payrollOutbox.upsert.mock.calls[0]![0].create.payload;
    expect(payload.managerApproval).toEqual({ reviewId: 'review1', approvedById: 'manager', approvedAt: '2026-09-15T08:00:00.000Z' });
    expect(workdayContribution.safeParse(payload).success).toBe(true);
    expect(tx.payrollOutbox.update.mock.calls[0]![0].data).toMatchObject({ status: 'pending', payloadHash: sourceHash(payload) });
  });
  it('leaves the approval out until HRMS advertises it', async () => {
    tx.workdayAttendanceReview.findUnique.mockResolvedValue(approvedReview);
    await enqueueWorkdayRevision(tx as any, { ...day, attendanceStatus: 'review' } as any);
    expect(tx.payrollOutbox.upsert.mock.calls[0]![0].create.payload).not.toHaveProperty('managerApproval');
  });
  it('never sends an older revision after a newer one, and supersedes older unaccepted rows', async () => {
    tx.payrollOutbox.findFirst.mockResolvedValue({ revision: 3 });
    expect(await enqueueWorkdayRevision(tx as any, { ...day, revision: 2, attendanceStatus: 'eligible' } as any)).toBeNull();
    expect(tx.payrollOutbox.upsert).not.toHaveBeenCalled();
    tx.payrollOutbox.findFirst.mockResolvedValue({ revision: 1 });
    await enqueueWorkdayRevision(tx as any, { ...day, revision: 2, attendanceStatus: 'eligible' } as any);
    expect(tx.payrollOutbox.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ revision: { lt: 2 },
      status: { in: ['pending', 'retry', 'held'] } }), data: { status: 'superseded' } });
  });
  it('sends an approval HRMS has not seen as the next revision', async () => {
    withCapability();
    tx.workdayAttendanceReview.findUnique.mockImplementation(async ({ where }: any) => where.verifiedWorkdayId === 'w1' ? approvedReview : null);
    tx.payrollOutbox.upsert
      .mockResolvedValueOnce({ id: 'outbox1', revision: 1, status: 'held', receiptId: 'hrms-1', payload: { revision: 1 },
        lastErrorCode: 'workday_evidence_review_required' })
      .mockResolvedValueOnce({ id: 'outbox2', revision: 2, status: 'pending', receiptId: null, payload: {} });
    tx.verifiedWorkday.aggregate.mockResolvedValue({ _max: { revision: 1 } });
    tx.verifiedWorkday.findUnique.mockResolvedValue(null);
    tx.verifiedWorkday.create.mockImplementation(async ({ data }: any) => ({ id: 'w2', ...data }));
    await releaseApprovedWorkday(tx as any, { ...day, id: 'w1', attendanceStatus: 'review', reasons: ['minimum_distance_required'], retentionHold: true, recordedMetres: 1 } as any);
    const created = tx.verifiedWorkday.create.mock.calls[0]![0].data;
    expect(created).toMatchObject({ revision: 2, attendanceStatus: 'eligible', reasons: ['minimum_distance_required'] });
    expect(created.calculation.managerApproval).toMatchObject({ reviewId: 'review1' });
    const second = tx.payrollOutbox.upsert.mock.calls[1]![0].create;
    expect(second).toMatchObject({ revision: 2, status: 'pending' });
    expect(second.payload.managerApproval).toMatchObject({ approvedById: 'manager' });
  });
});
