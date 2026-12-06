import { describe, expect, it } from 'vitest';
import { attendanceEligibility, verifyTravel, type TravelPoint } from './verified-travel.js';

const start = new Date('2026-09-14T04:00:00Z');
const at = (seconds: number) => new Date(+start + seconds * 1000);
const segments = [{ id: 'a', startedAt: start, endedAt: at(3600), effectiveEndAt: at(3600) }];
const point = (sequence: number, lat: number, seconds: number, extra: Partial<TravelPoint> = {}): TravelPoint => ({
  sequence, segmentId: 'a', lat, lng: 0, accuracy: 5, isMocked: false, capturedAt: at(seconds), receivedAt: at(seconds + 5), ...extra,
});
describe('verified travel ledger calculation', () => {
  it('calculates unrounded metres and is deterministic across input order', () => {
    const points = [point(1, 0, 0), point(2, .001, 30), point(3, .002, 60)];
    expect(verifyTravel(points, segments).verifiedMetres).toBeCloseTo(222.38985, 4);
    expect(verifyTravel([...points].reverse(), segments)).toEqual(verifyTravel(points, segments));
  });
  it.each([
    { isMocked: true }, { accuracy: 51 }, { lat: NaN }, { lat: 91 },
    { segmentId: 'foreign' }, { capturedAt: at(-1) }, { capturedAt: at(4000) },
    { receivedAt: at(72 * 3600 + 31) },
  ])('does not bridge rejected evidence: %j', extra => {
    expect(verifyTravel([point(1, 0, 0), point(2, .001, 30, extra), point(3, .002, 60)], segments).verifiedMetres).toBe(0);
  });
  it('accepts late upload within 72 hours independently of live freshness', () => {
    expect(verifyTravel([point(1, 0, 0, { receivedAt: at(7200) }), point(2, .001, 30, { receivedAt: at(7200) })], segments).verifiedMetres).toBeGreaterThan(100);
  });
  it('never joins separate checkins', () => {
    expect(verifyTravel([point(1, 0, 0), point(2, .01, 30, { segmentId: 'b' })], [...segments, { ...segments[0]!, id: 'b' }]).verifiedMetres).toBe(0);
  });
  it('ignores jitter and retains an anchor for genuine slow movement', () => {
    expect(verifyTravel([point(1, 0, 0), point(2, .00002, 30), point(3, 0, 60)], segments).verifiedMetres).toBe(0);
    expect(verifyTravel([point(1, 0, 0), point(2, .0001, 30), point(3, .0002, 60)], segments).verifiedMetres).toBeGreaterThan(20);
  });
  it('uses coordinate speed, not device-reported speed, and rejects gaps', () => {
    const fast = verifyTravel([point(1, 0, 0), point(2, 1, 30), point(3, .002, 60)], segments);
    expect(fast.verifiedMetres).toBe(0);
    expect(fast.requiresReview).toBe(true);
    expect(verifyTravel([point(1, 0, 0), point(2, .001, 181)], segments).verifiedMetres).toBe(0);
  });
  it('does not count duplicate sequence/capture records or reversed clocks', () => {
    for (const duplicate of [point(1, .001, 30), point(2, .001, 0), point(2, .001, -1)]) {
      expect(verifyTravel([point(1, 0, 0), duplicate], segments).verifiedMetres).toBe(0);
    }
  });
});
describe('attendance is a separate evidence decision', () => {
  const eligible = { planApproved: true, workType: 'field', verifiedCheckin: true, completedVisits: 1,
    verifiedMetres: 1000, activityConfirmed: false, blockingIntegrityIssue: false };
  it('uses the unrounded 1000-metre boundary', () => {
    expect(attendanceEligibility(eligible).status).toBe('eligible');
    expect(attendanceEligibility({ ...eligible, verifiedMetres: 999.9999 }).status).toBe('review');
    expect(attendanceEligibility({ ...eligible, verifiedMetres: NaN }).status).toBe('review');
  });
  it.each(['office', 'meeting', 'training', 'travel'])('%s needs confirmation, not kilometres or visits', workType => {
    const input = { ...eligible, workType, completedVisits: 0, verifiedMetres: 0 };
    expect(attendanceEligibility(input).status).toBe('review');
    expect(attendanceEligibility({ ...input, activityConfirmed: true }).status).toBe('eligible');
  });
  it.each([{ planApproved: false }, { verifiedCheckin: false }, { completedVisits: 0 },
    { blockingIntegrityIssue: true }, { workType: 'leave' }, { workType: 'holiday' }])('holds failed requirements %j', extra => {
    expect(attendanceEligibility({ ...eligible, ...extra }).status).toBe('review');
  });
});
