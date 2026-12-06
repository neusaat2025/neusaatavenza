import { describe, expect, it } from "vitest";
import { travelSummary, type TravelDiagnostics } from "./travelSummary";

const base: TravelDiagnostics = {
  policyVersion: 2,
  estimatedDistanceKm: 0,
  gaps: [],
  recordedPointCount: 63,
  verifiedPointCount: 52,
  recordedDistanceKm: 2.4,
  verifiedDistanceKm: 2.3,
  excludedPointCount: 11,
  gapMinutes: 0,
  exclusions: {},
};

describe("Live panel travel lines", () => {
  it("names a signal gap with its time and the estimated road distance", () => {
    const summary = travelSummary({
      ...base,
      estimatedDistanceKm: 1.4,
      gaps: [{ from: "2026-10-01T05:12:00Z", to: "2026-10-01T05:35:00Z", minutes: 23, estimatedKm: 1.4, source: "road", path: [] }],
    });
    expect(summary.estimatedLine).toBe("Includes 1.4 km estimated across 1 signal gap");
    expect(summary.gapLines[0]).toMatch(/^No signal .+–.+ \(23 min\) · ~1\.4 km by road$/);
  });

  it("speaks plainly about skipped points and hides the normal ones", () => {
    const summary = travelSummary({
      ...base,
      exclusions: { poor_accuracy: 11, stationary_drift: 17, tracking_gap: 2 },
    });
    // Standing still is normal; under v2 a gap has its own line.
    expect(summary.skippedLine).toBe("Skipped: weak GPS (11)");
    expect(summary.pointsLine).toBe("Used 52 of 63 location points");
  });

  it("shows nothing about skips when only normal ones happened", () => {
    expect(travelSummary({ ...base, exclusions: { stationary_drift: 17 } }).skippedLine).toBeNull();
  });

  it("explains an older day's lower figure instead of calling it 'official verified'", () => {
    const summary = travelSummary({
      ...base, policyVersion: 1, verifiedDistanceKm: 0.83, recordedDistanceKm: 2.4,
      exclusions: { tracking_gap: 21 },
    });
    expect(summary.legacyLine).toBe("Phone recorded 2.4 km; 0.8 km counted under the older rules.");
    expect(summary.skippedLine).toBe("Skipped: signal gaps (21)");
  });

  it("never uses the old jargon", () => {
    const summary = travelSummary({ ...base, policyVersion: 1, exclusions: { stationary_drift: 3, tracking_gap: 4, poor_accuracy: 2 } });
    const text = Object.values(summary).flat().filter(Boolean).join(" ").toLowerCase();
    for (const jargon of ["official verified", "stationary drift", "tracking gap", "excluded"]) {
      expect(text).not.toContain(jargon);
    }
  });
});
