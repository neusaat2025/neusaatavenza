/** Preserve deployed cadence. Longer batching needs a separate evidence-age review. */
export function fieldTrackingIntervals(env: Record<string, string | undefined> = process.env) {
  const interval = (key: string, fallback: number) => {
    const raw = env[key];
    const value = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(value) && value >= 30 && value <= 240 ? value : fallback;
  };
  const movingIntervalSeconds = interval('FIELD_TRACKING_MOVING_SECONDS', 30);
  return {
    movingIntervalSeconds,
    stationaryIntervalSeconds: Math.max(movingIntervalSeconds, interval('FIELD_TRACKING_STATIONARY_SECONDS', 120)),
    uploadIntervalSeconds: interval('FIELD_TRACKING_UPLOAD_SECONDS', 60),
    nativeUploadIntervalSeconds: interval('FIELD_TRACKING_NATIVE_UPLOAD_SECONDS', 120),
  };
}
