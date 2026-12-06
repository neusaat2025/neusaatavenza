import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, bumpLiveVersion, isTrustedFieldEvidence, createAlert, roadPathBetween } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(), fieldDaySession: { findFirst: vi.fn(), update: vi.fn() },
  fieldDaySegment: { update: vi.fn() }, fieldDayTrackingPoint: { createMany: vi.fn(), findMany: vi.fn() },
  repCurrentLocation: { upsert: vi.fn(), updateMany: vi.fn() },
  travelGapBridge: { findMany: vi.fn(), createMany: vi.fn() },
  fieldEvidenceGapCandidate: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  fieldDayAlert: { updateMany: vi.fn() }, notification: { updateMany: vi.fn() },
}, bumpLiveVersion: vi.fn(), isTrustedFieldEvidence: vi.fn(), createAlert: vi.fn(), roadPathBetween: vi.fn() }));
vi.mock('../../db.js', () => ({ prisma: db }));
vi.mock('../../lib/live-cache.js', () => ({ bumpLiveVersion }));
vi.mock('../field-day.service.js', () => ({
  isTrustedFieldEvidence, createAlert, FIELD_DAY_POLICY: { trackingGapWarningSeconds: 600 },
}));
vi.mock('../maps.service.js', () => ({ roadPathBetween }));
const { acceptFieldEvidence, processDueEvidenceGapCandidates } = await import('./field-evidence.js');
const startedAt = new Date('2026-09-14T04:00:00Z');
const endedAt = new Date('2026-09-14T05:00:00Z');
const segment = { id: 'segment', startedAt, endedAt, effectiveEndAt: endedAt, lastSequence: 2, startClientMutationId: 'offline-start' };
const point = { sequence: 1, segmentId: 'segment', lat: 0, lng: 0, accuracy: 10, capturedAt: '2026-09-14T04:30:00Z' };
beforeEach(() => {
  vi.resetAllMocks();
  bumpLiveVersion.mockResolvedValue(undefined);
  db.$transaction.mockImplementation(async fn => fn(db));
  db.fieldDaySession.findFirst.mockResolvedValue({ id: 'day', lastSequence: 2, segments: [segment], simplifiedTrack: null });
  db.fieldDayTrackingPoint.findMany.mockResolvedValue([]);
  db.travelGapBridge.findMany.mockResolvedValue([]);
  db.travelGapBridge.createMany.mockResolvedValue({ count: 1 });
  db.fieldEvidenceGapCandidate.findMany.mockResolvedValue([]);
  db.fieldEvidenceGapCandidate.upsert.mockResolvedValue({ id: 'candidate' });
  db.fieldEvidenceGapCandidate.updateMany.mockResolvedValue({ count: 0 });
  isTrustedFieldEvidence.mockReturnValue(false);
});
describe('segment-bound evidence protocol', () => {
  it('deduplicates identical batch sequences and inserts once', async () => {
    const receipt = await acceptFieldEvidence('tenant', 'rep', 'day', [point, point]);
    expect(receipt.acknowledgedSequences).toEqual([1]);
    expect(receipt.rejected).toEqual([]);
    expect(db.fieldDayTrackingPoint.createMany).toHaveBeenCalledTimes(1);
    expect(db.fieldDayTrackingPoint.createMany.mock.calls[0]![0].data).toHaveLength(1);
  });
  it('acknowledges without waiting for Redis', async () => {
    bumpLiveVersion.mockReturnValue(new Promise(() => {}));
    expect((await acceptFieldEvidence('tenant', 'rep', 'day', [point])).acknowledgedSequences).toEqual([1]);
  });
  it('rejects conflicting repeated sequences without inserting or acknowledging them', async () => {
    const receipt = await acceptFieldEvidence('tenant', 'rep', 'day', [point, { ...point, lat: 1 }]);
    expect(receipt.acknowledgedSequences).toEqual([]);
    expect(receipt.rejected).toEqual([{ sequence: 1, reason: 'sequence_payload_conflict' }]);
    expect(db.fieldDayTrackingPoint.createMany).not.toHaveBeenCalled();
  });
  it('inserts a full batch with two reads and one bulk write', async () => {
    const points = Array.from({ length: 100 }, (_, index) => ({ ...point, sequence: index + 1 }));
    expect((await acceptFieldEvidence('tenant', 'rep', 'day', points)).acknowledgedSequences).toHaveLength(100);
    expect(db.fieldDayTrackingPoint.findMany).toHaveBeenCalledTimes(2);
    expect(db.fieldDayTrackingPoint.createMany).toHaveBeenCalledTimes(1);
  });
  it('accepts historical captures inside a closed checkin', async () => {
    const receipt = await acceptFieldEvidence('tenant', 'rep', 'day', [point]);
    expect(receipt.acknowledgedSequences).toEqual([1]);
    expect(receipt.acknowledged).toEqual([{ sequence: 1 }]);
    expect(receipt.sync.inserted).toBe(1);
    expect(db.fieldDayTrackingPoint.createMany.mock.calls[0]![0].data[0].segmentId).toBe('segment');
    expect(bumpLiveVersion).toHaveBeenCalledWith('tenant');
  });
  it('maps offline segment references by the original mutation id', async () => {
    expect((await acceptFieldEvidence('tenant', 'rep', 'day', [{ ...point, segmentId: 'pending:offline-start' }])).acknowledgedSequences).toEqual([1]);
  });
  it('does not attribute unknown segments to the current checkin', async () => {
    const result = await acceptFieldEvidence('tenant', 'rep', 'day', [{ ...point, segmentId: 'other' }]);
    expect(result.acknowledgedSequences).toEqual([]);
    expect(result.rejected[0]?.reason).toBe('segment_not_synced');
    expect(db.fieldDayTrackingPoint.createMany).not.toHaveBeenCalled();
  });
  it('acknowledges exact retries but refuses changed sequence content', async () => {
    db.fieldDayTrackingPoint.findMany.mockResolvedValue([{ ...point, capturedAt: new Date(point.capturedAt), receivedAt: new Date(), isMocked: false }]);
    expect((await acceptFieldEvidence('tenant', 'rep', 'day', [point])).acknowledgedSequences).toEqual([1]);
    expect((await acceptFieldEvidence('tenant', 'rep', 'day', [{ ...point, lat: 1 }])).rejected[0]?.reason).toBe('sequence_payload_conflict');
    expect(db.fieldDayTrackingPoint.createMany).not.toHaveBeenCalled();
    expect(bumpLiveVersion).not.toHaveBeenCalled();
  });
  it('does not let delayed history replace a newer live position', async () => {
    isTrustedFieldEvidence.mockReturnValue(true);
    db.fieldDayTrackingPoint.findMany.mockResolvedValue([{
      ...point,
      capturedAt: new Date(point.capturedAt),
      receivedAt: new Date(),
      isMocked: false,
      trusted: true,
      speed: 0,
      heading: null,
      battery: 80,
    }]);

    await acceptFieldEvidence('tenant', 'rep', 'day', [point]);

    expect(db.repCurrentLocation.upsert).not.toHaveBeenCalled();
    expect(db.repCurrentLocation.updateMany).not.toHaveBeenCalled();
  });
  it('never accepts travel captured during a checkout break', async () => {
    const result = await acceptFieldEvidence('tenant', 'rep', 'day', [{ ...point, capturedAt: '2026-09-14T05:01:00Z' }]);
    expect(result.rejected[0]?.reason).toBe('outside_checkin');
  });
  it('refuses cross-tenant sessions', async () => {
    db.fieldDaySession.findFirst.mockResolvedValue(null);
    await expect(acceptFieldEvidence('other-tenant', 'rep', 'day', [point])).rejects.toMatchObject({ statusCode: 404 });
    expect(db.fieldDayTrackingPoint.createMany).not.toHaveBeenCalled();
  });
  it('validates a delayed fix at its capture time within the late replay window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-14T06:30:00Z'));
    isTrustedFieldEvidence.mockReturnValue(true);
    try {
      await acceptFieldEvidence('tenant', 'rep', 'day', [point]);
      expect(isTrustedFieldEvidence).toHaveBeenCalledWith(point, new Date(point.capturedAt));
      expect(db.fieldDayTrackingPoint.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ trusted: true })] }));
    } finally { vi.useRealTimers(); }
  });
});

describe('after the upload: road distance across gaps, and alerts', () => {
  const V2 = { travel: { version: 2, maxAccuracyMetres: 50, maxGapSeconds: 300, maxSpeedKmh: 200,
    maxLateHours: 72, maxForwardSkewSeconds: 60, minMovementMetres: 15, maxBridgeSpeedKmh: 120 } };
  const stored = (sequence: number, lat: number, capturedAt: string, extra: Record<string, unknown> = {}) => ({
    sequence, segmentId: 'segment', lat, lng: 0, accuracy: 10, capturedAt: new Date(capturedAt),
    receivedAt: new Date(capturedAt), isMocked: false, trusted: true, speed: 0, heading: null, battery: 80, ...extra,
  });
  // 20 minutes of silence, then 2.2 km away: a real gap.
  const silentDay = [stored(1, 0, '2026-09-14T04:10:00Z'), stored(2, 0.02, '2026-09-14T04:30:00Z')];
  const upload = { sequence: 2, segmentId: 'segment', lat: 0.02, lng: 0, accuracy: 10, capturedAt: '2026-09-14T04:30:00Z' };
  const settleGap = () => vi.waitFor(() => expect(db.fieldEvidenceGapCandidate.upsert).toHaveBeenCalled());

  it('stores the road distance for a real gap and recalculates the day', async () => {
    db.fieldDaySession.findFirst.mockResolvedValue({ id: 'day', lastSequence: 1, segments: [segment], simplifiedTrack: null, trackingPolicy: V2 });
    db.fieldDayTrackingPoint.findMany.mockResolvedValue(silentDay);
    roadPathBetween.mockResolvedValue({ distanceMeters: 3100, path: [{ lat: 0, lng: 0 }, { lat: 0.01, lng: 0.005 }, { lat: 0.02, lng: 0 }] });
    await acceptFieldEvidence('tenant', 'rep', 'day', [upload]);
    await settleGap();
    expect(db.travelGapBridge.createMany.mock.calls[0]![0].data[0]).toMatchObject({
      sessionId: 'day', fromSequence: 1, toSequence: 2, metres: 3100, source: 'road',
    });
    // Recalculated once the bridge exists: two session updates, upload then recompute.
    expect(db.fieldDaySession.update).toHaveBeenCalledTimes(2);
    expect(db.fieldEvidenceGapCandidate.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ classification: 'capture_interruption', fromSequence: 1, toSequence: 2 }),
    }));
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('falls back to the straight line when routing fails', async () => {
    db.fieldDaySession.findFirst.mockResolvedValue({ id: 'day', lastSequence: 1, segments: [segment], simplifiedTrack: null, trackingPolicy: V2 });
    db.fieldDayTrackingPoint.findMany.mockResolvedValue(silentDay);
    roadPathBetween.mockRejectedValue(new Error('OSRM down'));
    await acceptFieldEvidence('tenant', 'rep', 'day', [upload]);
    await settleGap();
    expect(db.travelGapBridge.createMany.mock.calls[0]![0].data[0]).toMatchObject({ source: 'straight' });
  });

  it('raises one critical alert for a fake (mock) location', async () => {
    db.fieldDaySession.findFirst.mockResolvedValue({ id: 'day', lastSequence: 1, segments: [segment], simplifiedTrack: null, trackingPolicy: V2 });
    db.fieldDayTrackingPoint.findMany.mockResolvedValue([stored(1, 0, '2026-09-14T04:30:00Z', { isMocked: true })]);
    await acceptFieldEvidence('tenant', 'rep', 'day', [{ ...point, isMocked: true }]);
    await vi.waitFor(() => expect(createAlert).toHaveBeenCalled());
    expect(createAlert).toHaveBeenCalledWith(expect.objectContaining({
      type: 'location_integrity', severity: 'critical', dedupeKey: 'mock_location',
    }));
  });

  it('leaves days on the old rules alone: no bridges, no gap alerts', async () => {
    db.fieldDayTrackingPoint.findMany.mockResolvedValue(silentDay);
    await acceptFieldEvidence('tenant', 'rep', 'day', [upload]);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(roadPathBetween).not.toHaveBeenCalled();
    expect(db.travelGapBridge.createMany).not.toHaveBeenCalled();
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('waits for reconciliation, then creates a classified manager warning', async () => {
    db.fieldEvidenceGapCandidate.findMany.mockResolvedValue([{
      id: 'gap-candidate', tenantId: 'tenant', sessionId: 'day', mrId: 'rep',
      fromSequence: 1, toSequence: 2, classification: 'capture_interruption',
      startedAt: new Date('2026-09-14T04:10:00Z'), endedAt: new Date('2026-09-14T04:30:00Z'),
      gapSeconds: 1200, weakPointCount: 0, estimatedMetres: 3100,
    }]);
    createAlert.mockResolvedValue({ id: 'alert' });
    db.fieldEvidenceGapCandidate.updateMany.mockResolvedValue({ count: 1 });

    await expect(processDueEvidenceGapCandidates()).resolves.toEqual({ checked: 1, alerted: 1 });
    expect(createAlert).toHaveBeenCalledWith(expect.objectContaining({
      type: 'tracking_gap',
      title: 'Location capture interrupted',
      body: expect.stringContaining('No usable location evidence'),
    }));
  });
});
