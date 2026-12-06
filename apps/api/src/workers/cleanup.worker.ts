import type { Worker } from "bullmq";
import cron from "node-cron";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { simplifyTrack } from "../lib/simplify-track.js";

// Runs daily at 2 AM IST (20:30 UTC = 02:00 IST).
const CRON_SCHEDULE = "30 20 * * *";

// Retain DailyTrail rows for 90 days; RepCurrentLocation grows at zero rate.
const TRAIL_RETENTION_DAYS = 90;

// MobileLocation (check-in pings) retained for 7 days — used only for
// real-time views which no longer need historical pings.
const MOBILE_LOCATION_RETENTION_DAYS = 7;

/**
 * `FieldDayTrackingPoint` is by far the fastest-growing table in the product:
 * a point every ~30 seconds while a rep is out is roughly 1 000–1 500 rows per
 * rep per day, so 200 reps produce ~90 million rows a year. Nothing pruned it.
 *
 * Deleting outright would destroy the route evidence a pharma audit may need,
 * so instead the raw points are replaced by a simplified polyline stored on the
 * session. Route *shape* survives indefinitely; the per-second detail does not.
 */
const RAW_POINT_RETENTION_DAYS = 30;

/** Douglas–Peucker tolerance. ~10 m keeps every real turn on a road network. */
const SIMPLIFY_TOLERANCE_METERS = 10;

/** Sessions compacted per nightly run, so one pass cannot monopolise the DB. */
const COMPACTION_BATCH = 200;

/** Resolved alerts and their events are audit noise after this long. */
const ALERT_RETENTION_DAYS = 180;
const LOCATION_TRAIL_RETENTION_DAYS = 90;

async function purgeOldRows(): Promise<string> {
  await prisma.mobileDiagnosticBucket.deleteMany({where:{receivedAt:{lt:new Date(Date.now()-30*86400000)}}})
    .catch((error: unknown) => { console.warn(JSON.stringify({event:'mobile_diagnostics_cleanup_failed',code:error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'unavailable'})); });
  const trailCutoff = new Date(Date.now() - TRAIL_RETENTION_DAYS * 86_400_000);
  const locationCutoff = new Date(Date.now() - MOBILE_LOCATION_RETENTION_DAYS * 86_400_000);
  const alertCutoff = new Date(Date.now() - ALERT_RETENTION_DAYS * 86_400_000);
  const locTrailCutoff = new Date(Date.now() - LOCATION_TRAIL_RETENTION_DAYS * 86_400_000);

  const [trailResult, locationResult, alertResult, locTrailResult, livenessResult] = await Promise.all([
    prisma.dailyTrail.deleteMany({ where: { date: { lt: trailCutoff } } }),
    prisma.mobileLocation.deleteMany({ where: { createdAt: { lt: locationCutoff } } }),
    // Only *resolved* alerts age out — an open one is still someone's to-do
    // however old it is.
    prisma.fieldDayAlert.deleteMany({
      where: { status: "resolved", resolvedAt: { lt: alertCutoff } },
    }),
    prisma.locationTrail.deleteMany({ where: { createdAt: { lt: locTrailCutoff } } }),
    prisma.livenessAttempt.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86_400_000) } } }),
  ]);

  return (
    `${trailResult.count} DailyTrail, ${locationResult.count} MobileLocation, ` +
    `${alertResult.count} resolved FieldDayAlert, ${locTrailResult.count} LocationTrail, ` +
    `${livenessResult.count} expired LivenessAttempt`
  );
}

/**
 * Replace the raw points of old sessions with a simplified polyline.
 *
 * Idempotent: a session is only picked up while it still has raw points, and
 * the polyline is written in the same transaction that deletes them, so a crash
 * mid-run leaves either the old state or the new one.
 */
async function compactOldTracks(): Promise<string> {
  const cutoff = new Date(Date.now() - RAW_POINT_RETENTION_DAYS * 86_400_000);
  const payrollCutoff = new Date(Date.now() - 90 * 86_400_000);
  const held = await prisma.verifiedWorkday.findMany({ where: { retentionHold: true }, select: { sessionId: true }, distinct: ['sessionId'] });
  const enrollments = await prisma.hrmsPayrollEnrollment.findMany({ select: {
    tenantId: true, repId: true, effectiveFrom: true, effectiveTo: true,
  } });

  // The same protection for days that become attendance here. The plan is not
  // checked, so a lapsed subscription never removes evidence early.
  const fieldTenants = await prisma.hrSettings.findMany({ where: { fieldAttendanceFrom: { not: null } }, select: { tenantId: true, fieldAttendanceFrom: true } });

  const sessions = await prisma.fieldDaySession.findMany({
    where: {
      startedAt: { lt: cutoff },
      id: { notIn: held.map(row => row.sessionId) },
      // Enrolled days keep raw evidence for at least 90 days even if no
      // calculation has run yet. Unresolved ledger reviews retain it longer.
      NOT: [...enrollments.map(e => ({ tenantId: e.tenantId, mrId: e.repId,
        startedAt: { gte: payrollCutoff }, workDate: { gte: e.effectiveFrom,
          ...(e.effectiveTo ? { lte: e.effectiveTo } : {}) } })),
        ...fieldTenants.map(t => ({ tenantId: t.tenantId, startedAt: { gte: payrollCutoff }, workDate: { gte: t.fieldAttendanceFrom! } }))],
      // Never touch a day that can still receive points. `paused` counts as
      // open — the rep may check in again — so only terminal days qualify.
      status: { in: ["completed", "auto_closed"] },
      // `routeSnapshot` holds the plan; the compacted track goes in its own
      // column so an un-compacted session is simply one where it is null.
      simplifiedTrack: { equals: Prisma.DbNull },
    },
    select: { id: true, segments: { select: { id: true }, orderBy: { sequence: "asc" } } },
    take: COMPACTION_BATCH,
    orderBy: { startedAt: "asc" },
  });

  let compacted = 0;
  let removed = 0;

  const simplify = (points: Array<{ lat: number; lng: number; capturedAt: Date; speed: number | null }>) =>
    simplifyTrack(
      points.map((p) => ({
        lat: p.lat,
        lng: p.lng,
        at: Math.floor(p.capturedAt.getTime() / 1000),
        speed: p.speed ?? 0,
      })),
      SIMPLIFY_TOLERANCE_METERS,
    ).map((p) => [p.lat, p.lng, p.at, p.speed]);

  for (const { id, segments } of sessions) {
    const points = await prisma.fieldDayTrackingPoint.findMany({
      where: { sessionId: id },
      orderBy: { sequence: "asc" },
      select: { lat: true, lng: true, capturedAt: true, speed: true, segmentId: true },
    });
    if (points.length === 0) continue;

    /**
     * Simplified per segment as well as per day.
     *
     * A day is several check-ins, and each has its own polyline. Simplifying
     * the concatenation would run Douglas-Peucker straight across the gap
     * between two of them and fuse a lunch break into the route; it would also
     * leave nothing for `/tracking/daily` to draw the legs from once the raw
     * points are gone.
     */
    const bySegment = new Map<string, typeof points>();
    for (const point of points) {
      if (!point.segmentId) continue;
      const bucket = bySegment.get(point.segmentId);
      if (bucket) bucket.push(point);
      else bySegment.set(point.segmentId, [point]);
    }

    const segmentWrites = segments
      .filter((segment) => (bySegment.get(segment.id)?.length ?? 0) > 0)
      .map((segment) => prisma.fieldDaySegment.update({
        where: { id: segment.id },
        data: { simplifiedTrack: simplify(bySegment.get(segment.id)!) },
      }));

    const sessionTrack = simplify(points);

    await prisma.$transaction([
      ...segmentWrites,
      prisma.fieldDaySession.update({
        where: { id },
        data: { simplifiedTrack: sessionTrack },
      }),
      prisma.fieldDayTrackingPoint.deleteMany({ where: { sessionId: id } }),
    ]);

    compacted++;
    removed += points.length - sessionTrack.length;
  }

  return `${compacted} sessions compacted, ${removed} raw points released`;
}

async function runCleanup(): Promise<void> {
  const purged = await purgeOldRows();
  const compaction = await compactOldTracks();

  // eslint-disable-next-line no-console
  console.log(`[cleanup] purged ${purged}; ${compaction}`);
}

export function startCleanupWorker(): Worker {
  cron.schedule(CRON_SCHEDULE, () => {
    runCleanup().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[cleanup] failed:", (err as Error).message);
    });
  });

  // Return a minimal Worker-shaped object so the index.ts pattern (name + close) works.
  return {
    name: "cleanup-cron",
    close: async () => undefined,
  } as unknown as Worker;
}
