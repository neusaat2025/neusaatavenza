// Free/open mapping helpers backed by OSRM + Nominatim (OpenStreetMap).
// No API keys or billing. Endpoints are configurable so a self-hosted OSRM /
// Nominatim can be used in production:
//   OSRM_URL       (default https://router.project-osrm.org)
//   GEOCODER_URL   (default https://nominatim.openstreetmap.org)
// A descriptive User-Agent is required by the public Nominatim usage policy.
import axios from "axios";

const OSRM_URL = process.env.OSRM_URL ?? "https://router.project-osrm.org";
const GEOCODER_URL = process.env.GEOCODER_URL ?? "https://nominatim.openstreetmap.org";
const USER_AGENT = process.env.GEOCODER_USER_AGENT ?? "NeusaatAvenza/1.0";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface TracePoint extends LatLng {
  accuracy?: number | null;
  timestamp?: number | null;
}

export interface OptimizedRoute {
  /** Order in which to visit the input waypoints (indexes into the input array). */
  order: number[];
  /** Total driving distance in metres. */
  distanceMeters: number;
  /** Total driving duration in seconds. */
  durationSeconds: number;
  /** Encoded polyline geometry (if requested) or null. */
  geometry: string | null;
}

function coordString(points: LatLng[]): string {
  // OSRM expects lng,lat pairs separated by semicolons.
  return points.map((p) => `${p.lng},${p.lat}`).join(";");
}

/**
 * Optimise the visiting order for a set of stops using OSRM's Trip service
 * (solves an approximate Travelling Salesman Problem). The first stop is kept
 * as the fixed source (the rep's start point).
 */
export async function optimizeRoute(points: LatLng[]): Promise<OptimizedRoute> {
  if (points.length < 2) {
    return { order: points.map((_, i) => i), distanceMeters: 0, durationSeconds: 0, geometry: null };
  }
  const url = `${OSRM_URL}/trip/v1/driving/${coordString(points)}`;
  const resp = await axios.get(url, {
    params: { source: "first", roundtrip: false, overview: "full", geometries: "polyline" },
    headers: { "User-Agent": USER_AGENT },
    timeout: 15_000,
  });
  const data = resp.data;
  if (data.code !== "Ok" || !data.trips?.length) {
    throw new Error(`OSRM trip failed: ${data.code ?? "unknown"}`);
  }
  const trip = data.trips[0];
  // waypoints[i].waypoint_index gives the position of input i in the optimised order.
  const order = data.waypoints
    .map((w: { waypoint_index: number }, i: number) => ({ input: i, pos: w.waypoint_index }))
    .sort((a: { pos: number }, b: { pos: number }) => a.pos - b.pos)
    .map((w: { input: number }) => w.input);
  return {
    order,
    distanceMeters: Math.round(trip.distance ?? 0),
    durationSeconds: Math.round(trip.duration ?? 0),
    geometry: trip.geometry ?? null,
  };
}

/** Plain point-to-point (or multi-stop, in given order) driving route. */
export async function routeBetween(points: LatLng[]): Promise<{ distanceMeters: number; durationSeconds: number; geometry: string | null }> {
  if (points.length < 2) return { distanceMeters: 0, durationSeconds: 0, geometry: null };
  const url = `${OSRM_URL}/route/v1/driving/${coordString(points)}`;
  const resp = await axios.get(url, {
    params: { overview: "full", geometries: "polyline" },
    headers: { "User-Agent": USER_AGENT },
    timeout: 15_000,
  });
  const data = resp.data;
  if (data.code !== "Ok" || !data.routes?.length) throw new Error(`OSRM route failed: ${data.code ?? "unknown"}`);
  const r = data.routes[0];
  return { distanceMeters: Math.round(r.distance ?? 0), durationSeconds: Math.round(r.duration ?? 0), geometry: r.geometry ?? null };
}

/**
 * Driving distance and route line between two points, as plain coordinates.
 *
 * Used to estimate travel across a period the phone sent no location. The
 * result is stored once per gap and reported as *estimated*, never mixed into
 * tracked distance unlabelled. Short timeout: this runs in the background after
 * an upload, and a slow router must not hold anything up.
 */
export async function roadPathBetween(from: LatLng, to: LatLng, timeoutMs = 4_000): Promise<{ distanceMeters: number; path: LatLng[] }> {
  const url = `${OSRM_URL}/route/v1/driving/${coordString([from, to])}`;
  const resp = await axios.get(url, {
    params: { overview: "full", geometries: "geojson" },
    headers: { "User-Agent": USER_AGENT },
    timeout: timeoutMs,
  });
  const data = resp.data as { code?: string; routes?: Array<{ distance?: number; geometry?: { coordinates?: Array<[number, number]> } }> };
  if (data.code !== "Ok" || !data.routes?.length) throw new Error(`OSRM route failed: ${data.code ?? "unknown"}`);
  const route = data.routes[0]!;
  return {
    distanceMeters: Math.round(route.distance ?? 0),
    path: (route.geometry?.coordinates ?? []).map(([lng, lat]) => ({ lat, lng })),
  };
}

/**
 * Align an observed GPS trace to plausible roads for display only.
 *
 * Callers must never use this result for payroll or attendance distance: OSRM
 * may infer a nearby road which the rep did not take. `gaps=split` also keeps
 * outages as visible breaks instead of drawing an invented connector.
 */
export async function matchTrace(points: TracePoint[]): Promise<LatLng[][]> {
  if (points.length < 2) return points.length ? [[points[0]!]] : [];
  const url = `${OSRM_URL}/match/v1/driving/${coordString(points)}`;
  const timestamps = points.map((point) => point.timestamp == null ? "" : Math.round(point.timestamp).toString()).join(";");
  const radiuses = points.map((point) => Math.max(5, Math.min(100, point.accuracy ?? 25)).toFixed(0)).join(";");
  const resp = await axios.get(url, {
    params: {
      overview: "full",
      geometries: "geojson",
      tidy: true,
      gaps: "split",
      radiuses,
      ...(points.every((point) => point.timestamp != null) ? { timestamps } : {}),
    },
    headers: { "User-Agent": USER_AGENT },
    timeout: 3_000,
  });
  const data = resp.data as {
    code?: string;
    matchings?: Array<{ confidence?: number; geometry?: { coordinates?: Array<[number, number]> } }>;
  };
  if (data.code !== "Ok" || !data.matchings?.length) {
    throw new Error(`OSRM match failed: ${data.code ?? "unknown"}`);
  }
  const matched = data.matchings
    .filter((matching) => (matching.confidence ?? 0) >= 0.35)
    .map((matching) => (matching.geometry?.coordinates ?? [])
      .map(([lng, lat]) => ({ lat, lng })))
    .filter((leg) => leg.length > 1);
  if (!matched.length) throw new Error("OSRM match confidence was too low");
  return matched;
}

export interface GeocodeResult {
  displayName: string;
  lat: number;
  lng: number;
}

/** Forward geocode a free-text address via Nominatim. */
export async function geocode(query: string, limit = 5): Promise<GeocodeResult[]> {
  const resp = await axios.get(`${GEOCODER_URL}/search`, {
    params: { q: query, format: "json", limit, addressdetails: 0 },
    headers: { "User-Agent": USER_AGENT },
    timeout: 15_000,
  });
  return (resp.data as Array<{ display_name: string; lat: string; lon: string }>).map((r) => ({
    displayName: r.display_name,
    lat: Number(r.lat),
    lng: Number(r.lon),
  }));
}

/** Reverse geocode a coordinate to a human-readable address. */
export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  const resp = await axios.get(`${GEOCODER_URL}/reverse`, {
    params: { lat, lon: lng, format: "json" },
    headers: { "User-Agent": USER_AGENT },
    timeout: 15_000,
  });
  return (resp.data as { display_name?: string })?.display_name ?? null;
}

/** Haversine distance in km — used to find nearby clients without a network call. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return R * 2 * Math.asin(Math.sqrt(h));
}
