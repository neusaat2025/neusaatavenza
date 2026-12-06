import type { VerifiedWorkday } from '@prisma/client';
import { prisma } from '../../db.js';
import { sourceHash } from './source-contract.js';
import { verifyTravel, attendanceEligibility, snapshottedTravelPolicy } from './verified-travel.js';
import { storedGapBridges } from './field-evidence.js';
import { approvedWorkdayPlan } from './approved-workday-plan.js';
import { activityConfirmation, closedWorkday, segmentEvidenceHash, verifiedWorkCheckin } from './workday-activity.js';
import { qualifiedWorkdayVisits } from './qualified-visits.js';
import { enqueueWorkdayRevision } from './workday-outbox.js';
import { ensureAttendanceReview } from './attendance-review.js';
import { approvedAttendance, attendanceRecoveryAlert } from './approved-attendance.js';
import { fieldAttendanceOn } from '../hr/field-policy.js';

/**
 * Evidence ledger. A linked HRMS owns the attendance and payment decisions. With
 * field attendance on, the result becomes attendance here instead, once the
 * calculation is saved.
 */
export async function calculateWorkday(tenantId: string, sessionId: string) {
  const startedAt = new Date();
  const { workday, native } = await calculateRevision(tenantId, sessionId);
  if (workday && native) {
    const { reconcileFieldDay } = await import('../hr/field-attendance.service.js');
    await reconcileFieldDay(tenantId, sessionId, startedAt);
  }
  return workday;
}

async function calculateRevision(tenantId: string, sessionId: string): Promise<{ workday: VerifiedWorkday | null; native: boolean }> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "FieldDaySession" WHERE id = ${sessionId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const day = await tx.fieldDaySession.findFirstOrThrow({ where: { id: sessionId, tenantId },
      include: { segments: { orderBy: { sequence: 'asc' } }, points: { orderBy: { sequence: 'asc' } },
        events: { where: { type: { in: ['start', 'resume', 'payroll_activity_confirmed'] } }, orderBy: { occurredAt: 'asc' } } } });
    if (day.simplifiedTrack !== null) return { workday: null, native: false }; // No financial backfill from simplified routes.
    // The rules the day was started under, not today's defaults: a policy
    // change must never silently re-price days that are already recorded.
    const policy = snapshottedTravelPolicy(day.trackingPolicy);
    const bridges = policy.version >= 2 ? await storedGapBridges(tx, sessionId) : new Map();
    const calculation = verifyTravel(day.points, day.segments, policy, bridges);
    const planEvidence = await approvedWorkdayPlan(tx, tenantId, day.mrId, day.workDate);
    const confirmation = planEvidence.eligible ? activityConfirmation(day, planEvidence.approvedRevisionId) : null;
    const activityEvidence = { segmentHash: segmentEvidenceHash(day), verifiedCheckin: verifiedWorkCheckin(day),
      closed: closedWorkday(day), confirmationId: confirmation?.id ?? null,
      confirmationSummary: confirmation
        ? ((confirmation.payload as { summary?: unknown }).summary as string | undefined) ?? null
        : null };
    const field = planEvidence.eligible && planEvidence.workType === 'field';
    const visitEvidence = field ? await qualifiedWorkdayVisits(tx, day) : null;
    const eligibility = attendanceEligibility({ planApproved: planEvidence.eligible,
      workType: planEvidence.eligible ? planEvidence.workType : 'unknown',
      verifiedCheckin: activityEvidence.verifiedCheckin, completedVisits: visitEvidence?.completedVisits ?? 0,
      verifiedMetres: calculation.verifiedMetres, activityConfirmed: !!confirmation,
      blockingIntegrityIssue: calculation.requiresReview || !activityEvidence.closed || visitEvidence?.requiresReview === true });
    const enrollments = await tx.hrmsPayrollEnrollment.findMany({ where: { tenantId, repId: day.mrId,
      effectiveFrom: { lte: day.workDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day.workDate } }] }, include: { connection: true } });
    // A linked HRMS comes first, so a day never goes to both.
    const native = !enrollments.length && await fieldAttendanceOn(tx, tenantId, day.workDate);
    const automatic = native || enrollments.some(e => e.connection.attendancePolicyFrom && e.connection.attendancePolicyFrom <= day.workDate);
    if (automatic && enrollments.length === 1) {
      const latest = await tx.verifiedWorkday.findFirst({ where: { tenantId, sessionId }, orderBy: { revision: 'desc' } });
      if (latest && !(latest.calculation as { attendanceDecision?: unknown }).attendanceDecision) {
        const received = await tx.payrollOutbox.findFirst({ where: { tenantId, connectionId: enrollments[0]!.connectionId,
          sourceType: 'workday', sourceId: `${enrollments[0]!.hrmsEmployeeId}:${day.workDate.toISOString().slice(0, 10)}`, receiptId: { not: null } } });
        if (received) return { workday: latest, native };
      }
    }
    const attendanceDecision = automatic ? await approvedAttendance(tx, { tenantId, repId: day.mrId, workDate: day.workDate,
      sessionId, timezone: day.timezone, recordedSession: day.segments.length > 0, closed: activityEvidence.closed,
      workType: planEvidence.eligible ? planEvidence.workType : ('workType' in planEvidence ? planEvidence.workType : null),
      planReason: planEvidence.reason, activityConfirmed: !!confirmation, verifiedMetres: calculation.verifiedMetres,
      diagnostics: [...calculation.exclusions.map(e => e.reason), ...(visitEvidence?.excluded.map(e => e.reason) ?? []),
        ...(!activityEvidence.closed ? ['checkout_incomplete'] : []), ...(!activityEvidence.verifiedCheckin ? ['checkin_location_unverified'] : [])],
    }) : null;
    // Ignore ORM updatedAt/row IDs and live counters: an identical heartbeat
    // replay must not create another financial calculation revision.
    // v1 hashes exactly as before (same object, no bridges key), so an
    // unchanged v1 day produces no new payroll revision.
    let evidenceHash = sourceHash({ policy, planEvidence, activityEvidence, visitEvidence,
      ...(attendanceDecision ? { attendanceDecision } : {}),
      ...(policy.version >= 2 ? { bridges: [...bridges.values()].sort((x, y) => x.fromSequence - y.fromSequence) } : {}),
      points: day.points.map(p => ({ sequence: p.sequence, segmentId: p.segmentId, lat: p.lat, lng: p.lng,
        accuracy: p.accuracy, isMocked: p.isMocked, capturedAt: p.capturedAt, receivedAt: p.receivedAt })),
      segments: day.segments.map(s => ({ id: s.id, startedAt: s.startedAt, endedAt: s.endedAt, effectiveEndAt: s.effectiveEndAt })),
    });
    const assessmentBasisHash = evidenceHash;
    let existing = await tx.verifiedWorkday.findUnique({ where: { tenantId_sessionId_evidenceHash: { tenantId, sessionId, evidenceHash } } });
    if (attendanceDecision && existing) {
      const latest = await tx.verifiedWorkday.findFirst({ where: { tenantId, sessionId }, orderBy: { revision: 'desc' } });
      if (latest && latest.revision > existing.revision) {
        if ((latest.calculation as { assessmentBasisHash?: string }).assessmentBasisHash === assessmentBasisHash) existing = latest;
        else { evidenceHash = sourceHash({ assessmentBasisHash, resumesAfter: latest.revision }); existing = null; }
      }
    }
    if (existing) {
      await ensureAttendanceReview(tx, existing);
      if (attendanceDecision) await attendanceRecoveryAlert(tx, existing, attendanceDecision, day.timezone);
      await enqueueWorkdayRevision(tx, existing); return { workday: existing, native };
    }
    const previous = await tx.verifiedWorkday.aggregate({ where: { tenantId, sessionId }, _max: { revision: true } });
    const actualMinutes = day.segments.reduce((sum, s) => {
      const end = s.effectiveEndAt ?? s.endedAt;
      return sum + (end ? Math.max(0, (+end - +s.startedAt) / 60000) : 0);
    }, 0);
    if (attendanceDecision?.assessment) attendanceDecision.assessment.evidenceRevision = (previous._max.revision ?? 0) + 1;
    const revision = await tx.verifiedWorkday.create({ data: { tenantId, repId: day.mrId, sessionId, workDate: day.workDate,
      revision: (previous._max.revision ?? 0) + 1, evidenceHash, calculation: { ...calculation, planEvidence, activityEvidence, visitEvidence,
        ...(attendanceDecision ? { attendanceDecision, assessmentBasisHash } : {}) },
      recordedMetres: calculation.recordedMetres, verifiedMetres: calculation.verifiedMetres, actualMinutes,
      attendanceStatus: attendanceDecision ? (attendanceDecision.status === 'ready' ? 'eligible' : attendanceDecision.status) : eligibility.status, retentionHold: true,
      reasons: attendanceDecision ? attendanceDecision.reasons : [...new Set([...(planEvidence.eligible ? [] : [planEvidence.reason]), ...eligibility.reasons,
        ...(visitEvidence?.excluded.map(v => v.reason) ?? []),
        ...(!activityEvidence.closed ? ['checkout_review_required'] : []),
        ...(calculation.requiresReview ? ['evidence_review_required'] : [])])],
    } });
    await ensureAttendanceReview(tx, revision);
    if (attendanceDecision) await attendanceRecoveryAlert(tx, revision, attendanceDecision, day.timezone);
    await enqueueWorkdayRevision(tx, revision);
    return { workday: revision, native };
  });
}
