import type { Prisma, VerifiedWorkday } from '@prisma/client';
import { z } from 'zod';
import { sourceHash, workdayContribution } from './source-contract.js';
import { ATTENDANCE_ASSESSMENT_CAPABILITY } from './attendance-assessment-contract.js';
import type { AttendanceDecision } from './approved-attendance.js';

const approval = z.object({ reviewId: z.string(), approvedById: z.string(), approvedAt: z.string() });
const evidence = z.object({ policyVersion: z.number().int(), requiresReview: z.boolean(),
  planEvidence: z.object({ eligible: z.literal(true), approvedRevisionId: z.string(), approvedRevision: z.number().int(),
    payloadHash: z.string(), approvedById: z.string(), approvedAt: z.string(), workType: z.string() }),
  activityEvidence: z.object({ verifiedCheckin: z.boolean(), closed: z.boolean(), confirmationId: z.string().nullable() }),
  visitEvidence: z.object({ completedVisits: z.number().int(), requiresReview: z.boolean() }).nullable(),
  /** Present on an approval revision: the manager's decision, carried to HRMS. */
  managerApproval: approval.optional(),
});

/** HRMS advertises this once it accepts `managerApproval`; until then it is not sent. */
export const MANAGER_APPROVAL_CAPABILITY = 'workday-manager-approval-v1';
export function acceptsManagerApproval(configuration: Prisma.JsonValue | null | undefined) {
  const capabilities = (configuration as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes(MANAGER_APPROVAL_CAPABILITY);
}

/** Older revisions of a source that HRMS never accepted are replaced by the newest. */
export async function supersedeOlderRevisions(tx: Prisma.TransactionClient, key: {
  connectionId: string; sourceType: string; sourceId: string; revision: number;
}) {
  await tx.payrollOutbox.updateMany({ where: { connectionId: key.connectionId, sourceType: key.sourceType,
    sourceId: key.sourceId, revision: { lt: key.revision }, status: { in: ['pending', 'retry', 'held'] }, leaseToken: null },
    data: { status: 'superseded' } });
}

/** Atomic with the immutable evidence revision; daily scans repair missed sends.
 * No new contribution for draft/rejected/revising or legacy unsnapshotted plans.
 * Receipts are diagnostic until HRMS attendance/payroll release gates are met.
 *
 * Returns the outbox row, and whether the manager's approval still has to reach
 * HRMS through a new revision (HRMS already holds this one without it). */
export async function enqueueWorkdayRevision(tx: Prisma.TransactionClient, day: VerifiedWorkday) {
  const parsed = evidence.safeParse(day.calculation);
  if (!parsed.success) return null;
  const enrollments = await tx.hrmsPayrollEnrollment.findMany({ where: { tenantId: day.tenantId, repId: day.repId,
    effectiveFrom: { lte: day.workDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day.workDate } }] },
    include: { connection: true }, orderBy: { connectionId: 'asc' } });
  const enrollment = enrollments[0];
  if (!enrollment) return null;
  if (enrollment.connection.tenantId !== day.tenantId) throw new Error('connection_scope_mismatch');
  const e = parsed.data, p = e.planEvidence, a = e.activityEvidence;
  const decision = (day.calculation as unknown as { attendanceDecision?: AttendanceDecision }).attendanceDecision;
  const workDate = day.workDate.toISOString().slice(0, 10);
  const sourceId = `${enrollment.hrmsEmployeeId}:${workDate}`;
  // A recalculation that lands on an older evidence revision must not send it
  // after a newer one: HRMS would reject it as stale.
  const newest = await tx.payrollOutbox.findFirst({ where: { connectionId: enrollment.connectionId, sourceType: 'workday', sourceId },
    orderBy: { revision: 'desc' }, select: { revision: true } });
  if (newest && newest.revision > day.revision) return null;

  // Approvals are made once, in Avenza. The manager's decision travels with the
  // day so HRMS does not ask for it again.
  const review = await tx.workdayAttendanceReview.findUnique({ where: { verifiedWorkdayId: day.id },
    select: { id: true, status: true, decidedById: true, decidedAt: true } });
  const approved = decision ? null : review?.status === 'approved' && review.decidedById && review.decidedAt
    ? { reviewId: review.id, approvedById: review.decidedById, approvedAt: review.decidedAt.toISOString() }
    : e.managerApproval ?? null;
  const sendApproval = !!approved && day.attendanceStatus !== 'eligible' || !!e.managerApproval;
  const claimFinance=(enrollment.connection.configuration as {claimFinance?:{cutoverDate?:string|null};capabilities?:string[]}|null);
  const paidByClaim=!!claimFinance?.claimFinance?.cutoverDate&&workDate>=claimFinance.claimFinance.cutoverDate&&claimFinance.capabilities?.includes('travel-claim-live-v1');
  const payload = { protocolVersion: 1, sourceType: 'workday', sourceId,
    ...(paidByClaim?{mileagePaymentMode:'claim' as const}:{}),
    revision: day.revision, employeeId: enrollment.hrmsEmployeeId, workDate, workType: p.workType,
    approvedPlan: { id: p.approvedRevisionId, revision: p.approvedRevision, payloadHash: p.payloadHash,
      approvedById: p.approvedById, approvedAt: p.approvedAt }, evidenceHash: day.evidenceHash,
    calculationVersion: e.policyVersion, verifiedMetres: day.verifiedMetres, actualMinutes: day.actualMinutes,
    verifiedCheckin: a.verifiedCheckin, closed: a.closed, completedVisits: e.visitEvidence?.completedVisits ?? 0,
    activityConfirmed: !!a.confirmationId, integrityReviewRequired: e.requiresReview || e.visitEvidence?.requiresReview === true,
    ...(decision?.assessment ? { attendanceAssessment: decision.assessment } : {}),
    ...(sendApproval && approved && acceptsManagerApproval(enrollment.connection.configuration) ? { managerApproval: approved } : {}) };
  const reviewHold = day.attendanceStatus !== 'eligible' && !approved;
  const capabilities = (enrollment.connection.configuration as { capabilities?: string[] } | null)?.capabilities ?? [];
  const hold = enrollments.length > 1 ? 'overlapping_payroll_enrollment'
    : decision && !capabilities.includes(ATTENDANCE_ASSESSMENT_CAPABILITY) ? 'attendance_receiver_update_required'
    : decision && decision.status !== 'ready' ? `attendance_${decision.status}`
    : !workdayContribution.safeParse(payload).success ? 'invalid_workday_payload'
    : reviewHold ? 'workday_evidence_review_required' : null;
  const payloadHash = sourceHash(payload);
  const outbox = await tx.payrollOutbox.upsert({ where: { connectionId_sourceType_sourceId_revision: { connectionId: enrollment.connectionId,
    sourceType: 'workday', sourceId, revision: day.revision } }, update: {},
    create: { tenantId: day.tenantId, connectionId: enrollment.connectionId, sourceType: 'workday', sourceId,
      revision: day.revision, payload, payloadHash, status: hold ? 'held' : 'pending', lastErrorCode: hold } });
  await supersedeOlderRevisions(tx, { connectionId: enrollment.connectionId, sourceType: 'workday', sourceId, revision: day.revision });

  // Never rewrite accepted/receipted history. A row HRMS has not received yet
  // follows the review: it is held while the review is open, and released —
  // carrying the approval — once the manager approves.
  const unsent = !outbox.receiptId && !outbox.leaseToken && ['pending', 'retry', 'held'].includes(outbox.status);
  const currentHold = outbox.status === 'held' ? outbox.lastErrorCode : null;
  if (unsent && (outbox.payloadHash !== payloadHash || (hold ?? null) !== currentHold && (hold || currentHold === 'workday_evidence_review_required' || currentHold?.startsWith('attendance_')))) {
    const row = await tx.payrollOutbox.update({ where: { id: outbox.id }, data: { payload, payloadHash,
      status: hold ? 'held' : 'pending', lastErrorCode: hold, nextAttemptAt: new Date(), leaseToken: null, leaseUntil: null } });
    return { outbox: row, approvalRevisionNeeded: false };
  }
  const delivered = (outbox.payload as { managerApproval?: unknown }).managerApproval;
  return { outbox, approvalRevisionNeeded: !!outbox.receiptId && !!payload.managerApproval && !delivered };
}

/**
 * After a manager approves a day: release it to HRMS with the approval.
 *
 * If HRMS already received this revision without the approval, the approval
 * goes as the next revision — a copy of the same evidence, marked approved —
 * which HRMS applies as an automatic correction.
 */
export async function releaseApprovedWorkday(tx: Prisma.TransactionClient, day: VerifiedWorkday) {
  const result = await enqueueWorkdayRevision(tx, day);
  if (!result?.approvalRevisionNeeded) return result;
  const newest = await tx.verifiedWorkday.aggregate({ where: { tenantId: day.tenantId, sessionId: day.sessionId }, _max: { revision: true } });
  // A newer evidence revision exists; it carries its own review.
  if ((newest._max.revision ?? day.revision) !== day.revision) return result;
  const managerApproval = (result.outbox.payload as unknown as { managerApproval?: unknown }).managerApproval
    ?? approvalFrom(await tx.workdayAttendanceReview.findUnique({ where: { verifiedWorkdayId: day.id } }));
  if (!managerApproval) return result;
  const evidenceHash = sourceHash({ base: day.evidenceHash, managerApproval });
  const copy = await tx.verifiedWorkday.findUnique({ where: { tenantId_sessionId_evidenceHash: { tenantId: day.tenantId, sessionId: day.sessionId, evidenceHash } } })
    ?? await tx.verifiedWorkday.create({ data: { tenantId: day.tenantId, repId: day.repId, sessionId: day.sessionId,
      workDate: day.workDate, revision: day.revision + 1, evidenceHash,
      calculation: { ...(day.calculation as Prisma.JsonObject), managerApproval } as Prisma.InputJsonValue,
      recordedMetres: day.recordedMetres, verifiedMetres: day.verifiedMetres, actualMinutes: day.actualMinutes,
      // Approved by the manager: eligible for attendance, with the original reasons kept for the record.
      attendanceStatus: 'eligible', reasons: day.reasons, retentionHold: day.retentionHold } });
  return enqueueWorkdayRevision(tx, copy);
}

function approvalFrom(review: { id: string; status: string; decidedById: string | null; decidedAt: Date | null } | null) {
  return review?.status === 'approved' && review.decidedById && review.decidedAt
    ? { reviewId: review.id, approvedById: review.decidedById, approvedAt: review.decidedAt.toISOString() } : null;
}
