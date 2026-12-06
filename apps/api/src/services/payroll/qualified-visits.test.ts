import { describe, expect, it } from 'vitest';
import { qualifyVisits, type VisitEvidence } from './qualified-visits.js';

const at = (time: string) => new Date(`2026-09-14T${time}:00Z`);
const day = { tenantId: 'tenant', mrId: 'rep', segments: [
  { startedAt: at('04:00'), endedAt: at('06:00'), effectiveEndAt: at('06:00') },
  { startedAt: at('07:00'), endedAt: at('09:00'), effectiveEndAt: at('09:00') },
] };
const visit = (): VisitEvidence => ({ id: 'v1', tenantId: 'tenant', repId: 'rep', status: 'completed', visitType: 'doctor',
  scheduledAt: at('05:00'), completedAt: at('05:00'), createdAt: at('05:00'),
  doctor: { id: 'doctor', tenantId: 'tenant' }, chemist: null, stockist: null, farm: null,
  integrity: { tenantId: 'tenant', visitId: 'v1', fraudScore: 0, flags: [], clearedBy: null, clearedAt: null, clearReason: null,
    rawPayload: { capturedAt: at('05:00').toISOString(), latitude: 12, longitude: 77, accuracy: 10, gpsAgeMs: 1000, isMocked: false } },
});
const raw = (v: VisitEvidence, updates: object) => { v.integrity!.rawPayload = { ...(v.integrity!.rawPayload as object), ...updates }; return v; };
describe('qualified field visits', () => {
  it.each(['doctor', 'chemist', 'stockist', 'farm'])('accepts a published %s visit, with no planned-stop requirement', type => {
    const v = { ...visit(), doctor: null, visitType: type, [type]: { id: 'client', tenantId: 'tenant' } };
    expect(qualifyVisits(day, [v]).completedVisits).toBe(1);
  });
  it('uses the captured check-in rather than the later offline receipt date', () => {
    const v = visit(); v.completedAt = v.createdAt = new Date('2026-09-16T05:00:00Z');
    expect(qualifyVisits(day, [v]).completedVisits).toBe(1);
  });
  it('does not count duplicate rows twice', () => { expect(qualifyVisits(day, [visit(), visit()]).completedVisits).toBe(1); });
  it.each(['tenantId', 'repId'])('rejects another %s', key => {
    expect(qualifyVisits(day, [{ ...visit(), [key]: 'other' }]).completedVisits).toBe(0);
  });
  it('does not count incomplete visits or route-stop completion', () => {
    expect(qualifyVisits(day, [{ ...visit(), status: 'planned' }]).completedVisits).toBe(0);
  });
  it('does not bridge a checkout break or attribute another day to this one', () => {
    for (const capturedAt of [at('06:30').toISOString(), '2026-09-15T05:00:00Z']) {
      expect(qualifyVisits(day, [raw(visit(), { capturedAt })])).toMatchObject({ completedVisits: 0, requiresReview: false });
    }
  });
  it('requires an existing same-tenant client', () => {
    expect(qualifyVisits(day, [{ ...visit(), doctor: { id: 'd', tenantId: 'other' } }]).excluded[0]?.reason).toBe('visit_client_unavailable');
  });
  it('holds missing integrity instead of assuming a valid visit', () => {
    expect(qualifyVisits(day, [{ ...visit(), integrity: null }]).excluded[0]?.reason).toBe('visit_integrity_missing');
  });
  it.each([
    [{ isMocked: true }, 'visit_location_unverified'], [{ accuracy: 51 }, 'visit_poor_accuracy'],
    [{ gpsAgeMs: 60001 }, 'visit_stale_fix'], [{ latitude: 91 }, 'visit_invalid_coordinates'],
    [{ capturedAt: 'bad-date' }, 'visit_invalid_capture_time'],
  ])('holds invalid evidence %o even after clearance', (updates, reason) => {
    const v = raw(visit(), updates); Object.assign(v.integrity!, { clearedBy: 'manager', clearedAt: at('08:00'), clearReason: 'Reviewed' });
    expect(qualifyVisits(day, [v]).excluded[0]?.reason).toBe(reason);
  });
  it('holds a capture beyond 72h but accepts the exact boundary', () => {
    const v = visit(); v.createdAt = v.completedAt = new Date(+v.createdAt + 72 * 3600000);
    expect(qualifyVisits(day, [v]).completedVisits).toBe(1);
    v.createdAt = new Date(+v.createdAt + 1);
    expect(qualifyVisits(day, [v]).excluded[0]?.reason).toBe('visit_late_review');
  });
  it('requires a documented non-self integrity decision for flagged visits', () => {
    const v = visit(); v.integrity!.flags = ['geofence_hard']; v.integrity!.fraudScore = 35;
    expect(qualifyVisits(day, [v]).requiresReview).toBe(true);
    Object.assign(v.integrity!, { clearedBy: 'rep', clearedAt: at('08:00'), clearReason: 'Reviewed' });
    expect(qualifyVisits(day, [v]).requiresReview).toBe(true);
    v.integrity!.clearedBy = 'manager';
    expect(qualifyVisits(day, [v]).completedVisits).toBe(1);
  });
});
