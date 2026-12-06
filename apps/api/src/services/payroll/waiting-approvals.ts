/**
 * Days HRMS is holding because Avenza never sent an approval.
 *
 * Approvals are made once, in Travel & Attendance, and HRMS credits an approved
 * day without a second decision (`workdayQualifies` returns true the moment
 * `managerApproval` is present). When no approval was ever made, the day sits in
 * HRMS's reconciliation queue looking like a second approval is being demanded.
 * It is not — it is waiting here. Nothing else in Avenza said so, so admins were
 * reconciling by hand in HRMS, which is exactly the duplicated work the
 * single-approval contract exists to prevent.
 */
import { prisma } from '../../db.js';

/** HRMS and the payment ledger apply the same evidence rule; both are released by an Avenza approval. */
export const EVIDENCE_REVIEW_REASONS = ['workday_evidence_review_required', 'mileage_evidence_review_required'];
const MAX_SCAN = 1000;

export interface WaitingApprovals {
  /** Held days with no manager approval attached. */
  days: number;
  reps: number;
  /** The earliest such day, so "since when" needs no second query. */
  oldest: string | null;
}

export async function waitingApprovals(tenantId: string): Promise<WaitingApprovals> {
  const rows = await prisma.payrollOutbox.findMany({
    where: { tenantId, sourceType: 'workday', status: 'held', lastErrorCode: { in: EVIDENCE_REVIEW_REASONS } },
    orderBy: [{ sourceId: 'asc' }, { revision: 'desc' }], distinct: ['sourceId'],
    select: { sourceId: true, payload: true }, take: MAX_SCAN,
  });
  // `sourceId` is `<hrmsEmployeeId>:<YYYY-MM-DD>`, so the rep and the date come
  // out of it without joining the enrollment back in.
  const reps = new Set<string>();
  let oldest: string | null = null;
  let days = 0;
  for (const row of rows) {
    if ((row.payload as { attendanceAssessment?: unknown } | null)?.attendanceAssessment) continue;
    if ((row.payload as { managerApproval?: unknown } | null)?.managerApproval) continue;
    days += 1;
    const split = row.sourceId.lastIndexOf(':');
    const employee = split > 0 ? row.sourceId.slice(0, split) : row.sourceId;
    const date = split > 0 ? row.sourceId.slice(split + 1) : null;
    reps.add(employee);
    if (date && (!oldest || date < oldest)) oldest = date;
  }
  return { days, reps: reps.size, oldest };
}
