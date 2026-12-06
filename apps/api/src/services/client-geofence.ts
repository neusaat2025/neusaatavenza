import { z } from "zod";

export const CLIENT_GEOFENCE_MIN_METERS = 50;
export const CLIENT_GEOFENCE_MAX_METERS = 5_000;

/** Shared policy for doctor, chemist, stockist and farm visit radiuses. */
export const clientGeofenceRadius = z
  .number()
  .int()
  .min(CLIENT_GEOFENCE_MIN_METERS)
  .max(CLIENT_GEOFENCE_MAX_METERS);
