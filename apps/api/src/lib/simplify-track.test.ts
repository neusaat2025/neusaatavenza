/**
 * The cleanup worker replaces a session's raw GPS points with the output of
 * `simplifyTrack` and then deletes the originals, so anything this drops is
 * gone permanently. These pin the properties that make that safe: endpoints are
 * never lost, real turns survive, and straight-line noise is what goes.
 */
import { describe, expect, it } from "vitest";
import { simplifyTrack, type TrackPoint } from "./simplify-track.js";

/** ~1 metre of latitude, near the equator-ish scale used in the fixtures. */
const M = 1 / 111_320;

function pt(lat: number, lng: number, at = 0, speed = 0): TrackPoint {
  return { lat, lng, at, speed };
}

describe("simplifyTrack", () => {
  it("keeps the first and last point whatever the tolerance", () => {
    const track = [pt(12.9, 77.5, 1), pt(12.9001, 77.5, 2), pt(12.9002, 77.5, 3)];
    const out = simplifyTrack(track, 10_000);
    expect(out).toHaveLength(2);
    expect(out[0]!.at).toBe(1);
    expect(out[1]!.at).toBe(3);
  });

  it("drops interior points on a straight run", () => {
    // Ten collinear points — a rep on a highway. Only the ends carry shape.
    const track = Array.from({ length: 10 }, (_, i) => pt(12.9 + i * 50 * M, 77.5, i));
    expect(simplifyTrack(track, 10)).toHaveLength(2);
  });

  it("keeps a genuine turn", () => {
    // A right-angle: the corner is ~100 m off the straight line between ends.
    const track = [
      pt(12.9, 77.5, 1),
      pt(12.9 + 100 * M, 77.5, 2),
      pt(12.9 + 100 * M, 77.5 + 100 * M, 3),
    ];
    const out = simplifyTrack(track, 10);
    expect(out).toHaveLength(3);
  });

  it("preserves timestamps and speed on the points it keeps", () => {
    // Playback depends on these; dropping them would flatten the timeline.
    const track = [pt(12.9, 77.5, 100, 0), pt(12.9 + 200 * M, 77.5 + 200 * M, 200, 42)];
    const out = simplifyTrack(track, 10);
    expect(out[1]!.at).toBe(200);
    expect(out[1]!.speed).toBe(42);
  });

  it("handles a stationary rep without dividing by zero", () => {
    // GPS drift while parked: every point is the same coordinate.
    const track = Array.from({ length: 5 }, (_, i) => pt(12.9, 77.5, i));
    const out = simplifyTrack(track, 10);
    expect(out).toHaveLength(2);
    expect(out.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))).toBe(true);
  });

  it("returns short tracks untouched", () => {
    expect(simplifyTrack([], 10)).toEqual([]);
    const one = [pt(12.9, 77.5)];
    expect(simplifyTrack(one, 10)).toHaveLength(1);
    const two = [pt(12.9, 77.5), pt(12.91, 77.51)];
    expect(simplifyTrack(two, 10)).toHaveLength(2);
  });

  it("measures to the segment, not the infinite line", () => {
    // A point beyond the far endpoint. Measured against the infinite line it
    // looks close and would be dropped; against the segment it is a real
    // 300 m excursion and must be kept.
    const track = [
      pt(12.9, 77.5, 1),
      pt(12.9 + 300 * M, 77.5, 2),
      pt(12.9 + 100 * M, 77.5, 3),
    ];
    expect(simplifyTrack(track, 10)).toHaveLength(3);
  });

  it("a tighter tolerance never keeps fewer points", () => {
    const track = Array.from({ length: 40 }, (_, i) =>
      pt(12.9 + i * 20 * M, 77.5 + Math.sin(i / 3) * 30 * M, i),
    );
    const coarse = simplifyTrack(track, 50).length;
    const fine = simplifyTrack(track, 5).length;
    expect(fine).toBeGreaterThanOrEqual(coarse);
    expect(fine).toBeLessThanOrEqual(track.length);
  });
});
