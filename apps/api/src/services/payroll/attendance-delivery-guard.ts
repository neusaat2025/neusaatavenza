import { prisma } from '../../db.js';
import type { z } from 'zod';
import type { workdayContribution } from './source-contract.js';

/** Recheck mutable business authorization immediately before a first delivery. */
export async function attendanceDeliveryGuard(tenantId: string, connectionId: string, payload: z.infer<typeof workdayContribution>) {
  if (!payload.attendanceAssessment) return;
  const date = new Date(payload.workDate);
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId, connectionId,
    hrmsEmployeeId: payload.employeeId, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }] }, select: { repId: true } });
  if (enrollments.length !== 1) throw new Error('attendance_requirements_not_met');
  const repId = enrollments[0]!.repId;
  const plan = await prisma.tourPlan.findFirst({ where: { tenantId, repId, month: payload.workDate.slice(0, 7),
    status: 'approved', approvedRevision: payload.approvedPlan.revision }, select: { id: true } });
  if (!plan) throw new Error('attendance_requirements_not_met');
  const latest = await prisma.verifiedWorkday.findFirst({ where: { tenantId, repId, workDate: date }, orderBy: { revision: 'desc' }, select: { evidenceHash: true } });
  if (latest?.evidenceHash !== payload.evidenceHash) throw new Error('attendance_requirements_not_met');
  const user = await prisma.user.findFirst({ where: { tenantId, id: repId }, select: { currentCaseId: true, complianceStatus: true } });
  if (user?.currentCaseId && ['BLOCKED_HRMS_PENDING', 'BLOCKED_HRMS', 'RESTORATION_PENDING'].includes(user.complianceStatus)) {
    const blocked = await prisma.unlockRequest.findFirst({ where: { tenantId, id: user.currentCaseId, repId, finalDecision: 'BLOCK' }, select: { id: true } });
    if (blocked) throw new Error('attendance_compliance_hold');
  }
  const basis = payload.attendanceAssessment.dcr;
  if (basis) {
    const current = await prisma.dcr.findFirst({ where: { tenantId, repId, id: basis.id, date,
      status: 'approved', revision: basis.revision, approvedById: basis.approvedById, approvedAt: new Date(basis.approvedAt) }, select: { id: true } });
    if (!current) throw new Error('attendance_waiting_dcr');
  }
}
