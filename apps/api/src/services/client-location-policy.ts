import { z } from "zod";
import { CLIENT_GEOFENCE_MAX_METERS, CLIENT_GEOFENCE_MIN_METERS } from "./client-geofence.js";

/**
 * A company's rules for client map pins and visit check-ins, kept in
 * `Tenant.settings.clientLocation`. Each company sets its own; nothing here
 * reads another company's settings.
 *
 * Defaults are today's behaviour, so a company that never opens the card sees
 * no change: anyone who can edit a client picks the radius, and a check-in
 * outside it is accepted and marked for review.
 */
export type ClientKind = "doctor" | "chemist" | "stockist" | "farm";

export interface ClientLocationPolicy {
  /** `managers`: reps (MR, employee) get the company default and cannot change it. */
  radiusEditBy: "everyone" | "managers";
  defaultRadius: Record<ClientKind, number>;
  /** `block`: a check-in outside the client's radius is refused. */
  outsideRadius: "warn" | "block";
  /** Under `block`, a reading less precise than this cannot check in. */
  blockMaxAccuracy: number;
}

export const DEFAULT_CLIENT_LOCATION_POLICY: ClientLocationPolicy = {
  radiusEditBy: "everyone",
  defaultRadius: { doctor: 100, chemist: 100, stockist: 200, farm: 100 },
  outsideRadius: "warn",
  blockMaxAccuracy: 50,
};

/** Radius used when a client has none saved; matches the visit scoring fallback. */
export const FALLBACK_CLIENT_RADIUS = 300;

const radius = z.number().int().min(CLIENT_GEOFENCE_MIN_METERS).max(CLIENT_GEOFENCE_MAX_METERS);

export const ClientLocationPolicyBody = z.object({
  radiusEditBy: z.enum(["everyone", "managers"]),
  defaultRadius: z.object({ doctor: radius, chemist: radius, stockist: radius, farm: radius }).strict(),
  outsideRadius: z.enum(["warn", "block"]),
  blockMaxAccuracy: z.number().int().min(20).max(200),
}).strict();

export function readClientLocationPolicy(settings: unknown): ClientLocationPolicy {
  const raw = (settings && typeof settings === "object" ? (settings as Record<string, unknown>).clientLocation : undefined) as
    Record<string, unknown> | undefined;
  const d = DEFAULT_CLIENT_LOCATION_POLICY;
  if (!raw || typeof raw !== "object") return { ...d, defaultRadius: { ...d.defaultRadius } };
  const radii = (raw.defaultRadius && typeof raw.defaultRadius === "object" ? raw.defaultRadius : {}) as Record<string, unknown>;
  const pick = (kind: ClientKind) => radius.safeParse(radii[kind]).success ? radii[kind] as number : d.defaultRadius[kind];
  const accuracy = z.number().int().min(20).max(200).safeParse(raw.blockMaxAccuracy);
  return {
    radiusEditBy: raw.radiusEditBy === "managers" ? "managers" : "everyone",
    defaultRadius: { doctor: pick("doctor"), chemist: pick("chemist"), stockist: pick("stockist"), farm: pick("farm") },
    outsideRadius: raw.outsideRadius === "block" ? "block" : "warn",
    blockMaxAccuracy: accuracy.success ? accuracy.data : d.blockMaxAccuracy,
  };
}

const PRIVILEGED = new Set(["manager", "admin", "super_admin"]);

/** Whether this role may choose a client's radius under the company's policy. */
export function canEditRadius(role: string, policy: ClientLocationPolicy): boolean {
  return policy.radiusEditBy === "everyone" || PRIVILEGED.has(role);
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Distance from the client's pin, giving the reading the benefit of its own
 * accuracy. The visit scoring and the check-in block both use this, so they
 * can never disagree about whether someone was inside the radius.
 */
export function distanceBeyondAccuracy(
  reading: { latitude: number; longitude: number; accuracy?: number | null },
  pin: { latitude: number; longitude: number },
): number {
  const measured = haversineMeters(reading.latitude, reading.longitude, pin.latitude, pin.longitude);
  const accuracy = typeof reading.accuracy === "number" && Number.isFinite(reading.accuracy) ? Math.max(0, reading.accuracy) : 0;
  return Math.max(0, measured - accuracy);
}

export type CheckInRefusal =
  | { error: "location_not_accurate"; message: string; accuracyMeters: number; requiredAccuracyMeters: number }
  | { error: "outside_client_radius"; message: string; distanceMeters: number; radiusMeters: number };

/** Null when the check-in may go ahead under the company's policy. */
export function checkInRefusal(
  policy: ClientLocationPolicy,
  reading: { latitude: number; longitude: number; accuracy?: number | null },
  pin: { latitude: number; longitude: number; radiusMeters: number | null },
): CheckInRefusal | null {
  if (policy.outsideRadius !== "block") return null;
  const accuracy = typeof reading.accuracy === "number" && Number.isFinite(reading.accuracy) ? reading.accuracy : Infinity;
  if (accuracy > policy.blockMaxAccuracy) {
    const shown = Number.isFinite(accuracy) ? `±${Math.round(accuracy)} m` : "unknown";
    return {
      error: "location_not_accurate",
      message: `GPS accuracy is ${shown}. Move outdoors and try again (±${policy.blockMaxAccuracy} m needed to check in).`,
      accuracyMeters: Number.isFinite(accuracy) ? Math.round(accuracy) : -1,
      requiredAccuracyMeters: policy.blockMaxAccuracy,
    };
  }
  const allowed = pin.radiusMeters ?? FALLBACK_CLIENT_RADIUS;
  const distance = distanceBeyondAccuracy(reading, pin);
  if (distance <= allowed) return null;
  const shown = distance >= 1000 ? `${(distance / 1000).toFixed(1)} km` : `${Math.round(distance)} m`;
  return {
    error: "outside_client_radius",
    message: `You are ${shown} from this client. Check-in is allowed within ${allowed} m. If the client's pin is wrong, ask to correct it.`,
    distanceMeters: Math.round(distance),
    radiusMeters: allowed,
  };
}
