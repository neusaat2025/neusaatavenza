// A company may let only managers and admins set a client's radius, and may
// refuse check-ins outside it. The phone reads both from /field-days/config
// and applies the same check the server does.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/core/location/geofence_validator.dart';

void main() {
  group('ClientLocationRules', () {
    test('an older server, or a company that never set them, keeps today\'s behaviour', () {
      final config = FieldDayConfig.fromJson(const {});
      expect(config.clientLocation.radiusEditable, isTrue);
      expect(config.clientLocation.blockOutside, isFalse);
      expect(config.clientLocation.defaultFor('stockist'), 200);
      expect(config.clientLocation.defaultFor('doctor'), 100);
    });

    test('reads a company\'s rules, and survives the offline cache round trip', () {
      final rules = ClientLocationRules.fromJson(const {
        'radiusEditable': false, 'outsideRadius': 'block', 'blockMaxAccuracy': 30,
        'defaultRadius': {'doctor': 50, 'chemist': 75, 'stockist': 150, 'farm': 300},
      });
      expect(rules.radiusEditable, isFalse);
      expect(rules.blockOutside, isTrue);
      expect(rules.blockMaxAccuracy, 30);
      expect(rules.defaultFor('chemist'), 75);
      final again = ClientLocationRules.fromJson(rules.toJson());
      expect(again.toJson(), rules.toJson());
    });
  });

  group('blockReason', () {
    const pinLat = 12.9716, pinLng = 77.5946;
    double north(double m) => pinLat + m / 111195;
    String? reason(double metres, double accuracy) => GeofenceValidator.blockReason(
        repLat: north(metres), repLng: pinLng, clinicLat: pinLat, clinicLng: pinLng,
        clinicName: 'Dr Asha', radiusMeters: 100, accuracyMeters: accuracy, maxAccuracyMeters: 50);

    test('inside the radius, allowing for accuracy', () {
      expect(reason(60, 10), isNull);
      expect(reason(120, 30), isNull);
    });

    test('outside the radius says how far and what is allowed', () {
      expect(reason(400, 10), 'You are 390 m from Dr Asha. Check-in is allowed within 100 m.');
    });

    test('a vague reading cannot check in', () {
      expect(reason(10, 120), startsWith('GPS is accurate to ±120 m.'));
    });

    test('the confirm step says the check-in is not allowed', () {
      expect(GeofenceValidator.confirmLabel(repLat: north(400), repLng: pinLng, clinicLat: pinLat, clinicLng: pinLng, radiusMeters: 100, blocking: true),
          '400 m from the clinic · outside the 100 m radius, check-in not allowed');
    });
  });
}
