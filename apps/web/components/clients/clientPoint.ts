/**
 * Reading a client record's pin, without pulling in a map.
 *
 * Deliberately its own module. These helpers live beside `ProposedLocationMap`
 * conceptually, but that file imports Leaflet, which touches `window` at module
 * scope — so a single static `import { pointOf }` from a component drags the
 * whole mapping stack into the server bundle and the page fails to prerender
 * with "window is not defined", however carefully the map itself was loaded
 * with `dynamic({ ssr: false })`.
 */

/** Read a coordinate that may arrive as a number or a string. */
export function coord(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * The pin a record carries, or null when it has none.
 *
 * Null rather than a default: a great many client records have no coordinates,
 * and a map centred on null island is worse than no map — it asserts a location
 * that does not exist.
 */
export function pointOf(record: Record<string, unknown> | undefined | null): LatLng | null {
  if (!record) return null;
  const lat = coord(record.latitude);
  const lng = coord(record.longitude);
  return lat === null || lng === null ? null : { lat, lng };
}

/** Metres between two points, on a sphere. */
export function metresBetween(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
