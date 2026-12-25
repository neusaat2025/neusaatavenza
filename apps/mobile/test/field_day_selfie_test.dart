// Selfie capture is the human half of the check-in evidence chain, and until
// now it carried no location at all — `POST /selfie/submit` received only the
// image, a liveness flag and a purpose. A stored selfie therefore proved that
// *someone* photographed themselves, not that they were where they claimed. A
// manager reviewing a flagged day could see the face and the route but had no
// way to tie the two together.
//
// Separately, `fieldDayRequireEndSelfie` was advertised by
// `GET /field-days/config` and (since the last pass) enforced by the checkout
// route — but no client ever called that endpoint or captured an end selfie, so
// a tenant switching the setting on would have had every checkout rejected.
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/core/location/location_integrity_service.dart';
import 'package:pharmarep_mobile/core/selfie/selfie_service.dart';

/// A capture payload as `LocationIntegrityService` produces one.
LocationIntegrityPayload fix({
  double lat = 18.5204,
  double lng = 73.8567,
  double accuracy = 12.5,
  bool mocked = false,
}) =>
    LocationIntegrityPayload(
      latitude: lat,
      longitude: lng,
      accuracy: accuracy,
      speed: 0,
      heading: 0,
      altitude: 0,
      capturedAt: DateTime.utc(2026, 8, 14, 9),
      isMocked: mocked,
      vpnActive: false,
      vpnDetectionSupported: true,
      rootDetected: false,
      emulatorDetected: false,
      gpsAgeMs: 0,
      devModeEnabled: false,
      mockPackageInstalled: false,
      networkCountryCode: 'in',
      cellTower: null,
      sessionId: 'sess_test',
      platform: 'android',
    );

void main() {
  group('selfie payload', () {
    test('carries the capture location when a fix is supplied', () {
      final body = selfiePayload(
        bytes: Uint8List.fromList([1, 2, 3]),
        purpose: 'field_day_start',
        clientId: 'sel-1',
        at: fix(),
      );
      expect(body['lat'], 18.5204);
      expect(body['lng'], 73.8567);
      expect(body['accuracy'], 12.5);
      expect(body['isMocked'], false);
    });

    test('propagates the mock flag so the server can refuse to verify it', () {
      final body = selfiePayload(
        bytes: Uint8List.fromList([1]),
        at: fix(mocked: true),
      );
      expect(body['isMocked'], true);
    });

    test('omits location entirely when no fix is available', () {
      // The server treats the fields as optional; sending nulls would store a
      // 0,0 coordinate that reads as the Gulf of Guinea.
      final body = selfiePayload(bytes: Uint8List.fromList([1]));
      expect(body.containsKey('lat'), isFalse);
      expect(body.containsKey('lng'), isFalse);
      expect(body.containsKey('accuracy'), isFalse);
      expect(body.containsKey('isMocked'), isFalse);
    });

    test('encodes the image and always sends purpose and liveness', () {
      final body = selfiePayload(
        bytes: Uint8List.fromList([10, 20, 30]),
        purpose: 'field_day_checkout',
      );
      expect(body['imageBase64'], base64Encode([10, 20, 30]));
      expect(body['purpose'], 'field_day_checkout');
      expect(body['livenessOk'], true);
    });

    test('visitId and clientId are only present when given', () {
      final bare = selfiePayload(bytes: Uint8List.fromList([1]));
      expect(bare.containsKey('visitId'), isFalse);
      expect(bare.containsKey('clientId'), isFalse);

      final full = selfiePayload(
        bytes: Uint8List.fromList([1]),
        visitId: 'v-1',
        clientId: 'c-1',
      );
      expect(full['visitId'], 'v-1');
      expect(full['clientId'], 'c-1');
    });
  });

  group('field-day config', () {
    test('reads the tenant end-selfie requirement', () {
      final cfg = FieldDayConfig.fromJson(const {
        'enabled': true,
        'requireEndSelfie': true,
      });
      expect(cfg.enabled, isTrue);
      expect(cfg.requireEndSelfie, isTrue);
    });

    test('a missing enabled flag means enabled, matching the server default', () {
      // The route computes `settings.fieldDayTrackingEnabled !== false`, so an
      // absent value is *on*. Reading it as false would hide field days from a
      // tenant that never configured the setting.
      expect(FieldDayConfig.fromJson(const {}).enabled, isTrue);
    });

    test('end selfie is off unless explicitly switched on', () {
      expect(FieldDayConfig.fromJson(const {}).requireEndSelfie, isFalse);
      expect(
        FieldDayConfig.fromJson(const {'requireEndSelfie': 'yes'}).requireEndSelfie,
        isFalse,
        reason: 'only a real boolean true enables it',
      );
    });

    test('an explicitly disabled tenant is respected', () {
      expect(FieldDayConfig.fromJson(const {'enabled': false}).enabled, isFalse);
    });

    test('reads the server tracking cadence and upload policy', () {
      final policy = FieldDayConfig.fromJson(const {
        'policy': {
          'movingIntervalSeconds': 45,
          'stationaryIntervalSeconds': 110,
          'uploadIntervalSeconds': 55,
          'maxBatchSize': 80,
          'trustedAccuracyMeters': 90,
        },
      }).policy;

      expect(policy.movingIntervalSeconds, 45);
      expect(policy.stationaryIntervalSeconds, 110);
      expect(policy.uploadIntervalSeconds, 55);
      expect(policy.maxBatchSize, 80);
      expect(policy.trustedAccuracyMeters, 90);
    });

    test('a cadence below the 30 second floor falls back to the default', () {
      final policy = FieldDayConfig.fromJson(const {
        'policy': {'movingIntervalSeconds': 25},
      }).policy;
      expect(policy.movingIntervalSeconds, 30);
    });

    test('older servers can still supply flushIntervalSeconds', () {
      final policy = FieldDayConfig.fromJson(const {
        'policy': {'flushIntervalSeconds': 75},
      }).policy;
      expect(policy.uploadIntervalSeconds, 75);
    });
  });
}
