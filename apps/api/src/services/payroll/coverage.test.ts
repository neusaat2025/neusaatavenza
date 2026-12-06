/**
 * Every enrolled field day lands in exactly one bucket, so "was that day sent
 * to HRMS?" always has an answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, record } = vi.hoisted(() => ({ db: {
  hrmsPayrollEnrollment: { findMany: vi.fn() },
  fieldDaySession: { findMany: vi.fn() },
  verifiedWorkday: { findMany: vi.fn() },
  payrollOutbox: { findMany: vi.fn() },
  payrollIntegrationIncident: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  $transaction: vi.fn(async (fn: any) => fn({})),
} as Record<string, any>, record: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('../../routes/rbac.js', () => ({ permissionFor: vi.fn(async () => 'full') }));
vi.mock('./notifications.js', () => ({ recordPayrollNotification: record }));
const { payrollCoverage, alertCoverageGaps } = await import('./coverage.js');

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const session = (id: string, date: string, status = 'completed') => ({ id, mrId: 'rep', workDate: day(date), status, mr: { name: 'Arun' } });

beforeEach(() => {
  vi.clearAllMocks();
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'emp', effectiveFrom: day('2026-09-01'), effectiveTo: null }]);
  db.fieldDaySession.findMany.mockResolvedValue([
    session('s-received', '2026-09-26'), session('s-sending', '2026-09-27'), session('s-held', '2026-09-28'),
    session('s-noplan', '2026-09-29'), session('s-failed', '2026-09-30'), session('s-missing', '2026-10-01'),
  ]);
  db.verifiedWorkday.findMany.mockResolvedValue([
    { sessionId: 's-received', reasons: [], attendanceStatus: 'eligible' },
    { sessionId: 's-noplan', reasons: ['plan_not_approved'], attendanceStatus: 'review' },
  ]);
  db.payrollOutbox.findMany.mockResolvedValue([
    { sourceId: 'emp:2026-09-26', status: 'held', receiptId: 'r1', lastErrorCode: 'shadow_mode' },
    { sourceId: 'emp:2026-09-27', status: 'pending', receiptId: null, lastErrorCode: null },
    { sourceId: 'emp:2026-09-28', status: 'held', receiptId: null, lastErrorCode: 'workday_evidence_review_required' },
  ]);
  db.payrollIntegrationIncident.findMany.mockResolvedValue([{ sourceId: 's-failed' }]);
  db.user.findMany.mockResolvedValue([{ id: 'admin-1', role: 'admin' }]);
});

describe('delivery coverage', () => {
  it('puts each day in one bucket, with the reason', async () => {
    const result = await payrollCoverage('t1', day('2026-09-26'), day('2026-10-01'), day('2026-10-03'));
    expect(result.totals).toEqual({ received: 1, sending: 1, held: 1, notSent: 1, notEnrolled: 0, failed: 1, missing: 1 });
    const reasons = Object.fromEntries(result.days.flatMap(d => d.items).map(i => [i.sessionId, `${i.bucket}:${i.reason}`]));
    expect(reasons).toEqual({
      's-sending': 'sending:null',
      's-held': 'held:workday_evidence_review_required',
      's-noplan': 'notSent:no_approved_tour_plan_day',
      's-failed': 'failed:preparation_failed',
      's-missing': 'missing:not_prepared',
    });
  });

  it('counts a field day after the enrollment ended as not enrolled, so it is not invisible', async () => {
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ repId: 'rep', hrmsEmployeeId: 'emp', effectiveFrom: day('2026-09-01'), effectiveTo: day('2026-09-29') }]);
    db.fieldDaySession.findMany.mockResolvedValue([session('s-oct', '2026-10-03')]);
    db.verifiedWorkday.findMany.mockResolvedValue([]); db.payrollOutbox.findMany.mockResolvedValue([]); db.payrollIntegrationIncident.findMany.mockResolvedValue([]);
    const result = await payrollCoverage('t1', day('2026-10-01'), day('2026-10-03'), day('2026-10-04'));
    expect(result.totals.notEnrolled).toBe(1);
    expect(result.days[0]!.items[0]).toMatchObject({ bucket: 'notEnrolled', reason: 'not_enrolled_for_date' });
  });

  it('treats a day still in progress as not finished, not missing', async () => {
    db.fieldDaySession.findMany.mockResolvedValue([session('s-today', '2026-10-03', 'active')]);
    db.verifiedWorkday.findMany.mockResolvedValue([]);
    db.payrollOutbox.findMany.mockResolvedValue([]);
    db.payrollIntegrationIncident.findMany.mockResolvedValue([]);
    const result = await payrollCoverage('t1', day('2026-10-03'), day('2026-10-03'), day('2026-10-03'));
    expect(result.days[0]!.items[0]).toMatchObject({ bucket: 'sending', reason: 'day_not_finished' });
  });

  it('alerts integration admins once a day about failed or missing days', async () => {
    expect(await alertCoverageGaps('t1', day('2026-10-03'))).toBe(2);
    expect(record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      userId: 'admin-1', adminOnly: true, title: '2 field days not prepared for HRMS', deepLink: '/settings/integrations/payroll#coverage',
    }));
  });

  it('stays quiet when nothing is failed or missing', async () => {
    db.payrollIntegrationIncident.findMany.mockResolvedValue([]);
    db.fieldDaySession.findMany.mockResolvedValue([session('s-received', '2026-09-26')]);
    expect(await alertCoverageGaps('t1', day('2026-10-03'))).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });
});
