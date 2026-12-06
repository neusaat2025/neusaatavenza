import { transportDeliveryWindow } from "./field-transport-policy.js";
export type TrackingHealth =
  | "healthy"
  | "awaiting_location"
  | "poor_accuracy"
  | "upload_delayed"
  | "stale"
  | "inactive"
  | "scheduled";

const FRESH_MS = 5 * 60_000;

/**
 * Location freshness and upload freshness are intentionally separate. A phone
 * can have internet while GPS is weak, or can capture good fixes while an
 * upload is queued. Managers need to see which side is actually delayed.
 */
export function deriveTrackingHealth(input: {
  checkedIn: boolean;
  lastEvidenceAt: Date | null;
  lastTrustedEvidenceAt: Date | null;
  lastEvidenceReceivedAt: Date | null;
  now?: number;
  transportPolicy?: unknown;
}): TrackingHealth {
  if (!input.checkedIn) return "inactive";
  const now = input.now ?? Date.now();
  if (!input.lastEvidenceAt || !input.lastEvidenceReceivedAt) return "awaiting_location";
  if (now - input.lastEvidenceReceivedAt.getTime() >= transportDeliveryWindow(input.transportPolicy)) return "upload_delayed";
  if ((!input.lastTrustedEvidenceAt || input.lastEvidenceAt > input.lastTrustedEvidenceAt)
    && now - input.lastEvidenceAt.getTime() < FRESH_MS) {
    return "poor_accuracy";
  }
  if (!input.lastTrustedEvidenceAt || now - input.lastTrustedEvidenceAt.getTime() >= FRESH_MS) {
    if (now - input.lastEvidenceAt.getTime() < FRESH_MS) return "poor_accuracy";
    return transportDeliveryWindow(input.transportPolicy) > FRESH_MS
      && now - input.lastEvidenceAt.getTime() < transportDeliveryWindow(input.transportPolicy)
      ? "scheduled" : "stale";
  }
  return "healthy";
}
