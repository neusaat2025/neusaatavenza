import { describe, expect, it } from "vitest";
import {
  CLIENT_GEOFENCE_MAX_METERS,
  CLIENT_GEOFENCE_MIN_METERS,
  clientGeofenceRadius,
} from "./client-geofence.js";

describe("client visit radius policy", () => {
  it("accepts the complete configured range", () => {
    expect(clientGeofenceRadius.parse(CLIENT_GEOFENCE_MIN_METERS)).toBe(50);
    expect(clientGeofenceRadius.parse(CLIENT_GEOFENCE_MAX_METERS)).toBe(5_000);
  });

  it("rejects values outside 50 to 5,000 metres", () => {
    expect(clientGeofenceRadius.safeParse(49).success).toBe(false);
    expect(clientGeofenceRadius.safeParse(5_001).success).toBe(false);
  });
});
