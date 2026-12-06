/// Everything that stands between untrusted GPS data and flutter_map's camera
/// maths.
///
/// `CameraFit.bounds` derives a zoom by dividing the viewport size by the span
/// of the bounds. Two inputs break that division and both arrive routinely from
/// a real device:
///
///  * **A zero-span bounds** — every point identical, which is exactly what a
///    rep who checked in and never moved produces. The scale is then infinite,
///    the zoom is infinite, and `TileLayer` crashes the frame with
///    `Unsupported operation: Infinity or NaN toInt` the instant it rounds that
///    zoom to a tile level.
///  * **A non-finite or out-of-range coordinate** — NaN from a `0/0` server
///    computation, or a latitude past ±90 from a corrupt row. `LatLngBounds`
///    propagates it and the same `toInt()` blows up.
///
/// `MapOptions` also leaves `maxZoom` null by default, so nothing downstream
/// clamps an infinite zoom back into range. [kMaxMapZoom] closes that gap.
library;

import 'package:flutter/widgets.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';

/// Tile providers stop serving above 19; 18 keeps a margin and is well inside
/// anything `toInt()` can represent.
const double kMaxMapZoom = 18;
const double kMinMapZoom = 2;

/// Where to look when there is nothing to look at. Geographic centre of India —
/// every tenant on this product is Indian, so an empty map still opens
/// somewhere recognisable rather than in the Atlantic.
const LatLng kFallbackCenter = LatLng(20.5937, 78.9629);
const double kFallbackZoom = 4;

/// Roughly 11 metres. A bounds tighter than this is a stationary rep, not a
/// route: fitting it would demand a zoom no tile server has.
const double _degenerateSpanDegrees = 1e-4;

/// A coordinate the map can actually plot.
///
/// Rejects nulls, NaN, ±Infinity and out-of-range values. Also rejects Null
/// Island: `(0, 0)` is never a real position for this product, and several
/// models in this codebase (`LiveRep.fromJson`, for one) default a missing
/// `lat`/`lng` to `0` rather than null — so an unguarded zero silently drags
/// the map, and any bounds containing it, off the coast of Africa.
LatLng? safeLatLng(num? lat, num? lng) {
  if (lat == null || lng == null) return null;
  final latitude = lat.toDouble();
  final longitude = lng.toDouble();
  if (!latitude.isFinite || !longitude.isFinite) return null;
  if (latitude < -90 || latitude > 90) return null;
  if (longitude < -180 || longitude > 180) return null;
  if (latitude == 0 && longitude == 0) return null;
  return LatLng(latitude, longitude);
}

/// Drops every point the map cannot plot, preserving order.
List<LatLng> plottable(Iterable<LatLng?> points) {
  final out = <LatLng>[];
  for (final point in points) {
    if (point == null) continue;
    final safe = safeLatLng(point.latitude, point.longitude);
    if (safe != null) out.add(safe);
  }
  return out;
}

/// An initial camera that cannot produce a non-finite zoom.
///
/// Use [fit] and [center]/[zoom] together on `MapOptions`: flutter_map prefers
/// `initialCameraFit` when it is non-null and falls back to the centre/zoom
/// pair otherwise, so passing both means the degenerate case still opens on the
/// right place instead of the fallback centre.
@immutable
class SafeCamera {
  const SafeCamera({required this.fit, required this.center, required this.zoom});

  /// Null when the points cannot produce a meaningful bounds — one point, a
  /// cluster smaller than [_degenerateSpanDegrees], or nothing at all.
  final CameraFit? fit;
  final LatLng center;
  final double zoom;

  /// Whether any real geometry survived sanitisation. Callers use this to show
  /// an empty state instead of a map of nowhere.
  bool get hasGeometry => fit != null || center != kFallbackCenter;

  factory SafeCamera.forPoints(
    Iterable<LatLng?> points, {
    EdgeInsets padding = const EdgeInsets.all(36),
    double singlePointZoom = 15,
  }) {
    final safe = plottable(points);
    if (safe.isEmpty) {
      return const SafeCamera(fit: null, center: kFallbackCenter, zoom: kFallbackZoom);
    }

    var minLat = safe.first.latitude;
    var maxLat = minLat;
    var minLng = safe.first.longitude;
    var maxLng = minLng;
    for (final point in safe) {
      if (point.latitude < minLat) minLat = point.latitude;
      if (point.latitude > maxLat) maxLat = point.latitude;
      if (point.longitude < minLng) minLng = point.longitude;
      if (point.longitude > maxLng) maxLng = point.longitude;
    }

    final center = LatLng((minLat + maxLat) / 2, (minLng + maxLng) / 2);
    final spansNothing = (maxLat - minLat) < _degenerateSpanDegrees &&
        (maxLng - minLng) < _degenerateSpanDegrees;
    if (spansNothing) {
      // One point, or a rep who stood still all day. Centre on it at a sane
      // street-level zoom rather than asking for infinite magnification.
      return SafeCamera(
        fit: null,
        center: center,
        zoom: singlePointZoom.clamp(kMinMapZoom, kMaxMapZoom).toDouble(),
      );
    }

    return SafeCamera(
      fit: CameraFit.bounds(
        bounds: LatLngBounds(LatLng(minLat, minLng), LatLng(maxLat, maxLng)),
        padding: padding,
        // Belt and braces: even a valid bounds smaller than the viewport asks
        // for a very high zoom, and this is the only clamp in the pipeline.
        maxZoom: kMaxMapZoom,
      ),
      center: center,
      zoom: singlePointZoom.clamp(kMinMapZoom, kMaxMapZoom).toDouble(),
    );
  }

  /// `MapOptions` with every camera input already clamped.
  MapOptions toOptions({
    bool interactive = true,
    void Function(TapPosition, LatLng)? onTap,
    VoidCallback? onMapReady,
    PositionCallback? onPositionChanged,
  }) =>
      MapOptions(
        initialCameraFit: fit,
        initialCenter: center,
        initialZoom: zoom,
        minZoom: kMinMapZoom,
        maxZoom: kMaxMapZoom,
        onTap: onTap,
        onMapReady: onMapReady,
        onPositionChanged: onPositionChanged,
        interactionOptions: InteractionOptions(
          flags: interactive ? InteractiveFlag.all : InteractiveFlag.none,
        ),
      );
}
