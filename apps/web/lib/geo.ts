/**
 * Guards between stored GPS and Leaflet.
 *
 * Leaflet throws `Bounds are not valid` on an empty `latLngBounds`, and a NaN
 * coordinate propagates silently into `fitBounds` until the map renders at an
 * undefined zoom. The mobile client hit the same class of bug harder —
 * flutter_map turns a zero-span bounds into `Unsupported operation: Infinity or
 * NaN toInt` — so both platforms now filter the same way before any coordinate
 * reaches a map.
 */

export type LatLngTuple = [number, number];
export type TrailTuple = [number, number, number, number, number?];

/**
 * Whether a coordinate can be drawn.
 *
 * `(0, 0)` is excluded deliberately: it is not a place any rep on this product
 * has been, and it is exactly what a dropped coordinate looks like once a
 * missing value has been defaulted to zero. Plotted, it drags the map — and
 * any bounds containing it — into the Atlantic.
 */
export function isPlottable(lat: unknown, lng: unknown): boolean {
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return !(lat === 0 && lng === 0);
}

/**
 * [isPlottable] with the narrowing TypeScript cannot infer from a two-argument
 * predicate — the caller usually holds `number | null` on both axes.
 */
export function asLatLng(lat: unknown, lng: unknown): LatLngTuple | null {
  return isPlottable(lat, lng) ? [lat as number, lng as number] : null;
}

/** Drops every trail point that cannot be drawn, preserving order. */
export function plottableTrail(trail: readonly TrailTuple[] | undefined): TrailTuple[] {
  if (!trail) return [];
  return trail.filter((point) => Array.isArray(point) && isPlottable(point[0], point[1]));
}

/** The `[lat, lng]` pairs Leaflet's polyline and bounds helpers take. */
export function toLatLngs(trail: readonly TrailTuple[]): LatLngTuple[] {
  return trail.map(([lat, lng]) => [lat, lng] as LatLngTuple);
}
