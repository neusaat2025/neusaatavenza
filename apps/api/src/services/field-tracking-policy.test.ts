import { describe, it, expect } from 'vitest';
import { fieldTrackingIntervals } from './field-tracking-policy.js';
describe('field tracking intervals', () => {
  it('preserves existing Flutter and native defaults', () => {
    expect(fieldTrackingIntervals({})).toEqual({ movingIntervalSeconds: 30, stationaryIntervalSeconds: 120, uploadIntervalSeconds: 60, nativeUploadIntervalSeconds: 120 });
  });
  it('accepts pilot overrides and rejects unsafe or malformed intervals', () => {
    expect(fieldTrackingIntervals({ FIELD_TRACKING_MOVING_SECONDS: '60', FIELD_TRACKING_STATIONARY_SECONDS: '180', FIELD_TRACKING_UPLOAD_SECONDS: '180', FIELD_TRACKING_NATIVE_UPLOAD_SECONDS: '180' }).movingIntervalSeconds).toBe(60);
    for (const value of ['0', '-1', 'abc', '30.5', 'Infinity', '1800']) {
      expect(fieldTrackingIntervals({ FIELD_TRACKING_UPLOAD_SECONDS: value }).uploadIntervalSeconds).toBe(60);
    }
    expect(fieldTrackingIntervals({ FIELD_TRACKING_MOVING_SECONDS: '120', FIELD_TRACKING_STATIONARY_SECONDS: '30' }).stationaryIntervalSeconds).toBe(120);
  });
});
