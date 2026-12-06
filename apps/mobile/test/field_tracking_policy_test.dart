import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/location/field_day_tracking_service.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
void main() {
  test('transport negotiation does not change GPS or legacy defaults', () {
    expect(const FieldDayConfig().batchedTransport, false);
    final config = FieldDayConfig.fromJson({'transportPolicy': {'version': 1, 'mode':'batch_15m', 'stationaryPilot': false}});
    expect(config.batchedTransport, true);
    expect(config.stationaryPilot, false);
    expect(config.policy.movingIntervalSeconds,30);
    expect(FieldDayConfig.fromJson({'transportPolicy': {'version':2, 'mode':'batch_15m'}}).batchedTransport,false);
  });
  test('scheduled pending points are healthy while failures remain actionable', () {
    const scheduled = FieldTrackingHealthState(captureState: FieldCaptureState.recording, uploadState: FieldUploadState.pending, pendingPoints: 2);
    expect(scheduled.healthy, isTrue);
    expect(scheduled.health, FieldTrackingHealth.live);
    for (final state in [
      const FieldTrackingHealthState(captureState: FieldCaptureState.recording, uploadState: FieldUploadState.offline, networkAvailable: false),
      const FieldTrackingHealthState(captureState: FieldCaptureState.recording, uploadState: FieldUploadState.retrying),
      const FieldTrackingHealthState(captureState: FieldCaptureState.recording, uploadState: FieldUploadState.pending, lastError: 'Upload failed'),
    ]) {
      expect(state.healthy, isFalse);
      expect(state.health, FieldTrackingHealth.uploadDelayed);
    }
  });
  test('missing policy retains current native and Dart cadence', () {
    final policy = FieldDayTrackingPolicy.fromJson({});
    expect(policy.movingIntervalSeconds, 30);
    expect(policy.stationaryIntervalSeconds, 120);
    expect(policy.uploadIntervalSeconds, 60);
    expect(policy.nativeUploadIntervalSeconds, 120);
  });
  test('cached policy round trips and rejects unsafe intervals', () {
    final policy = FieldDayTrackingPolicy.fromJson({'movingIntervalSeconds': 60, 'stationaryIntervalSeconds': 180, 'uploadIntervalSeconds': 180, 'nativeUploadIntervalSeconds': 180});
    expect(FieldDayTrackingPolicy.fromJson(policy.toJson()).toJson(), policy.toJson());
    for (final value in [0, -1, 1.5, 1800, '60']) {
      expect(FieldDayTrackingPolicy.fromJson({'uploadIntervalSeconds': value}).uploadIntervalSeconds, 60);
    }
  });
}
