/**
 * Which field days reached HRMS, and why the rest did not.
 *
 * One place to answer "was the day before yesterday sent?". Every enrolled
 * field day in the range lands in exactly one bucket:
 *
 * - received — HRMS has it (a receipt), whatever HRMS then decided;
 * - sending  — queued, waiting for the next send (every 5 minutes);
 * - held     — held in Avenza, with the reason (e.g. waiting for the manager);
 * - notSent  — deliberately not sent: no approved tour plan day, leave/holiday;
 * - notEnrolled — the rep is enrolled in HRMS, but not for this date (their
 *              enrollment period ended, or HRMS enrollment was never re-imported);
 * - failed   — preparing the day failed; retried automatically, admins alerted;
 * - missing  — a finished day with nothing prepared at all. The nightly scan
 *              should never leave one; any here are worth a "Re-check".
 */
import { prisma } from '../../db.js';
import { permissionFor } from '../../routes/rbac.js';
import { recordPayrollNotification } from './notifications.js';
import { sourceHash } from './source-contract.js';

export type CoverageBucket = 'received' | 'sending' | 'held' | 'notSent' | 'notEnrolled' | 'failed' | 'missing';
export interface CoverageItem { sessionId: string; repId: string; repName: string; bucket: CoverageBucket; reason: string | null }
export interface CoverageDay { date: string; counts: Record<CoverageBucket, number>; items: CoverageItem[] }

const PLAN_REASONS: Record<string, string> = {
  approved_plan_required: 'no_approved_tour_plan_day', plan_not_approved: 'no_approved_tour_plan_day',
  approved_workday_required: 'no_approved_tour_plan_day', approved_plan_revision_required: 'no_approved_tour_plan_day',
  approved_plan_snapshot_invalid: 'no_approved_tour_plan_day', hrms_leave_holiday_day: 'leave_or_holiday_day',
};
const emptyCounts = (): Record<CoverageBucket, number> => ({ received: 0, sending: 0, held: 0, notSent: 0, notEnrolled: 0, failed: 0, missing: 0 });
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Where one field day stands. Shared by the per-date counts and the day trace,
 * so the two can never explain the same day differently.
 */
export function classifyDay(input: {
  sourceId: string | null; failed: boolean; received: boolean;
  row?: { status: string; lastErrorCode: string | null } | null;
  workday?: { reasons: string[] } | null;
  date: string; todayKey: string; sessionStatus: string;
}): { bucket: CoverageBucket; reason: string | null } {
  if (!input.sourceId) return { bucket: 'notEnrolled', reason: 'not_enrolled_for_date' };
  if (input.failed) return { bucket: 'failed', reason: 'preparation_failed' };
  if (input.received) return { bucket: 'received', reason: input.row?.lastErrorCode ?? null };
  if (input.row && ['pending', 'retry'].includes(input.row.status)) return { bucket: 'sending', reason: input.row.lastErrorCode };
  if (input.row) return { bucket: 'held', reason: input.row.lastErrorCode };
  if (input.workday) return { bucket: 'notSent', reason: input.workday.reasons.map(r => PLAN_REASONS[r]).find(Boolean) ?? 'not_eligible_for_hrms' };
  if (input.date >= input.todayKey || input.sessionStatus === 'active') return { bucket: 'sending', reason: 'day_not_finished' };
  return { bucket: 'missing', reason: 'not_prepared' };
}

export async function payrollCoverage(tenantId: string, from: Date, to: Date, today: Date = new Date()) {
  // Every period of every enrolled rep, not only those overlapping the range:
  // a rep whose enrollment ended before the range still has field days in it.
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId } });
  if (!enrollments.length) return { from: isoDay(from), to: isoDay(to), days: [] as CoverageDay[], totals: emptyCounts() };

  const sessions = await prisma.fieldDaySession.findMany({ where: { tenantId, workDate: { gte: from, lte: to },
    mrId: { in: [...new Set(enrollments.map(e => e.repId))] } },
    select: { id: true, mrId: true, workDate: true, status: true, mr: { select: { name: true } } } });
  const sessionIds = sessions.map(s => s.id);
  const sourceIdOf = (repId: string, workDate: Date) => {
    const enrollment = enrollments.find(e => e.repId === repId && e.effectiveFrom <= workDate && (!e.effectiveTo || e.effectiveTo >= workDate));
    return enrollment ? `${enrollment.hrmsEmployeeId}:${isoDay(workDate)}` : null;
  };
  const sourceIds = [...new Set(sessions.map(s => sourceIdOf(s.mrId, s.workDate)).filter((id): id is string => !!id))];

  const [workdays, outbox, incidents] = await Promise.all([
    prisma.verifiedWorkday.findMany({ where: { tenantId, sessionId: { in: sessionIds } },
      orderBy: [{ sessionId: 'asc' }, { revision: 'desc' }], distinct: ['sessionId'],
      select: { sessionId: true, reasons: true, attendanceStatus: true } }),
    prisma.payrollOutbox.findMany({ where: { tenantId, sourceType: 'workday', sourceId: { in: sourceIds }, status: { not: 'superseded' } },
      orderBy: [{ sourceId: 'asc' }, { revision: 'desc' }],
      select: { sourceId: true, status: true, receiptId: true, lastErrorCode: true } }),
    prisma.payrollIntegrationIncident.findMany({ where: { tenantId, status: 'open', sourceType: 'workday', sourceId: { in: sessionIds } },
      select: { sourceId: true } }),
  ]);
  const workdayBy = new Map(workdays.map(w => [w.sessionId, w]));
  // Newest revision per day; a day HRMS received at any revision counts as received.
  const outboxBy = new Map<string, (typeof outbox)[number]>();
  const receivedSources = new Set(outbox.filter(o => o.receiptId).map(o => o.sourceId));
  for (const row of outbox) if (!outboxBy.has(row.sourceId)) outboxBy.set(row.sourceId, row);
  const failed = new Set(incidents.map(i => i.sourceId));
  const todayKey = isoDay(today);

  const days = new Map<string, CoverageDay>();
  for (const session of sessions) {
    const date = isoDay(session.workDate);
    const sourceId = sourceIdOf(session.mrId, session.workDate);
    const row = sourceId ? outboxBy.get(sourceId) : undefined;
    const workday = workdayBy.get(session.id);
    const { bucket, reason } = classifyDay({ sourceId, failed: failed.has(session.id),
      received: !!sourceId && receivedSources.has(sourceId), row, workday, date, todayKey, sessionStatus: session.status });
    const day = days.get(date) ?? { date, counts: emptyCounts(), items: [] };
    day.counts[bucket]++;
    // Received days need no attention: keep the response small.
    if (bucket !== 'received') day.items.push({ sessionId: session.id, repId: session.mrId, repName: session.mr?.name ?? 'Rep', bucket, reason });
    days.set(date, day);
  }
  const list = [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
  const totals = emptyCounts();
  for (const day of list) for (const key of Object.keys(totals) as CoverageBucket[]) totals[key] += day.counts[key];
  return { from: isoDay(from), to: isoDay(to), days: list, totals };
}

/**
 * Once a day, tell integration admins when field days of the last week have not
 * reached HRMS because preparing them failed or nothing was prepared at all.
 * Days held for a manager or with no approved plan are expected and not alerted.
 */
export async function alertCoverageGaps(tenantId: string, today: Date) {
  const to = new Date(+today - 86400000);
  const from = new Date(+today - 7 * 86400000);
  const coverage = await payrollCoverage(tenantId, from, to, today);
  const gaps = coverage.totals.failed + coverage.totals.missing;
  if (!gaps) return 0;
  const admins = await prisma.user.findMany({ where: { tenantId, accountStatus: 'ACTIVE', role: { in: ['admin', 'super_admin'] } },
    select: { id: true, role: true } });
  for (const admin of admins) {
    if (await permissionFor(tenantId, admin.role, 'integrations') !== 'full') continue;
    const id = sourceHash({ event: 'hrms.coverage', date: isoDay(today), userId: admin.id });
    await prisma.$transaction(tx => recordPayrollNotification(tx, { id, tenantId, userId: admin.id, adminOnly: true,
      type: 'hrms.payroll.failure', entityId: `coverage:${isoDay(today)}`,
      title: `${gaps} field day${gaps === 1 ? '' : 's'} not prepared for HRMS`,
      body: `${gaps} field day${gaps === 1 ? '' : 's'} from the last 7 days could not be prepared for HRMS. They are retried automatically; open Delivery coverage to see them or re-check.`,
      deepLink: '/settings/integrations/payroll#coverage' }));
  }
  return gaps;
}
