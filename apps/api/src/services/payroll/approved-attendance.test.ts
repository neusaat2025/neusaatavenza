import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const { notify, permission } = vi.hoisted(() => ({ notify: vi.fn(), permission: vi.fn() }));
vi.mock('../notification-inbox.service.js', () => ({ createInboxNotification: notify }));
vi.mock('../../routes/rbac.js', () => ({ permissionFor: permission }));
import { approvedAttendance, attendanceRecoveryAlert } from './approved-attendance.js';

const day = { tenantId: 'tenant', repId: 'rep', sessionId: 'session', timezone: 'Asia/Kolkata',
  workDate: new Date('2026-11-01'), recordedSession: true, closed: false, workType: 'field', planReason: null,
  activityConfirmed: false, verifiedMetres: 1000, diagnostics: ['checkout_incomplete', 'poor_accuracy', 'late_upload'] };
const base = { id: 'base', kind: 'submission', revision: 1, status: 'approved', visitIds: ['call'], snapshot: {}, decidedById: 'manager', decidedAt: new Date('2026-11-02') };
const report = () => ({ id: 'dcr', status: 'approved', revision: 1, approvedById: 'manager', approvedAt: new Date('2026-11-02'), revisions: [base] });
const call = { id: 'call', scheduledAt: new Date('2026-11-01T07:00:00Z'), visitType: 'doctor', doctor: { tenantId: 'tenant' } };
const tx: any = { $queryRaw: vi.fn(), user: { findFirst: vi.fn(), findMany: vi.fn() }, unlockRequest: { findMany: vi.fn() },
  dcr: { findUnique: vi.fn() }, visit: { findMany: vi.fn() }, notification: { updateMany: vi.fn() } };
beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-02T18:29:59Z'));
  tx.user.findFirst.mockResolvedValue({ complianceStatus: 'CLEAR', currentCaseId: null });
  tx.dcr.findUnique.mockResolvedValue(report()); tx.visit.findMany.mockResolvedValue([call]); });
afterEach(() => vi.useRealTimers());

describe('approved business attendance', () => {
  it('qualifies an approved recorded call despite poor GPS, late uploads and missing checkout', async () => {
    const decision = await approvedAttendance(tx, day);
    expect(decision).toMatchObject({ status: 'ready', durationFinalized: false, reasons: [], assessment: { completedCalls: 1, verifiedMetres: 1000, dcr: { id: 'dcr' } } });
    expect(decision.diagnostics).toContain('checkout_incomplete');
    expect(tx.visit.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant', repId: 'rep', id: { in: ['call'] }, status: 'completed' });
  });
  it.each(['submitted', 'rejected', 'draft'])('does not authorize a %s or reopened DCR', async status => {
    tx.dcr.findUnique.mockResolvedValue({ ...report(), status });
    const decision = await approvedAttendance(tx, day);
    expect(decision.status).toBe('waiting_dcr'); expect(decision.assessment?.dcr).toBeNull();
  });
  it('does not fabricate an approval from an unsnapshotted or self-approved report', async () => {
    tx.dcr.findUnique.mockResolvedValue({ ...report(), revisions: [] });
    expect((await approvedAttendance(tx, day)).reasons).toContain('approved_dcr_snapshot_missing');
    tx.dcr.findUnique.mockResolvedValue({ ...report(), approvedById: 'rep' });
    expect((await approvedAttendance(tx, day)).status).toBe('waiting_data');
  });
  it('keeps the base while additions await approval, and includes only approved amendments for that base', async () => {
    tx.dcr.findUnique.mockResolvedValue({ ...report(), revisions: [base,
      { ...base, id: 'amendment', kind: 'amendment', revision: 2, snapshot: { baseRevision: 1 }, visitIds: ['new-call'] },
      { ...base, id: 'old', kind: 'amendment', revision: 3, snapshot: { baseRevision: 0 }, visitIds: ['old-call'] }] });
    expect((await approvedAttendance(tx, day)).status).toBe('ready');
    expect(tx.dcr.findUnique.mock.calls[0][0].include.revisions.where).toEqual({ status: 'approved' });
    expect(tx.visit.findMany.mock.calls[0][0].where.id.in).toEqual(['call', 'new-call']);
  });
  it('rejects wrong-day and foreign-client calls even when recorded in the DCR', async () => {
    tx.visit.findMany.mockResolvedValue([{ ...call, scheduledAt: new Date('2026-10-31') }, { ...call, doctor: { tenantId: 'another' } }]);
    expect((await approvedAttendance(tx, day)).reasons).toContain('completed_call_required');
  });
  it('does not round insufficient verified travel up to one kilometre', async () => {
    expect((await approvedAttendance(tx, { ...day, verifiedMetres: 999.9999 })).status).toBe('requirements_not_met');
    expect((await approvedAttendance(tx, { ...day, verifiedMetres: 0 })).status).toBe('waiting_data');
  });
  it.each(['office', 'meeting', 'training', 'travel'])('uses activity confirmation for %s without DCR or distance', async workType => {
    expect((await approvedAttendance(tx, { ...day, workType, verifiedMetres: 0, activityConfirmed: true })).status).toBe('ready');
    expect(tx.dcr.findUnique).not.toHaveBeenCalled();
    expect((await approvedAttendance(tx, { ...day, workType })).reasons).toContain('activity_confirmation_required');
  });
  it.each(['leave', 'holiday'])('leaves %s to HRMS', async workType => {
    expect((await approvedAttendance(tx, { ...day, workType })).status).toBe('hrms_calendar');
  });
  it('requires an approved work plan', async () => {
    expect((await approvedAttendance(tx, { ...day, workType: null })).reasons).toEqual(['approved_plan_required']);
  });
  it('holds only an explicit blocking compliance decision', async () => {
    tx.user.findFirst.mockResolvedValue({ currentCaseId: 'case', complianceStatus: 'UNDER_REVIEW' });
    expect((await approvedAttendance(tx, day)).status).toBe('ready');
    tx.user.findFirst.mockResolvedValue({ currentCaseId: 'case', complianceStatus: 'BLOCKED_HRMS' });
    tx.unlockRequest.findMany.mockResolvedValue([{ id: 'case' }]);
    expect((await approvedAttendance(tx, day)).status).toBe('compliance_hold');
    expect(tx.unlockRequest.findMany.mock.calls[0][0].where.finalDecision).toBe('BLOCK');
  });
});

describe('24-hour operational recovery', () => {
  it('uses 24 elapsed hours from local day end across a daylight-saving transition', async () => {
    const decision = await approvedAttendance(tx, { ...day, verifiedMetres: 0 });
    const transitionDay = { ...day, workDate: new Date('2026-03-07') };
    vi.setSystemTime(new Date('2026-03-09T04:59:59Z'));
    await attendanceRecoveryAlert(tx, transitionDay, decision, 'America/New_York'); expect(notify).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-03-09T05:00:00Z'));
    await attendanceRecoveryAlert(tx, transitionDay, decision, 'America/New_York'); expect(notify).toHaveBeenCalledOnce();
  });
  it('waits until 24 hours after local day end, and deduplicates later attempts', async () => {
    const decision = await approvedAttendance(tx, { ...day, verifiedMetres: 0 });
    await attendanceRecoveryAlert(tx, day, decision, day.timezone); expect(notify).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-11-02T18:30:00Z'));
    await attendanceRecoveryAlert(tx, day, decision, day.timezone);
    await attendanceRecoveryAlert(tx, day, decision, day.timezone);
    expect(notify.mock.calls.map(c => c[0].dedupeKey)).toEqual(['attendance-data:session', 'attendance-data:session']);
    expect(notify.mock.calls[0]![0]).toMatchObject({ userId: 'rep', pushRequired: false, category: 'general' });
  });
  it('does not escalate a pending business approval, and closes recovered data alerts', async () => {
    vi.setSystemTime(new Date('2026-11-05'));
    tx.dcr.findUnique.mockResolvedValue({ ...report(), status: 'submitted' });
    await attendanceRecoveryAlert(tx, day, await approvedAttendance(tx, day), day.timezone);
    expect(notify).not.toHaveBeenCalled(); expect(tx.notification.updateMany).toHaveBeenCalled();
  });
  it('routes missing server approval snapshots to integration administrators', async () => {
    vi.setSystemTime(new Date('2026-11-05')); tx.dcr.findUnique.mockResolvedValue({ ...report(), revisions: [] });
    tx.user.findMany.mockResolvedValue([{ id: 'admin', role: 'admin' }]); permission.mockResolvedValue('full');
    await attendanceRecoveryAlert(tx, day, await approvedAttendance(tx, day), day.timezone);
    expect(notify.mock.calls[0]![0]).toMatchObject({ userId: 'admin', deepLink: '/settings/integrations/payroll', pushRequired: false });
  });
});
