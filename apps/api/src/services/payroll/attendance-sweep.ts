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
  if (dcr) await refreshAttendanceForDay(tenantId, dcr.repId, dcr.date);
}

/** A plan approved after the rep already worked: re-check those days now rather than
 * leaving them waiting ("plan not approved") until the nightly run. */
export async function refreshAttendanceForPlan(tenantId: string, tourPlanId: string) {
  const plan = await prisma.tourPlan.findFirst({ where: { tenantId, id: tourPlanId }, select: { repId: true, month: true } });
  if (!plan) return;
  const [year, month] = plan.month.split('-').map(Number);
  const days = await prisma.fieldDaySession.findMany({ where: { tenantId, mrId: plan.repId,
    workDate: { gte: new Date(Date.UTC(year!, month! - 1, 1)), lt: new Date(Date.UTC(year!, month!, 1)) } },
    select: { workDate: true }, orderBy: { workDate: 'asc' } });
  for (const day of days) await refreshAttendanceForDay(tenantId, plan.repId, day.workDate)
    .catch(() => console.warn('[attendance] day could not be re-checked after plan approval'));
}

async function refreshAttendanceForDay(tenantId: string, repId: string, date: Date) {
  const { checkFieldDayOf } = await import('../hr/field-attendance-sweep.js');
  if (await checkFieldDayOf(tenantId, repId, date)) return;
  const enabled = await prisma.hrmsPayrollEnrollment.findFirst({ where: { tenantId, repId,
    effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
    connection: { attendancePolicyFrom: { lte: date } } } });
  if (!enabled) return;
  const day = await prisma.fieldDaySession.findUnique({ where: { tenantId_mrId_workDate: { tenantId, mrId: repId, workDate: date } }, select: { id: true } });
  if (day) await preparePayrollSource({ tenantId, connectionId: enabled.connectionId, sourceType: 'workday', sourceId: day.id }, () => calculateWorkday(tenantId, day.id));
}
