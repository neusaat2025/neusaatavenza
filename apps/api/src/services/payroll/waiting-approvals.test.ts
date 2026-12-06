/**
 * HRMS's reconciliation queue is not asking for a second approval — it is
 * waiting for the first one, which is made in Avenza. This count is the only
 * thing that says so on the Avenza side.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { payrollOutbox: { findMany: vi.fn() } } as Record<string, any> }));
vi.mock('../../db.js', () => ({ prisma: db }));
const { waitingApprovals } = await import('./waiting-approvals.js');

beforeEach(() => vi.clearAllMocks());

describe('days waiting for an Avenza approval', () => {
  it('never counts an automatic-attendance mileage hold as a manager approval', async () => {
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-11-01', payload: { attendanceAssessment: { policyVersion: 1 } } }]);
    expect(await waitingApprovals('t1')).toEqual({ days: 0, reps: 0, oldest: null });
  });
  it('counts held days per rep and names the earliest', async () => {
    db.payrollOutbox.findMany.mockResolvedValue([
      { sourceId: 'emp-a:2026-09-26', payload: {} },
      { sourceId: 'emp-a:2026-10-03', payload: {} },
      { sourceId: 'emp-b:2026-09-29', payload: {} },
    ]);
    expect(await waitingApprovals('t1')).toEqual({ days: 3, reps: 2, oldest: '2026-09-26' });
  });

  // Already approved: HRMS applies it as an automatic correction, so prompting
  // the manager again would send them to a day they have already decided.
  it('ignores a day whose approval has already gone', async () => {
    db.payrollOutbox.findMany.mockResolvedValue([
      { sourceId: 'emp-a:2026-09-26', payload: { managerApproval: { reviewId: 'r1' } } },
      { sourceId: 'emp-b:2026-09-29', payload: {} },
    ]);
    expect(await waitingApprovals('t1')).toEqual({ days: 1, reps: 1, oldest: '2026-09-29' });
  });

  it('reads only the newest revision of each day, and both evidence rules', async () => {
    db.payrollOutbox.findMany.mockResolvedValue([]);
    expect(await waitingApprovals('t1')).toEqual({ days: 0, reps: 0, oldest: null });
    const where = db.payrollOutbox.findMany.mock.calls[0]![0];
    expect(where.distinct).toEqual(['sourceId']);
    expect(where.orderBy).toEqual([{ sourceId: 'asc' }, { revision: 'desc' }]);
    expect(where.where.lastErrorCode.in).toEqual(['workday_evidence_review_required', 'mileage_evidence_review_required']);
  });
});
