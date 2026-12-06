export interface CircleInput {
  latitude: number;
  longitude: number;
  geofenceRadiusMeters: number;
}

export interface TerritoryBounds {
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}

/**
 * Compute a bounding box from a circle so older rectangle-based map logic
 * remains compatible while we store center/radius as the source of truth.
 */
export function computeBoundsFromCircle(input: CircleInput): TerritoryBounds {
  const { latitude, longitude, geofenceRadiusMeters } = input;

  const earthRadiusMeters = 6_371_000;
  const latDelta = (geofenceRadiusMeters / earthRadiusMeters) * (180 / Math.PI);
  const lonDelta =
    (geofenceRadiusMeters / (earthRadiusMeters * Math.cos((latitude * Math.PI) / 180))) * (180 / Math.PI);

  return {
    latMin: latitude - latDelta,
    latMax: latitude + latDelta,
    lngMin: longitude - lonDelta,
    lngMax: longitude + lonDelta,
  };
}
