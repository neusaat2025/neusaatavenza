import { isTransportDiagnostic } from "./field-transport-policy.js";
import type { FieldTransportPolicy } from "./field-transport-policy.js";
import { fieldTrackingIntervals } from "./field-tracking-policy.js";
import { Prisma } from "@prisma/client";
import { reconcileVisitStops } from "./visit-stop-reconciliation.service.js";
import { prisma } from "../db.js";
import { bumpLiveVersion } from "../lib/live-cache.js";
import { openDayDcr } from "./daily-dcr.service.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";
import { TRAVEL_POLICY } from "./payroll/verified-travel.js";
import { assertDeviceIntegrity } from "./device-integrity.service.js";
import { approvedWorkdayPlan } from "./payroll/approved-workday-plan.js";

export const FIELD_DAY_POLICY = {
  ...fieldTrackingIntervals(),
  flushIntervalSeconds: fieldTrackingIntervals().uploadIntervalSeconds,
  maxBatchSize: 100,
  trustedAccuracyMeters: 100,
  checkpointRadiusMeters: 300,
  trackingGapWarningSeconds: 600,
  maximumSpeedKmh: 200,
  /**
   * How stale a fix may be and still count as trusted. Generous, because a
   * batch flushed after a tunnel legitimately carries older captures.
   */
  maxEvidenceAgeSeconds: 300,
  /**
   * How far *ahead* of server time a device clock may be. Deliberately much
   * tighter than the backward window: a fix cannot legitimately be captured in
   * the future, so any forward skew is either a misconfigured clock or an
   * attempt to extend a session.
   */
  maxClockSkewAheadSeconds: 60,
} as const;

type Evidence = {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: string | Date;
  speed?: number | null;
  heading?: number | null;
  battery?: number | null;
  isMocked?: boolean;
  vpnActive?: boolean;
  vpnDetectionSupported?: boolean;
  deviceEvidence?: Record<string, unknown> | null;
};

export class FieldDayActionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown>,
    public readonly statusCode = 422,
  ) {
    super(message);
    this.name = "FieldDayActionError";
  }
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

export function workDateFor(date = new Date(), timezone = "Asia/Kolkata"): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "01";
  return new Date(`${get("year")}-${get("month")}-${get("day")}T00:00:00.000Z`);
}

export function fieldDayDistanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function evaluateCheckpointProximity(
  measuredDistanceMeters: number,
  accuracyMeters: number,
  radiusMeters: number,
) {
  const effectiveDistanceMeters = Math.max(0, measuredDistanceMeters - accuracyMeters);
  return {
    measuredDistanceMeters,
    effectiveDistanceMeters,
    radiusMeters,
    accuracyMeters,
    outside: effectiveDistanceMeters > radiusMeters,
  };
}

/**
 * Whether a fix is good enough to move the trusted-evidence watermark.
 *
 * The age test used to be `Math.abs(now - capturedAt) <= 5 min`, which treats a
 * clock running *four minutes fast* exactly like one running four minutes slow.
 * A device clock is user-controlled, and `effectiveCheckoutAt` is derived from
 * the trusted watermark — so forward skew was a way to extend a recorded day.
 * The window is now asymmetric: generous backwards (a batch flushed after a
 * tunnel carries genuinely old captures), tight forwards.
 */
export function isTrustedFieldEvidence(evidence: Evidence, now = new Date()): boolean {
  const capturedAt = new Date(evidence.capturedAt);
  if (Number.isNaN(capturedAt.getTime())) return false;

  const skewMs = now.getTime() - capturedAt.getTime();
  const withinWindow =
    skewMs <= FIELD_DAY_POLICY.maxEvidenceAgeSeconds * 1000
    && skewMs >= -FIELD_DAY_POLICY.maxClockSkewAheadSeconds * 1000;

  return !evidence.isMocked
    && evidence.accuracy > 0
    && evidence.accuracy <= FIELD_DAY_POLICY.trustedAccuracyMeters
    && withinWindow;
}

/**
 * Confirm a selfie/photo id actually refers to a verified capture belonging to
 * this rep, taken recently.
 *
 * `start()` has always validated its `selfieId` this way, but `stopAction`'s
 * `photoVerificationId` and `checkout`'s `endSelfieId` were stored verbatim —
 * never looked up, never checked for ownership, tenant, verification or age. A
 * client could satisfy "a checkpoint photo is required" with any string.
 */
async function assertUsableSelfie(
  selfieId: string,
  tenantId: string,
  mrId: string,
  label: string,
  maxAgeMs = 30 * 60_000,
): Promise<void> {
  const selfie = await prisma.selfieVerification.findFirst({
    where: {
      id: selfieId,
      tenantId,
      mrId,
      verified: true,
      capturedAt: { gte: new Date(Date.now() - maxAgeMs) },
    },
    select: { id: true },
  });
  if (!selfie) {
    throw Object.assign(new Error(`A recent verified ${label} is required.`), { statusCode: 422 });
  }
}

export async function createAlert(input: {
  tenantId: string;
  sessionId: string;
  mrId: string;
  dedupeKey: string;
  type: string;
  severity: "info" | "warning" | "high" | "critical";
  title: string;
  body: string;
  confidence: number;
  evidence: unknown;
  eventId?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const alert = await tx.fieldDayAlert.upsert({
      where: { sessionId_dedupeKey: { sessionId: input.sessionId, dedupeKey: input.dedupeKey } },
      update: { evidence: json(input.evidence), confidence: input.confidence, updatedAt: new Date() },
      create: { ...input, evidence: json(input.evidence) },
    });
    const session = await tx.fieldDaySession.findFirst({where:{id:input.sessionId,tenantId:input.tenantId},select:{transportPolicy:true}});
    const technical = isTransportDiagnostic(session?.transportPolicy,input.type);
    const recipients = await resolveNotificationRecipients({
      tenantId: input.tenantId,
      subjectUserId: input.mrId,
      includeDirectManager: !technical,
      administrators: technical ? "always" : "fallback",
      db: tx,
    });
    // Every checkpoint deviation is actionable even when its distance band is
    // only a warning. Keep lower-severity tracking/device observations inbox-only.
    const pushRequired = !technical && (input.type === "route_deviation" || input.severity === "high" || input.severity === "critical");
    for (const userId of recipients) {
      const directManager = await tx.user.findFirst({
        where: { id: input.mrId, tenantId: input.tenantId, managerId: userId },
        select: { id: true },
      });
      await createInboxNotification({
        tenantId: input.tenantId,
        userId,
        type: "field_day_alert",
        category: technical ? "system" : "manager",
        severity: input.severity,
        title: input.title,
        body: input.body,
        deepLink: `/field-days?session=${encodeURIComponent(input.sessionId)}&alert=${encodeURIComponent(alert.id)}`,
        sourceType: "field_day_alert",
        sourceEntityId: alert.id,
        dedupeKey: `field-day-alert:${alert.id}`,
        pushRequired,
        subjectUserId: input.mrId,
        recipientBasis: directManager ? "direct_manager" : "admin_resolution",
      }, tx);
    }
    return alert;
  });
}

/**
 * Developer options on the rep's phone → a warning in the manager's queue.
 *
 * Not proof of anything — plenty of honest phones have it on — but it is what a
 * fake-location app needs, so the manager should know. Until now the phone sent
 * `devModeEnabled` at day start and the server stored it without reading it,
 * and a visit's +30 fraud points alone stay below every action band. One alert
 * per day: a second check-in the same day does not repeat it. No strike, no
 * block.
 */
export async function warnIfDeveloperMode(input: {
  tenantId: string; mrId: string; sessionId: string; evidence: { deviceEvidence?: Record<string, unknown> | null };
}) {
  const alerts = [];
  if (input.evidence.deviceEvidence?.devModeEnabled === true) alerts.push(createAlert({
      tenantId: input.tenantId, sessionId: input.sessionId, mrId: input.mrId,
      dedupeKey: "developer_mode", type: "device_integrity", severity: "warning",
      title: "Developer options are on",
      body: "The representative's phone has Developer options enabled. Review the device integrity evidence.",
      confidence: 0.6, evidence: { devModeEnabled: true, platform: input.evidence.deviceEvidence?.platform ?? null },
    }));
  if (input.evidence.deviceEvidence?.mockPackageInstalled === true) alerts.push(createAlert({
      tenantId: input.tenantId, sessionId: input.sessionId, mrId: input.mrId,
      dedupeKey: "mock_location_app_installed", type: "device_integrity", severity: "warning",
      title: "Mock-location app is installed",
      body: "A known mock-location application is installed. This is a review warning; verified OS mock locations remain blocked.",
      confidence: 0.65, evidence: { mockPackageInstalled: true, platform: input.evidence.deviceEvidence?.platform ?? null },
    }));
  const reviewSignals = [
    input.evidence.deviceEvidence?.rootDetected === true ? "root detected" : null,
    input.evidence.deviceEvidence?.emulatorDetected === true ? "emulator detected" : null,
    input.evidence.deviceEvidence?.appAttestationAvailable === false ? "app attestation unavailable" : null,
    input.evidence.deviceEvidence?.appAttestationPassed === false ? "app attestation failed" : null,
  ].filter((value): value is string => value !== null);
  if (reviewSignals.length) alerts.push(createAlert({
    tenantId: input.tenantId, sessionId: input.sessionId, mrId: input.mrId,
    dedupeKey: "device_trust_review", type: "device_integrity", severity: "warning",
    title: "Device integrity needs review",
    body: `Review-only device signals: ${reviewSignals.join(", ")}.`,
    confidence: 0.55, evidence: { signals: reviewSignals, platform: input.evidence.deviceEvidence?.platform ?? null },
  }));
  if (!alerts.length) return null;
  await Promise.all(alerts);
  return true;
}

/**
 * The day's stops as approved, for the field-day session snapshot.
 *
 * The session used to be snapshotted from `Route`, whose waypoints are
 * doctor-only — `RouteWaypoint.doctorId` is non-nullable. So a rep whose plan
 * held two doctors and two chemists checked in with a session that knew about
 * the doctors alone. The route on screen showed four stops; two of them had no
 * session row, so they had no Arrive action and the day could not progress past
 * them.
 *
 * The approved tour plan carries all four client types, so it is read first.
 * `Route` stays the fallback for a day that has no plan.
 */
async function planSnapshotStops(tenantId: string, mrId: string, workDate: Date) {
  const approved = await prisma.$transaction(tx => approvedWorkdayPlan(tx, tenantId, mrId, workDate));
  const day = "snapshotDay" in approved ? approved.snapshotDay : null;
  if (!day) return { approved: false as const, workType: null, approvedRevisionId: null, stops: [] as Array<Record<string, unknown>> };

  if (day.stops) {
    return { approved: true as const, workType: day.workType,
      approvedRevisionId: "approvedRevisionId" in approved ? approved.approvedRevisionId : null,
      stops: day.stops.map((stop, index) => ({ sourceStopId: `${stop.entityType}:${stop.entityId}`,
        entityType: stop.entityType, entityId: stop.entityId, name: stop.name, order: index,
        lat: stop.latitude, lng: stop.longitude, geofenceRadiusMeters: stop.geofenceRadiusMeters })) };
  }

  const pick = { id: true, name: true, latitude: true, longitude: true, geofenceRadiusMeters: true } as const;
  const [docs, chems, stocks, farms] = await Promise.all([
    day.doctorIds.length ? prisma.doctor.findMany({ where: { id: { in: day.doctorIds } }, select: pick }) : [],
    day.chemistIds.length ? prisma.chemist.findMany({ where: { id: { in: day.chemistIds } }, select: pick }) : [],
    day.stockistIds.length ? prisma.stockist.findMany({ where: { id: { in: day.stockistIds } }, select: pick }) : [],
    day.farmIds.length ? prisma.farm.findMany({ where: { id: { in: day.farmIds } }, select: pick }) : [],
  ]);

  type Row = { id: string; name: string; latitude: number | null; longitude: number | null; geofenceRadiusMeters: number | null };
  const all: Array<{ type: string; row: Row }> = [
    ...docs.map((r) => ({ type: "doctor", row: r as Row })),
    ...chems.map((r) => ({ type: "chemist", row: r as Row })),
    ...stocks.map((r) => ({ type: "stockist", row: r as Row })),
    ...farms.map((r) => ({ type: "farm", row: r as Row })),
  ];
  const stops = all.map((entry, index) => ({
    sourceStopId: `${entry.type}:${entry.row.id}`,
    entityType: entry.type,
    entityId: entry.row.id,
    name: entry.row.name,
    order: index,
    lat: entry.row.latitude,
    lng: entry.row.longitude,
    geofenceRadiusMeters: entry.row.geofenceRadiusMeters ?? 300,
  }));
  return { approved: true as const, workType: day.workType,
    approvedRevisionId: "approvedRevisionId" in approved ? approved.approvedRevisionId : null, stops };
}

async function routeSnapshot(tenantId: string, mrId: string, workDate: Date) {
  const planned = await planSnapshotStops(tenantId, mrId, workDate);
  if (planned.approved) {
    return {
      route: null,
      snapshot: {
        source: "tour_plan",
        date: workDate.toISOString(),
        workType: planned.workType,
        approvedRevisionId: planned.approvedRevisionId,
        stops: planned.stops,
      },
    };
  }
  return { route: null, snapshot: { source: "none", workType: null, approvedRevisionId: null, stops: [] as unknown[] } };
}

const sessionInclude = {
  stops: { orderBy: { order: "asc" as const } },
  alerts: { where: { status: { in: ["open", "acknowledged"] } }, orderBy: { createdAt: "desc" as const } },
  segments: { orderBy: { sequence: "asc" as const } },
} satisfies Prisma.FieldDaySessionInclude;

/**
 * A field day's lifecycle.
 *
 * `active` and `paused` are both *open* days — the rep can check in again from
 * either. The difference is only whether tracking is running right now, which
 * is what managers and the mobile status card need to distinguish. A day
 * becomes terminal only at the local-day boundary, never at a checkout: there
 * is no way to know at 13:05 whether a rep is done or at lunch.
 */
export type FieldDayStatus = "active" | "paused" | "completed" | "auto_closed";

/** Days a rep may still check into. */
const RESUMABLE_STATUSES = ["active", "paused", "completed"] as const;

type SegmentTotals = {
  workedMinutes: number;
  distanceKm: number;
  segmentCount: number;
  openSegmentId: string | null;
};

/**
 * Day-level rollups derived from the segments.
 *
 * Worked time is the sum of each segment's own span, so a two-hour lunch break
 * between check-out and check-in is genuinely excluded — the old model, which
 * had only `startedAt` and `endedAt`, counted it as work.
 */
export function summariseSegments(
  segments: Array<{
    id: string;
    status: string;
    startedAt: Date;
    endedAt: Date | null;
    effectiveEndAt: Date | null;
    distanceKm: number;
  }>,
  now = new Date(),
): SegmentTotals {
  let workedMs = 0;
  let distanceKm = 0;
  let openSegmentId: string | null = null;
  for (const segment of segments) {
    const end = segment.effectiveEndAt ?? segment.endedAt ?? (segment.status === "active" ? now : segment.startedAt);
    workedMs += Math.max(0, end.getTime() - segment.startedAt.getTime());
    distanceKm += segment.distanceKm;
    if (segment.status === "active") openSegmentId = segment.id;
  }
  return {
    workedMinutes: Math.round(workedMs / 60_000),
    distanceKm: Math.round(distanceKm * 100) / 100,
    segmentCount: segments.length,
    openSegmentId,
  };
}

export class FieldDayService {
  static async today(tenantId: string, mrId: string, timezone = "Asia/Kolkata") {
    return prisma.fieldDaySession.findUnique({
      where: { tenantId_mrId_workDate: { tenantId, mrId, workDate: workDateFor(new Date(), timezone) } },
      include: sessionInclude,
    });
  }

  /** The segment currently accepting location evidence, if any. */
  static async openSegment(sessionId: string) {
    return prisma.fieldDaySegment.findFirst({
      where: { sessionId, status: "active" },
      orderBy: { sequence: "desc" },
    });
  }

  static async start(input: {
    transportPolicy?: FieldTransportPolicy;
    tenantId: string;
    mrId: string;
    timezone: string;
    clientMutationId: string;
    clientSessionId?: string;
    selfieId: string;
    deviceId?: string;
    verificationState?: string;
    evidence: Evidence;
  }) {
    /**
     * Replay protection now lives on the segment, not the session: with several
     * check-ins a day the session's own `startClientMutationId` only ever
     * identifies the first one, so a retried second check-in would have created
     * a duplicate segment.
     */
    const replaySegment = await prisma.fieldDaySegment.findUnique({
      where: { startClientMutationId: input.clientMutationId },
      select: { sessionId: true, tenantId: true, mrId: true },
    });
    if (replaySegment) {
      if (replaySegment.tenantId !== input.tenantId || replaySegment.mrId !== input.mrId) {
        throw Object.assign(new Error("Check-in mutation belongs to another account."), { statusCode: 409 });
      }
      return prisma.fieldDaySession.findUniqueOrThrow({
        where: { id: replaySegment.sessionId },
        include: sessionInclude,
      });
    }

    const workDate = workDateFor(new Date(input.evidence.capturedAt), input.timezone);
    const existing = await prisma.fieldDaySession.findUnique({
      where: { tenantId_mrId_workDate: { tenantId: input.tenantId, mrId: input.mrId, workDate } },
      include: sessionInclude,
    });

    /**
     * A day already exists. Either the rep is already checked in — in which
     * case this is a duplicate tap and the existing state is the answer — or
     * they checked out earlier and are resuming, which opens a fresh segment
     * on the same day so stop progress and the planned route survive.
     */
    if (existing) {
      if (existing.segments.some((segment) => segment.status === "active")) return existing;
      if (!RESUMABLE_STATUSES.includes(existing.status as (typeof RESUMABLE_STATUSES)[number])) {
        throw Object.assign(
          new Error("This field day was closed for review and cannot be resumed."),
          { statusCode: 409 },
        );
      }
      return FieldDayService.resume({ ...input, session: existing });
    }

    const selfie = await prisma.selfieVerification.findFirst({
      where: {
        id: input.selfieId,
        tenantId: input.tenantId,
        mrId: input.mrId,
        verified: true,
        capturedAt: { gte: new Date(Date.now() - 30 * 60_000) },
      },
    });
    if (!selfie) throw Object.assign(new Error("A recent verified selfie is required."), { statusCode: 422 });
    await assertDeviceIntegrity({ tenantId: input.tenantId, userId: input.mrId, action: "field-day check-in", evidence: input.evidence });

    const planned = await routeSnapshot(input.tenantId, input.mrId, workDate);
    if (planned.snapshot.source !== "tour_plan") {
      throw new FieldDayActionError("NO_APPROVED_PLAN", "No approved plan exists for this workday.", {} , 409);
    }
    if (["leave", "holiday"].includes(String(planned.snapshot.workType))) {
      throw new FieldDayActionError("ATTENDANCE_NOT_REQUIRED", "Attendance is not required for approved leave or holiday.", {}, 409);
    }
    const trusted = isTrustedFieldEvidence(input.evidence);
    const snapshotStops = (planned.snapshot.stops as Array<Record<string, unknown>>);
    const session = await prisma.$transaction(async (tx) => {
      const created = await tx.fieldDaySession.create({
        data: {
          ...(input.clientSessionId ? { id: input.clientSessionId } : {}),
          tenantId: input.tenantId,
          mrId: input.mrId,
          workDate,
          timezone: input.timezone,
          verificationState: input.verificationState ?? "verified",
          routeSnapshot: json(planned.snapshot),
          trackingPolicy: json({ ...FIELD_DAY_POLICY, travel: TRAVEL_POLICY }),
          ...(input.transportPolicy ? {transportPolicy: json(input.transportPolicy)} : {}),
          startedAt: new Date(input.evidence.capturedAt),
          lastEvidenceAt: new Date(input.evidence.capturedAt),
          lastEvidenceReceivedAt: new Date(),
          lastTrustedEvidenceAt: trusted ? new Date(input.evidence.capturedAt) : null,
          startLat: input.evidence.lat,
          startLng: input.evidence.lng,
          startAccuracy: input.evidence.accuracy,
          startSelfieId: input.selfieId,
          deviceId: input.deviceId,
          deviceEvidence: json(input.evidence.deviceEvidence),
          // Judged on whether the day has planned stops, not on whether a
          // `Route` row exists. Stops now come from the approved tour plan,
          // which is more authoritative than a materialised route — keying off
          // `planned.route` would flag every planned day as unplanned.
          requiresReview: !trusted,
          reviewReason: !trusted
              ? "start_location_low_confidence"
              : null,
          startClientMutationId: input.clientMutationId,
          segments: {
            create: {
              tenantId: input.tenantId,
              mrId: input.mrId,
              sequence: 1,
              status: "active",
              startedAt: new Date(input.evidence.capturedAt),
              startLat: input.evidence.lat,
              startLng: input.evidence.lng,
              startAccuracy: input.evidence.accuracy,
              startSelfieId: input.selfieId,
              deviceId: input.deviceId,
              firstSequence: 0,
              lastEvidenceAt: new Date(input.evidence.capturedAt),
              lastTrustedEvidenceAt: trusted ? new Date(input.evidence.capturedAt) : null,
              startClientMutationId: input.clientMutationId,
            },
          },
          stops: {
            create: snapshotStops.map((stop, index) => ({
              sourceStopId: stop.sourceStopId as string | undefined,
              entityType: String(stop.entityType ?? "doctor"),
              entityId: stop.entityId as string | undefined,
              name: String(stop.name ?? `Stop ${index + 1}`),
              order: Number(stop.order ?? index),
              plannedLat: typeof stop.lat === "number" ? stop.lat : null,
              plannedLng: typeof stop.lng === "number" ? stop.lng : null,
              geofenceMeters: typeof stop.geofenceRadiusMeters === "number" ? stop.geofenceRadiusMeters : 300,
            })),
          },
          events: {
            create: {
              type: "start",
              clientMutationId: input.clientMutationId,
              occurredAt: new Date(input.evidence.capturedAt),
              trusted,
              payload: json({ evidence: input.evidence, selfieId: input.selfieId }),
            },
          },
        },
      });
      // A DCR is a field-call report. Office, meeting, training and travel
      // days use their verified attendance record plus the completed activity
      // confirmation; opening a zero-call DCR for them created a misleading
      // second approval workflow.
      if (planned.snapshot.workType === 'field') {
        await openDayDcr(tx, { tenantId: input.tenantId, repId: input.mrId, date: workDate });
      }
      await reconcileVisitStops(tx, input.tenantId, input.mrId, workDate);
      return created;
    });

    // The manager's live map is cached per tenant; without this the rep who
    // just checked in stays invisible until the TTL lapses.
    await bumpLiveVersion(input.tenantId);
    return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: session.id }, include: sessionInclude });
  }

  /**
   * Check in again on a day that is already open.
   *
   * Deliberately *not* a cheaper path than the first check-in: a resume opens a
   * new tracking window and produces new distance and duration, so it demands
   * the same fresh verified selfie and the same unmocked fix. The one thing it
   * does not redo is the route snapshot — the day's stops and their progress
   * carry across, which is the whole reason segments hang off the session
   * rather than replacing it.
   */
  private static async resume(input: {
    tenantId: string;
    mrId: string;
    clientMutationId: string;
    selfieId: string;
    deviceId?: string;
    evidence: Evidence;
    session: { id: string; status: string; requiresReview: boolean; reviewReason: string | null };
  }) {
    const selfie = await prisma.selfieVerification.findFirst({
      where: {
        id: input.selfieId,
        tenantId: input.tenantId,
        mrId: input.mrId,
        verified: true,
        capturedAt: { gte: new Date(Date.now() - 30 * 60_000) },
      },
      select: { id: true },
    });
    if (!selfie) throw Object.assign(new Error("A recent verified selfie is required."), { statusCode: 422 });
    await assertDeviceIntegrity({ tenantId: input.tenantId, userId: input.mrId, action: "field-day resume", evidence: input.evidence, entityId: input.session.id });

    const trusted = isTrustedFieldEvidence(input.evidence);
    const at = new Date(input.evidence.capturedAt);
    const [lastSegment, session] = await Promise.all([
      prisma.fieldDaySegment.findFirst({ where: { sessionId: input.session.id }, orderBy: { sequence: "desc" } }),
      prisma.fieldDaySession.findUniqueOrThrow({ where: { id: input.session.id }, select: { lastSequence: true } }),
    ]);
    const sequence = (lastSegment?.sequence ?? 0) + 1;

    await prisma.$transaction(async (tx) => {
      await tx.fieldDaySegment.create({
        data: {
          tenantId: input.tenantId,
          mrId: input.mrId,
          sessionId: input.session.id,
          sequence,
          status: "active",
          startedAt: at,
          startLat: input.evidence.lat,
          startLng: input.evidence.lng,
          startAccuracy: input.evidence.accuracy,
          startSelfieId: input.selfieId,
          deviceId: input.deviceId,
          // Points keep counting up across the whole day, so the device never
          // has to renumber after a resume.
          firstSequence: session.lastSequence,
          lastSequence: session.lastSequence,
          lastEvidenceAt: at,
          lastTrustedEvidenceAt: trusted ? at : null,
          startClientMutationId: input.clientMutationId,
        },
      });
      await tx.fieldDayEvent.create({
        data: {
          sessionId: input.session.id,
          type: "resume",
          clientMutationId: input.clientMutationId,
          occurredAt: at,
          trusted,
          payload: json({ evidence: input.evidence, selfieId: input.selfieId, sequence }),
        },
      });
      await tx.fieldDaySession.update({
        where: { id: input.session.id },
        data: {
          status: "active",
          // The day is open again, so the previous checkout is no longer the
          // end of it. Cleared rather than left stale, which would have made
          // `/tracking/live` report a rep as finished while they were driving.
          endedAt: null,
          effectiveCheckoutAt: null,
          checkoutClientMutationId: null,
          lastEvidenceAt: at,
          lastEvidenceReceivedAt: new Date(),
          ...(trusted ? { lastTrustedEvidenceAt: at } : {}),
          trackingHealth: trusted ? "healthy" : "review",
          ...(trusted ? {} : { requiresReview: true, reviewReason: input.session.reviewReason ?? "resume_location_low_confidence" }),
        },
      });
    });

    return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: input.session.id }, include: sessionInclude });
  }

  static async addHeartbeats(sessionId: string, tenantId: string, mrId: string, points: Array<Evidence & { sequence: number }>) {
    const session = await prisma.fieldDaySession.findFirst({ where: { id: sessionId, tenantId, mrId } });
    if (!session) throw Object.assign(new Error("Field day not found."), { statusCode: 404 });

    /**
     * Location is only ever recorded inside an open check-in.
     *
     * The session status is no longer sufficient on its own — a `paused` day is
     * still open and can be resumed — so the real gate is whether a segment is
     * accepting evidence. A device that keeps flushing after the rep checked
     * out (a queued batch, a service the OS has not killed yet) is refused
     * here, which is what makes "no tracking while checked out" true rather
     * than merely intended.
     */
    const segment = await FieldDayService.openSegment(sessionId);
    if (!segment) {
      throw Object.assign(new Error("You are checked out. Check in again to resume tracking."), { statusCode: 409 });
    }

    const ordered = [...points].sort((a, b) => a.sequence - b.sequence);
    /**
     * Scoped to the segment, not the session. Anchoring to the previous
     * segment's last point would draw a straight line across the break, add its
     * length to the day's distance, and raise a bogus tracking-gap alert for
     * every lunch hour.
     */
    const previous = await prisma.fieldDayTrackingPoint.findFirst({
      where: { segmentId: segment.id },
      orderBy: { sequence: "desc" },
    });
    // Only the fields the distance/gap maths and the live-position upsert need,
    // so a stored row and a not-yet-inserted row are interchangeable here.
    type PriorPoint = {
      sequence: number; lat: number; lng: number; accuracy: number;
      speed: number | null; heading: number | null; battery: number | null; capturedAt: Date;
    };
    let prior: PriorPoint | null = previous;
    let distanceM = 0;
    let accepted = 0;
    let lastTrusted = session.lastTrustedEvidenceAt;
    let lastEvidence = session.lastEvidenceAt;
    let maximumSequence = session.lastSequence;

    /**
     * Rows are built first and inserted once. This used to issue one
     * `prisma.create` per point inside the loop — up to 100 sequential round
     * trips for a single heartbeat request, on the hottest write path in the
     * product. `skipDuplicates` preserves the previous `.catch(() => null)`
     * behaviour against the `(sessionId, sequence)` unique constraint, which is
     * what makes replay safe.
     */
    const rows: Prisma.FieldDayTrackingPointCreateManyInput[] = [];
    const alerts: Array<() => Promise<unknown>> = [];

    for (const point of ordered) {
      if (point.sequence <= session.lastSequence || point.sequence <= maximumSequence) continue;
      const capturedAt = new Date(point.capturedAt);
      if (Number.isNaN(capturedAt.getTime())) continue;
      const trusted = isTrustedFieldEvidence(point);
      const created = {
        sessionId, segmentId: segment.id, sequence: point.sequence, lat: point.lat, lng: point.lng,
        accuracy: point.accuracy, speed: point.speed ?? null, heading: point.heading ?? null,
        battery: point.battery == null ? null : Math.round(point.battery),
        isMocked: point.isMocked ?? false, capturedAt, trusted,
      };
      rows.push(created);
      accepted++;
      maximumSequence = point.sequence;
      lastEvidence = capturedAt;
      if (trusted) lastTrusted = capturedAt;
      if (prior) {
        const segment = fieldDayDistanceMeters({ lat: prior.lat, lng: prior.lng }, point);
        if (segment < 5_000) distanceM += segment;
        const gapSeconds = (capturedAt.getTime() - prior.capturedAt.getTime()) / 1000;
        const priorSequence = prior.sequence;
        const priorCapturedAt = prior.capturedAt;
        if (gapSeconds > FIELD_DAY_POLICY.trackingGapWarningSeconds) alerts.push(() => createAlert({
          tenantId, sessionId, mrId, dedupeKey: `gap:${priorSequence}:${point.sequence}`,
          type: "tracking_gap", severity: "warning", title: "Location tracking gap",
          body: `No field-day evidence was received for ${Math.round(gapSeconds / 60)} minutes.`,
          confidence: 1, evidence: { from: priorCapturedAt, to: capturedAt, gapSeconds },
        }));
      }
      if (point.isMocked) alerts.push(() => createAlert({
        tenantId, sessionId, mrId, dedupeKey: `mock:${point.sequence}`, type: "location_integrity",
        severity: "critical", title: "Location verification failed",
        body: "The device reported a mock location during the active field day.",
        confidence: 1, evidence: point,
      }));
      const speedKmh = Math.abs(point.speed ?? 0) * 3.6;
      if (speedKmh > FIELD_DAY_POLICY.maximumSpeedKmh) alerts.push(() => createAlert({
        tenantId, sessionId, mrId, dedupeKey: `speed:${point.sequence}`, type: "movement_integrity",
        severity: "high", title: "Implausible movement detected",
        body: "A location sample reported movement above the supported threshold.",
        confidence: 0.95, evidence: { sequence: point.sequence, speedKmh },
      }));
      prior = created;
    }

    if (rows.length) {
      await prisma.fieldDayTrackingPoint.createMany({ data: rows, skipDuplicates: true });
    }
    // Alerts are upserts on `(sessionId, dedupeKey)`, so ordering does not
    // matter and they can go out together rather than serially inside the loop.
    if (alerts.length) await Promise.all(alerts.map((run) => run()));

    await prisma.$transaction([
      prisma.fieldDaySession.update({
        where: { id: sessionId },
        data: {
          lastSequence: maximumSequence,
          lastEvidenceAt: lastEvidence,
          lastTrustedEvidenceAt: lastTrusted,
          distanceKm: { increment: distanceM / 1000 },
          trackingHealth: lastTrusted ? "healthy" : "review",
        },
      }),
      // The same numbers per segment, so each leg reports its own distance and
      // the day's total stays the sum of its parts. Only when something was
      // actually accepted — otherwise the watermarks above, which are seeded
      // from the *session*, would copy a previous segment's timestamps onto
      // this one.
      ...(accepted > 0 ? [prisma.fieldDaySegment.update({
        where: { id: segment.id },
        data: {
          lastSequence: maximumSequence,
          lastEvidenceAt: lastEvidence,
          lastTrustedEvidenceAt: lastTrusted,
          distanceKm: { increment: distanceM / 1000 },
        },
      })] : []),
      ...(prior ? [prisma.repCurrentLocation.upsert({
        where: { mrId },
        update: { lat: prior.lat, lng: prior.lng, accuracy: prior.accuracy, speed: prior.speed, heading: prior.heading, battery: prior.battery, lastSeen: prior.capturedAt },
        create: { tenantId, mrId, lat: prior.lat, lng: prior.lng, accuracy: prior.accuracy, speed: prior.speed, heading: prior.heading, battery: prior.battery, lastSeen: prior.capturedAt },
      })] : []),
    ]);
    return { accepted, acceptedSequence: maximumSequence, serverTime: new Date().toISOString() };
  }

  static async stopAction(input: {
    tenantId: string; mrId: string; sessionId: string; stopId: string;
    action: "arrive" | "check-in" | "complete" | "skip";
    clientMutationId: string; occurredAt: string; evidence?: Evidence;
    photoVerificationId?: string; deviationReason?: string; meetingOutcome?: unknown;
    visitId?: string; dcrId?: string;
  }) {
    const session = await prisma.fieldDaySession.findFirst({ where: { id: input.sessionId, tenantId: input.tenantId, mrId: input.mrId } });
    if (!session) throw Object.assign(new Error("Field day not found."), { statusCode: 404 });
    // Stop work belongs inside a check-in. A `paused` day says the rep is
    // checked out, so the fix is to check in again rather than to reopen a
    // finished day.
    if (session.status !== "active") {
      throw Object.assign(
        new Error(session.status === "paused"
          ? "You are checked out. Check in again to record this stop."
          : "Field day is no longer active."),
        { statusCode: 409 },
      );
    }
    const existingEvent = await prisma.fieldDayEvent.findUnique({
      where: { sessionId_clientMutationId: { sessionId: input.sessionId, clientMutationId: input.clientMutationId } },
    });
    const stop = await prisma.fieldDayStop.findFirst({ where: { id: input.stopId, sessionId: input.sessionId } });
    if (!stop) throw Object.assign(new Error("Field-day stop not found."), { statusCode: 404 });
    if (existingEvent) return stop;
    // Any action that carries evidence must carry *honest* evidence. This used
    // to cover only check-in and complete, so `arrive` — which sets the stop's
    // actual coordinates and moves the trusted-evidence watermark — accepted a
    // mocked fix.
    if (!input.evidence) {
      throw new FieldDayActionError(
        "location_evidence_required",
        "A fresh precise location is required for this stop.",
        {},
      );
    }
    await assertDeviceIntegrity({ tenantId: input.tenantId, userId: input.mrId, action: `field-day stop ${input.action}`, evidence: input.evidence, entityId: input.sessionId });
    const tenant = await prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { settings: true } });
    const simplified = (tenant?.settings as Record<string, unknown> | null)?.simplifiedFieldWorkflow === true;
    if (input.action === "check-in" && !simplified) {
      if (!input.photoVerificationId) {
        throw Object.assign(new Error("A checkpoint photo is required."), { statusCode: 422 });
      }
      // The id used to be stored verbatim — never looked up, so a client could
      // send any string and satisfy the "photo required" rule without ever
      // taking one.
      await assertUsableSelfie(input.photoVerificationId, input.tenantId, input.mrId, "checkpoint photo");
    }
    const at = new Date(input.occurredAt);
    if (input.action !== "skip" && input.evidence && input.evidence.accuracy > FIELD_DAY_POLICY.trustedAccuracyMeters) {
      throw new FieldDayActionError(
        "location_accuracy_low",
        "Location accuracy is too low. Move somewhere with a clearer view of the sky and retry.",
        {
          accuracyMeters: input.evidence.accuracy,
          maximumAccuracyMeters: FIELD_DAY_POLICY.trustedAccuracyMeters,
        },
      );
    }
    // Stop actions may be replayed after an offline period. Their evidence is
    // fresh relative to the recorded action time, not necessarily relative to
    // the later replay time.
    const trusted = input.evidence ? isTrustedFieldEvidence(input.evidence, at) : false;
    if (input.action !== "skip" && !trusted) {
      throw new FieldDayActionError(
        "location_evidence_invalid",
        "A fresh precise location is required. Refresh your location and retry.",
        { maximumAccuracyMeters: FIELD_DAY_POLICY.trustedAccuracyMeters },
      );
    }
    const distance = input.evidence && stop.plannedLat != null && stop.plannedLng != null
      ? fieldDayDistanceMeters({ lat: stop.plannedLat, lng: stop.plannedLng }, input.evidence)
      : null;
    const proximity = distance != null && input.evidence
      ? evaluateCheckpointProximity(distance, input.evidence.accuracy, stop.geofenceMeters)
      : null;
    const effectiveDistance = proximity?.effectiveDistanceMeters ?? null;
    const deviated = proximity?.outside ?? false;
    if (deviated && !input.deviationReason) {
      throw new FieldDayActionError(
        "outside_checkpoint",
        "A reason is required outside the checkpoint area.",
        {
          measuredDistanceMeters: distance,
          effectiveDistanceMeters: effectiveDistance,
          radiusMeters: stop.geofenceMeters,
          accuracyMeters: input.evidence?.accuracy,
        },
      );
    }
    const status = input.action === "arrive" ? (simplified ? "checked_in" : "arrived") : input.action === "check-in" ? "checked_in" : input.action === "complete" ? "completed" : "skipped";
    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.fieldDayStop.update({
        where: { id: stop.id },
        data: {
          status,
          ...(input.action === "arrive" ? { arrivedAt: at } : {}),
          ...(input.action === "arrive" && simplified ? { checkedInAt: at } : {}),
          ...(input.action === "check-in" ? { checkedInAt: at } : {}),
          ...(input.action === "complete" ? { completedAt: at, departedAt: at } : {}),
          actualLat: input.evidence?.lat, actualLng: input.evidence?.lng, accuracy: input.evidence?.accuracy,
          distanceFromStopM: distance, photoVerificationId: input.photoVerificationId,
          deviationReason: input.deviationReason, meetingOutcome: input.meetingOutcome == null ? undefined : json(input.meetingOutcome),
          visitId: input.visitId, dcrId: input.dcrId,
          integrityResult: json({
            trusted,
            deviated,
            measuredDistanceMeters: distance,
            effectiveDistanceMeters: effectiveDistance,
            radiusMeters: stop.geofenceMeters,
            accuracyMeters: input.evidence?.accuracy,
            isMocked: input.evidence?.isMocked ?? false,
          }),
        },
      });
      await tx.fieldDayEvent.create({
        data: { sessionId: input.sessionId, stopId: stop.id, type: `stop_${input.action.replace("-", "_")}`,
          clientMutationId: input.clientMutationId, occurredAt: at, trusted,
          payload: json({
            evidence: input.evidence,
            distanceFromStopM: distance,
            effectiveDistanceMeters: effectiveDistance,
            radiusMeters: stop.geofenceMeters,
            deviationReason: input.deviationReason,
            meetingOutcome: input.meetingOutcome,
          }),
        },
      });
      await tx.fieldDaySession.update({ where: { id: input.sessionId }, data: {
        lastEvidenceAt: at, ...(trusted ? { lastTrustedEvidenceAt: at } : {}), ...(deviated ? { requiresReview: true, reviewReason: "route_deviation" } : {}),
      } });
      return result;
    });
    if (deviated) await createAlert({
      tenantId: input.tenantId, sessionId: input.sessionId, mrId: input.mrId,
      dedupeKey: `stop-deviation:${stop.id}`, type: "route_deviation", severity: distance! > 1_500 ? "high" : "warning",
      title: "Checkpoint completed outside the planned area",
      body: `${stop.name} was recorded ${Math.round(distance!)} metres from its planned location.`,
      confidence: trusted ? 0.95 : 0.65,
      evidence: {
        stopId: stop.id,
        stopName: stop.name,
        measuredDistanceMeters: distance,
        effectiveDistanceMeters: effectiveDistance,
        radiusMeters: stop.geofenceMeters,
        accuracyMeters: input.evidence?.accuracy,
        evidenceAt: input.evidence?.capturedAt ?? at,
        deviationReason: input.deviationReason,
        photoVerificationId: input.photoVerificationId,
      },
    });
    return updated;
  }

  /**
   * Check out of the *current* work session.
   *
   * This ends a segment, not the day. There is no way to tell at 13:05 whether
   * a rep is finished or at lunch, so the day drops to `paused` and stays
   * resumable until the local-day boundary closes it (see
   * [reconcileOpenSessions]). Checking in again opens segment N+1 on the same
   * day, preserving the planned route and every stop already completed.
   */
  static async checkout(input: { tenantId: string; mrId: string; sessionId: string; segmentId?: string; clientMutationId: string; evidence: Evidence; summary?: unknown; endSelfieId?: string }) {
    // Replay lives on the segment: each check-out has its own mutation id, and
    // the session only ever remembers the most recent one.
    const replay = await prisma.fieldDaySegment.findUnique({
      where: { endClientMutationId: input.clientMutationId },
      select: { sessionId: true, tenantId: true, mrId: true },
    });
    if (replay) {
      if (replay.tenantId !== input.tenantId || replay.mrId !== input.mrId || replay.sessionId !== input.sessionId) {
        throw Object.assign(new Error("Checkout mutation belongs to another field day."), { statusCode: 409 });
      }
      return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: replay.sessionId }, include: sessionInclude });
    }
    const session = await prisma.fieldDaySession.findFirst({ where: { id: input.sessionId, tenantId: input.tenantId, mrId: input.mrId } });
    if (!session) throw Object.assign(new Error("Field day not found."), { statusCode: 404 });
    const segment = await FieldDayService.openSegment(session.id);
    // Already checked out. Idempotent rather than an error: a retried request
    // after a lost response must not look like a failure to the rep.
    if (!segment) return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: session.id }, include: sessionInclude });

    /**
     * A checkout that was meant for an earlier check-in must not end this one.
     *
     * A checkout queued offline replays whenever the outbox drains. If the rep
     * checked in again online in the meantime, it used to close the new
     * check-in seconds after it opened, so the app flipped back to "Checked
     * out" and the day showed several 0-minute check-ins. Newer builds name the
     * segment they are closing. Older builds, and checkouts already sitting in
     * a phone's queue, do not, so for those a capture time before the open
     * segment's own start is taken as the proof. Both times come from the same
     * device clock. The checkout is acknowledged rather than rejected, so the
     * queue drops it and doesn't retry for ever.
     */
    const capturedAt = new Date(input.evidence.capturedAt);
    const stale = input.segmentId
      ? input.segmentId !== segment.id
      : capturedAt.getTime() < segment.startedAt.getTime();
    if (stale) {
      await prisma.fieldDayEvent.upsert({
        where: { sessionId_clientMutationId: { sessionId: session.id, clientMutationId: input.clientMutationId } },
        create: { sessionId: session.id, type: "checkout_ignored", clientMutationId: input.clientMutationId,
          occurredAt: capturedAt, trusted: false,
          payload: json({ reason: input.segmentId ? "segment_mismatch" : "captured_before_open_segment",
            requestedSegmentId: input.segmentId ?? null, openSegmentId: segment.id,
            openSegmentStartedAt: segment.startedAt, evidence: input.evidence }) },
        update: {},
      });
      return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: session.id }, include: sessionInclude });
    }
    await assertDeviceIntegrity({ tenantId: input.tenantId, userId: input.mrId, action: "field-day checkout", evidence: input.evidence, entityId: input.sessionId });

    /**
     * `fieldDayRequireEndSelfie` was advertised by `GET /field-days/config` and
     * `endSelfieId` was accepted — but the setting was never read and the id was
     * stored without ever being looked up. Both ends are now real.
     */
    const tenant = await prisma.tenant.findUnique({
      where: { id: input.tenantId },
      select: { settings: true },
    });
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    if (settings.fieldDayRequireEndSelfie === true && !input.endSelfieId) {
      throw Object.assign(new Error("An end-of-day selfie is required to check out."), { statusCode: 422 });
    }
    if (input.endSelfieId) {
      await assertUsableSelfie(input.endSelfieId, input.tenantId, input.mrId, "end-of-day selfie");
    }

    const at = new Date(input.evidence.capturedAt);
    const trusted = isTrustedFieldEvidence(input.evidence);
    // Fall back within the segment, not the day: an untrusted check-out on
    // segment 3 must not roll the effective end back to segment 1's evidence.
    const effectiveEnd = trusted ? at : segment.lastTrustedEvidenceAt ?? segment.startedAt;
    await prisma.$transaction([
      prisma.fieldDaySegment.update({ where: { id: segment.id }, data: {
        status: "completed", endedAt: at, effectiveEndAt: effectiveEnd,
        lastEvidenceAt: at, ...(trusted ? { lastTrustedEvidenceAt: at } : {}),
        endLat: input.evidence.lat, endLng: input.evidence.lng, endAccuracy: input.evidence.accuracy,
        endSelfieId: input.endSelfieId, endClientMutationId: input.clientMutationId,
      } }),
      prisma.fieldDaySession.update({ where: { id: session.id }, data: {
        // `paused`, not `completed` — the rep may check in again today.
        status: "paused", endedAt: at,
        effectiveCheckoutAt: effectiveEnd,
        lastEvidenceAt: at, ...(trusted ? { lastTrustedEvidenceAt: at } : {}),
        endLat: input.evidence.lat, endLng: input.evidence.lng, endAccuracy: input.evidence.accuracy,
        endSelfieId: input.endSelfieId, checkoutClientMutationId: input.clientMutationId,
        requiresReview: session.requiresReview || !trusted,
        ...(!trusted ? { reviewReason: session.reviewReason ?? "checkout_location_low_confidence" } : {}),
      } }),
      prisma.fieldDayEvent.create({ data: { sessionId: session.id, type: "checkout", clientMutationId: input.clientMutationId,
        occurredAt: at, trusted, payload: json({ evidence: input.evidence, summary: input.summary, endSelfieId: input.endSelfieId, segmentId: segment.id, segmentSequence: segment.sequence }) } }),
      // The route is deliberately *not* completed here. It is the day's plan,
      // and the day is not over — completing it at the first check-out made a
      // rep's afternoon stops belong to a route already marked finished.
    ]);
    // Drop to "checked out" on the live map immediately, rather than showing a
    // rep as live for another TTL after they have finished.
    await bumpLiveVersion(input.tenantId);
    return prisma.fieldDaySession.findUniqueOrThrow({ where: { id: session.id }, include: sessionInclude });
  }

  /**
   * How many rows a single reconciler pass may touch.
   *
   * These run every 30 minutes *inside the API process*, so an unbounded
   * `findMany` across every tenant would stall request handling on a large
   * install. A session that misses one pass is picked up by the next, 30
   * minutes later — well inside the tolerance for a missed checkout.
   */
  static readonly RECONCILE_BATCH = 500;

  /**
   * Close days that ran past their own local midnight.
   *
   * Both open states qualify. `active` means the rep never checked out and the
   * segment is still recording; `paused` means they checked out and simply
   * never came back, which is the ordinary end of a day and must still be
   * finalised so the day stops being resumable.
   */
  static async reconcileOpenSessions(now = new Date()) {
    const sessions = await prisma.fieldDaySession.findMany({
      // Only sessions old enough to *possibly* be stale. A day that started
      // an hour ago can never have crossed its own local midnight.
      where: { status: { in: ["active", "paused"] }, startedAt: { lt: new Date(now.getTime() - 6 * 3_600_000) } },
      orderBy: { startedAt: "asc" },
      take: FieldDayService.RECONCILE_BATCH,
      include: { segments: { orderBy: { sequence: "asc" } } },
    });
    let closed = 0;
    for (const session of sessions) {
      const today = workDateFor(now, session.timezone);
      if (session.workDate >= today) continue;

      const openSegments = session.segments.filter((segment) => segment.status === "active");
      // A day whose every segment was closed properly is not an anomaly — the
      // rep checked out and went home. Only a segment left recording is.
      const abandoned = openSegments.length > 0;
      const effective = abandoned
        ? session.lastTrustedEvidenceAt ?? session.startedAt
        : session.effectiveCheckoutAt ?? session.lastTrustedEvidenceAt ?? session.startedAt;

      await prisma.$transaction([
        ...openSegments.map((segment) => prisma.fieldDaySegment.update({
          where: { id: segment.id },
          data: {
            status: "auto_closed",
            endedAt: now,
            effectiveEndAt: segment.lastTrustedEvidenceAt ?? segment.startedAt,
            autoCloseReason: "midnight_missing_checkout",
          },
        })),
        prisma.fieldDaySession.update({ where: { id: session.id }, data: {
          status: abandoned ? "auto_closed" : "completed",
          endedAt: session.endedAt ?? now,
          effectiveCheckoutAt: effective,
          ...(abandoned ? {
            autoCloseReason: "midnight_missing_checkout",
            requiresReview: true,
            reviewReason: session.lastTrustedEvidenceAt ? "missing_checkout" : "missing_checkout_no_trusted_evidence",
          } : {}),
        } }),
        prisma.fieldDayEvent.create({ data: { sessionId: session.id, type: abandoned ? "auto_close" : "day_complete",
          clientMutationId: `auto-close:${session.id}`, occurredAt: now, trusted: false,
          payload: json({ reason: abandoned ? "midnight_missing_checkout" : "midnight_day_end", effectiveCheckoutAt: effective, segments: session.segments.length }) } }),
        // Now the plan really is finished, so the route can follow the day.
        ...(session.routeId ? [prisma.route.update({ where: { id: session.routeId }, data: { status: "completed" } })] : []),
      ]);
      if (abandoned) {
        await createAlert({ tenantId: session.tenantId, sessionId: session.id, mrId: session.mrId,
          dedupeKey: "missing_checkout", type: "missing_checkout", severity: "warning",
          title: "Field day closed automatically", body: "Checkout was not completed before the local-day cutoff.",
          confidence: 1, evidence: { effectiveCheckoutAt: effective, systemClosedAt: now },
        });
      }
      closed++;
    }
    return { closed };
  }

  static async escalateOpenAlerts(now = new Date()) {
    const alerts = await prisma.fieldDayAlert.findMany({
      where: {
        status: "open",
        severity: { in: ["high", "critical"] },
        // Nothing below 30 minutes old can escalate, so there is no point
        // loading it. This is also what makes the new (status, severity,
        // createdAt) index selective.
        createdAt: { lt: new Date(now.getTime() - 30 * 60_000) },
      },
      orderBy: { createdAt: "asc" },
      take: FieldDayService.RECONCILE_BATCH,
    });
    let escalated = 0;
    for (const alert of alerts) {
      const ageMinutes = (now.getTime() - alert.createdAt.getTime()) / 60_000;
      const target = alert.severity === "critical" && ageMinutes >= 60 ? 2 : ageMinutes >= 30 ? 1 : 0;
      if (target <= alert.escalationLevel) continue;
      await prisma.fieldDayAlert.update({ where: { id: alert.id }, data: { escalationLevel: target } });
      // The direct manager already received the canonical alert at creation.
      // The first escalation therefore only advances the audit level. A later
      // critical escalation adds administrators without duplicating the
      // manager's inbox row.
      if (target < 2) {
        escalated++;
        continue;
      }
      const recipients = await resolveNotificationRecipients({
        tenantId: alert.tenantId,
        administrators: "always",
      });
      for (const userId of recipients) {
        await prisma.alert.create({ data: { tenantId: alert.tenantId, userId,
          type: "field_day_escalation", severity: target >= 2 ? "critical" : "warning", title: alert.title,
          body: `${alert.body} Escalation level ${target}.`, entityId: alert.id } });
        await createInboxNotification({
          tenantId: alert.tenantId, userId, title: alert.title,
          body: `${alert.body} Escalation level ${target}.`, type: "field_day_escalation",
          category: "manager", severity: target >= 2 ? "critical" : "warning",
          deepLink: `/field-days?session=${encodeURIComponent(alert.sessionId)}&alert=${encodeURIComponent(alert.id)}`,
          sourceType: "field_day_alert", sourceEntityId: alert.id,
          dedupeKey: `field-day-alert-escalation:${alert.id}:${target}`, pushRequired: true, subjectUserId: alert.mrId,
          recipientBasis: "admin_resolution",
        });
      }
      escalated++;
    }
    return { escalated };
  }
}
