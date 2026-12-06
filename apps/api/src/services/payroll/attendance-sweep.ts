import { prisma } from '../../db.js';
import { calculateWorkday } from './workday-ledger.js';
import { preparePayrollSource } from './preparation.js';

/** Cursor progress survives restarts; each pass visits all adopted days, including late DCRs. */
export async function sweepAutomaticAttendance(connection: { id: string; tenantId: string; attendancePolicyFrom: Date | null; attendanceSweepCursor: string | null }) {
  if (!connection.attendancePolicyFrom) return;
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId: connection.tenantId, connectionId: connection.id } });
  if (!enrollments.length) return;
  let cursor = connection.attendanceSweepCursor;
  for (;;) {
    const days = await prisma.fieldDaySession.findMany({ where: { tenantId: connection.tenantId,
      workDate: { gte: connection.attendancePolicyFrom }, ...(cursor ? { id: { gt: cursor } } : {}),
      OR: enrollments.map(e => ({ mrId: e.repId, workDate: { gte: e.effectiveFrom, ...(e.effectiveTo ? { lte: e.effectiveTo } : {}) } })),
    }, orderBy: { id: 'asc' }, take: 100, select: { id: true, mrId: true, workDate: true } });
    for (const day of days) {
      // Never re-adopt an already received legacy day. New assessments retain normal correction semantics.
      const prior = await prisma.verifiedWorkday.findFirst({ where: { tenantId: connection.tenantId, sessionId: day.id }, orderBy: { revision: 'desc' } });
      const employee = enrollments.find(e => e.repId === day.mrId && e.effectiveFrom <= day.workDate && (!e.effectiveTo || e.effectiveTo >= day.workDate));
      const received = prior && !(prior.calculation as { attendanceDecision?: unknown }).attendanceDecision && employee
        ? await prisma.payrollOutbox.findFirst({ where: { tenantId: connection.tenantId, connectionId: connection.id,
          sourceType: 'workday', sourceId: `${employee.hrmsEmployeeId}:${day.workDate.toISOString().slice(0, 10)}`, receiptId: { not: null } }, select: { id: true } }) : null;
      if (!received) await preparePayrollSource({ tenantId: connection.tenantId, connectionId: connection.id, sourceType: 'workday', sourceId: day.id },
        () => calculateWorkday(connection.tenantId, day.id));
    }
    cursor = days.length === 100 ? days.at(-1)!.id : null;
    await prisma.hrmsPayrollConnection.update({ where: { id: connection.id }, data: { attendanceSweepCursor: cursor } });
    if (!cursor) break;
  }
}

/** Event acceleration; the durable sweep repairs a crash between approval and scheduling. */
export async function refreshAttendanceForDcr(tenantId: string, dcrId: string) {
  const dcr = await prisma.dcr.findFirst({ where: { tenantId, id: dcrId }, select: { repId: true, date: true } });
  if (!dcr) return;
  const { checkFieldDayOf } = await import('../hr/field-attendance-sweep.js');
  if (await checkFieldDayOf(tenantId, dcr.repId, dcr.date)) return;
  const enabled = await prisma.hrmsPayrollEnrollment.findFirst({ where: { tenantId, repId: dcr.repId,
    effectiveFrom: { lte: dcr.date }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dcr.date } }],
    connection: { attendancePolicyFrom: { lte: dcr.date } } } });
  if (!enabled) return;
  const day = await prisma.fieldDaySession.findUnique({ where: { tenantId_mrId_workDate: { tenantId, mrId: dcr.repId, workDate: dcr.date } }, select: { id: true } });
  if (day) await preparePayrollSource({ tenantId, connectionId: enabled.connectionId, sourceType: 'workday', sourceId: day.id }, () => calculateWorkday(tenantId, day.id));
}
