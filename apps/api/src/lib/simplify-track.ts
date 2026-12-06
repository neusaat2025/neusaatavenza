/**
 * Ramer–Douglas–Peucker simplification for a GPS track.
 *
 * Used by the cleanup worker to replace a session's raw points with a polyline
 * that keeps the route recognisable — every turn, every stop — while releasing
 * the per-30-second detail that nothing reads after a month.
 *
 * Distances are computed in metres on a local equirectangular projection. Over
 * the span of one working day's travel the error against a full geodesic is far
 * below the tolerance we simplify at, and it avoids a trig call per point.
 */
export interface TrackPoint {
  lat: number;
  lng: number;
  /** Unix seconds. Preserved so playback keeps its timing. */
  at: number;
  /** km/h. */
  speed: number;
}

const EARTH_RADIUS_M = 6_371_000;

/** Perpendicular distance from `p` to the segment `a`–`b`, in metres. */
function perpendicularDistanceM(p: TrackPoint, a: TrackPoint, b: TrackPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  // Scale longitude by cos(lat) so a degree east matches a degree north.
  const latScale = Math.cos(toRad((a.lat + b.lat) / 2));
  const ax = toRad(a.lng) * latScale * EARTH_RADIUS_M;
  const ay = toRad(a.lat) * EARTH_RADIUS_M;
  const bx = toRad(b.lng) * latScale * EARTH_RADIUS_M;
  const by = toRad(b.lat) * EARTH_RADIUS_M;
  const px = toRad(p.lng) * latScale * EARTH_RADIUS_M;
  const py = toRad(p.lat) * EARTH_RADIUS_M;

  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;

  // A degenerate segment (the rep did not move) — fall back to point distance.
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay);

  // Projection parameter, clamped so we measure to the segment, not the
  // infinite line — otherwise a point beyond an endpoint reads as closer than
  // it is and gets dropped.
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Simplify `points` so no removed point lies further than `toleranceMeters`
 * from the retained line. First and last points are always kept.
 */
export function simplifyTrack(points: TrackPoint[], toleranceMeters: number): TrackPoint[] {
  if (points.length <= 2 || toleranceMeters <= 0) return [...points];

  // Iterative rather than recursive: a full day can be a few thousand points,
  // and deep recursion on a near-straight highway run would risk the stack.
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start < 2) continue;

    let furthest = -1;
    let furthestDistance = 0;
    for (let i = start + 1; i < end; i++) {
      const distance = perpendicularDistanceM(points[i]!, points[start]!, points[end]!);
      if (distance > furthestDistance) {
        furthestDistance = distance;
        furthest = i;
      }
    }

    if (furthestDistance > toleranceMeters && furthest > 0) {
      keep[furthest] = true;
      stack.push([start, furthest], [furthest, end]);
    }
  }

  return points.filter((_, i) => keep[i]);
}
