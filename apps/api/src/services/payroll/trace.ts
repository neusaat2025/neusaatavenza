/**
 * "Why is this day not in HRMS?" — answered in one row.
 *
 * Coverage counts days per date; the outbox lists held items; Travel &
 * Attendance holds the evidence. Joining those three by hand is what turned a
 * lapsed enrollment into a week of guessing. This walks the whole chain for
 * each field day — enrollment, approved plan, evidence, review, delivery,
 * receipt — and states the outcome in a sentence, with the fix.
 */
import { prisma } from '../../db.js';
import { classifyDay, type CoverageBucket } from './coverage.js';
import { acceptsManagerApproval } from './workday-outbox.js';

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const km = (metres: number) => `${(metres / 1000).toFixed(2)} km`;
const MAX_ROWS = 500;

export interface TraceRow {
  date: string; repId: string; repName: string;
  bucket: CoverageBucket; reason: string | null;
  /** The plain answer, and what to do about it. */
  verdict: string; action: string | null;
  sessionId: string; sessionStatus: string;
  enrollment: { from: string; to: string | null } | null;
  lastEnrollmentEnd: string | null;
  workday: { revision: number; attendanceStatus: string; verifiedMetres: number; completedVisits: number; reasons: string[];
    /** Visits the rep completed that payroll did not count, and why. */
    excludedVisits: number; visitIntegrityHolds: number } | null;
  review: { status: string; reviewerName: string | null } | null;
  /**
   * The manager approved this day, but the approval never left Avenza.
   *
   * It is dropped silently at the point the payload is built, so from HRMS the
   * day is indistinguishable from one nobody ever looked at — which is what sent
   * admins to reconcile it there by hand.
   */
  approvalDropped: boolean;
  /** False when the saved HRMS configuration does not record that HRMS takes approvals. */
  connectionCarriesApproval: boolean;
  outbox: { revision: number; status: string; attempts: number; lastErrorCode: string | null; receiptId: string | null; nextAttemptAt: string | null } | null;
  /** Exactly what was sent and what came back, for a disputed day. */
  payload: unknown; receipt: unknown;
}

/** The reasons that mean the approved tour plan, not the evidence, blocked the day. */
const PLAN_VERDICT: Record<string, { verdict: string; action: string }> = {
  no_approved_tour_plan_day: {
    verdict: 'Not sent — this date is not a working day in an approved tour plan.',
    action: "Approve the month's tour plan in Tour Plan, then use Refresh evidence in Travel & Attendance.",
  },
  leave_or_holiday_day: {
    verdict: 'Not sent — the approved tour plan marks this day as leave or a holiday.',
    action: null as unknown as string,
  },
};

/**
 * Why a day with visits on it reports none.
 *
 * The DCR counts visits the rep completed; payroll counts only the ones that
 * pass the GPS-integrity gate. Reading "0 visits" against an approved DCR looks
 * like data loss, so the two numbers are shown together with the gate named.
 */
function visitNote(workday: NonNullable<TraceRow['workday']>): string | null {
  if (!workday.excludedVisits) return null;
  const n = workday.excludedVisits;
  const these = `${n} completed visit${n === 1 ? '' : 's'}`;
  return workday.visitIntegrityHolds
    ? `${these} ${n === 1 ? 'is' : 'are'} not counted because a visit-integrity case is open. Clear ${n === 1 ? 'it' : 'them'} in Location compliance and the day qualifies on its own evidence.`
    : `${these} ${n === 1 ? 'is' : 'are'} not counted — the location evidence did not pass. Open the day in Location compliance to see which check failed.`;
}

function verdictFor(row: Omit<TraceRow, 'verdict' | 'action'>): { verdict: string; action: string | null } {
  const { bucket, reason, workday, review, outbox } = row;
  // "0 of 2 visits counted" rather than a bare "0 visits": the second reads as
  // a lost record when the manager has an approved DCR open beside it.
  const counted = workday
    ? workday.excludedVisits
      ? `${workday.completedVisits} of ${workday.completedVisits + workday.excludedVisits} visits counted`
      : `${workday.completedVisits} visit${workday.completedVisits === 1 ? '' : 's'}`
    : null;
  const evidence = workday ? `${counted} and ${km(workday.verifiedMetres)}` : 'no evidence';
  const visits = workday ? visitNote(workday) : null;
  const approve = 'The manager approves it in Travel & Attendance; the approval is then sent to HRMS automatically, and nothing needs deciding in HRMS.';
  // An approval that was made but not sent outranks every other advice here:
  // telling the manager to approve a day they already approved is a dead end.
  const dropped = row.approvalDropped
    ? `${review?.reviewerName ?? 'The manager'} already approved this day, but the approval was not sent to HRMS.${row.connectionCarriesApproval
        ? ' It goes as the next revision — use Sync now, or wait for the nightly run.'
        : ' The HRMS configuration saved in Avenza does not record that HRMS accepts approvals, so it was dropped before delivery. Import the HRMS configuration again on the Payroll integration page, then use Sync now.'}`
    : null;
  switch (bucket) {
    case 'notEnrolled':
      return {
        verdict: `Not sent — ${row.repName} is not enrolled in HRMS for ${row.date}${row.lastEnrollmentEnd ? `; the last period ended ${row.lastEnrollmentEnd}` : ''}.`,
        action: `In HRMS, enrol them from ${row.date} (an existing period cannot be edited), then import the configuration in Avenza.`,
      };
    case 'failed':
      return { verdict: 'Not sent — preparing this day failed.', action: 'It is retried every hour. If it persists, use Refresh evidence in Travel & Attendance.' };
    case 'missing':
      return { verdict: 'Not sent — nothing was prepared for this finished day.', action: 'Use Refresh evidence in Travel & Attendance, or Sync now.' };
    case 'notSent': {
      const plan = reason ? PLAN_VERDICT[reason] : undefined;
      if (plan) return { verdict: plan.verdict, action: plan.action ?? null };
      return { verdict: `Not sent — the day is not eligible for HRMS (${evidence}).`,
        action: visits ?? 'Open the day in Travel & Attendance to see what is missing.' };
    }
    case 'sending':
      if (reason === 'day_not_finished') return { verdict: 'Not sent yet — the day is still open.', action: 'It is prepared automatically once the day ends.' };
      return { verdict: 'Queued — it goes to HRMS within five minutes.', action: null };
    case 'held':
      if (reason === 'workday_evidence_review_required') {
        if (dropped) return { verdict: `Held in Avenza — ${evidence}, where HRMS needs 1 visit and 1.00 km.`, action: dropped };
        return {
          verdict: `Held in Avenza — waiting for ${review?.reviewerName ?? 'the manager'}'s review: ${evidence}, where HRMS needs 1 visit and 1.00 km.`,
          action: visits ? `${visits} Otherwise, ${approve[0]!.toLowerCase()}${approve.slice(1)}` : approve,
        };
      }
      return { verdict: `Held in Avenza — ${reason ? reason.replaceAll('_', ' ') : 'not deliverable'}.`, action: 'See the Delivery outbox for what to do.' };
    case 'received':
      if (!reason) return { verdict: 'Accepted by HRMS.', action: null };
      if (reason === 'shadow_mode') return { verdict: 'HRMS received it, but records only — shadow mode writes no attendance.', action: 'Switch the HRMS connection to live when the pilot is finished.' };
      // HRMS holds these for an Avenza approval that was never made — the hold is
      // not HR's to resolve, and saying so is what stops the day being approved twice.
      if (reason === 'workday_evidence_review_required' || reason === 'mileage_evidence_review_required') {
        return {
          verdict: `HRMS received it and held it: the evidence does not meet its rule (${evidence}, needs 1 visit and 1.00 km).`,
          action: dropped ?? (visits ? `${visits} Otherwise, ${approve[0]!.toLowerCase()}${approve.slice(1)}` : approve),
        };
      }
      return { verdict: `HRMS received it and held it: ${reason.replaceAll('_', ' ')}.`, action: 'See the Delivery outbox for what to do.' };
  }
}

export async function payrollTrace(tenantId: string, from: Date, to: Date, options: {
  repId?: string; onlyProblems?: boolean; today?: Date;
} = {}) {
  const today = options.today ?? new Date();
  const todayKey = isoDay(today);
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId, ...(options.repId ? { repId: options.repId } : {}) } });
  if (!enrollments.length) return { from: isoDay(from), to: isoDay(to), rows: [] as TraceRow[], truncated: false };

  // Whether each connection's saved configuration can carry an approval at all.
  // Undeclared capabilities were stripped on import, so this was false everywhere
  // and every approval was dropped — invisibly, because nothing read it back.
  const connections = await prisma.hrmsPayrollConnection.findMany({ where: { tenantId }, select: { id: true, configuration: true } });
  const carriesApproval = new Map(connections.map(c => [c.id, acceptsManagerApproval(c.configuration)]));

  const repIds = [...new Set(enrollments.map(e => e.repId))];
  const sessions = await prisma.fieldDaySession.findMany({
    where: { tenantId, workDate: { gte: from, lte: to }, mrId: { in: repIds } },
    select: { id: true, mrId: true, workDate: true, status: true, mr: { select: { name: true } } },
    orderBy: [{ workDate: 'desc' }], take: MAX_ROWS + 1,
  });
  const truncated = sessions.length > MAX_ROWS;
  const page = sessions.slice(0, MAX_ROWS);

  const coveringFor = (repId: string, workDate: Date) =>
    enrollments.find(e => e.repId === repId && e.effectiveFrom <= workDate && (!e.effectiveTo || e.effectiveTo >= workDate)) ?? null;
  const sourceIdOf = (repId: string, workDate: Date) => {
    const covering = coveringFor(repId, workDate);
    return covering ? `${covering.hrmsEmployeeId}:${isoDay(workDate)}` : null;
  };
  const sourceIds = [...new Set(page.map(s => sourceIdOf(s.mrId, s.workDate)).filter((v): v is string => !!v))];
  const sessionIds = page.map(s => s.id);

  const [workdays, outbox, incidents] = await Promise.all([
    prisma.verifiedWorkday.findMany({ where: { tenantId, sessionId: { in: sessionIds } },
      orderBy: [{ sessionId: 'asc' }, { revision: 'desc' }], distinct: ['sessionId'],
      select: { sessionId: true, revision: true, reasons: true, attendanceStatus: true, verifiedMetres: true, calculation: true,
        attendanceReview: { select: { status: true, currentReviewerId: true, decidedById: true } } } }),
    prisma.payrollOutbox.findMany({ where: { tenantId, sourceType: 'workday', sourceId: { in: sourceIds }, status: { not: 'superseded' } },
      orderBy: [{ sourceId: 'asc' }, { revision: 'desc' }],
      select: { sourceId: true, revision: true, status: true, attempts: true, lastErrorCode: true, receiptId: true,
        nextAttemptAt: true, payload: true, receipt: true } }),
    prisma.payrollIntegrationIncident.findMany({ where: { tenantId, status: 'open', sourceType: 'workday', sourceId: { in: sessionIds } },
      select: { sourceId: true } }),
  ]);
  const workdayBy = new Map(workdays.map(w => [w.sessionId, w]));
  const outboxBy = new Map<string, (typeof outbox)[number]>();
  const receivedSources = new Set(outbox.filter(o => o.receiptId).map(o => o.sourceId));
  for (const row of outbox) if (!outboxBy.has(row.sourceId)) outboxBy.set(row.sourceId, row);
  const failed = new Set(incidents.map(i => i.sourceId));

  const reviewerIds = [...new Set(workdays.map(w => w.attendanceReview?.currentReviewerId ?? w.attendanceReview?.decidedById).filter((v): v is string => !!v))];
  const reviewers = reviewerIds.length
    ? await prisma.user.findMany({ where: { tenantId, id: { in: reviewerIds } }, select: { id: true, name: true } })
    : [];
  const reviewerNames = new Map(reviewers.map(r => [r.id, r.name]));

  const rows: TraceRow[] = [];
  for (const session of page) {
    const date = isoDay(session.workDate);
    const sourceId = sourceIdOf(session.mrId, session.workDate);
    const row = sourceId ? outboxBy.get(sourceId) : undefined;
    const workday = workdayBy.get(session.id);
    const { bucket, reason } = classifyDay({ sourceId, failed: failed.has(session.id),
      received: !!sourceId && receivedSources.has(sourceId), row, workday, date, todayKey, sessionStatus: session.status });
    if (options.onlyProblems !== false && bucket === 'received' && !reason) continue;

    const covering = coveringFor(session.mrId, session.workDate);
    // The period that ended most recently before this date, which is what an
    // admin needs in order to know where to restart the enrollment.
    const previous = enrollments
      .filter(e => e.repId === session.mrId && e.effectiveTo && e.effectiveTo < session.workDate)
      .sort((a, b) => +b.effectiveTo! - +a.effectiveTo!)[0];
    const visitEvidence = (workday?.calculation as { visitEvidence?: {
      completedVisits?: number; excluded?: Array<{ reason?: string }> } } | null)?.visitEvidence;
    const visits = visitEvidence?.completedVisits ?? 0;
    const excluded = Array.isArray(visitEvidence?.excluded) ? visitEvidence.excluded : [];
    const reviewerId = workday?.attendanceReview?.currentReviewerId ?? workday?.attendanceReview?.decidedById ?? null;

    const base: Omit<TraceRow, 'verdict' | 'action'> = {
      date, repId: session.mrId, repName: session.mr?.name ?? 'Rep', bucket, reason,
      sessionId: session.id, sessionStatus: session.status,
      enrollment: covering ? { from: isoDay(covering.effectiveFrom), to: covering.effectiveTo ? isoDay(covering.effectiveTo) : null } : null,
      lastEnrollmentEnd: previous?.effectiveTo ? isoDay(previous.effectiveTo) : null,
      workday: workday ? { revision: workday.revision, attendanceStatus: workday.attendanceStatus,
        verifiedMetres: workday.verifiedMetres, completedVisits: visits, reasons: workday.reasons,
        excludedVisits: excluded.length,
        visitIntegrityHolds: excluded.filter(v => v.reason === 'visit_integrity_review_required').length } : null,
      review: workday?.attendanceReview ? { status: workday.attendanceReview.status, reviewerName: reviewerId ? reviewerNames.get(reviewerId) ?? null : null } : null,
      // Approved here, but the payload that went out carries no approval.
      approvalDropped: workday?.attendanceReview?.status === 'approved'
        && !(row?.payload as { managerApproval?: unknown } | null)?.managerApproval,
      connectionCarriesApproval: covering ? carriesApproval.get(covering.connectionId) ?? false : false,
      outbox: row ? { revision: row.revision, status: row.status, attempts: row.attempts, lastErrorCode: row.lastErrorCode,
        receiptId: row.receiptId, nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null } : null,
      payload: row?.payload ?? null, receipt: row?.receipt ?? null,
    };
    rows.push({ ...base, ...verdictFor(base) });
  }
  return { from: isoDay(from), to: isoDay(to), rows, truncated };
}
