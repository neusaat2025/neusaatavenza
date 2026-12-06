import type { Prisma } from '@prisma/client';
import { attendanceAssessment, qualifiesApprovedWork, type AttendanceAssessment } from './attendance-assessment-contract.js';
import { sourceHash } from './source-contract.js';
import { zonedMidnight } from '../dashboard-period.js';
const workDateFor = (now: Date, timezone: string) => new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)}T00:00:00Z`);

export type AttendanceDecision = {
  policyVersion: 1; status: string; reasons: string[]; diagnostics: string[];
  durationFinalized: boolean; assessment: AttendanceAssessment | null;
};

/** Only explicit compliance decisions block attendance; telemetry is diagnostic. */
export async function approvedAttendance(tx: Prisma.TransactionClient, input: {
  tenantId: string; repId: string; workDate: Date; sessionId: string; timezone: string;
  recordedSession: boolean; closed: boolean; workType: string | null; planReason: string | null;
  activityConfirmed: boolean; verifiedMetres: number; diagnostics: string[];
}): Promise<AttendanceDecision> {
  const diagnostics = [...new Set(input.diagnostics)].sort();
  const result = (status: string, reasons: string[], assessment: AttendanceAssessment | null = null): AttendanceDecision =>
    ({ policyVersion: 1, status, reasons, diagnostics, durationFinalized: input.closed, assessment });
  if (!input.workType) return result('requirements_not_met', [input.planReason ?? 'approved_plan_required']);
  if (['leave', 'holiday'].includes(input.workType)) return result('hrms_calendar', ['hrms_leave_holiday_day']);
  const user = await tx.user.findFirst({ where: { tenantId: input.tenantId, id: input.repId },
    select: { currentCaseId: true, complianceStatus: true } });
  const cases = user?.currentCaseId && ['BLOCKED_HRMS_PENDING', 'BLOCKED_HRMS', 'RESTORATION_PENDING'].includes(user.complianceStatus)
    ? await tx.unlockRequest.findMany({ where: { tenantId: input.tenantId, id: user.currentCaseId, repId: input.repId, finalDecision: 'BLOCK' }, select: { id: true } }) : [];
  let dcr: AttendanceAssessment['dcr'] = null;
  let completedCalls = 0;
  let dcrStatus: string | null = null;
  if (input.workType === 'field') {
    // Lock the business approval while the immutable assessment is written.
    await tx.$queryRaw`SELECT id FROM "Dcr" WHERE "tenantId"=${input.tenantId} AND "repId"=${input.repId} AND date=${input.workDate} FOR SHARE`;
    const report = await tx.dcr.findUnique({ where: { tenantId_repId_date: { tenantId: input.tenantId, repId: input.repId, date: input.workDate } }, include: {
      revisions: { where: { status: 'approved' }, orderBy: { revision: 'asc' } },
    } });
    dcrStatus = report?.status ?? null;
    const base = report?.revisions.find(r => r.kind === 'submission' && r.revision === report.revision);
    if (report?.status === 'approved' && base && report.approvedById && report.approvedById !== input.repId && report.approvedAt) {
      const revisions = report.revisions.filter(r => r.id === base.id || (r.kind === 'amendment' &&
        (r.snapshot as { baseRevision?: number })?.baseRevision === base.revision));
      const ids = [...new Set(revisions.flatMap(r => r.visitIds))];
      const visits = ids.length ? await tx.visit.findMany({ where: { tenantId: input.tenantId, repId: input.repId, id: { in: ids }, status: 'completed', completedAt: { not: null } },
        select: { id: true, scheduledAt: true, visitType: true, doctor: { select: { tenantId: true } }, chemist: { select: { tenantId: true } }, stockist: { select: { tenantId: true } }, farm: { select: { tenantId: true } } } }) : [];
      // DCR owns the day association; also require its persisted visit date and real tenant client.
      completedCalls = visits.filter(v => v.scheduledAt.toISOString().slice(0, 10) === input.workDate.toISOString().slice(0, 10) &&
        ({ doctor: v.doctor, chemist: v.chemist, stockist: v.stockist, farm: v.farm } as Record<string, { tenantId: string } | null>)[v.visitType]?.tenantId === input.tenantId).length;
      dcr = { id: report.id, revision: base.revision, approvedById: report.approvedById,
        approvedAt: report.approvedAt.toISOString(), snapshotHash: sourceHash(revisions.map(r => ({ id: r.id, revision: r.revision, snapshot: r.snapshot, visitIds: r.visitIds, decidedById: r.decidedById, decidedAt: r.decidedAt?.toISOString() ?? null }))) };
    }
  }
  const assessment = attendanceAssessment.parse({ policyVersion: 1, workDate: input.workDate.toISOString().slice(0, 10), workType: input.workType,
    evidenceRevision: 1, recordedSession: input.recordedSession, completedCalls, verifiedMetres: input.verifiedMetres,
    activityConfirmed: input.activityConfirmed, blockingCaseIds: cases.map(c => c.id), dcr, diagnostics, durationFinalized: input.closed });
  if (cases.length) return result('compliance_hold', ['blocking_compliance_case'], assessment);
  if (qualifiesApprovedWork(assessment)) return result('ready', [], assessment);
  if (input.workType === 'field' && !dcr) {
    if (dcrStatus === 'approved') return result('waiting_data', ['approved_dcr_snapshot_missing'], assessment);
    if (!dcrStatus && input.workDate >= workDateFor(new Date(), input.timezone)) return result('in_progress', ['daily_dcr_required'], assessment);
    return result('waiting_dcr', [dcrStatus === 'rejected' ? 'dcr_rejected' : 'dcr_approval_required'], assessment);
  }
  const reasons = [...(!input.recordedSession ? ['work_session_required'] : []),
    ...(input.workType === 'field' ? [ ...(completedCalls < 1 ? ['completed_call_required'] : []), ...(input.verifiedMetres < 1000 ? ['minimum_distance_required'] : []) ]
      : !input.activityConfirmed ? ['activity_confirmation_required'] : [])];
  return result(!input.recordedSession || (input.workType === 'field' && (completedCalls === 0 || input.verifiedMetres === 0)) ? 'waiting_data' : 'requirements_not_met', reasons, assessment);
}

/** One non-approval alert per workday, after a full local recovery day. */
export async function attendanceRecoveryAlert(tx: Prisma.TransactionClient, day: { tenantId: string; repId: string; sessionId: string; workDate: Date }, decision: AttendanceDecision, timezone: string) {
  const key = `attendance-data:${day.sessionId}`;
  if (decision.status !== 'waiting_data') {
    await tx.notification.updateMany({ where: { tenantId: day.tenantId, dedupeKey: key, readAt: null }, data: { readAt: new Date(), pushRequired: false, pushStatus: 'cancelled' } });
    return;
  }
  const nextDate = new Date(+day.workDate + 86400000).toISOString().slice(0, 10);
  if (Date.now() < +zonedMidnight(nextDate, timezone) + 86400000) return;
  const { createInboxNotification } = await import('../notification-inbox.service.js');
  const infrastructure = decision.reasons.includes('approved_dcr_snapshot_missing');
  let recipients = [day.repId];
  if (infrastructure) {
    const { permissionFor } = await import('../../routes/rbac.js');
    const admins = await tx.user.findMany({ where: { tenantId: day.tenantId, accountStatus: 'ACTIVE', role: { in: ['admin', 'super_admin'] } }, select: { id: true, role: true } });
    recipients = [];
    for (const admin of admins) if (await permissionFor(day.tenantId, admin.role, 'integrations') === 'full') recipients.push(admin.id);
  }
  for (const userId of recipients) await createInboxNotification({ tenantId: day.tenantId, userId, category: 'general', severity: 'warning',
    type: 'attendance.data_pending', title: 'Attendance data is still pending',
    body: `${day.workDate.toISOString().slice(0, 10)}: ${infrastructure ? 'approved DCR evidence is missing on the server. Repair its approval snapshot; automatic processing will retry.' : 'connect your device and synchronize work data.'} No separate attendance approval is required.`,
    sourceType: 'attendance_data', sourceEntityId: day.sessionId, dedupeKey: key, pushRequired: false,
    deepLink: infrastructure ? '/settings/integrations/payroll' : '/travel-attendance', recipientBasis: infrastructure ? 'admin' : 'self', subjectUserId: day.repId }, tx);
}
