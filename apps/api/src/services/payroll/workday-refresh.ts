import { prisma } from '../../db.js';
import { calculateWorkday } from './workday-ledger.js';
import { preparePayrollSource } from './preparation.js';

/** Cursor-based enumeration avoids loading years of GPS sessions into memory.
 * Failure is recorded per source; a failed employee does not stop later rows.
 *
 * `skipReceivedBefore`: days before this date that HRMS already received are
 * not recalculated. The nightly scan covers the whole enrollment so a missed
 * day is always caught up, but recalculating months of settled GPS every
 * night is waste — an older day only changes through a manual refresh, a
 * review decision or an activity confirmation, each of which recalculates it. */
export async function refreshEnrolledWorkdays(input: {
  tenantId: string; connectionId: string; from: Date; to: Date; repIds?: string[]; maxRows?: number;
  skipReceivedBefore?: Date;
}) {
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId: input.tenantId,
    connectionId: input.connectionId, ...(input.repIds ? { repId: { in: input.repIds } } : {}),
    effectiveFrom: { lte: input.to }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: input.from } }] } });
  let cursor: string | undefined;
  let successful = 0, skipped = 0;
  const failures: string[] = [];
  const sourceIdOf = (repId: string, workDate: Date) => {
    const enrollment = enrollments.find(e => e.repId === repId && e.effectiveFrom <= workDate && (!e.effectiveTo || e.effectiveTo >= workDate));
    return enrollment ? `${enrollment.hrmsEmployeeId}:${workDate.toISOString().slice(0, 10)}` : null;
  };
  if (!enrollments.length) return { successful, failures, skipped, truncated: false };
  for (;;) {
    const days = await prisma.fieldDaySession.findMany({ where: { tenantId: input.tenantId,
      workDate: { gte: input.from, lte: input.to },
      OR: enrollments.map(e => ({ mrId: e.repId, workDate: { gte: e.effectiveFrom,
        ...(e.effectiveTo ? { lte: e.effectiveTo } : {}) } })),
    }, select: { id: true, mrId: true, workDate: true }, orderBy: { id: 'asc' }, take: Math.min(100, input.maxRows ? input.maxRows - successful - failures.length : 100),
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    const settled = new Set<string>();
    if (input.skipReceivedBefore) {
      const older = days.filter(d => d.workDate < input.skipReceivedBefore!).map(d => sourceIdOf(d.mrId, d.workDate)).filter((id): id is string => !!id);
      if (older.length) {
        const received = await prisma.payrollOutbox.findMany({ where: { connectionId: input.connectionId, sourceType: 'workday',
          sourceId: { in: older }, receiptId: { not: null } }, select: { sourceId: true } });
        received.forEach(r => settled.add(r.sourceId));
      }
    }
    for (const day of days) {
      const sourceId = sourceIdOf(day.mrId, day.workDate);
      if (input.skipReceivedBefore && day.workDate < input.skipReceivedBefore && sourceId && settled.has(sourceId)) { skipped++; continue; }
      const ok = await preparePayrollSource({ tenantId: input.tenantId, connectionId: input.connectionId,
        sourceType: 'workday', sourceId: day.id }, () => calculateWorkday(input.tenantId, day.id));
      if (ok) successful++; else failures.push(day.id);
    }
    if (input.maxRows && successful + failures.length >= input.maxRows) return { successful, failures, skipped, truncated: true };
    if (days.length < 100) return { successful, failures, skipped, truncated: false };
    cursor = days.at(-1)!.id;
  }
}
