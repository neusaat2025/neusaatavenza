import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';

import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import 'planner_engine.dart';

/// One stop as drawn: where it is, and its number on the map.
typedef PlottedStop = ({PlannedSlot slot, LatLng at, int order});

/// The stops that can actually be drawn, numbered in visiting order.
///
/// A client with no saved coordinates still belongs in the day's list — it just
/// cannot be placed — so the numbering here is of *plotted* stops, and stays
/// contiguous rather than leaving gaps where an unplottable stop sat. A pin
/// labelled 3 with no 2 anywhere on the map reads as a missing pin.
///
/// Pulled out of the widget because it is the part with a decision in it. The
/// rendering around it needs a real viewport: markers outside the visible
/// region are culled, so a widget test cannot honestly assert what is drawn.
List<PlottedStop> plottableStops(List<PlannedSlot> slots) {
  final out = <PlottedStop>[];
  for (final slot in slots) {
    final at = safeLatLng(slot.lat, slot.lng);
    if (at != null) out.add((slot: slot, at: at, order: out.length + 1));
  }
  return out;
}

/// The day's approved stops, plotted in visiting order.
///
/// The Daily Plan header has always claimed "Suggested route · N stops · X km"
/// with no map underneath it — partly because `/daily-plan` did not return
/// coordinates, so there was nothing to draw. It does now.
///
/// This shows the plan; it does not re-plan. Order comes from the slot list,
/// which is the sequence the rep arranged and the manager approved, and the
/// polyline simply joins those points in that order. Reordering stays the drag
/// handle in the list below.
class DayRouteMap extends StatelessWidget {
  const DayRouteMap({
    required this.slots,
    this.height = 200,
    this.onTapStop,
    super.key,
  });

  final List<PlannedSlot> slots;
  final double height;
  final ValueChanged<PlannedSlot>? onTapStop;

  List<PlottedStop> get _points => plottableStops(slots);

  Color _colorFor(PlannedSlot slot) => switch (slot.status) {
        PlannedSlotStatus.done => AppColors.success,
        PlannedSlotStatus.skipped => AppColors.danger,
        PlannedSlotStatus.enRoute => AppColors.warning,
        PlannedSlotStatus.planned => AppColors.brand500,
      };

  @override
  Widget build(BuildContext context) {
    final points = _points;
    final scheme = Theme.of(context).colorScheme;

    if (points.isEmpty) {
      // Said plainly rather than showing an empty map: a plan of clients who
      // were never geocoded is a data problem the rep can act on, and a blank
      // world view would read as a broken screen.
      return Container(
        height: height,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.4),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.lg),
          child: Text(
            slots.isEmpty
                ? 'No stops planned for today.'
                : "None of today's stops have a saved location yet.",
            textAlign: TextAlign.center,
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
          ),
        ),
      );
    }

    final camera = SafeCamera.forPoints(
      [for (final p in points) p.at],
      padding: const EdgeInsets.all(36),
      singlePointZoom: 14,
    );

    return ClipRRect(
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: SizedBox(
        height: height,
        child: FlutterMap(
          options: camera.toOptions(),
          children: [
            TileLayer(
              urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
              userAgentPackageName: 'com.neusaat.avenza',
            ),
            // Straight legs between consecutive stops. Deliberately not a
            // driving line: the road geometry would need a routing call per
            // render, and this is an overview of sequence, not turn-by-turn.
            // Navigation hands off to Google Maps at the point of travel.
            if (points.length > 1)
              PolylineLayer(
                polylines: [
                  Polyline(
                    points: [for (final p in points) p.at],
                    strokeWidth: 3,
                    color: AppColors.brand500.withValues(alpha: 0.6),
                  ),
                ],
              ),
            MarkerLayer(
              markers: [
                for (final p in points)
                  Marker(
                    point: p.at,
                    width: 30,
                    height: 30,
                    child: GestureDetector(
                      onTap: onTapStop == null ? null : () => onTapStop!(p.slot),
                      child: Container(
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: _colorFor(p.slot),
                          shape: BoxShape.circle,
                          border: Border.all(color: Colors.white, width: 2.5),
                          boxShadow: AppElevation.level1(Brightness.light),
                        ),
                        // The number is the visiting order, so the map and the
                        // list beneath it read as one thing.
                        child: Text(
                          '${p.order}',
                          style: AppTextStyles.labelSm.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
