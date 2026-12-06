/**
 * The Live panel's travel lines, in words a manager reads at a glance.
 *
 * It used to show the verifier's internals — "Verified 14 of 63 recorded
 * points · 298.7 min tracking gaps", "Recorded 2.40 km · official verified
 * 0.83 km", "Excluded: stationary drift (17), tracking gap (21)…". Those were
 * true but unreadable, and the gaps were mostly a server bug (fixed in travel
 * policy v2), so managers were reading an alarm about nothing.
 */
export type TravelGapView = {
  from: string;
  to: string;
  minutes: number;
  estimatedKm: number;
  source: "road" | "straight" | null;
  classification?: "capture_interruption" | "weak_gps_interval" | null;
  weakPointCount?: number;
  /** Route drawn on the map as an explicitly estimated stretch, [lat, lng] pairs. */
  path: Array<[number, number]>;
};

export type TravelDiagnostics = {
  policyVersion?: number;
  estimatedDistanceKm?: number;
  gaps?: TravelGapView[];
  recordedPointCount: number;
  verifiedPointCount: number;
  recordedDistanceKm: number;
  verifiedDistanceKm: number;
  excludedPointCount: number;
  gapMinutes: number;
  exclusions: Record<string, number>;
};

/** What each skip reason means to a person, not to the verifier. */
const REASONS: Record<string, string> = {
  poor_accuracy: "weak GPS",
  stationary_drift: "standing still",
  tracking_gap: "signal gaps",
  mock_location: "fake location",
  implausible_speed: "impossible jumps",
  late_review: "uploaded too late",
  outside_checkin: "outside check-in time",
  out_of_order: "out of order",
  duplicate_sequence: "duplicates",
  duplicate_capture: "duplicates",
  unknown_segment: "not linked to a check-in",
  invalid_coordinate: "invalid position",
  invalid_timestamp: "invalid time",
};

const km = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} km`;
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

export function travelSummary(d: TravelDiagnostics) {
  const gaps = d.gaps ?? [];
  const estimated = d.estimatedDistanceKm ?? 0;
  const legacy = (d.policyVersion ?? 1) < 2;
  // Standing still is normal, and under v2 a signal gap is already listed with
  // its own line — neither is a "skip" worth a manager's attention.
  const skipped = Object.entries(d.exclusions)
    .filter(([reason]) => reason !== "stationary_drift" && !(reason === "tracking_gap" && !legacy))
    .map(([reason, count]) => `${REASONS[reason] ?? reason.replaceAll("_", " ")} (${count})`);
  return {
    /** Only when part of the distance is estimated. */
    estimatedLine: estimated > 0
      ? `Includes ${km(estimated)} estimated across ${gaps.filter((g) => g.estimatedKm > 0).length || gaps.length} evidence interval${gaps.length === 1 ? "" : "s"}`
      : null,
    gapLines: gaps.map((gap) =>
      `${gap.classification === "capture_interruption"
        ? "GPS capture stopped"
        : gap.classification === "weak_gps_interval"
          ? `Weak GPS${gap.weakPointCount ? ` (${gap.weakPointCount} unusable point${gap.weakPointCount === 1 ? "" : "s"})` : ""}`
          : "Estimated interval"} ${clock(gap.from)}–${clock(gap.to)} (${Math.round(gap.minutes)} min)`
      + (gap.estimatedKm > 0 ? ` · ~${km(gap.estimatedKm)} ${gap.source === "road" ? "by road" : "straight line"}` : "")),
    pointsLine: `Used ${d.verifiedPointCount} of ${d.recordedPointCount} location points`,
    skippedLine: skipped.length ? `Skipped: ${skipped.join(", ")}` : null,
    /** Days recorded before the fix keep their older, lower figure. */
    legacyLine: legacy && d.recordedDistanceKm > d.verifiedDistanceKm + 0.05
      ? `Phone recorded ${km(d.recordedDistanceKm)}; ${km(d.verifiedDistanceKm)} counted under the older rules.`
      : null,
  };
}
