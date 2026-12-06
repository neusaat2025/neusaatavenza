import { isTransportDiagnostic } from "../services/field-transport-policy.js";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { redis } from "../queues.js";
import { summariseSegments, workDateFor } from "../services/field-day.service.js";
import { assertOperationalRepVisible, operationalVisibleRepScope } from "../lib/access-control.js";
import { readLiveVersion } from "../lib/live-cache.js";
import { deriveTrackingHealth } from "../services/tracking-health.js";
import { bridgeKey, verifyTravel, type TravelGap } from "../services/payroll/verified-travel.js";
import { snapshottedTravelPolicy } from "../services/payroll/field-evidence.js";
import { matchTrace } from "../services/maps.service.js";

const LIVE_CACHE_TTL = 15; // seconds
const SUMMARY_CACHE_TTL = 30; // seconds

export function repStatus(lastSeen: Date | null, now = Date.now()): "online" | "away" | "offline" {
  if (!lastSeen) return "offline";
  const ageMs = now - lastSeen.getTime();
  if (ageMs < 5 * 60 * 1000) return "online";
  if (ageMs < 30 * 60 * 1000) return "away";
  return "offline";
}

/**
 * The status pill a manager reads, from the field day first and the GPS second.
 *
 * `repStatus` only ages the last *good* fix, so a rep who checked out for lunch
 * read "Away" beside "On break", and a rep working inside a hospital — phone
 * uploading every minute, but every fix worse than 100 m — read "Away" too.
 * Neither was what the manager needed to know.
 *
 * - on_break    checked out, day still open (resumable)
 * - checked_out day finished (or closed automatically)
 * - online      checked in, a good fix in the last 5 minutes
 * - weak_gps    checked in and uploading, but only weak fixes lately
 * - away / offline  silent for 5 / 30 minutes
 *
 * `status` is kept exactly as before for older app builds, which read it.
 */
export type RepPresence = "online" | "weak_gps" | "away" | "offline" | "on_break" | "checked_out";
const PRESENCE_FRESH_MS = 5 * 60 * 1000;

export function repPresence(input: {
  fieldDayStatus: string | null;
  checkedIn: boolean;
  lastSeen: Date | null;
  lastEvidenceAt: Date | null;
  lastEvidenceReceivedAt: Date | null;
}, now = Date.now()): RepPresence {
  if (input.fieldDayStatus && !input.checkedIn) {
    if (input.fieldDayStatus === "paused") return "on_break";
    if (input.fieldDayStatus === "completed" || input.fieldDayStatus === "auto_closed") return "checked_out";
  }
  const base = repStatus(input.lastSeen, now);
  const fresh = (date: Date | null) => date != null && now - date.getTime() < PRESENCE_FRESH_MS;
  if (base !== "online" && input.checkedIn && fresh(input.lastEvidenceAt) && fresh(input.lastEvidenceReceivedAt)) {
    return "weak_gps";
  }
  return base;
}

/** The filter chip and summary tile a presence counts under. */
export function presenceGroup(presence: RepPresence): "online" | "away" | "offline" | "on_break" {
  if (presence === "weak_gps") return "online";
  if (presence === "checked_out") return "offline";
  return presence;
}

/**
 * What a manager is actually being told about this rep, right now.
 *
 * `status` above only ages a location fix, so it could not distinguish "checked
 * in thirty seconds ago, first GPS point still uploading" from "not working
 * today" — both were simply absent or `offline`. These four states are what the
 * dashboard renders, and they are derived from the *session* first and the
 * location second, in that order.
 */
export type LiveState = "live" | "recent" | "stale" | "awaiting_location" | "checked_out";

const LIVE_MAX_AGE_MS = 2 * 60 * 1000;
const RECENT_MAX_AGE_MS = 10 * 60 * 1000;

export function liveStateFor(checkedIn: boolean, lastSeen: Date | null, now = Date.now()): LiveState {
  // Checked out wins over any location age: a rep who ended their day is not
  // "live" merely because their last fix happened to be recent.
  if (!checkedIn) return "checked_out";
  if (!lastSeen) return "awaiting_location";
  const ageMs = now - lastSeen.getTime();
  if (ageMs < LIVE_MAX_AGE_MS) return "live";
  if (ageMs < RECENT_MAX_AGE_MS) return "recent";
  return "stale";
}


const DailyQuery = z.object({
  mrId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/**
 * Speed at or below this reads as stationary.
 *
 * A parked phone still reports a metre or two per second of GPS jitter, so a
 * threshold of zero would classify a two-hour clinic wait as driving.
 */
const IDLE_SPEED_KMH = 3;

/**
 * A gap longer than this is not time spent anywhere — it is missing data.
 *
 * Without the cap, a device that lost signal over lunch would contribute the
 * whole outage to "idle", which reads as a rep sitting still for two hours
 * rather than as a tracking gap.
 */
const MAX_ATTRIBUTABLE_GAP_SECONDS = 600;

/**
 * How the day divides between moving and standing still, plus how good the
 * fixes were.
 *
 * Derived here rather than on each client so web and mobile cannot disagree
 * about what "idle" means, and because the server holds every point even when
 * a client decimates the polyline for rendering.
 */
function movementStats(trail: ReadonlyArray<ReadonlyArray<number | undefined>>): {
  movingMin: number;
  idleMin: number;
  avgAccuracy: number | null;
  gapMin: number;
} {
  let movingSec = 0;
  let idleSec = 0;
  let gapSec = 0;
  let accuracyTotal = 0;
  let accuracyCount = 0;

  for (const point of trail) {
    const accuracy = point[4];
    if (typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy > 0) {
      accuracyTotal += accuracy;
      accuracyCount++;
    }
  }

  for (let i = 1; i < trail.length; i++) {
    const previous = trail[i - 1]!;
    const current = trail[i]!;
    const delta = (current[2] ?? 0) - (previous[2] ?? 0);
    if (!Number.isFinite(delta) || delta <= 0) continue;
    if (delta > MAX_ATTRIBUTABLE_GAP_SECONDS) {
      gapSec += delta;
      continue;
    }
    // Attributed to the interval's starting speed: that is the state the rep
    // was in for the span being measured.
    if ((previous[3] ?? 0) > IDLE_SPEED_KMH) movingSec += delta;
    else idleSec += delta;
  }

  return {
    movingMin: Math.round(movingSec / 60),
    idleMin: Math.round(idleSec / 60),
    gapMin: Math.round(gapSec / 60),
    avgAccuracy: accuracyCount === 0 ? null : Math.round((accuracyTotal / accuracyCount) * 10) / 10,
  };
}

type TrackingTuple = [number, number, number, number, number?];

function downsampleTrace<T>(points: T[], maximum = 100): T[] {
  if (points.length <= maximum) return points;
  const sampled: T[] = [];
  for (let index = 0; index < maximum; index++) {
    sampled.push(points[Math.round(index * (points.length - 1) / (maximum - 1))]!);
  }
  return sampled;
}

function verifiedLegs(
  points: Array<{ sequence: number; lat: number; lng: number; capturedAt: Date; speed: number | null; accuracy: number }>,
  exclusions: Map<number, string>,
  policyVersion = 1,
): TrackingTuple[][] {
  const legs: TrackingTuple[][] = [];
  let leg: TrackingTuple[] = [];
  const flush = () => { if (leg.length) legs.push(leg); leg = []; };
  for (const point of points) {
    const tuple: TrackingTuple = [point.lat, point.lng, Math.floor(point.capturedAt.getTime() / 1000),
      (point.speed ?? 0) * 3.6, point.accuracy];
    const reason = exclusions.get(point.sequence);
    if (!reason) {
      leg.push(tuple);
    } else if (reason === "stationary_drift" || (policyVersion >= 2 && reason === "poor_accuracy")) {
      // Jitter is omitted from the visible route without breaking a genuine
      // slow-moving leg whose anchor remains valid in the verifier. Under v2 a
      // poor-accuracy fix is skipped the same way rather than cutting the line.
      continue;
    } else if (reason === "tracking_gap") {
      flush();
      leg = [tuple];
    } else {
      flush();
    }
  }
  flush();
  return legs;
}

async function roadMatchedLegs(sessionId: string, segmentId: string, latestSequence: number, legs: TrackingTuple[][]) {
  const usable = legs.filter((leg) => leg.length > 1);
  if (!usable.length) return { legs, source: "verified_gps" as const };
  if (process.env.NODE_ENV === "test") return { legs, source: "verified_gps" as const };
  const cacheKey = `tracking:road-match:${sessionId}:${segmentId}:${latestSequence}`;
  const cached = await redis.get(cacheKey).catch(() => null);
  if (cached) return { legs: JSON.parse(cached) as TrackingTuple[][], source: "road_matched" as const };
  try {
    const matched: TrackingTuple[][] = [];
    for (const leg of usable) {
      const samples = downsampleTrace(leg);
      const parts = await matchTrace(samples.map((point) => ({
        lat: point[0], lng: point[1], timestamp: point[2], accuracy: point[4],
      })));
      matched.push(...parts.map((part) => part.map((point) => [point.lat, point.lng, 0, 0] as TrackingTuple)));
    }
    if (!matched.length) return { legs, source: "verified_gps" as const };
    await redis.setex(cacheKey, 300, JSON.stringify(matched)).catch(() => {});
    return { legs: matched, source: "road_matched" as const };
  } catch {
    return { legs, source: "verified_gps" as const };
  }
}

// Estimate arrive/depart timestamps for a visit from trail points
// Finds trail points within 300m of the visit coordinates
function estimateVisitTimes(
  trail: number[][],
  visitLat: number | null,
  visitLng: number | null,
): { arriveTs: number | null; departTs: number | null } {
  if (!visitLat || !visitLng || trail.length === 0) return { arriveTs: null, departTs: null };

  const nearby: number[] = [];
  for (const pt of trail) {
    const [lat, lng, ts] = pt as [number, number, number];
    const dLat = ((visitLat - lat) * Math.PI) / 180;
    const dLng = ((visitLng - lng) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat * Math.PI) / 180) * Math.cos((visitLat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    const distKm = 2 * 6371 * Math.asin(Math.sqrt(a));
    if (distKm <= 0.3) nearby.push(ts); // within 300m
  }
  if (nearby.length === 0) return { arriveTs: null, departTs: null };
  return { arriveTs: Math.min(...nearby), departTs: Math.max(...nearby) };
}

export const trackingRoutes: FastifyPluginAsync = async (app) => {
  // GET /tracking/live — reps with current position, scoped to manager's territory
  app.get("/live", { preHandler: app.requireRole(["admin", "manager", "super_admin"]) }, async (req, reply) => {
    const { tenantId } = req.user;
    const q = req.query as { territoryId?: string };
    const territoryId = q.territoryId;

    /**
     * Who this caller may see, before any territory narrowing.
     *
     * The previous logic auto-scoped a manager to their own territory *only*
     * when no `territoryId` was supplied — so passing any territory id returned
     * that territory's reps regardless of ownership. Worse, a manager whose
     * user row had no `territoryId` fell through with `repIdFilter` undefined
     * and received the entire tenant.
     *
     * Authorisation now comes from `visibleRepIds` (the same helper every other
     * cross-rep read uses); territory is only ever an *additional* filter that
     * narrows within it, never the thing that grants access.
     */
    const scope = await operationalVisibleRepScope(req.user, territoryId);
    if (!scope.ok) return reply.code(scope.status).send({ error: scope.error, message: scope.message });
    const repIdFilter: string[] | undefined = scope.repIds ?? undefined;

    const scopedReps = await prisma.user.findMany({
      where: {
        tenantId,
        // Managers can also perform field work and produce the same location
        // evidence as an MR. Keep admins out of the tracked population, but do
        // not discard a junior manager who is legitimately below the viewer in
        // the reporting tree. `operationalVisibleRepScope` already excludes the
        // viewing manager themselves and every peer/ancestor/unrelated branch.
        role: { in: ["mr", "manager"] },
        accountStatus: "ACTIVE",
        ...(repIdFilter ? { id: { in: repIdFilter } } : {}),
      },
      select: { id: true, name: true, role: true, territory: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const scopedRepIds = scopedReps.map((rep) => rep.id);
    if (scopedRepIds.length === 0) return { reps: [] };

    // An empty allow-list must return nothing, not everything — `undefined`
    // means "no filter" downstream.
    if (repIdFilter !== undefined && repIdFilter.length === 0) {
      return { reps: [] };
    }

    const version = await readLiveVersion(tenantId);
    const cacheKey = `tracking:live:${tenantId}:${version}:${scopedRepIds.join(",")}`;

    const cached = await redis.get(cacheKey).catch(() => null);
    if (cached) return JSON.parse(cached);

    const todayStart = workDateFor();

    const [locs, fieldDays] = await Promise.all([
      prisma.repCurrentLocation.findMany({
        where: { tenantId, mrId: { in: scopedRepIds } },
        include: {
          mr: {
            select: {
              id: true, name: true, role: true,
              territory: { select: { id: true, name: true } },
            },
          },
        },
      }),
      prisma.fieldDaySession.findMany({
        where: { tenantId, workDate: todayStart, mrId: { in: scopedRepIds } },
        include: {
          stops: { orderBy: { order: "asc" } },
          alerts: { where: { status: { in: ["open", "acknowledged"] } }, select: { id: true, severity: true, type: true } },
          segments: { orderBy: { sequence: "asc" } },
          // Needed so a rep who has checked in but has not yet uploaded a
          // location can still be named on the map — see the union below.
          mr: {
            select: {
              id: true, name: true, role: true,
              territory: { select: { id: true, name: true } },
            },
          },
        },
      }),
    ]);
    const fieldDayMap = new Map(fieldDays.map((session) => [session.mrId, session]));
    const locationMap = new Map(locs.map((l) => [l.mrId, l]));

    /**
     * The rep list is the union of "has a location" and "has a field day
     * today" — not just the former.
     *
     * This is the bug managers were reporting. `RepCurrentLocation` is only
     * written when a batch of GPS points is ingested
     * (`field-day.service.ts`, guarded on `prior`), so between checking in and
     * the first successful upload a rep has no row at all. The list was built
     * by mapping over `locs`, and the session map was only consulted for ids
     * already in it — so an actively-tracking rep was not merely stale on the
     * map, they were absent from it, with nothing to indicate they existed.
     *
     * Sourcing from the union also fixes the mirror-image case: a rep whose
     * only `RepCurrentLocation` row is days old (the table is never cleared)
     * appeared as a phantom pin with no session, which is why the map showed
     * yesterday's stragglers while hiding today's genuine check-ins.
     */
    const repIds = scopedRepIds;
    const repMap = new Map(scopedReps.map((rep) => [rep.id, rep]));
    const visitCounts = await prisma.visit.groupBy({
      by: ["repId"],
      where: { tenantId, repId: { in: repIds }, createdAt: { gte: todayStart } },
      _count: { id: true },
    });
    const visitMap = new Map(visitCounts.map((v) => [v.repId, v._count.id]));

    const reps = repIds.map((mrId) => {
      const l = locationMap.get(mrId);
      const fieldDay = fieldDayMap.get(mrId);
      const totals = fieldDay ? summariseSegments(fieldDay.segments) : null;
      const mr = repMap.get(mrId)!;
      const lastSeen = l?.lastSeen ?? null;
      const checkedIn = totals?.openSegmentId != null;
      const trackingHealth = fieldDay ? deriveTrackingHealth({
        transportPolicy: fieldDay.transportPolicy,
        checkedIn,
        lastEvidenceAt: fieldDay.lastEvidenceAt,
        lastTrustedEvidenceAt: fieldDay.lastTrustedEvidenceAt,
        lastEvidenceReceivedAt: fieldDay.lastEvidenceReceivedAt,
      }) : "inactive";
      return ({
      mrId,
      name: mr.name,
      role: mr.role,
      territory: mr.territory ?? null,
      // Nullable now. A rep can legitimately be on the list with no fix yet,
      // and clients must render that as "waiting for location" rather than
      // dropping a pin at (0, 0) in the Gulf of Guinea.
      lat: l?.lat ?? null,
      lng: l?.lng ?? null,
      accuracy: l?.accuracy ?? null,
      speed: l?.speed ?? null,
      heading: l?.heading ?? null,
      battery: l?.battery ?? null,
      lastSeen: lastSeen?.toISOString() ?? null,
      lastEvidenceAt: fieldDay?.lastEvidenceAt?.toISOString() ?? null,
      lastTrustedEvidenceAt: fieldDay?.lastTrustedEvidenceAt?.toISOString() ?? null,
      lastEvidenceReceivedAt: fieldDay?.lastEvidenceReceivedAt?.toISOString() ?? null,
      status: repStatus(lastSeen),
      presence: repPresence({
        fieldDayStatus: fieldDay?.status ?? null,
        checkedIn,
        lastSeen,
        lastEvidenceAt: fieldDay?.lastEvidenceAt ?? null,
        lastEvidenceReceivedAt: fieldDay?.lastEvidenceReceivedAt ?? null,
      }),
      liveState: liveStateFor(checkedIn, lastSeen),
      todayVisits: visitMap.get(mrId) ?? 0,
      fieldDay: fieldDay ? {
        id: fieldDay.id,
        status: fieldDay.status,
        trackingHealth,
        ...(fieldDay.transportPolicy ? { transportPolicy: fieldDay.transportPolicy } : {}),
        startedAt: fieldDay.startedAt.toISOString(),
        effectiveCheckoutAt: fieldDay.effectiveCheckoutAt?.toISOString() ?? null,
        completedStops: fieldDay.stops.filter((stop) => stop.status === "completed").length,
        plannedStops: fieldDay.stops.length,
        nextStop: fieldDay.stops.find((stop) => !["completed", "skipped"].includes(stop.status))?.name ?? null,
        openAlerts: fieldDay.alerts.filter(alert => !isTransportDiagnostic(fieldDay.transportPolicy, alert.type)),
        requiresReview: fieldDay.requiresReview,
        captureState: fieldDay.clientCaptureState,
        uploadState: fieldDay.clientUploadState,
        pendingPoints: fieldDay.clientPendingPoints,
        clientLastCapturedAt: fieldDay.clientLastCapturedAt?.toISOString() ?? null,
        lastAcknowledgedSequence: fieldDay.clientLastAckSequence,
        // `status` alone no longer says whether tracking is running: a
        // `paused` day is checked out but resumable. These let a manager see
        // "on break since 13:10, 3rd session, 4h12m worked" instead of a bare
        // state word.
        checkedIn,
        sessionCount: totals!.segmentCount,
        workedMinutes: totals!.workedMinutes,
      } : null,
    }); });

    const result = { reps };
    await redis.setex(cacheKey, LIVE_CACHE_TTL, JSON.stringify(result)).catch(() => {});
    return result;
  });

  // GET /tracking/summary — count online/away/offline (manager/admin)
  app.get("/summary", { preHandler: app.requireRole(["admin", "manager", "super_admin"]) }, async (req, reply) => {
    const { tenantId } = req.user;
    const { territoryId } = req.query as { territoryId?: string };

    // The counters used to cover the whole tenant for everyone, so a manager's
    // headline numbers described people they cannot see in the list below them.
    // Scope them the same way `/live` is scoped, and key the cache on it.
    const scope = await operationalVisibleRepScope(req.user, territoryId);
    if (!scope.ok) return reply.code(scope.status).send({ error: scope.error, message: scope.message });
    const allowed = scope.repIds;
    const scopedReps = await prisma.user.findMany({
      where: {
        tenantId,
        // Must describe the same MR + field-manager population as `/live`, or
        // the Team/Online/Away/Offline counters disagree with the list.
        role: { in: ["mr", "manager"] },
        accountStatus: "ACTIVE",
        ...(allowed === null ? {} : { id: { in: allowed } }),
      },
      select: { id: true },
    });
    const scopedRepIds = scopedReps.map((rep) => rep.id);
    const repWhere = { mrId: { in: scopedRepIds } };
    const version = await readLiveVersion(tenantId);
    const cacheKey = `tracking:summary:${tenantId}:${version}:${scopedRepIds.join(",")}`;

    const cached = await redis.get(cacheKey).catch(() => null);
    if (cached) return JSON.parse(cached);

    // `workDateFor()` is what field-day sessions are keyed on; a local
    // midnight boundary would disagree with them either side of the IST cut.
    const todayStart = workDateFor();

    const [locs, todayTrailCount, todaySessions] = await Promise.all([
      prisma.repCurrentLocation.findMany({
        where: { tenantId, ...repWhere },
        select: { mrId: true, lastSeen: true },
      }),
      // Counted `DailyTrail` rows, which nothing writes (see /daily above), so
      // this reported 0 reps with location every day. A field-day session that
      // has received at least one heartbeat is the real signal.
      prisma.fieldDaySession.count({
        where: { tenantId, workDate: todayStart, lastEvidenceAt: { not: null }, ...repWhere },
      }),
      prisma.fieldDaySession.findMany({
        where: { tenantId, workDate: todayStart, ...repWhere },
        select: { mrId: true, status: true, lastEvidenceAt: true, lastEvidenceReceivedAt: true,
          segments: { select: { status: true } } },
      }),
    ]);

    // Same rule as the list, so the tiles always add up to what is shown below.
    const seen = new Map(locs.map((loc) => [loc.mrId, loc.lastSeen]));
    const sessions = new Map(todaySessions.map((session) => [session.mrId, session]));
    const counts = { online: 0, away: 0, offline: 0, on_break: 0 };
    for (const mrId of scopedRepIds) {
      const session = sessions.get(mrId);
      counts[presenceGroup(repPresence({
        fieldDayStatus: session?.status ?? null,
        checkedIn: session?.segments.some((segment) => segment.status === "active") ?? false,
        lastSeen: seen.get(mrId) ?? null,
        lastEvidenceAt: session?.lastEvidenceAt ?? null,
        lastEvidenceReceivedAt: session?.lastEvidenceReceivedAt ?? null,
      }))]++;
    }

    const result = {
      totalMrs: scopedRepIds.length,
      online: counts.online,
      away: counts.away,
      offline: counts.offline,
      onBreak: counts.on_break,
      withLocationToday: todayTrailCount,
    };
    await redis.setex(cacheKey, SUMMARY_CACHE_TTL, JSON.stringify(result)).catch(() => {});
    return result;
  });

  // GET /tracking/daily?mrId=X&date=YYYY-MM-DD — one rep's full day trail + visits
  app.get("/daily", { preHandler: app.requireRole(["admin", "manager", "super_admin"]) }, async (req, reply) => {
    const parsed = DailyQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { mrId, date: dateStr } = parsed.data;

    // Resolve date (IST default = today)
    let date: Date;
    if (dateStr) {
      date = new Date(`${dateStr}T00:00:00.000Z`);
    } else {
      const now = new Date();
      // IST offset: +5:30
      const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
      const istDate = new Date(istMs);
      date = new Date(Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate()));
    }
    const nextDay = new Date(date.getTime() + 86_400_000);

    // Verify MR belongs to this tenant
    const mr = await prisma.user.findFirst({
      where: { id: mrId, tenantId },
      select: { id: true, name: true, role: true },
    });
    if (!mr) return reply.code(404).send({ error: "MR not found" });

    /**
     * This endpoint returns a rep's complete movement history for a day — every
     * GPS point, every stop, the field-day session and its alerts. It previously
     * checked only that the rep belonged to the caller's tenant, so **any
     * manager could read any rep's full trail**, including reps on other
     * managers' teams. `/field-days/manager/:id` has always checked this; this
     * route did not.
     */
    if (!(await assertOperationalRepVisible(req.user, mrId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    const [trailRow, visits, fieldDay] = await Promise.all([
      prisma.dailyTrail.findUnique({
        where: { tenantId_mrId_date: { tenantId, mrId, date } },
      }),
      prisma.visit.findMany({
        where: { tenantId, repId: mrId, scheduledAt: { gte: date, lt: nextDay } },
        include: {
          doctor: { select: { name: true, latitude: true, longitude: true } },
          chemist: { select: { name: true, latitude: true, longitude: true } },
          stockist: { select: { name: true, latitude: true, longitude: true } },
          farm: { select: { name: true, latitude: true, longitude: true } },
        },
        orderBy: { scheduledAt: "asc" },
      }),
      prisma.fieldDaySession.findUnique({
        where: { tenantId_mrId_workDate: { tenantId, mrId, workDate: date } },
        include: {
          stops: { orderBy: { order: "asc" } },
          points: { orderBy: { sequence: "asc" } },
          alerts: { orderBy: { createdAt: "asc" } },
          segments: { orderBy: { sequence: "asc" } },
        },
      }),
    ]);

    /**
     * `[lat, lng, unixSeconds, speedKmh, accuracyMetres]`.
     *
     * Accuracy is a fifth element rather than a reshape into objects: every
     * existing client reads indices 0-3 positionally and simply ignores a
     * longer array, and a compacted track (see below) still only carries four.
     */
    const livePoints = fieldDay?.points.map((point) => [
      point.lat, point.lng, Math.floor(point.capturedAt.getTime() / 1000), (point.speed ?? 0) * 3.6,
      point.accuracy,
    ]);

    /**
     * The day split into its work sessions.
     *
     * A rep checks out for lunch and back in afterwards, and the two legs must
     * not be joined: one polyline across the whole day draws a straight line
     * through the break, which reads as an hour of impossible travel. Each
     * segment carries its own points, distance and duration.
     *
     * Points are matched by `segmentId`. Rows written before segments existed
     * have none — the migration backfills them, but a session mid-flight during
     * the deploy may not, so a segment with no matched points still appears
     * with its stored distance and an empty trail rather than vanishing.
     */
    const pointsBySegment = new Map<string, number[][]>();
    for (const point of fieldDay?.points ?? []) {
      if (!point.segmentId) continue;
      const tuple = [point.lat, point.lng, Math.floor(point.capturedAt.getTime() / 1000), (point.speed ?? 0) * 3.6, point.accuracy];
      const bucket = pointsBySegment.get(point.segmentId);
      if (bucket) bucket.push(tuple);
      else pointsBySegment.set(point.segmentId, [tuple]);
    }
    const baseSegments = (fieldDay?.segments ?? []).map((segment) => {
      const live = pointsBySegment.get(segment.id) ?? [];
      const compactedSegment = segment.simplifiedTrack as number[][] | null;
      const segmentTrail = live.length ? live : compactedSegment ?? [];
      const first = segmentTrail[0]?.[2];
      const last = segmentTrail[segmentTrail.length - 1]?.[2];
      const end = segment.effectiveEndAt ?? segment.endedAt;
      return {
        id: segment.id,
        sequence: segment.sequence,
        status: segment.status,
        startedAt: segment.startedAt.toISOString(),
        endedAt: segment.endedAt?.toISOString() ?? null,
        effectiveEndAt: segment.effectiveEndAt?.toISOString() ?? null,
        autoCloseReason: segment.autoCloseReason,
        distanceKm: Math.round(segment.distanceKm * 100) / 100,
        // Prefer the wall-clock span of the check-in over the trail's span:
        // the trail can start late if the first fixes were rejected, and this
        // number is what a timesheet reads.
        activeMin: end
          ? Math.max(0, Math.round((end.getTime() - segment.startedAt.getTime()) / 60_000))
          : first != null && last != null
            ? Math.max(0, Math.round((last - first) / 60))
            : 0,
        pointCount: segmentTrail.length,
        trail: segmentTrail,
      };
    });
    /**
     * Once the cleanup worker has compacted a session (30 days), the raw points
     * are gone and the route lives on the session as a simplified polyline in
     * the same `[lat, lng, unixSec, speedKmh]` shape. Prefer live points while
     * they exist, then the compacted track, then the legacy `DailyTrail`.
     */
    const compacted = fieldDay?.simplifiedTrack as number[][] | null | undefined;
    const fieldTrail = livePoints?.length ? livePoints : (compacted ?? undefined);
    const usingFieldTrail = !!fieldTrail?.length;
    const trail = usingFieldTrail ? fieldTrail! : (trailRow?.trail as number[][] | null) ?? [];

    let verifiedTrail = trail as TrackingTuple[];
    let displayTrail = verifiedTrail;
    let displaySource: "road_matched" | "verified_gps" = "verified_gps";
    let travelDiagnostics: null | {
      policyVersion: number;
      estimatedDistanceKm: number;
      /** Periods the phone sent nothing, with the road route estimated across each. */
      gaps: Array<{ from: string; to: string; minutes: number; estimatedKm: number;
        source: "road" | "straight" | null; path: Array<[number, number]>;
        classification: "capture_interruption" | "weak_gps_interval" | null;
        weakPointCount: number }>;
      recordedPointCount: number;
      verifiedPointCount: number;
      recordedDistanceKm: number;
      verifiedDistanceKm: number;
      excludedPointCount: number;
      gapMinutes: number;
      exclusions: Record<string, number>;
    } = null;
    let segments = baseSegments;
    if (fieldDay?.points.length && fieldDay.segments.length) {
      // Prisma always supplies these fields. The fallbacks also keep imported
      // pre-ledger evidence and test fixtures readable instead of turning the
      // whole manager screen into a 500.
      const evidencePoints = fieldDay.points.map((point, index) => ({
        ...point,
        sequence: point.sequence ?? index + 1,
        segmentId: point.segmentId ?? null,
        isMocked: point.isMocked ?? false,
        accuracy: Number.isFinite(point.accuracy) ? point.accuracy : 0,
        receivedAt: point.receivedAt ?? point.capturedAt,
      }));
      const travelPolicy = snapshottedTravelPolicy(fieldDay.trackingPolicy);
      const bridgeRows = travelPolicy.version >= 2
        ? await prisma.travelGapBridge.findMany({
          where: { sessionId: fieldDay.id },
          select: { fromSequence: true, toSequence: true, metres: true, source: true, path: true },
        })
        : [];
      const gapCandidates = travelPolicy.version >= 2
        ? await prisma.fieldEvidenceGapCandidate.findMany({
          where: { sessionId: fieldDay.id },
          select: { fromSequence: true, toSequence: true, classification: true, weakPointCount: true },
        })
        : [];
      const gapEvidence = new Map(gapCandidates.map((candidate) => [
        bridgeKey(candidate.fromSequence, candidate.toSequence), candidate,
      ]));
      const bridges = new Map(bridgeRows.map((row) => [bridgeKey(row.fromSequence, row.toSequence), {
        fromSequence: row.fromSequence, toSequence: row.toSequence, metres: row.metres,
        source: row.source === "road" ? "road" as const : "straight" as const,
      }]));
      const calculation = verifyTravel(evidencePoints, fieldDay.segments, travelPolicy, bridges);
      const travelGaps = ("gaps" in calculation ? calculation.gaps : []) as TravelGap[];
      const pathFor = (gap: TravelGap) => {
        const row = bridgeRows.find((b) => b.fromSequence === gap.fromSequence && b.toSequence === gap.toSequence);
        const stored = Array.isArray(row?.path) ? row.path as Array<{ lat: number; lng: number }> : null;
        return (stored?.length ? stored : [gap.from, gap.to]).map((p) => [p.lat, p.lng] as [number, number]);
      };
      const exclusionBySequence = new Map(calculation.exclusions.map((item) => [item.sequence, item.reason]));
      const exclusions = calculation.exclusions.reduce<Record<string, number>>((counts, item) => {
        counts[item.reason] = (counts[item.reason] ?? 0) + 1;
        return counts;
      }, {});
      // Points that shaped the route. Jitter at a stop and the first point after
      // a silence are used, not rejected; counting them as excluded made a
      // normal day read "Verified 14 of 63".
      const rejected = calculation.exclusions.filter((item) =>
        item.reason !== "stationary_drift" && item.reason !== "tracking_gap").length;
      travelDiagnostics = {
        policyVersion: travelPolicy.version,
        recordedPointCount: evidencePoints.length,
        verifiedPointCount: Math.max(0, evidencePoints.length - rejected),
        estimatedDistanceKm: Math.round("estimatedMetres" in calculation ? Number(calculation.estimatedMetres) : 0) / 1000,
        gaps: travelGaps.map((gap) => ({
          classification: (() => {
            const value = gapEvidence.get(bridgeKey(gap.fromSequence, gap.toSequence))?.classification;
            return value === "capture_interruption" || value === "weak_gps_interval" ? value : null;
          })(),
          weakPointCount: gapEvidence.get(bridgeKey(gap.fromSequence, gap.toSequence))?.weakPointCount ?? 0,
          from: gap.startedAt.toISOString(),
          to: gap.endedAt.toISOString(),
          minutes: Math.round(gap.seconds / 6) / 10,
          estimatedKm: Math.round(gap.creditedMetres) / 1000,
          source: gap.source,
          path: pathFor(gap),
        })),
        recordedDistanceKm: Math.round(calculation.recordedMetres) / 1000,
        verifiedDistanceKm: Math.round(calculation.verifiedMetres) / 1000,
        excludedPointCount: calculation.exclusions.length,
        gapMinutes: Math.round(calculation.gapSeconds / 6) / 10,
        exclusions,
      };
      const detailed = await Promise.all(baseSegments.map(async (segment) => {
        const source = evidencePoints.filter((point) => point.segmentId === segment.id);
        const verified = verifiedLegs(source, exclusionBySequence, travelPolicy.version);
        const latestSequence = source.at(-1)?.sequence ?? 0;
        const display = await roadMatchedLegs(fieldDay.id, segment.id, latestSequence, verified);
        return {
          ...segment,
          verifiedLegs: verified,
          verifiedTrail: verified.flat(),
          displayLegs: display.legs,
          displayTrail: display.legs.flat(),
          displaySource: display.source,
        };
      }));
      segments = detailed;
      verifiedTrail = detailed.flatMap((segment) => segment.verifiedTrail);
      displaySource = detailed.some((segment) => segment.displaySource === "road_matched")
        ? "road_matched"
        : "verified_gps";
      displayTrail = detailed.flatMap((segment) => segment.displayTrail);
    }

    // Compute stats
    let maxSpeed = 0;
    let totalSpeed = 0;
    let speedCount = 0;
    for (const pt of verifiedTrail) {
      const spd = pt[3] ?? 0;
      if (spd > maxSpeed) maxSpeed = spd;
      if (spd > 0) { totalSpeed += spd; speedCount++; }
    }

    /**
     * Distance / active-minutes / point-count used to come from `DailyTrail`
     * unconditionally, even when the polyline above was drawn from field-day
     * points. `DailyTrail` is only ever written by POST /mobile/trail-batch,
     * and the mobile client never calls it — `LocationTrailService.start()`
     * has no callers — so the row does not exist. The panel therefore drew a
     * full route and captioned it "0.0 km · 0 min".
     *
     * `FieldDaySession.distanceKm` is maintained on every heartbeat, and the
     * points carry their own timestamps, so the same numbers are already
     * available from the source the trail itself came from.
     */
    // Active minutes come from the span of the trail itself, so they stay
    // correct after compaction — the first and last points are always kept.
    const firstAt = usingFieldTrail ? fieldTrail![0]?.[2] : undefined;
    const lastAt = usingFieldTrail ? fieldTrail![fieldTrail!.length - 1]?.[2] : undefined;
    const fieldActiveMin = firstAt != null && lastAt != null
      ? Math.max(0, Math.round((lastAt - firstAt) / 60))
      : 0;

    // With several check-ins a day, "active" is the sum of the segments — the
    // span from first fix to last would bill the rep for the lunch break
    // between them.
    const segmentActiveMin = segments.reduce((total, segment) => total + segment.activeMin, 0);

    const stats = usingFieldTrail
      ? {
          distanceKm: Math.round((fieldDay?.distanceKm ?? 0) * 100) / 100,
          activeMin: segments.length ? segmentActiveMin : fieldActiveMin,
          pointCount: fieldTrail!.length,
        }
      : {
          distanceKm: trailRow?.distanceKm ?? 0,
          activeMin: trailRow?.activeMin ?? 0,
          pointCount: trailRow?.pointCount ?? 0,
        };

    // Map visits with estimated arrive/depart from trail
    const visitById = new Map(visits.map((visit) => [visit.id, visit]));
    const visitData = fieldDay?.stops.length ? fieldDay.stops.map((stop) => {
      const visit = stop.visitId ? visitById.get(stop.visitId) : null;
      return {
        id: stop.visitId ?? stop.id,
        fieldDayStopId: stop.id,
        doctorName: stop.name,
        status: stop.status,
        scheduledAt: stop.plannedStartAt?.toISOString() ?? visit?.scheduledAt?.toISOString() ?? null,
        lat: stop.actualLat ?? stop.plannedLat,
        lng: stop.actualLng ?? stop.plannedLng,
        arriveTs: stop.arrivedAt ? Math.floor(stop.arrivedAt.getTime() / 1000) : null,
        departTs: stop.departedAt ? Math.floor(stop.departedAt.getTime() / 1000) : null,
        photoVerificationId: stop.photoVerificationId,
        meetingOutcome: stop.meetingOutcome,
        deviationReason: stop.deviationReason,
        distanceFromStopM: stop.distanceFromStopM,
        accuracy: stop.accuracy,
      };
    }) : visits.map((v) => {
      const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
      const { arriveTs, departTs } = estimateVisitTimes(trail, target?.latitude ?? null, target?.longitude ?? null);
      return {
        id: v.id,
        doctorName: target?.name ?? "—",
        status: v.status,
        scheduledAt: v.scheduledAt?.toISOString() ?? null,
        lat: target?.latitude ?? null,
        lng: target?.longitude ?? null,
        arriveTs,
        departTs,
      };
    });

    return {
      mr: { id: mr.id, name: mr.name, role: mr.role },
      date: date.toISOString().slice(0, 10),
      trail,
      verifiedTrail,
      displayTrail,
      displaySource,
      /**
       * One entry per check-in → check-out. Empty for a day recorded before
       * segments existed, in which case clients fall back to `trail` and draw
       * it as a single session.
       */
      segments,
      stats: {
        ...stats,
        avgSpeed: speedCount > 0 ? Math.round((totalSpeed / speedCount) * 10) / 10 : 0,
        maxSpeed: Math.round(maxSpeed * 10) / 10,
        // Moving vs idle, and the average fix quality behind all of it.
        // `activeMin` says how long the rep was checked in; these say what they
        // were doing with it.
        ...movementStats(verifiedTrail),
        travelDiagnostics,
      },
      visits: visitData,
      fieldDay: fieldDay ? {
        id: fieldDay.id,
        status: fieldDay.status,
        startedAt: fieldDay.startedAt.toISOString(),
        endedAt: fieldDay.endedAt?.toISOString() ?? null,
        effectiveCheckoutAt: fieldDay.effectiveCheckoutAt?.toISOString() ?? null,
        autoCloseReason: fieldDay.autoCloseReason,
        ...(fieldDay.transportPolicy ? { transportPolicy: fieldDay.transportPolicy } : {}),
        trackingHealth: deriveTrackingHealth({
        transportPolicy: fieldDay.transportPolicy,
          checkedIn: fieldDay.segments.some((segment) => segment.status === "active"),
          lastEvidenceAt: fieldDay.lastEvidenceAt,
          lastTrustedEvidenceAt: fieldDay.lastTrustedEvidenceAt,
          lastEvidenceReceivedAt: fieldDay.lastEvidenceReceivedAt,
        }),
        lastEvidenceAt: fieldDay.lastEvidenceAt?.toISOString() ?? null,
        lastTrustedEvidenceAt: fieldDay.lastTrustedEvidenceAt?.toISOString() ?? null,
        lastEvidenceReceivedAt: fieldDay.lastEvidenceReceivedAt?.toISOString() ?? null,
        captureState: fieldDay.clientCaptureState,
        uploadState: fieldDay.clientUploadState,
        pendingPoints: fieldDay.clientPendingPoints,
        clientLastCapturedAt: fieldDay.clientLastCapturedAt?.toISOString() ?? null,
        lastAcknowledgedSequence: fieldDay.clientLastAckSequence,
        serviceRestartCount: fieldDay.clientServiceRestarts,
        batteryRestricted: fieldDay.clientBatteryRestricted,
        requiresReview: fieldDay.requiresReview,
        alerts: fieldDay.alerts,
      } : null,
    };
  });
};
