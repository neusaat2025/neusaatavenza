// The visit confirm step said "Location verified" whenever a GPS fix existed,
// even 121.8 km from the clinic (Android test 6 Dec 2026, BUG-011). It now says
// what the geofence check will say.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/location/geofence_validator.dart';

void main() {
  test('inside the radius', () {
    expect(GeofenceValidator.confirmLabel(repLat: 12.9716, repLng: 77.5946, clinicLat: 12.9717, clinicLng: 77.5946, radiusMeters: 300),
        'Within 300 m of the clinic');
  });

  test('outside the radius says it will be reviewed, with the distance', () {
    expect(GeofenceValidator.confirmLabel(repLat: 12.1309, repLng: 78.3626, clinicLat: 12.9716, clinicLng: 77.5946, radiusMeters: 300),
        startsWith('125'));
    expect(GeofenceValidator.confirmLabel(repLat: 12.1309, repLng: 78.3626, clinicLat: 12.9716, clinicLng: 77.5946, radiusMeters: 300),
        endsWith('km from the clinic · will be marked for review'));
  });

  test('a clinic without a map location', () {
    expect(GeofenceValidator.confirmLabel(repLat: 12.1, repLng: 78.3, clinicLat: null, clinicLng: null, radiusMeters: 300),
        'Location captured · the clinic has no map location');
  });
}
