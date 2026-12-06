import { describe, expect, it } from 'vitest';
import { activityConfirmation, closedWorkday, segmentEvidenceHash, verifiedWorkCheckin, type ActivityDay } from './workday-activity.js';
const start = new Date('2026-09-15T04:00:00Z'), end = new Date('2026-09-15T06:00:00Z');
function fixture(): ActivityDay {
  return { id: 'day', tenantId: 'tenant', mrId: 'rep',
    segments: [{ id: 'segment', sessionId: 'day', tenantId: 'tenant', mrId: 'rep', status: 'completed',
      startedAt: start, endedAt: end, effectiveEndAt: end, startClientMutationId: 'start', startSelfieId: 'selfie' }],
    events: [{ id: 'checkin', type: 'start', clientMutationId: 'start', occurredAt: start, receivedAt: start,
      payload: { selfieId: 'selfie', evidence: { capturedAt: start.toISOString(), lat: 12, lng: 77, accuracy: 10, isMocked: false } } }],
  } as unknown as ActivityDay;
}
describe('work activity evidence', () => {
  it('accepts a server-recorded check-in with its verified selfie reference', () => {
    expect(verifiedWorkCheckin(fixture())).toBe(true);
    expect(closedWorkday(fixture())).toBe(true);
  });
  it('does not trust a verificationState label without start evidence', () => {
    const day = fixture(); day.events = [];
    expect(verifiedWorkCheckin(day)).toBe(false);
  });
  it('accepts delayed original check-in evidence within 72 hours', () => {
    const day = fixture(); day.events[0]!.receivedAt = new Date(+start + 48 * 3600000);
    expect(verifiedWorkCheckin(day)).toBe(true);
    day.events[0]!.receivedAt = new Date(+start + 73 * 3600000);
    expect(verifiedWorkCheckin(day)).toBe(false);
  });
  it.each([{ accuracy: 51 }, { isMocked: true }, { lat: 91 }, { capturedAt: 'invalid' }])('rejects invalid start proof %j', changed => {
    const day = fixture(); const payload = day.events[0]!.payload as any;
    Object.assign(payload.evidence, changed);
    expect(verifiedWorkCheckin(day)).toBe(false);
  });
  it('requires ownership of every segment', () => {
    const day = fixture(); day.segments[0]!.tenantId = 'other-tenant';
    expect(verifiedWorkCheckin(day)).toBe(false);
  });
  it.each(['active', 'auto_closed'])('does not treat %s as verified checkout', status => {
    const day = fixture(); day.segments[0]!.status = status;
    expect(closedWorkday(day)).toBe(false);
  });
  it('invalidates confirmation when a resumed check-in changes the day', () => {
    const day = fixture(); const segmentHash = segmentEvidenceHash(day);
    day.events.push({ id: 'confirmation', type: 'payroll_activity_confirmed', payload: {
      approvedRevisionId: 'rev1', segmentHash, confirmedById: 'rep',
    } } as any);
    expect(activityConfirmation(day, 'rev1')?.id).toBe('confirmation');
    expect(activityConfirmation(day, 'rev2')).toBeNull();
    day.segments[0]!.effectiveEndAt = new Date(+end + 1000);
    expect(activityConfirmation(day, 'rev1')).toBeNull();
  });
});
