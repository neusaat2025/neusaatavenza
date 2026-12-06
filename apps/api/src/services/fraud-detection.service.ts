import { prisma } from "../db.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";

/**
 * Phase 6 — Server-side location integrity scoring.
 *
 * IMPORTANT (per sprint spec, quoted verbatim):
 *   "NEVER block a visit submission based on fraud score alone — Only
 *    mock location detection (isMocked=true) blocks submission."
 *
 * This service NEVER throws to block a write. It writes a `VisitIntegrity`
 * row alongside the visit and returns the computed score + actions so the
 * caller can attach review evidence to the DCR, but the visit itself is always
 * persisted (assuming `isMocked` was filtered upstream).
 *
 * Scoring table (cumulative, capped at 100):
 *
 *   isMocked === true                                                 +50
 *   anyMockPackageInstalled (without isMocked)                        +20
 *   devModeEnabled                                                    +30
 *   stale GPS (gpsAgeMs > 60_000)                                     +20
 *   very stale GPS (gpsAgeMs > 300_000)                               +40
 *   poor accuracy (>100m)                                             +15
 *   geofence soft (300m..1500m from clinic)                           +25
 *   geofence hard (1500m..5000m from clinic)                          +35
 *   geofence extreme (>5000m from clinic)                             +60
 *   speed implausible (>200 km/h)                                     +70
 *   weekly variance below 0.05                                        +30
 *   ipCountry mismatches gpsCountry                                   +25
 *   cell-tower MCC mismatches GPS country                             +30
 *   duplicate location across reps (identical lat/lng within 24h)     +35
 *
 * Score actions:
 *   <= 30  : record + continue
 *   31-60  : flag (DCR still submittable)
 *   61-80  : flag the DCR for manager review
 *   >= 81  : flag the DCR + emit Alert for the rep's manager
 */
export interface LocationIntegrityInput {
  latitude: number;
  longitude: number;
  accuracy: number;
  speed?: number;
  heading?: number;
  altitude?: number;
  capturedAt: string | Date;
  isMocked: boolean;
  gpsAgeMs: number;
  devModeEnabled: boolean;
  mockPackageInstalled: boolean;
  networkCountryCode?: string | null;
  cellTower?: Record<string, unknown> | null;
  sessionId?: string;
  platform?: string;
}

export interface FraudCheckResult {
  fraudScore: number; // 0..100
  flags: string[];
  action: "ok" | "flag" | "hold" | "alert";
  requiresDcrReview: boolean;
}

const MCC_TO_ISO: Record<string, string> = {
  "404": "in",
  "405": "in",
  "310": "us",
  "311": "us",
  "312": "us",
  "313": "us",
  "314": "us",
  "315": "us",
  "316": "us",
  "234": "gb",
  "235": "gb",
};

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export class FraudDetectionService {
  /**
   * Compute a score for a single visit submission. All inputs are optional —
   * the caller passes whatever is available; missing signals simply skip the
   * corresponding check (defensive).
   */
  static async evaluate(opts: {
    tenantId: string;
    repId: string;
    integrity: LocationIntegrityInput;
    clinicLat?: number | null;
    clinicLng?: number | null;
    clinicRadiusMeters?: number | null;
    ipCountry?: string | null;
  }): Promise<FraudCheckResult> {
    const flags: string[] = [];
    let score = 0;

    const i = opts.integrity;

    if (i.isMocked) {
      score += 50;
      flags.push("mock_location");
    }
    if (i.mockPackageInstalled && !i.isMocked) {
      score += 20;
      flags.push("mock_package_installed");
    }
    if (i.devModeEnabled) {
      score += 30;
      flags.push("dev_mode_enabled");
    }
    if (typeof i.gpsAgeMs === "number") {
      if (i.gpsAgeMs > 300_000) {
        score += 40;
        flags.push("gps_very_stale");
      } else if (i.gpsAgeMs > 60_000) {
        score += 20;
        flags.push("gps_stale");
      }
    }
    if (typeof i.accuracy === "number" && i.accuracy > 100) {
      score += 15;
      flags.push("poor_accuracy");
    }
    if (
      opts.clinicLat != null &&
      opts.clinicLng != null &&
      Number.isFinite(opts.clinicLat) &&
      Number.isFinite(opts.clinicLng)
    ) {
      const measured = haversineMeters(i.latitude, i.longitude, opts.clinicLat, opts.clinicLng);
      const d = Math.max(0, measured - Math.max(0, Number.isFinite(i.accuracy) ? i.accuracy : 0));
      const approvedRadius = opts.clinicRadiusMeters ?? 300;
      if (d > 5000) {
        score += 60;
        flags.push("geofence_extreme");
      } else if (d > 1500) {
        score += 35;
        flags.push("geofence_hard");
      } else if (d > approvedRadius) {
        score += 25;
        flags.push("geofence_soft");
      }
    }
    if (typeof i.speed === "number") {
      const kmh = Math.abs(i.speed) * 3.6;
      if (kmh > 200) {
        score += 70;
        flags.push("speed_implausible");
      } else if (kmh > 80) {
        // Driving while submitting; informational, no score bump on its own.
        flags.push("in_motion");
      }
    }

    // Weekly variance — cheap query, falls back silently on error.
    try {
      const stats = await prisma.repLocationStats.findUnique({
        where: { tenantId_mrId: { tenantId: opts.tenantId, mrId: opts.repId } },
      });
      if (stats && stats.varianceScore < 0.05 && stats.totalVisits > 20) {
        score += 30;
        flags.push("low_movement_variance");
      }
    } catch {
      /* stats not yet computed */
    }

    // IP vs GPS country.
    if (opts.ipCountry && i.networkCountryCode) {
      if (opts.ipCountry.toLowerCase() !== i.networkCountryCode.toLowerCase()) {
        score += 25;
        flags.push("ip_country_mismatch");
      }
    }

    // Cell tower MCC vs network country.
    if (i.cellTower && typeof i.cellTower["mcc"] === "string") {
      const mcc = i.cellTower["mcc"] as string;
      const cellIso = MCC_TO_ISO[mcc];
      if (cellIso && i.networkCountryCode && cellIso !== i.networkCountryCode.toLowerCase()) {
        score += 30;
        flags.push("cell_country_mismatch");
      }
    }

    // Duplicate location across reps in last 24h (rounded to 4dp ≈ 11m).
    try {
      const latR = Number(i.latitude.toFixed(4));
      const lngR = Number(i.longitude.toFixed(4));
      const since = new Date(Date.now() - 24 * 3600 * 1000);
      const dup = await prisma.visit.count({
        where: {
          tenantId: opts.tenantId,
          repId: { not: opts.repId },
          latitude: { gte: latR - 0.0001, lte: latR + 0.0001 },
          longitude: { gte: lngR - 0.0001, lte: lngR + 0.0001 },
          createdAt: { gte: since },
        },
      });
      if (dup > 0) {
        score += 35;
        flags.push("duplicate_location");
      }
    } catch {
      /* non-fatal */
    }

    if (score > 100) score = 100;

    let action: FraudCheckResult["action"] = "ok";
    if (score >= 81) {
      action = "alert";
    } else if (score >= 61) {
      action = "hold";
    } else if (score >= 31) {
      action = "flag";
    }
    return { fraudScore: score, flags, action, requiresDcrReview: action !== "ok" };
  }

  /**
   * Persist the result alongside a visit. Caller passes the raw payload so
   * we can store evidence verbatim for manual review.
   */
  static async record(opts: {
    visitId: string;
    tenantId: string;
    repId: string;
    result: FraudCheckResult;
    rawPayload: unknown;
  }): Promise<void> {
    await prisma.visitIntegrity.upsert({
      where: { visitId: opts.visitId },
      // The visit transaction already stores proof. Never replace that proof
      // or a later review decision when a best-effort notification retries.
      update: {},
      create: {
        visitId: opts.visitId,
        tenantId: opts.tenantId,
        fraudScore: opts.result.fraudScore,
        flags: opts.result.flags,
        rawPayload: opts.rawPayload as never,
      },
    });

    if (opts.result.action === "alert") {
      const rep = await prisma.user.findUnique({
        where: { id: opts.repId },
        select: { managerId: true, name: true },
      });
      const recipients = await resolveNotificationRecipients({
        tenantId: opts.tenantId,
        explicitUserIds: [rep?.managerId],
        administrators: "fallback",
      });
      const title = "Visit flagged for location verification";
      // User-facing copy MUST avoid "fraud" / "cheat" per spec.
      const body = `A visit by ${rep?.name ?? "a team member"} is pending location verification.`;
      for (const userId of recipients) {
        const alert = await prisma.alert.create({ data: {
          tenantId: opts.tenantId, userId, type: "location_review", severity: "warning",
          title, body, entityId: opts.visitId,
        } });
        await createInboxNotification({
          tenantId: opts.tenantId, userId, title, body,
          type: "location_review", category: "manager", severity: "warning",
          deepLink: `/visits/${opts.visitId}`, sourceType: "alert",
          sourceEntityId: opts.visitId, dedupeKey: `alert:${alert.id}`,
          pushRequired: true, subjectUserId: opts.repId,
          recipientBasis: rep?.managerId === userId ? "direct_manager" : "admin_resolution",
        });
      }
    }
  }
}
