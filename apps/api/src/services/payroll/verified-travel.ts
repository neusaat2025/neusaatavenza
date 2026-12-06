/** Pure calculation: never use the legacy accumulated distance for payment. */
/**
 * Version 1 — kept exactly as it was for every day already stamped with it.
 *
 * It measured a "gap" from the last point the rep *moved* at, not from the
 * previous point received. After any stationary stretch (a clinic visit) the
 * next point was almost always more than 180 s from that anchor, so it was
 * tagged `tracking_gap` and its distance dropped — while the phone, which
 * samples every 120–240 s when still, had been reporting the whole time. A
 * reported day came out at 0.83 km verified of 2.40 km recorded.
 */
export const TRAVEL_POLICY_V1 = {
  version: 1,
  maxAccuracyMetres: 50,
  maxGapSeconds: 180,
  maxSpeedKmh: 200,
  maxLateHours: 72,
  maxForwardSkewSeconds: 60,
  minMovementMetres: 15,
} as const;

/**
 * Version 2 — stamped on every new field day.
 *
 * - A gap is the time between two *consecutive received* points, so a pause
 *   that the phone kept reporting through is not a gap.
 * - 300 s, above the phone's worst-case backup-fix spacing.
 * - A poor-accuracy fix is skipped without breaking the line around it.
 * - A real gap is credited with the stored road distance between its ends
 *   (`GapBridge`), straight line until one is stored, provided the implied
 *   speed is believable. The credit is reported separately as estimated.
 */
export const TRAVEL_POLICY_V2 = {
  version: 2,
  maxAccuracyMetres: 50,
  maxGapSeconds: 300,
  maxSpeedKmh: 200,
  maxLateHours: 72,
  maxForwardSkewSeconds: 60,
  minMovementMetres: 15,
  maxBridgeSpeedKmh: 120,
} as const;

/** The policy stamped on new field days. Existing days keep their own snapshot. */
export const TRAVEL_POLICY = TRAVEL_POLICY_V2;

export type TravelPolicy = { [K in keyof typeof TRAVEL_POLICY_V1]: number } & { maxBridgeSpeedKmh?: number };

/** A stored distance across one real gap, keyed by the points either side. */
export type GapBridge = { fromSequence: number; toSequence: number; metres: number; source: 'road' | 'straight' };
export const bridgeKey = (fromSequence: number, toSequence: number) => `${fromSequence}:${toSequence}`;

/** A period the phone sent nothing, and what was credited across it. */
export type TravelGap = {
  fromSequence: number; toSequence: number;
  from: { lat: number; lng: number }; to: { lat: number; lng: number };
  startedAt: Date; endedAt: Date; seconds: number;
  straightMetres: number; creditedMetres: number;
  source: 'road' | 'straight' | null;
};
export type TravelPoint = {
  sequence: number; segmentId: string | null; lat: number; lng: number;
  accuracy: number; isMocked: boolean; capturedAt: Date; receivedAt: Date;
};
export type TravelSegment = {
  id: string; startedAt: Date; endedAt: Date | null; effectiveEndAt: Date | null;
};
export type ExclusionReason = 'unknown_segment' | 'invalid_coordinate' | 'invalid_timestamp'
  | 'outside_checkin' | 'mock_location' | 'poor_accuracy' | 'late_review'
  | 'duplicate_sequence' | 'duplicate_capture' | 'out_of_order' | 'tracking_gap'
  | 'implausible_speed' | 'stationary_drift';

/**
 * The travel rules a field day was started under.
 *
 * Each version parses against its own key set and falls back to itself, so a
 * day stamped v1 reads back as exactly v1 — same values, same key order. That
 * matters: the workday ledger hashes this object, and a different hash would
 * send payroll a new revision for a day nobody changed. A day with no stamp at
 * all predates v2 and is treated as v1.
 */
export function snapshottedTravelPolicy(value: unknown): TravelPolicy {
  const candidate = value && typeof value === 'object'
    ? (value as Record<string, unknown>).travel
    : null;
  if (!candidate || typeof candidate !== 'object') return TRAVEL_POLICY_V1;
  const raw = candidate as Record<string, unknown>;
  const base: TravelPolicy = raw.version === TRAVEL_POLICY_V2.version ? TRAVEL_POLICY_V2 : TRAVEL_POLICY_V1;
  const parsed = { ...base } as Record<string, number>;
  for (const key of Object.keys(base)) {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return base;
    parsed[key] = value;
  }
  return parsed as TravelPolicy;
}

function validDate(date: Date) { return Number.isFinite(date.getTime()); }
export function distanceMetres(a: Pick<TravelPoint, 'lat' | 'lng'>, b: Pick<TravelPoint, 'lat' | 'lng'>) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

export function verifyTravel(
  points: TravelPoint[],
  segments: TravelSegment[],
  policy: TravelPolicy = TRAVEL_POLICY_V1,
  bridges: ReadonlyMap<string, GapBridge> = new Map(),
) {
  if (Object.values(policy).some(v => !Number.isFinite(v) || v <= 0)) throw new Error('Invalid travel policy');
  return policy.version >= 2 ? verifyTravelV2(points, segments, policy, bridges) : verifyTravelV1(points, segments, policy);
}

/** Version 1, unchanged — see `TRAVEL_POLICY_V1`. */
function verifyTravelV1(points: TravelPoint[], segments: TravelSegment[], policy: TravelPolicy) {
  const byId = new Map(segments.map(s => [s.id, s]));
  const seenSequences = new Set<number>();
  const seenCaptures = new Set<string>();
  const exclusions: Array<{ sequence: number; reason: ExclusionReason }> = [];
  let verifiedMetres = 0;
  let recordedMetres = 0;
  let gapSeconds = 0;
  let prior: TravelPoint | null = null;
  let recordedPrior: TravelPoint | null = null;
  const exclude = (p: TravelPoint, reason: ExclusionReason) => {
    exclusions.push({ sequence: p.sequence, reason });
    // Rejected fixes are hard breaks: never bridge across them.
    prior = null;
    recordedPrior = null;
  };
  for (const p of [...points].sort((a, b) => a.sequence - b.sequence)) {
    if (!Number.isSafeInteger(p.sequence) || p.sequence <= 0 || seenSequences.has(p.sequence)) {
      exclude(p, 'duplicate_sequence'); continue;
    }
    seenSequences.add(p.sequence);
    const s = p.segmentId ? byId.get(p.segmentId) : undefined;
    if (!s) { exclude(p, 'unknown_segment'); continue; }
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
      exclude(p, 'invalid_coordinate'); continue;
    }
    if (!validDate(p.capturedAt) || !validDate(p.receivedAt) || !validDate(s.startedAt)
      || (s.endedAt && !validDate(s.endedAt)) || (s.effectiveEndAt && !validDate(s.effectiveEndAt))
      || p.capturedAt.getTime() > p.receivedAt.getTime() + policy.maxForwardSkewSeconds * 1000) {
      exclude(p, 'invalid_timestamp'); continue;
    }
    const end = s.effectiveEndAt ?? s.endedAt;
    if (p.capturedAt < s.startedAt || (end && p.capturedAt > end)) {
      exclude(p, 'outside_checkin'); continue;
    }
    const captureKey = `${p.segmentId}:${p.capturedAt.getTime()}`;
    if (seenCaptures.has(captureKey)) { exclude(p, 'duplicate_capture'); continue; }
    seenCaptures.add(captureKey);
    // Recorded distance is diagnostic only and is still restricted to a segment.
    if (recordedPrior?.segmentId === p.segmentId && p.capturedAt > recordedPrior.capturedAt) {
      recordedMetres += distanceMetres(recordedPrior, p);
    }
    recordedPrior = p;
    if (p.isMocked) { exclude(p, 'mock_location'); continue; }
    if (!Number.isFinite(p.accuracy) || p.accuracy <= 0 || p.accuracy > policy.maxAccuracyMetres) {
      exclude(p, 'poor_accuracy'); continue;
    }
    if (p.receivedAt.getTime() - p.capturedAt.getTime() > policy.maxLateHours * 3600000) {
      exclude(p, 'late_review'); continue;
    }
    if (prior?.segmentId !== p.segmentId) { prior = p; continue; }
    const seconds = (p.capturedAt.getTime() - prior.capturedAt.getTime()) / 1000;
    if (seconds <= 0) { exclude(p, 'out_of_order'); continue; }
    if (seconds > policy.maxGapSeconds) {
      gapSeconds += seconds;
      exclusions.push({ sequence: p.sequence, reason: 'tracking_gap' }); prior = p; continue;
    }
    const metres = distanceMetres(prior, p);
    if (metres / seconds * 3.6 > policy.maxSpeedKmh) { exclude(p, 'implausible_speed'); continue; }
    if (metres <= Math.max(policy.minMovementMetres, prior.accuracy, p.accuracy)) {
      exclusions.push({ sequence: p.sequence, reason: 'stationary_drift' });
      // Keep the stationary anchor, so a sequence of small true steps can count.
      continue;
    }
    verifiedMetres += metres;
    prior = p;
  }
  const blocking = new Set<ExclusionReason>(['unknown_segment', 'invalid_timestamp', 'outside_checkin',
    'mock_location', 'late_review', 'out_of_order', 'tracking_gap', 'implausible_speed']);
  return {
    policyVersion: policy.version, policy: { ...policy }, recordedMetres, verifiedMetres, gapSeconds,
    exclusions, requiresReview: exclusions.some(e => blocking.has(e.reason)),
    // Deliberately no payable distance: eligibility/review is a separate decision.
  };
}

/** The full v2 result, including the gap list and estimated distance. */
export type TravelCalculationV2 = ReturnType<typeof verifyTravelV2>;

/** Version 2 — see `TRAVEL_POLICY_V2`. */
function verifyTravelV2(points: TravelPoint[], segments: TravelSegment[], policy: TravelPolicy, bridges: ReadonlyMap<string, GapBridge>) {
  const byId = new Map(segments.map(s => [s.id, s]));
  const seenSequences = new Set<number>();
  const seenCaptures = new Set<string>();
  const exclusions: Array<{ sequence: number; reason: ExclusionReason }> = [];
  const gaps: TravelGap[] = [];
  const maxBridgeSpeedKmh = policy.maxBridgeSpeedKmh ?? TRAVEL_POLICY_V2.maxBridgeSpeedKmh;
  let verifiedMetres = 0;
  let estimatedMetres = 0;
  let recordedMetres = 0;
  let gapSeconds = 0;
  // `anchor` is where counted distance last ended; `lastFix` is the most recent
  // usable point received. v1 used the anchor for both, which is the bug.
  let anchor: TravelPoint | null = null;
  let lastFix: TravelPoint | null = null;
  let recordedPrior: TravelPoint | null = null;
  const exclude = (p: TravelPoint, reason: ExclusionReason) => {
    exclusions.push({ sequence: p.sequence, reason });
    // Untrustworthy evidence is still a hard break: never bridge across it.
    anchor = null;
    lastFix = null;
    recordedPrior = null;
  };
  for (const p of [...points].sort((a, b) => a.sequence - b.sequence)) {
    if (!Number.isSafeInteger(p.sequence) || p.sequence <= 0 || seenSequences.has(p.sequence)) {
      exclude(p, 'duplicate_sequence'); continue;
    }
    seenSequences.add(p.sequence);
    const s = p.segmentId ? byId.get(p.segmentId) : undefined;
    if (!s) { exclude(p, 'unknown_segment'); continue; }
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
      exclude(p, 'invalid_coordinate'); continue;
    }
    if (!validDate(p.capturedAt) || !validDate(p.receivedAt) || !validDate(s.startedAt)
      || (s.endedAt && !validDate(s.endedAt)) || (s.effectiveEndAt && !validDate(s.effectiveEndAt))
      || p.capturedAt.getTime() > p.receivedAt.getTime() + policy.maxForwardSkewSeconds * 1000) {
      exclude(p, 'invalid_timestamp'); continue;
    }
    const end = s.effectiveEndAt ?? s.endedAt;
    if (p.capturedAt < s.startedAt || (end && p.capturedAt > end)) {
      exclude(p, 'outside_checkin'); continue;
    }
    const captureKey = `${p.segmentId}:${p.capturedAt.getTime()}`;
    if (seenCaptures.has(captureKey)) { exclude(p, 'duplicate_capture'); continue; }
    seenCaptures.add(captureKey);
    if (recordedPrior?.segmentId === p.segmentId && p.capturedAt > recordedPrior.capturedAt) {
      recordedMetres += distanceMetres(recordedPrior, p);
    }
    recordedPrior = p;
    if (p.isMocked) { exclude(p, 'mock_location'); continue; }
    if (!Number.isFinite(p.accuracy) || p.accuracy <= 0 || p.accuracy > policy.maxAccuracyMetres) {
      // Skipped, not a break: the good fixes either side still join up.
      exclusions.push({ sequence: p.sequence, reason: 'poor_accuracy' }); continue;
    }
    if (p.receivedAt.getTime() - p.capturedAt.getTime() > policy.maxLateHours * 3600000) {
      exclude(p, 'late_review'); continue;
    }
    if (!anchor || !lastFix || lastFix.segmentId !== p.segmentId) { anchor = p; lastFix = p; continue; }
    const sinceLastFix = (p.capturedAt.getTime() - lastFix.capturedAt.getTime()) / 1000;
    if (sinceLastFix <= 0) { exclude(p, 'out_of_order'); continue; }
    const from: TravelPoint = anchor;
    const metres = distanceMetres(from, p);
    if (sinceLastFix > policy.maxGapSeconds) {
      // A real gap: the phone sent nothing for this long.
      const seconds = (p.capturedAt.getTime() - from.capturedAt.getTime()) / 1000;
      if (metres / Math.max(seconds, 1) * 3.6 > policy.maxSpeedKmh) { exclude(p, 'implausible_speed'); continue; }
      gapSeconds += sinceLastFix;
      exclusions.push({ sequence: p.sequence, reason: 'tracking_gap' });
      const bridge = bridges.get(bridgeKey(lastFix.sequence, p.sequence));
      // Road distance when stored and believable; otherwise the straight line,
      // which can only under-count. Never more than a believable speed allows.
      const road = bridge && bridge.metres / Math.max(seconds, 1) * 3.6 <= maxBridgeSpeedKmh ? bridge : null;
      const credited = metres <= Math.max(policy.minMovementMetres, from.accuracy, p.accuracy)
        ? 0
        : road ? Math.max(road.metres, metres) : metres;
      verifiedMetres += credited;
      estimatedMetres += credited;
      gaps.push({
        fromSequence: lastFix.sequence, toSequence: p.sequence,
        from: { lat: from.lat, lng: from.lng }, to: { lat: p.lat, lng: p.lng },
        startedAt: lastFix.capturedAt, endedAt: p.capturedAt, seconds: sinceLastFix,
        straightMetres: metres, creditedMetres: credited,
        source: credited === 0 ? null : road ? road.source : 'straight',
      });
      anchor = p; lastFix = p; continue;
    }
    const seconds = (p.capturedAt.getTime() - from.capturedAt.getTime()) / 1000;
    if (metres / seconds * 3.6 > policy.maxSpeedKmh) { exclude(p, 'implausible_speed'); continue; }
    if (metres <= Math.max(policy.minMovementMetres, from.accuracy, p.accuracy)) {
      exclusions.push({ sequence: p.sequence, reason: 'stationary_drift' });
      // The anchor stays, so slow true movement still adds up; the phone was
      // reporting, so this fix is the new reference for the gap rule.
      lastFix = p;
      continue;
    }
    verifiedMetres += metres;
    anchor = p; lastFix = p;
  }
  // A bridged gap is estimated, not suspicious: it is reported, not blocking.
  const blocking = new Set<ExclusionReason>(['unknown_segment', 'invalid_timestamp', 'outside_checkin',
    'mock_location', 'late_review', 'out_of_order', 'implausible_speed']);
  return {
    policyVersion: policy.version, policy: { ...policy }, recordedMetres, verifiedMetres, gapSeconds,
    exclusions, requiresReview: exclusions.some(e => blocking.has(e.reason)),
    estimatedMetres, gaps,
  };
}

export function attendanceEligibility(input: {
  planApproved: boolean; workType: string; verifiedCheckin: boolean; completedVisits: number;
  verifiedMetres: number; activityConfirmed: boolean; blockingIntegrityIssue: boolean;
}) {
  const reasons: string[] = [];
  if (!input.planApproved) reasons.push('approved_plan_required');
  if (!input.verifiedCheckin) reasons.push('verified_checkin_required');
  if (input.blockingIntegrityIssue) reasons.push('integrity_review_required');
  if (input.workType === 'field') {
    if (!Number.isSafeInteger(input.completedVisits) || input.completedVisits < 1) reasons.push('completed_visit_required');
    if (!Number.isFinite(input.verifiedMetres) || input.verifiedMetres < 1000) reasons.push('minimum_distance_required');
  } else if (['office', 'meeting', 'training', 'travel'].includes(input.workType)) {
    if (!input.activityConfirmed) reasons.push('activity_confirmation_required');
  } else reasons.push('unsupported_work_type');
  return { status: reasons.length ? 'review' as const : 'eligible' as const, reasons };
}
