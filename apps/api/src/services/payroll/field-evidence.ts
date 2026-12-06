import type { Prisma } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../../db.js';
import { bumpLiveVersion } from '../../lib/live-cache.js';
import { createAlert, FIELD_DAY_POLICY, isTrustedFieldEvidence } from '../field-day.service.js';
import { roadPathBetween } from '../maps.service.js';
import { deriveTrackingHealth } from '../tracking-health.js';
import {
  bridgeKey, snapshottedTravelPolicy, verifyTravel,
  type GapBridge, type TravelGap,
} from './verified-travel.js';

export type CapturedPoint = {
  sequence: number; segmentId: string; lat: number; lng: number; accuracy: number;
  capturedAt: string; isMocked?: boolean; speed?: number | null; heading?: number | null; battery?: number | null;
};

export type FieldEvidenceDiagnostics = {
  captureState?: 'starting' | 'recording' | 'weak_gps' | 'stalled' | 'permission_required' | 'stopped';
  uploadState?: 'synced' | 'pending' | 'offline' | 'retrying' | 'rejected';
  highestCapturedSequence?: number;
  highestAcknowledgedSequence?: number;
  pendingPoints?: number;
  oldestPendingCapturedAt?: string | null;
  serviceRestartCount?: number;
  batteryRestricted?: boolean | null;
};

export { snapshottedTravelPolicy } from './verified-travel.js';

/** New protocol: explicit segment binding and row acknowledgements, including late evidence. */
export async function acceptFieldEvidence(
  tenantId: string,
  mrId: string,
  sessionId: string,
  points: CapturedPoint[],
  diagnostics: FieldEvidenceDiagnostics = {},
  observer?: { log: FastifyBaseLogger; preHandlerMs: number },
) {
  const started = performance.now();
  const timings: Record<string, number> = {};
  let sessionPointCount = 0;
  let checkpoint = started;
  const mark = (name: string) => { const now = performance.now(); timings[name] = now - checkpoint; checkpoint = now; };
  try {
  const receipt = await prisma.$transaction(async tx => {
    mark('transactionAcquisitionMs');
    await tx.$queryRaw`SELECT id FROM "FieldDaySession" WHERE id = ${sessionId} AND "tenantId" = ${tenantId} AND "mrId" = ${mrId} FOR UPDATE`;
    mark('sessionLockMs');
    const session = await tx.fieldDaySession.findFirst({ where: { id: sessionId, tenantId, mrId }, include: { segments: true } });
    if (!session) throw Object.assign(new Error('Field day not found'), { statusCode: 404 });
    if (session.simplifiedTrack !== null) throw Object.assign(new Error('Raw evidence is archived; administrator review is required'), { statusCode: 409 });
    const acknowledgedSequences: number[] = [];
    const rejected: Array<{ sequence: number; reason: string }> = [];
    const receivedAt = new Date();
    const travelPolicy = snapshottedTravelPolicy(session.trackingPolicy);
    let inserted = 0;
    const existingRows = await tx.fieldDayTrackingPoint.findMany({ where: {
      sessionId, sequence: { in: [...new Set(points.map(point => point.sequence))] },
    } });
    const existingBySequence = new Map(existingRows.map(point => [point.sequence, point]));
    const pending: Prisma.FieldDayTrackingPointCreateManyInput[] = [];
    const batchIdentities = new Map<number, string>();
    const conflictingSequences = new Set<number>();
    for (const point of points) {
      const resolvedSegment = session.segments.find(s => s.id === point.segmentId ||
        (point.segmentId.startsWith('pending:') && s.startClientMutationId === point.segmentId.slice(8)));
      const identity = JSON.stringify([resolvedSegment?.id ?? point.segmentId, +new Date(point.capturedAt),
        point.lat, point.lng, point.accuracy, point.isMocked ?? false]);
      const previous = batchIdentities.get(point.sequence);
      if (previous !== undefined && previous !== identity) conflictingSequences.add(point.sequence);
      batchIdentities.set(point.sequence, identity);
    }
    mark('pointLookupMs');
    for (const point of points) {
      if (conflictingSequences.has(point.sequence)) {
        if (!rejected.some(row => row.sequence === point.sequence)) {
          rejected.push({ sequence: point.sequence, reason: 'sequence_payload_conflict' });
        }
        continue;
      }
      const segment = session.segments.find(s => s.id === point.segmentId
        || (point.segmentId.startsWith('pending:') && s.startClientMutationId === point.segmentId.slice(8)));
      if (!segment) { rejected.push({ sequence: point.sequence, reason: 'segment_not_synced' }); continue; }
      const capturedAt = new Date(point.capturedAt);
      if (capturedAt < segment.startedAt || (segment.endedAt && capturedAt > segment.endedAt)
        || +capturedAt > +receivedAt + 60000) {
        rejected.push({ sequence: point.sequence, reason: 'outside_checkin' }); continue;
      }
      const existing = existingBySequence.get(point.sequence);
      if (existing) {
        const identical = existing.segmentId === segment.id && +existing.capturedAt === +capturedAt
          && existing.lat === point.lat && existing.lng === point.lng && existing.accuracy === point.accuracy
          && existing.isMocked === (point.isMocked ?? false);
        if (identical) { if (!acknowledgedSequences.includes(point.sequence)) acknowledgedSequences.push(point.sequence); }
        else rejected.push({ sequence: point.sequence, reason: 'sequence_payload_conflict' });
        continue;
      }
      const row = {
        sessionId, segmentId: segment.id, sequence: point.sequence, lat: point.lat, lng: point.lng,
        accuracy: point.accuracy, capturedAt, receivedAt, isMocked: point.isMocked ?? false,
        speed: point.speed, heading: point.heading, battery: point.battery == null ? null : Math.round(point.battery),
        // Network delay does not age the GPS fix at the moment of capture.
        // Segment bounds and the server's forward-skew check above still apply.
        trusted: +receivedAt - +capturedAt <= travelPolicy.maxLateHours * 3600000
          && isTrustedFieldEvidence(point, capturedAt),
      };
      pending.push(row);
      existingBySequence.set(point.sequence, row as typeof existingRows[number]);
      inserted++;
      acknowledgedSequences.push(point.sequence);
    }
    mark('pointValidationMs');
    if (pending.length) await tx.fieldDayTrackingPoint.createMany({ data: pending });
    mark('pointInsertionMs');
    const all = await tx.fieldDayTrackingPoint.findMany({ where: { sessionId }, orderBy: { sequence: 'asc' } });
    sessionPointCount = all.length;
    mark('sessionEvidenceLoadMs');
    const bridges = await storedGapBridges(tx, sessionId);
    const calculation = verifyTravel(all, session.segments, travelPolicy, bridges);
    const byCapturedTime = [...all].sort((a, b) => +b.capturedAt - +a.capturedAt);
    const newest = byCapturedTime[0];
    const maximumSequence = all.reduce((maximum, point) => Math.max(maximum, point.sequence), session.lastSequence);
    const trusted = byCapturedTime.find(p => p.trusted);
    const bySegment = new Map<string | null, typeof all>();
    for (const point of all) {
      const group = bySegment.get(point.segmentId) ?? [];
      group.push(point); bySegment.set(point.segmentId, group);
    }
    mark('evidenceCalculationMs');
    const checkedIn = session.segments.some(segment => segment.status === 'active');
    const transientRejections = rejected.filter(item => item.reason === 'segment_not_synced').length;
    const terminalRejections = rejected.length - transientRejections;
    const pendingBefore = Number.isSafeInteger(diagnostics.pendingPoints) && diagnostics.pendingPoints! >= 0
      ? diagnostics.pendingPoints!
      : points.length;
    const pendingAfter = Math.max(0, pendingBefore - acknowledgedSequences.length - terminalRejections);
    const uploadState = terminalRejections > 0
      ? 'rejected' as const
      : pendingAfter > 0 || transientRejections > 0
        ? 'pending' as const
        : 'synced' as const;
    const acknowledgedHighWatermark = acknowledgedSequences.reduce(
      (maximum, sequence) => Math.max(maximum, sequence),
      Math.max(session.clientLastAckSequence ?? 0, diagnostics.highestAcknowledgedSequence ?? 0),
    );
    const trackingHealth = deriveTrackingHealth({
        transportPolicy: session.transportPolicy,
      checkedIn,
      lastEvidenceAt: newest?.capturedAt ?? session.lastEvidenceAt,
      lastTrustedEvidenceAt: trusted?.capturedAt ?? session.lastTrustedEvidenceAt,
      lastEvidenceReceivedAt: inserted > 0 ? receivedAt : session.lastEvidenceReceivedAt,
      now: receivedAt.getTime(),
    });
    await tx.fieldDaySession.update({ where: { id: sessionId }, data: {
      lastSequence: maximumSequence,
      // Replace, do not increment. Replaying the same rows cannot add distance.
      distanceKm: calculation.verifiedMetres / 1000,
      ...(trusted && (!session.lastTrustedEvidenceAt || trusted.capturedAt > session.lastTrustedEvidenceAt)
        ? { lastTrustedEvidenceAt: trusted.capturedAt } : {}),
      ...(newest && (!session.lastEvidenceAt || newest.capturedAt > session.lastEvidenceAt)
        ? { lastEvidenceAt: newest.capturedAt } : {}),
      ...(inserted > 0 ? { lastEvidenceReceivedAt: receivedAt } : {}),
      ...(diagnostics.captureState ? { clientCaptureState: diagnostics.captureState } : {}),
      clientUploadState: uploadState,
      clientPendingPoints: pendingAfter,
      clientLastAckSequence: acknowledgedHighWatermark,
      ...(Number.isSafeInteger(diagnostics.serviceRestartCount) && diagnostics.serviceRestartCount! >= 0
        ? { clientServiceRestarts: diagnostics.serviceRestartCount } : {}),
      ...(typeof diagnostics.batteryRestricted === 'boolean'
        ? { clientBatteryRestricted: diagnostics.batteryRestricted } : {}),
      ...(newest ? { clientLastCapturedAt: newest.capturedAt } : {}),
      trackingHealth,
    } });
    for (const segment of session.segments) {
      const segmentPoints = bySegment.get(segment.id) ?? [];
      const last = segmentPoints.at(-1);
      const lastTrusted = segmentPoints.filter(p => p.trusted).sort((a, b) => +b.capturedAt - +a.capturedAt)[0];
      await tx.fieldDaySegment.update({ where: { id: segment.id }, data: {
        distanceKm: verifyTravel(segmentPoints, [segment], travelPolicy, bridges).verifiedMetres / 1000,
        lastSequence: Math.max(segment.lastSequence, last?.sequence ?? 0),
        ...(last && (!segment.lastEvidenceAt || last.capturedAt > segment.lastEvidenceAt) ? { lastEvidenceAt: last.capturedAt } : {}),
        ...(lastTrusted && (!segment.lastTrustedEvidenceAt || lastTrusted.capturedAt > segment.lastTrustedEvidenceAt)
          ? { lastTrustedEvidenceAt: lastTrusted.capturedAt } : {}),
      } });
    }
    // Adopted clients show the latest uploaded position with its original capture time.
    // The monotonic guard prevents a late backlog from replacing a newer position.
    const adopted=(session.transportPolicy as {mode?:string}|null)?.mode === 'batch_15m';
    const live = byCapturedTime.find(p => p.trusted && (adopted || +receivedAt - +p.capturedAt < 300000));
    if (live) {
      await tx.repCurrentLocation.upsert({ where: { mrId },
        create: { tenantId, mrId, lat: live.lat, lng: live.lng, accuracy: live.accuracy,
          speed: live.speed, heading: live.heading, battery: live.battery, lastSeen: live.capturedAt },
        update: {},
      });
      await tx.repCurrentLocation.updateMany({ where: { tenantId, mrId, lastSeen: { lt: live.capturedAt } },
        data: { lat: live.lat, lng: live.lng, accuracy: live.accuracy,
          speed: live.speed, heading: live.heading, battery: live.battery, lastSeen: live.capturedAt } });
    }
    const insertedSequences = new Set(acknowledgedSequences);
    // v1 days have no gap list; they are left exactly as they were.
    const gaps = ('gaps' in calculation ? calculation.gaps : []) as TravelGap[];
    if (!('gaps' in calculation)) {
      // Legacy captures use the same durable alert window. Preserve their
      // distance calculation while reconciling silence from captured times.
      const usable = all.filter(p => !p.isMocked && p.accuracy > 0 && p.accuracy <= travelPolicy.maxAccuracyMetres)
        .sort((a, b) => +a.capturedAt - +b.capturedAt);
      for (let index = 1; index < usable.length; index++) {
        const from = usable[index - 1]!, to = usable[index]!;
        const seconds = (+to.capturedAt - +from.capturedAt) / 1000;
        if (from.segmentId !== to.segmentId || seconds <= FIELD_DAY_POLICY.trackingGapWarningSeconds) continue;
        gaps.push({ fromSequence: from.sequence, toSequence: to.sequence,
          from: { lat: from.lat, lng: from.lng }, to: { lat: to.lat, lng: to.lng },
          startedAt: from.capturedAt, endedAt: to.capturedAt, seconds,
          straightMetres: 0, creditedMetres: 0, source: null });
      }
    }
    const currentGaps = gaps.map(gap => classifyGap(gap, all, travelPolicy.maxAccuracyMetres));
    mark('summaryUpdatesMs');
    const followUp: FollowUp = {
      policyVersion: travelPolicy.version,
      // Gaps closed by this batch: the only ones to alert on, so an old gap is
      // not re-alerted every time another batch arrives.
      newGaps: currentGaps.filter(g => insertedSequences.has(g.toSequence)),
      currentGaps,
      unbridged: gaps.filter(g => g.creditedMetres > 0 && !bridges.has(bridgeKey(g.fromSequence, g.toSequence))),
      mockedSequences: all.filter(p => p.isMocked && insertedSequences.has(p.sequence)).map(p => p.sequence),
      implausibleSequences: calculation.exclusions
        .filter(e => e.reason === 'implausible_speed' && insertedSequences.has(e.sequence)).map(e => e.sequence),
    };
    return {
      followUp,
      acknowledgedSequences,
      acknowledged: acknowledgedSequences.map(sequence => ({ sequence })),
      rejected,
      serverTime: receivedAt.toISOString(),
      protocolVersion: 2,
      sync: {
        inserted,
        trackingHealth,
        verifiedDistanceKm: calculation.verifiedMetres / 1000,
        recordedDistanceKm: calculation.recordedMetres / 1000,
        excludedPointCount: calculation.exclusions.length,
        gapSeconds: calculation.gapSeconds,
        captureState: diagnostics.captureState ?? null,
        uploadState,
        pendingPoints: pendingAfter,
        highestAcknowledgedSequence: acknowledgedHighWatermark,
        classifiedGaps: currentGaps.map(g => ({
          fromSequence: g.fromSequence,
          toSequence: g.toSequence,
          classification: g.classification,
          weakPointCount: g.weakPointCount,
          gapSeconds: g.seconds,
        })),
        lastEvidenceAt: newest?.capturedAt.toISOString() ?? session.lastEvidenceAt?.toISOString() ?? null,
        lastTrustedEvidenceAt: trusted?.capturedAt.toISOString() ?? session.lastTrustedEvidenceAt?.toISOString() ?? null,
        lastEvidenceReceivedAt: inserted > 0
          ? receivedAt.toISOString()
          : session.lastEvidenceReceivedAt?.toISOString() ?? null,
      },
    };
  }, { timeout: 30000 });
  mark('commitMs');
  const totalMs = performance.now() - started;
  if (totalMs + (observer?.preHandlerMs ?? 0) >= Number(process.env.SLOW_REQUEST_MS ?? 1000)) observer?.log.warn({
    event: 'field_evidence_timing', totalMs, preHandlerMs: observer.preHandlerMs,
    timings, submittedPoints: points.length, sessionPointCount,
    inserted: receipt.sync.inserted, rejected: receipt.rejected.length,
    reused: receipt.acknowledgedSequences.length - receipt.sync.inserted,
  }, 'evidence acknowledgement timing');
  if (receipt.sync.inserted > 0) {
    const cacheStarted = performance.now();
    void bumpLiveVersion(tenantId).then(() => {
      observer?.log.debug({ event: 'field_evidence_cache_timing', durationMs: performance.now() - cacheStarted },
        'live cache invalidation completed');
    }).catch(() => {
    observer?.log.warn({ event: 'field_evidence_cache_failure' }, 'live cache invalidation failed');
    });
  }
  const { followUp, ...response } = receipt;
  // After the commit, never inside it: routing is a network call and alerts
  // open their own transactions. Neither may fail or slow the phone's upload.
  void afterEvidence(tenantId, mrId, sessionId, followUp).catch(() => {
    observer?.log.warn({ event: 'field_evidence_followup_failure' }, 'evidence follow-up failed');
  });
  return response;
  } catch (error) {
    observer?.log.warn({ event: 'field_evidence_failure', totalMs: performance.now() - started,
      preHandlerMs: observer.preHandlerMs, timings, submittedPoints: points.length, sessionPointCount },
    'evidence acknowledgement failed');
    throw error;
  }
}

type FollowUp = {
  policyVersion: number;
  newGaps: ClassifiedGap[];
  currentGaps: ClassifiedGap[];
  unbridged: TravelGap[];
  mockedSequences: number[];
  implausibleSequences: number[];
};

type ClassifiedGap = TravelGap & {
  classification: 'capture_interruption' | 'weak_gps_interval';
  weakPointCount: number;
};

function classifyGap(
  gap: TravelGap,
  all: Array<{ capturedAt: Date; accuracy: number; sequence: number }>,
  maxAccuracyMetres: number,
): ClassifiedGap {
  const weakPointCount = all.filter(point =>
    point.sequence !== gap.fromSequence
    && point.sequence !== gap.toSequence
    && point.capturedAt > gap.startedAt
    && point.capturedAt < gap.endedAt
    && (!Number.isFinite(point.accuracy) || point.accuracy <= 0 || point.accuracy > maxAccuracyMetres)
  ).length;
  return {
    ...gap,
    classification: weakPointCount > 0 ? 'weak_gps_interval' : 'capture_interruption',
    weakPointCount,
  };
}

export async function storedGapBridges(db: Prisma.TransactionClient, sessionId: string) {
  const rows = await db.travelGapBridge.findMany({
    where: { sessionId },
    select: { fromSequence: true, toSequence: true, metres: true, source: true },
  });
  return new Map<string, GapBridge>(rows.map(r => [bridgeKey(r.fromSequence, r.toSequence), {
    fromSequence: r.fromSequence, toSequence: r.toSequence, metres: r.metres,
    source: r.source === 'road' ? 'road' as const : 'straight' as const,
  }]));
}

/** Most gaps routed per upload, so one long-offline phone cannot hammer the router. */
const MAX_BRIDGES_PER_UPLOAD = 10;

async function afterEvidence(tenantId: string, mrId: string, sessionId: string, followUp: FollowUp) {
  if (followUp.policyVersion >= 2) {
    const routed = await bridgeGaps(tenantId, sessionId, followUp.unbridged.slice(0, MAX_BRIDGES_PER_UPLOAD));
    if (routed > 0) await recalculateTravel(tenantId, sessionId);
  }
  await reconcileGapCandidates(tenantId, mrId, sessionId, followUp.currentGaps);
  await raiseEvidenceAlerts(tenantId, mrId, sessionId, followUp);
}

const GAP_RECONCILIATION_MS = 15 * 60_000;

/**
 * Keep provisional gaps in step with the complete evidence set. A late batch
 * that fills a gap clears the candidate and resolves any warning created for
 * it, so managers never have to dismiss a transport artefact manually.
 */
export async function reconcileGapCandidates(
  tenantId: string,
  mrId: string,
  sessionId: string,
  gaps: ClassifiedGap[],
) {
  const now = new Date();
  const activeKeys = new Set(
    gaps
      .filter(gap => gap.seconds > FIELD_DAY_POLICY.trackingGapWarningSeconds)
      .map(gap => `${gap.fromSequence}:${gap.toSequence}`),
  );
  const existing = await prisma.fieldEvidenceGapCandidate.findMany({
    where: { tenantId, sessionId, status: { in: ['pending', 'alerted'] } },
  });
  for (const candidate of existing) {
    if (activeKeys.has(`${candidate.fromSequence}:${candidate.toSequence}`)) continue;
    await prisma.$transaction(async tx => {
      await tx.fieldEvidenceGapCandidate.update({
        where: { id: candidate.id },
        data: { status: 'recovered', resolvedAt: now },
      });
      if (!candidate.alertId) return;
      await tx.fieldDayAlert.updateMany({
        where: { id: candidate.alertId, status: { in: ['open', 'acknowledged'] } },
        data: {
          status: 'resolved',
          resolvedAt: now,
          resolution: 'Automatically resolved: delayed evidence filled the interval.',
        },
      });
      await tx.notification.updateMany({
        where: { tenantId, sourceType: 'field_day_alert', sourceEntityId: candidate.alertId },
        data: { readAt: now },
      });
      await tx.notification.updateMany({
        where: {
          tenantId,
          sourceType: 'field_day_alert',
          sourceEntityId: candidate.alertId,
          pushStatus: { in: ['pending', 'retry'] },
        },
        data: { pushRequired: false, pushStatus: 'cancelled', pushLastError: 'tracking_gap_recovered' },
      });
    });
  }
  for (const gap of gaps.filter(gap => gap.seconds > FIELD_DAY_POLICY.trackingGapWarningSeconds)) {
    await prisma.fieldEvidenceGapCandidate.upsert({
      where: {
        sessionId_fromSequence_toSequence: {
          sessionId,
          fromSequence: gap.fromSequence,
          toSequence: gap.toSequence,
        },
      },
      create: {
        tenantId,
        sessionId,
        mrId,
        fromSequence: gap.fromSequence,
        toSequence: gap.toSequence,
        classification: gap.classification,
        startedAt: gap.startedAt,
        endedAt: gap.endedAt,
        gapSeconds: Math.round(gap.seconds),
        weakPointCount: gap.weakPointCount,
        estimatedMetres: gap.creditedMetres,
        reconcileAfter: new Date(now.getTime() + GAP_RECONCILIATION_MS),
      },
      update: {
        classification: gap.classification,
        startedAt: gap.startedAt,
        endedAt: gap.endedAt,
        gapSeconds: Math.round(gap.seconds),
        weakPointCount: gap.weakPointCount,
        estimatedMetres: gap.creditedMetres,
      },
    });
    await prisma.fieldEvidenceGapCandidate.updateMany({
      where: {
        sessionId,
        fromSequence: gap.fromSequence,
        toSequence: gap.toSequence,
        status: 'recovered',
      },
      data: {
        status: 'pending',
        firstObservedAt: now,
        reconcileAfter: new Date(now.getTime() + GAP_RECONCILIATION_MS),
        alertedAt: null,
        resolvedAt: null,
        alertId: null,
      },
    });
  }
}

/** Create alerts only after the durable reconciliation window expires. */
export async function processDueEvidenceGapCandidates(limit = 100) {
  const now = new Date();
  const due = await prisma.fieldEvidenceGapCandidate.findMany({
    where: { status: 'pending', reconcileAfter: { lte: now } },
    orderBy: { reconcileAfter: 'asc' },
    take: limit,
  });
  let alerted = 0;
  for (const candidate of due) {
    const session = await prisma.fieldDaySession.findFirst({ where: { id: candidate.sessionId, tenantId: candidate.tenantId } });
    if (session && session.clientPendingPoints > 0 && session.lastEvidenceReceivedAt
        && +now - +session.lastEvidenceReceivedAt < 5 * 60_000
        && candidate.firstObservedAt && +now - +candidate.firstObservedAt < 30 * 60_000) {
      await prisma.fieldEvidenceGapCandidate.updateMany({ where: { id: candidate.id, status: 'pending' },
        data: { reconcileAfter: new Date(+now + 2 * 60_000) } });
      continue;
    }
    const inside = await prisma.fieldDayTrackingPoint.findMany({ where: {
      sessionId: candidate.sessionId, capturedAt: { gt: candidate.startedAt, lt: candidate.endedAt },
      isMocked: false, accuracy: { gt: 0, lte: FIELD_DAY_POLICY.trustedAccuracyMeters },
    }, take: 1 });
    if (inside.length > 0) {
      await prisma.fieldEvidenceGapCandidate.updateMany({ where: { id: candidate.id, status: 'pending' },
        data: { status: 'recovered', resolvedAt: now } });
      continue;
    }
    const weak = candidate.classification === 'weak_gps_interval';
    const minutes = Math.round(candidate.gapSeconds / 60);
    const alert = await createAlert({
      tenantId: candidate.tenantId,
      sessionId: candidate.sessionId,
      mrId: candidate.mrId,
      dedupeKey: `gap:${candidate.fromSequence}:${candidate.toSequence}`,
      type: weak ? 'weak_gps_interval' : 'tracking_gap',
      severity: 'warning',
      title: weak ? 'Location accuracy was unavailable' : 'Location capture interrupted',
      body: weak
        ? `${candidate.weakPointCount} location fixes were received but were too inaccurate for ${minutes} minutes. Distance across the interval is estimated.`
        : `No usable location evidence is available for ${minutes} minutes. Capture may have stopped or evidence may still be pending upload. Distance across the interval is estimated by road.`,
      confidence: weak ? 0.8 : 1,
      evidence: {
        classification: candidate.classification,
        from: candidate.startedAt,
        to: candidate.endedAt,
        gapSeconds: candidate.gapSeconds,
        weakPointCount: candidate.weakPointCount,
        estimatedMetres: candidate.estimatedMetres,
        reconciliationMinutes: 15,
      },
    });
    const updated = await prisma.fieldEvidenceGapCandidate.updateMany({
      where: { id: candidate.id, status: 'pending' },
      data: { status: 'alerted', alertedAt: now, alertId: alert.id },
    });
    if (updated.count === 0) {
      const resolvedAt = new Date();
      await prisma.$transaction([
        prisma.fieldDayAlert.updateMany({
          where: { id: alert.id, status: { in: ['open', 'acknowledged'] } },
          data: {
            status: 'resolved',
            resolvedAt,
            resolution: 'Automatically resolved: evidence arrived during alert reconciliation.',
          },
        }),
        prisma.notification.updateMany({
          where: { tenantId: candidate.tenantId, sourceType: 'field_day_alert', sourceEntityId: alert.id },
          data: { readAt: resolvedAt },
        }),
        prisma.notification.updateMany({
          where: {
            tenantId: candidate.tenantId,
            sourceType: 'field_day_alert',
            sourceEntityId: alert.id,
            pushStatus: { in: ['pending', 'retry'] },
          },
          data: { pushRequired: false, pushStatus: 'cancelled', pushLastError: 'tracking_gap_recovered' },
        }),
      ]);
    }
    alerted += updated.count;
  }
  return { checked: due.length, alerted };
}

/**
 * Store the road distance for each gap — the straight line when routing fails,
 * so every gap is settled once and the day's figure stops moving.
 */
export async function bridgeGaps(
  tenantId: string,
  sessionId: string,
  gaps: TravelGap[],
  route: typeof roadPathBetween = roadPathBetween,
) {
  let stored = 0;
  for (const gap of gaps) {
    let metres = gap.straightMetres;
    let source: 'road' | 'straight' = 'straight';
    let path: Array<{ lat: number; lng: number }> = [gap.from, gap.to];
    try {
      const road = await route(gap.from, gap.to);
      if (road.distanceMeters > 0 && road.path.length > 1) {
        metres = road.distanceMeters; source = 'road'; path = road.path;
      }
    } catch { /* keep the straight line */ }
    const created = await prisma.travelGapBridge.createMany({
      data: [{ tenantId, sessionId, fromSequence: gap.fromSequence, toSequence: gap.toSequence, metres, source,
        path: path as unknown as Prisma.InputJsonValue }],
      skipDuplicates: true,
    });
    stored += created.count;
  }
  return stored;
}

/**
 * Recompute a day's verified distance from its stored points and bridges.
 *
 * The same calculation an upload runs, without the upload: used once a gap's
 * road distance is stored, and by the recompute script.
 */
export async function recalculateTravel(tenantId: string, sessionId: string) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "FieldDaySession" WHERE id = ${sessionId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const session = await tx.fieldDaySession.findFirst({ where: { id: sessionId, tenantId }, include: { segments: true } });
    if (!session || session.simplifiedTrack !== null) return null;
    const all = await tx.fieldDayTrackingPoint.findMany({ where: { sessionId }, orderBy: { sequence: 'asc' } });
    const policy = snapshottedTravelPolicy(session.trackingPolicy);
    const bridges = await storedGapBridges(tx, sessionId);
    const calculation = verifyTravel(all, session.segments, policy, bridges);
    await tx.fieldDaySession.update({ where: { id: sessionId }, data: { distanceKm: calculation.verifiedMetres / 1000 } });
    for (const segment of session.segments) {
      await tx.fieldDaySegment.update({ where: { id: segment.id }, data: {
        distanceKm: verifyTravel(all.filter(p => p.segmentId === segment.id), [segment], policy, bridges).verifiedMetres / 1000,
      } });
    }
    return calculation;
  }, { timeout: 30000 });
}

/**
 * The tracking alerts, raised from the upload the app actually uses.
 *
 * They used to live only in the `/heartbeats` path, which the app stopped
 * calling, so a mocked location, an impossible jump or a long silence during a
 * field day reached nobody. One alert per kind per day (per gap for silences),
 * so a phone stuck on a fake-GPS app does not flood the manager.
 */
async function raiseEvidenceAlerts(tenantId: string, mrId: string, sessionId: string, followUp: FollowUp) {
  // Tracking/accuracy gaps are reconciled durably for 15 minutes above. Only
  // hard integrity evidence remains immediate here.
  if (followUp.mockedSequences.length) {
    await createAlert({ tenantId, sessionId, mrId, dedupeKey: 'mock_location', type: 'location_integrity',
      severity: 'critical', title: 'Location verification failed',
      body: 'The phone reported a fake (mock) location during the field day.',
      confidence: 1, evidence: { sequences: followUp.mockedSequences } });
  }
  if (followUp.implausibleSequences.length) {
    await createAlert({ tenantId, sessionId, mrId, dedupeKey: 'implausible_speed', type: 'movement_integrity',
      severity: 'high', title: 'Implausible movement detected',
      body: 'Two location points imply a speed no vehicle on the road reaches.',
      confidence: 0.95, evidence: { sequences: followUp.implausibleSequences } });
  }
}
