// The crash this file exists to prevent:
//
//   Unsupported operation: Infinity or NaN toInt
//
// thrown from `TileLayer` the moment it rounds a zoom to a tile level. Opening
// a rep's day in Live Tracking hit it reliably, and the cause was never bad
// code in the map widget — it was the data.
//
// `CameraFit.bounds` derives zoom by dividing the viewport by the span of the
// bounds. A rep who checked in and never moved produces a span of zero, so the
// scale is infinite; a NaN or out-of-range coordinate poisons the bounds the
// same way. `MapOptions` leaves `maxZoom` null by default, so nothing clamps
// the result back into range before `toInt()` sees it.
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:pharmarep_mobile/shared/map/safe_map.dart';

void main() {
  group('safeLatLng', () {
    test('accepts an ordinary Indian coordinate', () {
      final point = safeLatLng(19.076, 72.877);
      expect(point, isNotNull);
      expect(point!.latitude, closeTo(19.076, 1e-9));
    });

    test('rejects NaN and infinity', () {
      expect(safeLatLng(double.nan, 72.877), isNull);
      expect(safeLatLng(19.076, double.nan), isNull);
      expect(safeLatLng(double.infinity, 72.877), isNull);
      expect(safeLatLng(19.076, double.negativeInfinity), isNull);
    });

    test('rejects coordinates outside the legal range', () {
      expect(safeLatLng(91, 72.877), isNull);
      expect(safeLatLng(-90.1, 72.877), isNull);
      expect(safeLatLng(19.076, 180.5), isNull);
    });

    test('rejects nulls', () {
      expect(safeLatLng(null, 72.877), isNull);
      expect(safeLatLng(19.076, null), isNull);
    });

    test('rejects Null Island, which is how a dropped coordinate arrives', () {
      // `LiveRep.fromJson` defaults a missing lat/lng to 0. Plotted, that drags
      // the camera — and any bounds containing it — into the Atlantic.
      expect(safeLatLng(0, 0), isNull);
      // A genuine zero on one axis only is still a real place.
      expect(safeLatLng(0, 72.877), isNotNull);
    });
  });

  group('plottable', () {
    test('drops what cannot be plotted and keeps the order of the rest', () {
      final points = plottable([
        const LatLng(19.1, 72.8),
        const LatLng(0, 0),
        const LatLng(19.2, 72.9),
      ]);
      expect(points, hasLength(2));
      expect(points.first.latitude, closeTo(19.1, 1e-9));
      expect(points.last.latitude, closeTo(19.2, 1e-9));
    });

    test('tolerates nulls in the list', () {
      expect(plottable([null, const LatLng(19.1, 72.8), null]), hasLength(1));
    });
  });

  group('SafeCamera', () {
    test('fits a real multi-point route', () {
      final camera = SafeCamera.forPoints(const [
        LatLng(19.05, 72.82),
        LatLng(19.15, 72.90),
      ]);
      expect(camera.fit, isNotNull);
      expect(camera.center.latitude, closeTo(19.10, 1e-6));
      expect(camera.zoom.isFinite, isTrue);
    });

    test('refuses to fit a single point — this is the crash', () {
      // One point has no span. `CameraFit.bounds` on it asks for infinite
      // magnification, and the tile layer dies rounding that to an int.
      final camera = SafeCamera.forPoints(const [LatLng(19.076, 72.877)]);
      expect(camera.fit, isNull);
      expect(camera.center.latitude, closeTo(19.076, 1e-6));
      expect(camera.zoom.isFinite, isTrue);
      expect(camera.zoom, lessThanOrEqualTo(kMaxMapZoom));
    });

    test('refuses to fit a rep who stood still all day', () {
      // Identical-to-the-metre fixes are what a stationary phone actually
      // produces, and they collapse the bounds exactly like a single point.
      final camera = SafeCamera.forPoints(const [
        LatLng(19.076000, 72.877000),
        LatLng(19.076001, 72.877001),
        LatLng(19.076000, 72.877002),
      ]);
      expect(camera.fit, isNull);
      expect(camera.zoom.isFinite, isTrue);
    });

    test('falls back to a sane view when every point is unusable', () {
      final camera = SafeCamera.forPoints(const [
        LatLng(0, 0),
        LatLng(double.nan, double.nan),
      ]);
      expect(camera.fit, isNull);
      expect(camera.center, kFallbackCenter);
      expect(camera.zoom, kFallbackZoom);
      expect(camera.hasGeometry, isFalse);
    });

    test('handles an empty list without throwing', () {
      final camera = SafeCamera.forPoints(const []);
      expect(camera.fit, isNull);
      expect(camera.zoom.isFinite, isTrue);
    });

    test('ignores unusable points mixed into a good route', () {
      final camera = SafeCamera.forPoints(const [
        LatLng(19.05, 72.82),
        LatLng(0, 0),
        LatLng(double.nan, 72.9),
        LatLng(19.15, 72.90),
      ]);
      // The centre is the midpoint of the two real points; Null Island would
      // have pulled it to roughly 9.5, 36.4.
      expect(camera.center.latitude, closeTo(19.10, 1e-6));
      expect(camera.fit, isNotNull);
    });

    test('always produces finite, clamped map options', () {
      for (final points in <List<LatLng>>[
        const [],
        const [LatLng(19.076, 72.877)],
        const [LatLng(19.05, 72.82), LatLng(19.15, 72.90)],
        const [LatLng(double.nan, double.nan)],
        // A pole-to-pole span: the widest legal input there is.
        const [LatLng(-90, -180), LatLng(90, 180)],
      ]) {
        final options = SafeCamera.forPoints(points).toOptions();
        expect(options.initialZoom.isFinite, isTrue, reason: '$points');
        expect(options.initialZoom, lessThanOrEqualTo(kMaxMapZoom));
        expect(options.initialZoom, greaterThanOrEqualTo(kMinMapZoom));
        expect(options.maxZoom, kMaxMapZoom);
        expect(options.initialCenter.latitude.isFinite, isTrue);
        expect(options.initialCenter.longitude.isFinite, isTrue);
      }
    });

    test('clamps a caller asking for an impossible zoom', () {
      final camera = SafeCamera.forPoints(
        const [LatLng(19.076, 72.877)],
        singlePointZoom: 40,
      );
      expect(camera.zoom, kMaxMapZoom);
    });

    test('respects the padding a caller asks for', () {
      final camera = SafeCamera.forPoints(
        const [LatLng(19.05, 72.82), LatLng(19.15, 72.90)],
        padding: const EdgeInsets.all(64),
      );
      expect(camera.fit, isNotNull);
    });
  });
}
