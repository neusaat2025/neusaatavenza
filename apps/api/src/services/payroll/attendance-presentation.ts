import { prisma } from '../../db.js';
import type { AttendanceDecision } from './approved-attendance.js';

const labels: Record<string, string> = { in_progress: 'In progress', waiting_dcr: 'Waiting for DCR approval', waiting_data: 'Waiting for data',
  requirements_not_met: 'Requirements not met', ready: 'Ready for HRMS', delivered: 'Delivered to HRMS', shadow: 'Shadow preview',
  compliance_hold: 'Compliance hold', hrms_calendar: 'HRMS leave / holiday', receiver_update: 'HRMS update required' };

/** For days that become attendance here, not in a separate HRMS. */
const nativeLabels: Record<string, string> = { in_progress: 'In progress', waiting_dcr: 'Waiting for DCR approval', waiting_data: 'Waiting for data',
  requirements_not_met: 'Requirements not met', compliance_hold: 'Compliance hold', hrms_calendar: 'Leave or holiday in the plan',
  counted: 'Counted in attendance', hr_review: 'Being checked by HR', other_record: 'Another attendance record is used' };

export async function attendancePresentations(tenantId: string, rows: { id: string; sessionId: string; evidenceHash: string; calculation: unknown }[]) {
  const adopted = rows.filter(r => (r.calculation as { attendanceDecision?: unknown })?.attendanceDecision);
  if (!adopted.length) return new Map<string, Record<string, unknown>>();
  const fieldDays = await prisma.hrFieldDay.findMany({ where: { tenantId, sessionId: { in: adopted.map(r => r.sessionId) } },
    select: { sessionId: true, outcome: true } });
  const fieldOutcome = new Map(fieldDays.map(f => [f.sessionId, f.outcome]));
  const deliveries = await prisma.payrollOutbox.findMany({ where: { tenantId, sourceType: 'workday',
    OR: adopted.map(r => ({ payload: { path: ['evidenceHash'], equals: r.evidenceHash } })) },
    select: { payload: true, receiptId: true, lastErrorCode: true, connection: { select: { mode: true } } } });
  return new Map(adopted.map(row => {
    const decision = (row.calculation as { attendanceDecision: AttendanceDecision }).attendanceDecision;
    const outcome = fieldOutcome.get(row.sessionId);
    if (outcome) {
      const state = outcome === 'counted' ? 'counted' : outcome === 'review' ? 'hr_review' : outcome === 'kept' ? 'other_record' : decision.status;
      return [row.id, { attendancePolicyVersion: 1, attendanceNative: true, attendanceState: state, attendanceLabel: nativeLabels[state] ?? 'Being checked',
        technicalDiagnostics: decision.diagnostics, durationFinalized: decision.durationFinalized,
        dcrId: decision.assessment?.dcr?.id ?? null, attendanceReview: null, allowedReviewActions: [], currentOwner: null }];
    }
    const delivery = deliveries.find(d => (d.payload as { evidenceHash?: string })?.evidenceHash === row.evidenceHash);
    const blocked = delivery?.lastErrorCode === 'attendance_receiver_update_required' ? 'receiver_update'
      : ['attendance_waiting_dcr', 'attendance_compliance_hold', 'attendance_requirements_not_met'].includes(delivery?.lastErrorCode ?? '') ? delivery!.lastErrorCode!.slice('attendance_'.length) : null;
    const state = decision.status !== 'ready' ? decision.status : blocked ??
      (delivery?.receiptId ? (delivery.lastErrorCode === 'shadow_mode' || delivery.connection.mode === 'shadow' ? 'shadow' : 'delivered') : 'ready');
    return [row.id, { attendancePolicyVersion: 1, attendanceState: state, attendanceLabel: labels[state] ?? state,
      technicalDiagnostics: [...decision.diagnostics, ...(delivery?.lastErrorCode?.startsWith('hrms_') ? [delivery.lastErrorCode] : [])], durationFinalized: decision.durationFinalized,
      dcrId: decision.assessment?.dcr?.id ?? null, attendanceReview: null, allowedReviewActions: [], currentOwner: null }];
  }));
}
