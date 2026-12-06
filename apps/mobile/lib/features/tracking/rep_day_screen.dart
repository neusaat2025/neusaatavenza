import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import '../../shared/format/ist_time.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/tracking_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import 'day_timeline.dart';
import 'route_playback.dart';

/// Which basemap is showing.
enum MapStyle { streets, satellite }

extension MapStyleX on MapStyle {
  /// Both are key-free. Esri's World Imagery permits this use with attribution,
  /// which is why it is preferred over a provider needing an API key the app
  /// would then have to ship.
  String get urlTemplate => switch (this) {
        MapStyle.streets => 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        MapStyle.satellite =>
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      };

  String get attribution => switch (this) {
        MapStyle.streets => '© OpenStreetMap contributors',
        MapStyle.satellite => 'Esri, Maxar, Earthstar Geographics',
      };

  String get label => switch (this) {
        MapStyle.streets => 'Streets',
        MapStyle.satellite => 'Satellite',
      };
}

/// Above this, rasterising a polyline every frame costs more than the extra
/// fidelity is worth on a phone screen. A nine-hour day at one fix per 30
/// seconds is about 1080 points, so this only engages on unusually dense days —
/// and playback keeps every point either way, so nothing about the replay or
/// the statistics changes.
const int _maxRenderedPoints = 1200;

/// Evenly drop points until the list fits the render budget.
///
/// Uniform sampling rather than a shape-preserving simplification: this affects
/// only what is drawn, the stored data is untouched, and running
/// Douglas-Peucker on every rebuild would cost more than it saves. The last fix
/// is always kept — dropping it would visibly shorten the route.
List<LatLng> renderPolyline(List<TrailPoint> points) {
  final placed = <LatLng>[
    for (final point in points)
      if (safeLatLng(point.lat, point.lng) case final at?) at,
  ];
  if (placed.length <= _maxRenderedPoints) return placed;
  final stride = (placed.length / _maxRenderedPoints).ceil();
  final out = <LatLng>[];
  for (var i = 0; i < placed.length; i += stride) {
    out.add(placed[i]);
  }
  if (out.last != placed.last) out.add(placed.last);
  return out;
}

/// One rep's whole day: the route they drove, replayable, with the timeline and
/// statistics behind it.
///
/// This replaces a bottom sheet whose map was 220px tall — enough to see that a
/// route existed, not enough to read it. The map is now the screen, with the
/// detail in a draggable panel over it, and the day can be replayed.
class RepDayScreen extends ConsumerStatefulWidget {
  const RepDayScreen({required this.repId, required this.repName, this.initialDate, super.key});

  final String repId;
  final String repName;
  final DateTime? initialDate;

  @override
  ConsumerState<RepDayScreen> createState() => _RepDayScreenState();
}

class _RepDayScreenState extends ConsumerState<RepDayScreen> with TickerProviderStateMixin {
  late DateTime _date = widget.initialDate ?? DateTime.now();
  late final RoutePlayback _playback = RoutePlayback(vsync: this);
  final MapController _map = MapController();

  MapStyle _style = MapStyle.streets;
  bool _mapExpanded = false;
  bool _showLegend = false;

  @override
  void dispose() {
    _playback.dispose();
    _map.dispose();
    super.dispose();
  }

  bool get _isToday {
    final now = DateTime.now();
    return _date.year == now.year && _date.month == now.month && _date.day == now.day;
  }

  String? get _dateParam =>
      _isToday ? null : DateFormat('yyyy-MM-dd').format(_date);

  DailyTrailQuery get _query => (mrId: widget.repId, date: _dateParam);

  void _setDate(DateTime value) {
    setState(() => _date = value);
    _playback.stop();
  }

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: _date,
      firstDate: now.subtract(const Duration(days: 180)),
      lastDate: now,
    );
    if (picked != null && mounted) _setDate(picked);
  }

  /// Feed the playback the day's full-resolution trail.
  void _syncTrail(DailyTrail day) {
    final points = day.trail;
    if (identical(_playback.points, points)) return;
    // Scheduled out of build: `setPoints` notifies listeners, and notifying
    // during a build throws.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _playback.setPoints(points);
    });
  }

  void _focus(LatLng target) {
    _map.move(target, _map.camera.zoom < 14 ? 15 : _map.camera.zoom);
  }

  void _fitRoute(DailyTrail day) {
    final camera = SafeCamera.forPoints(
      [
        for (final point in day.trail) safeLatLng(point.lat, point.lng),
        for (final visit in day.visits) safeLatLng(visit.lat, visit.lng),
      ],
      padding: const EdgeInsets.all(56),
    );
    final fit = camera.fit;
    if (fit != null) {
      _map.fitCamera(fit);
    } else {
      _map.move(camera.center, camera.zoom);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(dailyTrailProvider(_query));

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(widget.repName, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppTextStyles.headingMd),
            Text(
              DateFormat('EEE, d MMM yyyy').format(_date),
              style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Previous day',
            icon: const Icon(Icons.chevron_left_rounded),
            onPressed: () => _setDate(_date.subtract(const Duration(days: 1))),
          ),
          IconButton(
            tooltip: 'Pick a date',
            icon: const Icon(Icons.calendar_today_outlined, size: 20),
            onPressed: _pickDate,
          ),
          IconButton(
            tooltip: 'Next day',
            icon: const Icon(Icons.chevron_right_rounded),
            // There is no future trail to fetch.
            onPressed: _isToday ? null : () => _setDate(_date.add(const Duration(days: 1))),
          ),
        ],
      ),
      body: async.when(
        loading: () => const _DaySkeleton(),
        error: (error, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: "Couldn't load this day",
          description: 'Check your connection and try again.',
          action: OutlinedButton.icon(
            onPressed: () => ref.invalidate(dailyTrailProvider(_query)),
            icon: const Icon(Icons.refresh_rounded),
            label: const Text('Retry'),
          ),
        ),
        data: (day) {
          if (day.isEmpty) {
            return EmptyStateView(
              icon: Icons.route_outlined,
              title: 'No movement recorded',
              description: _isToday
                  ? 'Nothing has come in yet today.'
                  : 'This rep has no route or stops on this date.',
              action: OutlinedButton.icon(
                onPressed: () => ref.invalidate(dailyTrailProvider(_query)),
                icon: const Icon(Icons.refresh_rounded),
                label: const Text('Refresh'),
              ),
            );
          }
          _syncTrail(day);
          return _body(day);
        },
      ),
    );
  }

  Widget _body(DailyTrail day) {
    final events = buildDayTimeline(day);
    return LayoutBuilder(
      builder: (context, constraints) {
        // Expanding hands the whole screen to the map, with the panel collapsed
        // to a handle — the "full screen map" mode, without losing the way back.
        final mapFraction = _mapExpanded ? 1.0 : 0.52;
        return Stack(
          children: [
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              height: constraints.maxHeight * mapFraction,
              child: _MapPane(
                day: day,
                playback: _playback,
                controller: _map,
                style: _style,
                expanded: _mapExpanded,
                showLegend: _showLegend,
                onStyle: (value) => setState(() => _style = value),
                onToggleExpand: () => setState(() => _mapExpanded = !_mapExpanded),
                onToggleLegend: () => setState(() => _showLegend = !_showLegend),
                onFit: () => _fitRoute(day),
              ),
            ),
            DraggableScrollableSheet(
              initialChildSize: _mapExpanded ? 0.08 : 0.48,
              minChildSize: 0.08,
              maxChildSize: 0.92,
              snap: true,
              snapSizes: const [0.08, 0.48, 0.92],
              builder: (context, controller) => _DetailPanel(
                day: day,
                events: events,
                playback: _playback,
                controller: controller,
                onFocus: (target, at) {
                  _focus(target);
                  if (at != null) _playback.seekToTime(at);
                  // Reveal the map the tap just moved.
                  if (!_mapExpanded) setState(() {});
                },
              ),
            ),
          ],
        );
      },
    );
  }
}

/// The map plus every control that sits on it.
class _MapPane extends StatelessWidget {
  const _MapPane({
    required this.day,
    required this.playback,
    required this.controller,
    required this.style,
    required this.expanded,
    required this.showLegend,
    required this.onStyle,
    required this.onToggleExpand,
    required this.onToggleLegend,
    required this.onFit,
  });

  final DailyTrail day;
  final RoutePlayback playback;
  final MapController controller;
  final MapStyle style;
  final bool expanded;
  final bool showLegend;
  final ValueChanged<MapStyle> onStyle;
  final VoidCallback onToggleExpand;
  final VoidCallback onToggleLegend;
  final VoidCallback onFit;

  @override
  Widget build(BuildContext context) {
    final camera = SafeCamera.forPoints(
      [
        for (final point in day.trail) safeLatLng(point.lat, point.lng),
        for (final visit in day.visits) safeLatLng(visit.lat, visit.lng),
      ],
      padding: const EdgeInsets.all(56),
    );

    return Stack(
      children: [
        Positioned.fill(
          child: AnimatedBuilder(
            animation: playback,
            builder: (context, _) {
              final frame = playback.frame;
              return FlutterMap(
                mapController: controller,
                options: camera.toOptions(),
                children: [
                  TileLayer(
                    // Keyed so switching basemap swaps the layer rather than
                    // leaving the old provider's tiles cached underneath.
                    key: ValueKey(style),
                    urlTemplate: style.urlTemplate,
                    userAgentPackageName: 'com.neusaat.avenza',
                  ),
                  _polylines(frame),
                  _markers(context, frame),
                  RichAttributionWidget(
                    animationConfig: const ScaleRAWA(),
                    attributions: [TextSourceAttribution(style.attribution)],
                  ),
                ],
              );
            },
          ),
        ),
        Positioned(top: AppSpacing.sm, right: AppSpacing.sm, child: _controls(context)),
        if (showLegend)
          const Positioned(left: AppSpacing.sm, bottom: AppSpacing.sm, child: _Legend()),
        Positioned(
          left: AppSpacing.sm,
          top: AppSpacing.sm,
          child: _StyleToggle(style: style, onChanged: onStyle),
        ),
      ],
    );
  }

  /// One polyline per work session, plus the travelled overlay during playback.
  Widget _polylines(PlaybackFrame? frame) {
    final replaying = frame != null && playback.progress > 0;
    return PolylineLayer(
      polylines: [
        for (final segment in day.segments)
          if (segment.trail.length > 1)
            Polyline(
              points: renderPolyline(segment.trail),
              strokeWidth: 4,
              // Dimmed while replaying so the travelled portion reads on top.
              color: AppColors.brand500.withValues(alpha: replaying ? 0.28 : 0.85),
            ),
        if (replaying && frame.travelled.length > 1)
          Polyline(points: frame.travelled, strokeWidth: 5, color: AppColors.brand700),
      ],
    );
  }

  Widget _markers(BuildContext context, PlaybackFrame? frame) {
    final markers = <Marker>[];

    // Each work session's own start and end — the actual check-in and check-out
    // positions. One pair for the whole day would hide every pause.
    for (final segment in day.segments) {
      final points = segment.trail;
      if (points.isEmpty) continue;
      final first = safeLatLng(points.first.lat, points.first.lng);
      if (first != null) {
        markers.add(_pin(first, AppColors.success, Icons.login_rounded, 'Check-in ${segment.sequence}'));
      }
      if (points.length > 1 && !segment.isOpen) {
        final last = safeLatLng(points.last.lat, points.last.lng);
        if (last != null) {
          markers.add(_pin(last, AppColors.danger, Icons.logout_rounded, 'Check-out ${segment.sequence}'));
        }
      }
    }

    for (var i = 0; i < day.visits.length; i++) {
      final visit = day.visits[i];
      final at = safeLatLng(visit.lat, visit.lng);
      if (at == null) continue;
      markers.add(
        Marker(
          point: at,
          width: 30,
          height: 30,
          child: Tooltip(
            message: visit.name,
            child: Container(
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: visit.status == 'completed' ? AppColors.medicalGreen : AppColors.brand500,
                shape: BoxShape.circle,
                border: Border.all(color: Colors.white, width: 2.5),
              ),
              child: Text(
                '${i + 1}',
                style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 11),
              ),
            ),
          ),
        ),
      );
    }

    // The replay head, rotated to the direction of travel.
    if (frame != null && playback.progress > 0) {
      markers.add(
        Marker(
          point: frame.position,
          width: 40,
          height: 40,
          child: Transform.rotate(
            angle: frame.bearing * 3.1415926535 / 180,
            child: Container(
              decoration: BoxDecoration(
                color: AppColors.brand700,
                shape: BoxShape.circle,
                border: Border.all(color: Colors.white, width: 3),
                boxShadow: AppElevation.level2(Brightness.light),
              ),
              child: const Icon(Icons.navigation_rounded, color: Colors.white, size: 20),
            ),
          ),
        ),
      );
    }

    return MarkerLayer(markers: markers);
  }

  Marker _pin(LatLng at, Color color, IconData icon, String label) => Marker(
        point: at,
        width: 30,
        height: 30,
        child: Tooltip(
          message: label,
          child: Container(
            decoration: BoxDecoration(
              color: color,
              shape: BoxShape.circle,
              border: Border.all(color: Colors.white, width: 2.5),
            ),
            child: Icon(icon, size: 15, color: Colors.white),
          ),
        ),
      );

  Widget _controls(BuildContext context) => Column(
        children: [
          _MapButton(
            icon: expanded ? Icons.close_fullscreen_rounded : Icons.open_in_full_rounded,
            tooltip: expanded ? 'Collapse map' : 'Expand map',
            onPressed: onToggleExpand,
          ),
          const SizedBox(height: AppSpacing.sm),
          _MapButton(icon: Icons.add_rounded, tooltip: 'Zoom in', onPressed: () {
            controller.move(controller.camera.center, (controller.camera.zoom + 1).clamp(kMinMapZoom, kMaxMapZoom));
          }),
          _MapButton(icon: Icons.remove_rounded, tooltip: 'Zoom out', onPressed: () {
            controller.move(controller.camera.center, (controller.camera.zoom - 1).clamp(kMinMapZoom, kMaxMapZoom));
          }),
          const SizedBox(height: AppSpacing.sm),
          _MapButton(
            icon: Icons.fit_screen_rounded,
            tooltip: 'Fit whole route',
            onPressed: onFit,
          ),
          const SizedBox(height: AppSpacing.sm),
          _MapButton(
            icon: Icons.explore_outlined,
            tooltip: 'Reset north',
            onPressed: () => controller.rotate(0),
          ),
          const SizedBox(height: AppSpacing.sm),
          _MapButton(
            icon: showLegend ? Icons.layers_clear_rounded : Icons.legend_toggle_rounded,
            tooltip: showLegend ? 'Hide legend' : 'Show legend',
            onPressed: onToggleLegend,
          ),
        ],
      );
}

class _MapButton extends StatelessWidget {
  const _MapButton({required this.icon, required this.tooltip, required this.onPressed});

  final IconData icon;
  final String tooltip;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 2),
      child: Material(
        color: Theme.of(context).colorScheme.surface,
        elevation: 2,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        child: IconButton(
          tooltip: tooltip,
          visualDensity: VisualDensity.compact,
          iconSize: 20,
          onPressed: onPressed,
          icon: Icon(icon),
        ),
      ),
    );
  }
}

class _StyleToggle extends StatelessWidget {
  const _StyleToggle({required this.style, required this.onChanged});

  final MapStyle style;
  final ValueChanged<MapStyle> onChanged;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Theme.of(context).colorScheme.surface,
      elevation: 2,
      borderRadius: BorderRadius.circular(AppRadius.full),
      child: Padding(
        padding: const EdgeInsets.all(3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final option in MapStyle.values)
              GestureDetector(
                onTap: () => onChanged(option),
                child: AnimatedContainer(
                  duration: AppMotion.fast,
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 5),
                  decoration: BoxDecoration(
                    color: style == option ? AppColors.brand500 : Colors.transparent,
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                  child: Text(
                    option.label,
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w700,
                      color: style == option ? Colors.white : Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _Legend extends StatelessWidget {
  const _Legend();

  @override
  Widget build(BuildContext context) {
    const rows = [
      (AppColors.success, Icons.login_rounded, 'Check-in'),
      (AppColors.danger, Icons.logout_rounded, 'Check-out'),
      (AppColors.medicalGreen, Icons.place_rounded, 'Visit completed'),
      (AppColors.brand500, Icons.place_outlined, 'Visit planned'),
      (AppColors.brand700, Icons.navigation_rounded, 'Replay position'),
    ];
    return Material(
      color: Theme.of(context).colorScheme.surface,
      elevation: 3,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final (color, icon, label) in rows)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(icon, size: 13, color: color),
                    const SizedBox(width: 6),
                    Text(label, style: AppTextStyles.labelSm),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _DaySkeleton extends StatelessWidget {
  const _DaySkeleton();

  @override
  Widget build(BuildContext context) => const Column(
        children: [
          Expanded(child: SkeletonBox(height: double.infinity)),
          SizedBox(height: AppSpacing.sm),
          Padding(
            padding: EdgeInsets.all(AppSpacing.lg),
            child: Column(
              children: [
                SkeletonCard(height: 90),
                SizedBox(height: AppSpacing.sm),
                SkeletonCard(height: 70),
                SizedBox(height: AppSpacing.sm),
                SkeletonCard(height: 70),
              ],
            ),
          ),
        ],
      );
}

/// The sheet over the map: playback, statistics, sessions and timeline.
class _DetailPanel extends StatelessWidget {
  const _DetailPanel({
    required this.day,
    required this.events,
    required this.playback,
    required this.controller,
    required this.onFocus,
  });

  final DailyTrail day;
  final List<DayEvent> events;
  final RoutePlayback playback;
  final ScrollController controller;
  final void Function(LatLng target, DateTime? at) onFocus;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      elevation: 8,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
      clipBehavior: Clip.antiAlias,
      child: ListView(
        controller: controller,
        padding: EdgeInsets.zero,
        children: [
          Center(
            child: Container(
              width: 38,
              height: 4,
              margin: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
              decoration: BoxDecoration(
                color: theme.colorScheme.onSurfaceVariant.withValues(alpha: 0.3),
                borderRadius: BorderRadius.circular(AppRadius.full),
              ),
            ),
          ),
          if (day.trail.length > 1)
            PlaybackBar(playback: playback),
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
            child: _Kpis(day: day),
          ),
          if (day.segments.length > 1) ...[
            const SizedBox(height: AppSpacing.lg),
            const _SectionTitle('Work sessions'),
            for (final segment in day.segments) _SegmentRow(segment: segment),
          ],
          const SizedBox(height: AppSpacing.lg),
          const _SectionTitle('Timeline'),
          if (events.isEmpty)
            Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: Text(
                'No events recorded for this day.',
                style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            )
          else
            for (final event in events)
              DayTimelineTile(
                event: event,
                onTap: event.position == null
                    ? null
                    : () => onFocus(event.position!, event.at),
              ),
          const SizedBox(height: AppSpacing.xxxl),
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.title);
  final String title;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
        child: Text(
          title.toUpperCase(),
          style: AppTextStyles.overline.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
        ),
      );
}

/// Playback transport: play/pause, stop, speed, scrubber and the clock.
class PlaybackBar extends StatelessWidget {
  const PlaybackBar({required this.playback, super.key});

  final RoutePlayback playback;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AnimatedBuilder(
      animation: playback,
      builder: (context, _) {
        final frame = playback.frame;
        return Container(
          margin: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
          decoration: BoxDecoration(
            gradient: AppGradients.tonal(AppColors.brand500, theme.brightness),
            borderRadius: BorderRadius.circular(AppRadius.lg),
          ),
          child: Column(
            children: [
              Row(
                children: [
                  IconButton.filled(
                    tooltip: playback.playing ? 'Pause' : 'Play route',
                    onPressed: playback.isEmpty ? null : playback.toggle,
                    icon: Icon(playback.playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
                  ),
                  IconButton(
                    tooltip: 'Stop and rewind',
                    onPressed: playback.isEmpty ? null : playback.stop,
                    icon: const Icon(Icons.stop_rounded),
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          frame == null ? '—' : formatIst(frame.at, pattern: 'h:mm:ss a'),
                          style: AppTextStyles.headingSm,
                        ),
                        Text(
                          frame == null
                              ? '${playback.points.length} points'
                              : '${frame.speedKmh.toStringAsFixed(0)} km/h · point ${frame.index + 1} of ${playback.points.length}',
                          style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: playback.cycleSpeed,
                    child: Text(playback.speed.label, style: AppTextStyles.headingSm),
                  ),
                ],
              ),
              SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 3,
                  thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
                  overlayShape: const RoundSliderOverlayShape(overlayRadius: 14),
                ),
                child: Slider(
                  value: playback.progress.clamp(0, 1),
                  onChanged: playback.isEmpty ? null : playback.seek,
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// The day's numbers, as KPI tiles.
class _Kpis extends StatelessWidget {
  const _Kpis({required this.day});
  final DailyTrail day;

  static String _duration(int minutes) {
    if (minutes <= 0) return '0m';
    final hours = minutes ~/ 60;
    return hours > 0 ? '${hours}h ${minutes % 60}m' : '${minutes}m';
  }

  @override
  Widget build(BuildContext context) {
    final stats = day.stats;
    final checkouts = day.segments.where((segment) => !segment.isOpen).length;

    final tiles = <(String, String, IconData, Color)>[
      ('Distance', '${stats.distanceKm.toStringAsFixed(1)} km', Icons.route_rounded, AppColors.brand500),
      ('On duty', _duration(stats.activeMin), Icons.schedule_rounded, AppColors.info),
      ('Moving', _duration(stats.movingMin), Icons.directions_car_filled_outlined, AppColors.medicalGreen),
      ('Idle', _duration(stats.idleMin), Icons.hourglass_empty_rounded, AppColors.warning),
      ('Visits', '${day.visits.length}', Icons.place_outlined, AppColors.sales500),
      ('Check-ins', '${day.sessionCount}', Icons.login_rounded, AppColors.success),
      ('Check-outs', '$checkouts', Icons.logout_rounded, AppColors.danger),
      ('Avg speed', '${stats.avgSpeed.toStringAsFixed(0)} km/h', Icons.speed_rounded, AppColors.info),
      ('Max speed', '${stats.maxSpeed.toStringAsFixed(0)} km/h', Icons.bolt_rounded, AppColors.warning),
      ('GPS points', '${stats.pointCount}', Icons.scatter_plot_outlined, AppColors.brand600),
      if (stats.avgAccuracyM != null)
        ('GPS accuracy', '±${stats.avgAccuracyM!.toStringAsFixed(0)} m', Icons.gps_fixed_rounded, AppColors.medicalGreen),
      // Only when there is one: a zero here would read as a claim of perfect
      // coverage rather than as "not applicable".
      if (stats.gapMin > 0)
        ('Signal gaps', _duration(stats.gapMin), Icons.signal_cellular_connected_no_internet_0_bar_rounded, AppColors.danger),
    ];

    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      padding: EdgeInsets.zero,
      gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: 180,
        mainAxisSpacing: AppSpacing.sm,
        crossAxisSpacing: AppSpacing.sm,
        childAspectRatio: 1.75,
      ),
      itemCount: tiles.length,
      itemBuilder: (context, index) {
        final (label, value, icon, color) = tiles[index];
        return PrCard(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 16, color: color),
              const SizedBox(height: 4),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(value, style: AppTextStyles.headingMd),
              ),
              Text(
                label,
                style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _SegmentRow extends StatelessWidget {
  const _SegmentRow({required this.segment});
  final TrailSegment segment;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final start = segment.startedAt;
    final end = segment.endedAt;
    return ListTile(
      dense: true,
      leading: CircleAvatar(
        radius: 13,
        backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
        child: Text('${segment.sequence}',
            style: AppTextStyles.labelSm.copyWith(color: AppColors.brand600, fontWeight: FontWeight.w800)),
      ),
      title: Text(
        '${start == null ? '—' : formatIst(start, pattern: 'h:mm a')}'
        ' – ${segment.isOpen ? 'now' : end == null ? '—' : formatIst(end, pattern: 'h:mm a')}',
        style: AppTextStyles.bodySm,
      ),
      subtitle: Text(
        '${segment.activeMin ~/ 60}h ${segment.activeMin % 60}m · ${segment.distanceKm.toStringAsFixed(1)} km',
        style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
      ),
      trailing: segment.status == 'auto_closed'
          ? const PrBadge('no checkout', tone: PrBadgeTone.warning)
          : segment.isOpen
              ? const PrBadge('open', tone: PrBadgeTone.success)
              : null,
    );
  }
}
