/**
 * The day trace answers "why is this day not in HRMS?" in one sentence.
 * Each verdict has to name the cause *and* the fix, because the alternative —
 * joining coverage, the outbox and Travel & Attendance by hand — is what cost
 * a week.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => ({ db: {
  hrmsPayrollConnection: { findMany: vi.fn() },
  hrmsPayrollEnrollment: { findMany: vi.fn() },
  fieldDaySession: { findMany: vi.fn() },
  verifiedWorkday: { findMany: vi.fn() },
  payrollOutbox: { findMany: vi.fn() },
  payrollIntegrationIncident: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
} as Record<string, any> }));
vi.mock('../../db.js', () => ({ prisma: db }));
const { payrollTrace } = await import('./trace.js');

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const session = (id: string, date: string, status = 'completed') => ({ id, mrId: 'rep', workDate: day(date), status, mr: { name: 'Kumar u' } });
const workday = (over: Record<string, unknown> = {}) => ({ sessionId: 's1', revision: 4, reasons: [], attendanceStatus: 'review',
  verifiedMetres: 389, calculation: { visitEvidence: { completedVisits: 0 } }, attendanceReview: null, ...over });
const run = (opts = {}) => payrollTrace('t1', day('2026-09-26'), day('2026-10-03'), { today: day('2026-10-04'), ...opts });

beforeEach(() => {
  vi.clearAllMocks();
  db.hrmsPayrollConnection.findMany.mockResolvedValue([{ id: 'conn', configuration: { capabilities: ['workday-manager-approval-v1'] } }]);
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'emp', connectionId: 'conn', effectiveFrom: day('2026-09-16'), effectiveTo: day('2026-09-30') }]);
  db.fieldDaySession.findMany.mockResolvedValue([]);
  db.verifiedWorkday.findMany.mockResolvedValue([]);
  db.payrollOutbox.findMany.mockResolvedValue([]);
  db.payrollIntegrationIncident.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([]);
});

describe('why a day is not in HRMS', () => {
  it('names the lapsed enrollment and where to restart it', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-10-03')]);
    const [row] = (await run()).rows;
    expect(row).toMatchObject({ bucket: 'notEnrolled', lastEnrollmentEnd: '2026-09-30' });
    expect(row!.verdict).toBe('Not sent — Kumar u is not enrolled in HRMS for 2026-10-03; the last period ended 2026-09-30.');
    expect(row!.action).toContain('enrol them from 2026-10-03');
  });

  it('says who must approve a day held for weak evidence, with the numbers', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-29')]);
    db.verifiedWorkday.findMany.mockResolvedValue([workday({ attendanceReview: { status: 'pending', currentReviewerId: 'mgr', decidedById: null } })]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-29', revision: 1, status: 'held', attempts: 0,
      lastErrorCode: 'workday_evidence_review_required', receiptId: null, nextAttemptAt: null, payload: {}, receipt: null }]);
    db.user.findMany.mockResolvedValue([{ id: 'mgr', name: 'Sudi PK' }]);
    const [row] = (await run()).rows;
    expect(row!.verdict).toBe("Held in Avenza — waiting for Sudi PK's review: 0 visits and 0.39 km, where HRMS needs 1 visit and 1.00 km.");
    expect(row!.review).toMatchObject({ status: 'pending', reviewerName: 'Sudi PK' });
  });

  it('distinguishes "HRMS has it but records only" from a real hold', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-28')]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-28', revision: 1, status: 'held', attempts: 1,
      lastErrorCode: 'shadow_mode', receiptId: 'r1', nextAttemptAt: null, payload: {}, receipt: { status: 'held' } }]);
    const [row] = (await run()).rows;
    expect(row!.bucket).toBe('received');
    expect(row!.verdict).toMatch(/shadow mode writes no attendance/);
    // The receipt is kept so a disputed day can be checked without HRMS access.
    expect(row!.receipt).toEqual({ status: 'held' });
  });

  it('blames the tour plan when that is what blocked it', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-27')]);
    db.verifiedWorkday.findMany.mockResolvedValue([workday({ reasons: ['plan_not_approved'] })]);
    const [row] = (await run()).rows;
    expect(row!.verdict).toBe('Not sent — this date is not a working day in an approved tour plan.');
    expect(row!.action).toContain('Approve the month');
  });

  it('hides days that are fully accepted unless asked for them', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-26')]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-26', revision: 1, status: 'accepted', attempts: 1,
      lastErrorCode: null, receiptId: 'r1', nextAttemptAt: null, payload: {}, receipt: null }]);
    expect((await run()).rows).toHaveLength(0);
    const all = await run({ onlyProblems: false });
    expect(all.rows[0]).toMatchObject({ bucket: 'received', verdict: 'Accepted by HRMS.' });
  });

  // An approved DCR beside "0 visits" reads as a lost record. It is not: the DCR
  // counts completed visits, payroll counts integrity-qualified ones.
  it('says how many visits were completed but not counted, and what clears them', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-29')]);
    db.verifiedWorkday.findMany.mockResolvedValue([workday({ verifiedMetres: 4371, calculation: { visitEvidence: {
      completedVisits: 0, excluded: [{ visitId: 'v1', reason: 'visit_integrity_review_required' },
        { visitId: 'v2', reason: 'visit_integrity_review_required' }] } } })]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-29', revision: 1, status: 'held', attempts: 1,
      lastErrorCode: 'workday_evidence_review_required', receiptId: 'r1', nextAttemptAt: null, payload: {}, receipt: null }]);
    const [row] = (await run()).rows;
    expect(row!.workday).toMatchObject({ completedVisits: 0, excludedVisits: 2, visitIntegrityHolds: 2 });
    expect(row!.verdict).toContain('0 of 2 visits counted and 4.37 km');
    expect(row!.action).toContain('2 completed visits are not counted because a visit-integrity case is open');
    expect(row!.action).toContain('Location compliance');
  });

  // HRMS holds these for an approval that was never made in Avenza; the payment
  // ledger reports the identical rule under its own name.
  it('treats a mileage hold as the same waiting-for-approval case', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-29')]);
    db.verifiedWorkday.findMany.mockResolvedValue([workday()]);
    db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-09-29', revision: 1, status: 'held', attempts: 1,
      lastErrorCode: 'mileage_evidence_review_required', receiptId: 'r1', nextAttemptAt: null, payload: {}, receipt: null }]);
    const [row] = (await run()).rows;
    expect(row!.verdict).toContain('the evidence does not meet its rule');
    expect(row!.action).toContain('nothing needs deciding in HRMS');
  });

  // The failure that cost two rounds of guessing: the manager approves, the
  // approval is stripped before delivery, and HRMS shows a day nobody decided.
  describe('an approval that was made but never travelled', () => {
    const approvedDay = (over: Record<string, unknown> = {}) => {
      db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-10-03')]);
      db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'emp', connectionId: 'conn',
        effectiveFrom: day('2026-09-16'), effectiveTo: null }]);
      db.verifiedWorkday.findMany.mockResolvedValue([workday({ attendanceReview: { status: 'approved', currentReviewerId: null, decidedById: 'mgr' } })]);
      db.user.findMany.mockResolvedValue([{ id: 'mgr', name: 'Sudi PK' }]);
      db.payrollOutbox.findMany.mockResolvedValue([{ sourceId: 'emp:2026-10-03', revision: 2, status: 'held', attempts: 1,
        lastErrorCode: 'workday_evidence_review_required', receiptId: 'r1', nextAttemptAt: null, payload: {}, receipt: null, ...over }]);
      return run();
    };

    it('names the stripped capability as the cause, not the manager', async () => {
      db.hrmsPayrollConnection.findMany.mockResolvedValue([{ id: 'conn', configuration: {} }]);
      const [row] = (await approvedDay()).rows;
      expect(row).toMatchObject({ approvalDropped: true, connectionCarriesApproval: false });
      expect(row!.action).toContain('Sudi PK already approved this day, but the approval was not sent to HRMS.');
      expect(row!.action).toContain('Import the HRMS configuration again');
      // Never tell someone to approve a day they have already approved.
      expect(row!.action).not.toContain('The manager approves it');
    });

    it('says it is merely queued once the configuration can carry it', async () => {
      const [row] = (await approvedDay()).rows;
      expect(row).toMatchObject({ approvalDropped: true, connectionCarriesApproval: true });
      expect(row!.action).toContain('use Sync now');
      expect(row!.action).not.toContain('does not record');
    });

    it('stays quiet when the approval actually went', async () => {
      const [row] = (await approvedDay({ payload: { managerApproval: { reviewId: 'r' } } })).rows;
      expect(row!.approvalDropped).toBe(false);
      expect(row!.action).toContain('The manager approves it');
    });
  });

  it('reports an unprepared finished day rather than staying silent', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s1', '2026-09-29')]);
    const [row] = (await run()).rows;
    expect(row).toMatchObject({ bucket: 'missing' });
    expect(row!.action).toContain('Refresh evidence');
  });
});
