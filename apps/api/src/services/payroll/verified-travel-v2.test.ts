import { describe, expect, it } from 'vitest';
import {
  bridgeKey, distanceMetres, snapshottedTravelPolicy, TRAVEL_POLICY, TRAVEL_POLICY_V1, TRAVEL_POLICY_V2,
  verifyTravel, type GapBridge, type TravelCalculationV2, type TravelPoint,
} from './verified-travel.js';

/**
 * Travel policy v2. The reported day: 2.40 km recorded, 0.83 km verified,
 * "21 tracking gaps" while the phone had been reporting all along. v1 measured
 * a gap from the last point the rep *moved* at; after any pause the next point
 * was "over 180 s" and its distance was dropped.
 */
const start = new Date('2026-10-01T04:00:00Z');
const at = (seconds: number) => new Date(+start + seconds * 1000);
const segments = [{ id: 'a', startedAt: start, endedAt: at(7200), effectiveEndAt: at(7200) }];
const point = (sequence: number, lat: number, seconds: number, extra: Partial<TravelPoint> = {}): TravelPoint => ({
  sequence, segmentId: 'a', lat, lng: 0, accuracy: 5, isMocked: false, capturedAt: at(seconds), receivedAt: at(seconds + 5), ...extra,
});
const v2 = (points: TravelPoint[], bridges: GapBridge[] = []) =>
  verifyTravel(points, segments, TRAVEL_POLICY_V2, new Map(bridges.map(b => [bridgeKey(b.fromSequence, b.toSequence), b]))) as TravelCalculationV2;
const step = distanceMetres({ lat: 0, lng: 0 }, { lat: 0.002, lng: 0 }); // ≈ 222 m

describe('travel policy v2', () => {
  it('counts movement after a pause the phone kept reporting through — the reported bug', () => {
    // Standing at a clinic, then walking on. Fixes every 150–180 s, as the
    // phone's backup timer takes them when still.
    const day = [point(1, 0, 0), point(2, 0.00003, 150), point(3, 0.002, 330)];
    expect(verifyTravel(day, segments, TRAVEL_POLICY_V1).verifiedMetres).toBe(0);
    expect(v2(day).verifiedMetres).toBeCloseTo(step, 0);
    expect(v2(day).gaps).toEqual([]);
  });

  it('skips a poor-accuracy fix without losing the distance around it', () => {
    const day = [point(1, 0, 0), point(2, 0.001, 30, { accuracy: 80 }), point(3, 0.002, 60)];
    expect(verifyTravel(day, segments, TRAVEL_POLICY_V1).verifiedMetres).toBe(0);
    expect(v2(day).verifiedMetres).toBeCloseTo(step, 0);
    expect(v2(day).exclusions).toEqual([{ sequence: 2, reason: 'poor_accuracy' }]);
  });

  it('credits a real gap with the stored road distance, reported as estimated', () => {
    const day = [point(1, 0, 0), point(2, 0.02, 1200)];
    const result = v2(day, [{ fromSequence: 1, toSequence: 2, metres: 3000, source: 'road' }]);
    expect(result.verifiedMetres).toBe(3000);
    expect(result.estimatedMetres).toBe(3000);
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toMatchObject({ fromSequence: 1, toSequence: 2, seconds: 1200, source: 'road', creditedMetres: 3000 });
    // An explained silence is not a fraud signal.
    expect(result.requiresReview).toBe(false);
  });

  it('credits the straight line until a road distance is stored', () => {
    const day = [point(1, 0, 0), point(2, 0.02, 1200)];
    const straight = distanceMetres({ lat: 0, lng: 0 }, { lat: 0.02, lng: 0 });
    expect(v2(day).verifiedMetres).toBeCloseTo(straight, 3);
    expect(v2(day).gaps[0]!.source).toBe('straight');
  });

  it('never credits a road route shorter than the straight line', () => {
    const day = [point(1, 0, 0), point(2, 0.02, 1200)];
    const straight = distanceMetres({ lat: 0, lng: 0 }, { lat: 0.02, lng: 0 });
    expect(v2(day, [{ fromSequence: 1, toSequence: 2, metres: 10, source: 'road' }]).verifiedMetres).toBeCloseTo(straight, 3);
  });

  it('falls back to the straight line when the road route implies an impossible speed', () => {
    const day = [point(1, 0, 0), point(2, 0.02, 1200)];
    // 100 km by road in 20 minutes is 300 km/h: the route is wrong, not the rep.
    const result = v2(day, [{ fromSequence: 1, toSequence: 2, metres: 100_000, source: 'road' }]);
    expect(result.verifiedMetres).toBeCloseTo(distanceMetres({ lat: 0, lng: 0 }, { lat: 0.02, lng: 0 }), 3);
  });

  it('rejects a gap whose straight line alone is impossible', () => {
    const result = v2([point(1, 0, 0), point(2, 0.5, 400)]); // ≈ 55 km in under 7 minutes
    expect(result.verifiedMetres).toBe(0);
    expect(result.exclusions).toContainEqual({ sequence: 2, reason: 'implausible_speed' });
    expect(result.requiresReview).toBe(true);
  });

  it('credits nothing for a silence spent standing still', () => {
    const result = v2([point(1, 0, 0), point(2, 0.00002, 1500)]);
    expect(result.verifiedMetres).toBe(0);
    expect(result.gaps[0]).toMatchObject({ creditedMetres: 0, source: null });
  });

  it('still never bridges across a mocked location', () => {
    const day = [point(1, 0, 0), point(2, 0.001, 30, { isMocked: true }), point(3, 0.002, 60)];
    expect(v2(day).verifiedMetres).toBe(0);
    expect(v2(day).requiresReview).toBe(true);
  });

  it('is deterministic regardless of upload order', () => {
    const day = [point(1, 0, 0), point(2, 0.00003, 150), point(3, 0.002, 330), point(4, 0.02, 1500)];
    expect(v2([...day].reverse())).toEqual(v2(day));
  });
});

describe('which rules a day is judged by', () => {
  it('stamps new days with v2', () => {
    expect(TRAVEL_POLICY).toBe(TRAVEL_POLICY_V2);
  });

  it('reads a v1 day back as exactly v1 — so payroll sees no new revision', () => {
    // The ledger hashes this object; any difference in values or key order
    // would re-send every recorded day to payroll.
    const stamped = JSON.parse(JSON.stringify({ travel: TRAVEL_POLICY_V1 }));
    expect(JSON.stringify(snapshottedTravelPolicy(stamped))).toBe(JSON.stringify(TRAVEL_POLICY_V1));
    expect(JSON.stringify(snapshottedTravelPolicy(null))).toBe(JSON.stringify(TRAVEL_POLICY_V1));
    expect(JSON.stringify(snapshottedTravelPolicy({}))).toBe(JSON.stringify(TRAVEL_POLICY_V1));
  });

  it('reads a v2 day back as v2', () => {
    const stamped = JSON.parse(JSON.stringify({ travel: TRAVEL_POLICY_V2 }));
    expect(snapshottedTravelPolicy(stamped)).toEqual(TRAVEL_POLICY_V2);
  });

  it('leaves v1 calculations exactly as they were', () => {
    const day = [point(1, 0, 0), point(2, 0.00003, 150), point(3, 0.002, 330)];
    const v1 = verifyTravel(day, segments, TRAVEL_POLICY_V1);
    expect(v1).not.toHaveProperty('gaps');
    expect(v1.exclusions).toContainEqual({ sequence: 3, reason: 'tracking_gap' });
  });
});

it('preserves distance, exclusions and route gaps when identical captures arrive in 15-minute batches', () => {
  const captured=Array.from({length:120},(_,index)=>point(index+1,index*.0003,index*30));
  const batched=captured.map((p,index)=>({...p,receivedAt:at((Math.floor(index/30)+1)*900)}));
  expect(v2(batched)).toEqual(v2(captured));
  const resumed=batched.map(p=>({...p,receivedAt:at(7200)}));
  expect(v2(resumed)).toEqual(v2(captured));
});
