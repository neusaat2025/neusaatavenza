import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';

import '../../core/theme/tokens.dart';

/// Where a client is being proposed to sit, against where it sits today.
///
/// A coordinate pair rendered as text is two numbers nobody checks. The reason
/// an approver opens a client change request at all is usually to answer "is
/// this really where that clinic is" — and for an edit, "how far has it moved".
/// Both are questions about a place, so they are answered with a place.
///
/// Read-only. Panning and zooming are allowed because judging a location means
/// looking at what is around it; there is deliberately no tap-to-move, because
/// an approver corrects a proposal by returning it to the rep who filed it, not
/// by quietly editing the coordinates under them.
class ProposedLocationMap extends StatelessWidget {
  const ProposedLocationMap({
    required this.proposedLat,
    required this.proposedLng,
    this.currentLat,
    this.currentLng,
    this.height = 200,
    super.key,
  });

  final double proposedLat;
  final double proposedLng;

  /// Where the record sits today, when this is an edit to an existing client.
  /// Null for a new client, which has no previous position to compare against.
  final double? currentLat;
  final double? currentLng;

  final double height;

  /// Whether this record has a usable pin at all.
  ///
  /// A great many records carry no coordinates, and a map centred on null
  /// island is worse than no map — it asserts a location that does not exist.
  static bool hasPoint(Map<String, dynamic> record) =>
      _coord(record['latitude']) != null && _coord(record['longitude']) != null;

  static double? _coord(dynamic value) {
    if (value is num) return value.toDouble();
    if (value is String) return double.tryParse(value);
    return null;
  }

  /// Build from a proposal and the published record it would replace.
  static ProposedLocationMap? from(
    Map<String, dynamic> proposed, {
    Map<String, dynamic>? current,
    double height = 200,
  }) {
    final lat = _coord(proposed['latitude']);
    final lng = _coord(proposed['longitude']);
    if (lat == null || lng == null) return null;
    return ProposedLocationMap(
      proposedLat: lat,
      proposedLng: lng,
      currentLat: current == null ? null : _coord(current['latitude']),
      currentLng: current == null ? null : _coord(current['longitude']),
      height: height,
    );
  }

  LatLng get _proposed => LatLng(proposedLat, proposedLng);

  LatLng? get _current =>
      currentLat == null || currentLng == null ? null : LatLng(currentLat!, currentLng!);

  /// Metres between the two pins, or null when there is nothing to compare.
  ///
  /// Reported rather than left for the eye, because two pins a map's width
  /// apart look the same at every zoom until you read the scale bar.
  double? get movedMetres {
    final from = _current;
    if (from == null) return null;
    const distance = Distance();
    final metres = distance.as(LengthUnit.Meter, from, _proposed);
    // Sub-metre differences are GPS noise on a re-save, not a move worth
    // drawing a line for.
    return metres < 1 ? null : metres;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final from = _current;
    final moved = movedMetres;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(AppRadius.lg),
          child: SizedBox(
            height: height,
            child: FlutterMap(
              options: MapOptions(
                initialCenter: _centre,
                initialZoom: _zoom,
                // No tap handler: this view judges a proposal, it does not edit
                // one.
                interactionOptions: const InteractionOptions(
                  flags: InteractiveFlag.pinchZoom |
                      InteractiveFlag.drag |
                      InteractiveFlag.doubleTapZoom,
                ),
              ),
              children: [
                TileLayer(
                  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                  userAgentPackageName: 'com.neusaat.avenza',
                ),
                if (from != null && moved != null)
                  PolylineLayer(
                    polylines: [
                      Polyline(
                        points: [from, _proposed],
                        strokeWidth: 2,
                        color: theme.colorScheme.onSurfaceVariant,
                        pattern: StrokePattern.dashed(segments: const [6, 4]),
                      ),
                    ],
                  ),
                MarkerLayer(
                  markers: [
                    // The old position first, so the proposed pin paints over it
                    // when the two nearly coincide.
                    if (from != null && moved != null)
                      Marker(
                        point: from,
                        width: 36,
                        height: 36,
                        alignment: Alignment.topCenter,
                        child: Icon(
                          Icons.location_on_outlined,
                          size: 36,
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    Marker(
                      point: _proposed,
                      width: 44,
                      height: 44,
                      alignment: Alignment.topCenter,
                      child: const Icon(
                        Icons.location_on,
                        size: 44,
                        color: AppColors.brand500,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        Text(
          _caption,
          style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
        ),
      ],
    );
  }

  String get _caption {
    final coords =
        '${proposedLat.toStringAsFixed(6)}, ${proposedLng.toStringAsFixed(6)}';
    final moved = movedMetres;
    if (moved == null) return coords;
    final distance = moved >= 1000
        ? '${(moved / 1000).toStringAsFixed(moved >= 10000 ? 0 : 1)} km'
        : '${moved.round()} m';
    return 'Moved $distance from the published location · $coords';
  }

  /// Centre between the two pins when comparing, so neither sits off-screen.
  LatLng get _centre {
    final from = _current;
    if (from == null || movedMetres == null) return _proposed;
    return LatLng(
      (from.latitude + proposedLat) / 2,
      (from.longitude + proposedLng) / 2,
    );
  }

  /// Close in on a single pin; pull back far enough to hold both when the
  /// record has moved, so the size of the move is visible rather than implied.
  double get _zoom {
    final moved = movedMetres;
    if (moved == null) return 15;
    if (moved < 200) return 16;
    if (moved < 1000) return 14;
    if (moved < 5000) return 12;
    if (moved < 25000) return 10;
    return math.max(6, 8);
  }
}
