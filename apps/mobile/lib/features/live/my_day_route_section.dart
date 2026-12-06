import 'dart:async';
import 'dart:io';

import 'package:collection/collection.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dashboard_api.dart' show dashboardSummaryProvider;
import '../../core/api/field_day_api.dart';
import '../../shared/sheet_insets.dart';
import '../../core/api/tour_plan_api.dart';
import 'package:geolocator/geolocator.dart';
import '../../core/location/field_day_tracking_service.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_card.dart';
import '../field_day/field_day_controller.dart';
import '../visits/visit_logging_screen.dart' show VisitFlowResult;
import 'live_screen.dart'
    show LiveRoute, LiveStop, myDayOrderProvider, todaysRouteProvider;

/// Visits saved offline are not visible in `/daily-plan` until replay. Keep the
/// corresponding stop advanced locally so returning from Log Visit never
/// regresses to "Log visit" and asks the rep to enter the same work again.
final pendingMyDayVisitsProvider =
    StateProvider<Set<String>>((ref) => <String>{});

/// Whether the rep may act on a stop right now.
///
/// Navigation and logging both write against the day's session: a visit logged
/// with no active check-in is recorded against nothing, and the GPS trail that
/// makes it verifiable does not exist. Blocking here rather than letting the
/// server reject it later means the rep finds out before they drive.
bool canWorkStops(FieldDaySessionModel? fieldDay) => fieldDay?.active == true;

FieldDayStopModel? fieldStopForRouteStop(
  LiveStop routeStop,
  Iterable<FieldDayStopModel> fieldStops,
) {
  final exact = fieldStops.firstWhereOrNull(
    (stop) =>
        stop.entityId == routeStop.id && stop.entityType == routeStop.type,
  );
  if (exact != null) return exact;
  // Sessions created before checkpoint `entityId` was populated still carry
  // the tour-plan source identity. Use that before considering row order: it
  // survives a multi-stop route optimisation and cannot pair the rep with a
  // different client's coordinates.
  final sourceIdentity = '${routeStop.type}:${routeStop.id}';
  final bySource = fieldStops.firstWhereOrNull(
    (stop) =>
        (stop.entityId == null || stop.entityId!.isEmpty) &&
        stop.sourceStopId == sourceIdentity,
  );
  if (bySource != null) return bySource;
  // Order is compatibility-only. Once a checkpoint carries identity, pairing
  // it by row number after route optimisation can validate against another
  // client's coordinates.
  return fieldStops.firstWhereOrNull(
    (stop) =>
        (stop.entityId == null || stop.entityId!.isEmpty) &&
        stop.order == routeStop.order,
  );
}

/// Tells the rep why an action is unavailable, in the terms of the existing
/// check-in workflow rather than an error code.
void warnNotCheckedIn(BuildContext context) {
  showAppSnack(
    context,
    'Check in to start your day before navigating or logging a visit.',
    error: true,
  );
}

/// Open turn-by-turn navigation to a coordinate.
Future<void> openMapsTo(BuildContext context, double lat, double lng) async {
  final url = Uri.https('www.google.com', '/maps/dir/', {
    'api': '1',
    'destination': '$lat,$lng',
    'travelmode': Platform.isAndroid ? 'two-wheeler' : 'driving',
    'dir_action': 'navigate',
  });
  // No context after the await: launching maps backgrounds the app, so this
  // caller may well be gone by the time the result arrives.
  if (!await launchUrl(url, mode: LaunchMode.externalApplication)) {
    showGlobalSnack("Couldn't open maps app", error: true);
  }
}

/// Re-sequence today's remaining stops, starting from a chosen point.
///
/// Reuses `POST /tour-plan/optimize`, which calls OSRM `/trip` with
/// `source: "first"` and `roundtrip: false` — so the first point sent is pinned
/// as the start and the rest are ordered around it. That is exactly "start
/// here, then optimise", with no second optimiser invented for My Day.
///
/// Only *pending* stops are sent. A completed or missed stop is history: moving
/// it would rewrite where the rep has already been.
class OptimiseRouteSheet extends ConsumerStatefulWidget {
  const OptimiseRouteSheet({required this.route, super.key});

  final LiveRoute route;

  static Future<void> show(BuildContext context, LiveRoute route) {
    final rootContext = rootNavigatorKey.currentContext;
    if (rootContext == null) return Future<void>.value();
    return showAdaptiveSheet<void>(
      context: rootContext,
      builder: (_) => OptimiseRouteSheet(route: route),
    );
  }

  @override
  ConsumerState<OptimiseRouteSheet> createState() => _OptimiseRouteSheetState();
}

class _OptimiseRouteSheetState extends ConsumerState<OptimiseRouteSheet> {
  /// Null means "where I am now".
  String? _startStopId;
  bool _busy = false;
  String? _error;

  List<LiveStop> get _pending =>
      widget.route.stops.where((s) => s.isPending).toList();

  Future<void> _optimise() async {
    final pending = _pending;
    if (pending.length < 2) {
      setState(
          () => _error = 'Two or more remaining stops are needed to optimise.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      // The start goes first, because the endpoint pins index 0.
      final stops = <({String id, double lat, double lng})>[];
      if (_startStopId == null) {
        final here = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(
            accuracy: LocationAccuracy.medium,
            timeLimit: Duration(seconds: 15),
          ),
        );
        stops.add((id: '__me__', lat: here.latitude, lng: here.longitude));
        stops.addAll(pending.map((s) => (id: s.id, lat: s.lat, lng: s.lng)));
      } else {
        final start = pending.firstWhere((s) => s.id == _startStopId);
        stops.add((id: start.id, lat: start.lat, lng: start.lng));
        stops.addAll(
          pending
              .where((s) => s.id != start.id)
              .map((s) => (id: s.id, lat: s.lat, lng: s.lng)),
        );
      }

      final result = await ref.read(tourPlanApiProvider).optimize(stops);

      // `order` indexes into what was sent. Drop the synthetic start point:
      // "where I am now" is not a stop to visit.
      final sequence = <String>[
        for (final index in result.order)
          if (index >= 0 && index < stops.length && stops[index].id != '__me__')
            stops[index].id,
      ];

      // Completed and missed stops keep their place at the front, so the day
      // still reads as a history followed by a plan.
      final settled =
          widget.route.stops.where((s) => !s.isPending).map((s) => s.id);
      final full = [...settled, ...sequence];

      // Applied locally first so the map re-sequences immediately, then saved.
      ref.read(myDayOrderProvider.notifier).state = full;

      // Persisted onto the plan's own `routeOrder`, so the order survives a
      // restart and the Daily Plan screen agrees with My Day. A failure here
      // leaves the order applied for today rather than discarding the rep's
      // work — they can carry on and it simply will not outlive the session.
      var saved = true;
      try {
        final now = DateTime.now();
        final date = '${now.year.toString().padLeft(4, '0')}-'
            '${now.month.toString().padLeft(2, '0')}-'
            '${now.day.toString().padLeft(2, '0')}';
        await ref.read(tourPlanApiProvider).saveDayOrder(date, full);
      } catch (_) {
        saved = false;
      }

      if (mounted) Navigator.of(context).pop();
      final km = result.estimatedKm.toStringAsFixed(1);
      showGlobalSnack(
        saved
            ? "Route optimised — $km km. Saved to today's plan."
            : 'Route optimised — $km km. Applied for today, but could not be saved.',
      );
    } catch (error) {
      if (mounted) {
        setState(() => _error = ApiFailure.from(error).userMessage);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final pending = _pending;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text("Optimise today's route",
                style: AppTextStyles.headingLg),
            const SizedBox(height: 2),
            Text(
              'Choose where you are starting from. The remaining ${pending.length} '
              'stops are ordered from there.',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.lg),
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _StartOption(
                      selected: _startStopId == null,
                      title: 'My current location',
                      subtitle: 'Uses your GPS position now',
                      onTap: _busy
                          ? null
                          : () => setState(() => _startStopId = null),
                    ),
                    for (final stop in pending)
                      _StartOption(
                        selected: _startStopId == stop.id,
                        title: stop.name,
                        subtitle: stop.type,
                        onTap: _busy
                            ? null
                            : () => setState(() => _startStopId = stop.id),
                      ),
                  ],
                ),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(_error!,
                  style:
                      AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
            ],
            const SizedBox(height: AppSpacing.md),
            // Said plainly: this orders the working day, it does not rewrite the
            // plan a manager approved.
            Text(
              'Saved as the visiting order for today. The stops themselves are unchanged.',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.sm),
            FilledButton.icon(
              onPressed: _busy ? null : _optimise,
              icon: _busy
                  ? const SizedBox.square(
                      dimension: 16,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.auto_fix_high_rounded),
              label: Text(_busy ? 'Optimising…' : 'Optimise route'),
            ),
          ],
        ),
      ),
    );
  }
}

/// One choice of starting point.
class _StartOption extends StatelessWidget {
  const _StartOption({
    required this.selected,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final bool selected;
  final String title;
  final String subtitle;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      onTap: onTap,
      leading: Icon(
        selected ? Icons.radio_button_checked : Icons.radio_button_unchecked,
        color: selected ? AppColors.brand500 : scheme.onSurfaceVariant,
      ),
      title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: Text(subtitle),
    );
  }
}

/// What the current stop is waiting for, as buttons rather than an icon.
///
/// Delegates to the same `_StopRow` machinery the list uses — one action runner,
/// one reason-retry, one place that knows the flow. Duplicating it here would
/// give My Day two visit workflows, which is precisely what must not happen.
class _NextStopActions extends StatelessWidget {
  const _NextStopActions({
    required this.stop,
    required this.fieldStop,
    required this.active,
  });

  final LiveStop stop;
  final FieldDayStopModel? fieldStop;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Navigation stays available at every stage — the rep may need it again
        // after arriving, and it never changes the stop's state.
        OutlinedButton.icon(
          onPressed: active
              ? () => openMapsTo(context, stop.lat, stop.lng)
              : () => warnNotCheckedIn(context),
          icon: const Icon(Icons.navigation_rounded),
          label: const Text('Start navigation'),
        ),
        // The row owns the action itself, so the card cannot drift from the
        // list's behaviour.
        _StopRow(
          stop: stop,
          fieldStop: fieldStop,
          active: active,
          primaryOnly: true,
        ),
      ],
    );
  }
}

/// A full-screen barrier shown while a stop action is in flight.
///
/// The per-button spinner was not enough: every step here is a round trip of
/// several seconds, during which the rest of the day stayed tappable. A rep
/// seeing no response would tap again — which is how a check-in got performed
/// twice — or start a different stop mid-request.
///
/// Blocking is the honest state: until the server answers, nothing else in the
/// day can safely be started.
class _BlockingProgress extends StatelessWidget {
  const _BlockingProgress({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PopScope(
      // Back must not dismiss it: the request is still running either way, and
      // leaving would put the day back in a state the server is about to change.
      canPop: false,
      child: Center(
        child: Material(
          color: scheme.surface,
          borderRadius: BorderRadius.circular(AppRadius.md),
          elevation: 8,
          child: Padding(
            padding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.xl, vertical: AppSpacing.lg),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox.square(
                    dimension: 18,
                    child: CircularProgressIndicator(strokeWidth: 2)),
                const SizedBox(width: AppSpacing.md),
                Text(label, style: AppTextStyles.bodyMd),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Today's route: where to go next, and the stop list the rep works down.
///
/// This is the operational heart of My Day. The map used to take the top half
/// of the screen and the stop actions were unlabelled icon buttons crammed into
/// a trailing row; the map is now a preview that expands on demand, and the
/// action a stop is waiting for is a labelled button on the stop itself.
class MyDayRouteSection extends ConsumerWidget {
  const MyDayRouteSection(
      {required this.route, required this.fieldDay, super.key});

  final LiveRoute route;
  final FieldDaySessionModel? fieldDay;

  bool get _active => fieldDay?.active == true;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final currentFieldDay = fieldDay;
    // The stop the rep is part-way through, if any.
    //
    // Arrived or checked-in but not finished. Judged on the *session*, not the
    // plan: once a visit is logged the plan calls the stop completed, while the
    // session still wants a Complete. Following the plan alone moved "next" on
    // to the following stop and offered Arrive there — so two stops were open
    // at once, which is exactly what the sequential rule exists to prevent.
    final inProgress = route.stops.firstWhereOrNull((stop) {
      final fs = currentFieldDay == null
          ? null
          : fieldStopForRouteStop(stop, currentFieldDay.stops);
      return fs != null && !fs.isFinished && fs.status != 'planned';
    });

    // Whatever is being worked comes first; only then the next unstarted stop.
    final nextRouteStop =
        inProgress ?? route.stops.firstWhereOrNull((stop) => stop.isPending);

    // Counted from the plan, not the session, for the same reason. A day is
    // finished when nothing is left open — completed *or* missed.
    final done = route.stops.where((s) => s.isDone).length;
    final missed = route.stops.where((s) => s.isMissed).length;
    final remaining = route.stops.where((s) => s.isPending).length;
    final total = route.stops.length;

    return PrCard(
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.md),
            child: Row(
              children: [
                const Expanded(
                    child: Text("Today's route", style: AppTextStyles.titleLg)),
                // The whole plan, not only what is done. A day of 8 where 2 are
                // done and 1 was missed has 5 left — "2 of 8" alone left the rep
                // to work out the rest, and hid the miss entirely.
                StatusBadge(
                  total == 0
                      ? 'No stops'
                      : [
                          '$done of $total done',
                          if (missed > 0) '$missed missed',
                          if (remaining > 0) '$remaining left',
                        ].join(' · '),
                  tone: total > 0 && remaining == 0
                      ? StatusTone.success
                      : missed > 0
                          ? StatusTone.warning
                          : StatusTone.info,
                ),
              ],
            ),
          ),
          // Something is in flight — an action posting, or the day reloading
          // after one. Every step here is a round trip, and without this the
          // screen sat unchanged for a second or two after a tap and then
          // silently rearranged itself, which reads as "nothing happened".
          if (ref.watch(todaysRouteProvider).isLoading ||
              ref.watch(todaysRouteProvider).isRefreshing)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: AppSpacing.lg),
              child: LinearProgressIndicator(minHeight: 2),
            ),
          if (total > 0) ...[
            // A labelled button, not a tooltip icon.
            //
            // This started as an icon in the header row and was effectively
            // invisible: a tooltip needs a long-press on a phone, so the feature
            // read as absent. Same mistake as burying Log Visit in an icon.
            //
            // Offered only while there is a choice to make — a day under way
            // with two or more stops left.
            if (_active && remaining > 1)
              Padding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: () => OptimiseRouteSheet.show(context, route),
                    icon: const Icon(Icons.auto_fix_high_rounded, size: 18),
                    label: const Text('Optimise route'),
                  ),
                ),
              ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.full),
                child: TweenAnimationBuilder<double>(
                  // Closed-out stops, so a missed one still advances the day.
                  tween: Tween(
                      begin: 0, end: total == 0 ? 0 : (done + missed) / total),
                  duration: AppMotion.slow,
                  curve: AppMotion.curveOut,
                  builder: (context, value, _) => LinearProgressIndicator(
                    value: value,
                    minHeight: 6,
                    backgroundColor:
                        theme.colorScheme.onSurface.withValues(alpha: 0.08),
                    valueColor:
                        const AlwaysStoppedAnimation(AppColors.brand500),
                  ),
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            _MapPreview(route: route, active: _active),
            if (nextRouteStop != null) ...[
              const SizedBox(height: AppSpacing.lg),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      'NEXT STOP',
                      style: AppTextStyles.overline
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      nextRouteStop.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.headingMd,
                    ),
                    const SizedBox(height: AppSpacing.md),
                    // The stage this stop is at, as the primary button.
                    //
                    // The card used to offer navigation and nothing else, so the
                    // action the rep actually owed — Arrive, then check in, then
                    // log the visit — was only reachable as a small icon further
                    // down the list. Navigation is the secondary action once you
                    // are moving; what the day needs next belongs on top.
                    _NextStopActions(
                      stop: nextRouteStop,
                      fieldStop: currentFieldDay == null
                          ? null
                          : fieldStopForRouteStop(
                              nextRouteStop, currentFieldDay.stops),
                      active: _active,
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: AppSpacing.lg),
            Divider(height: 1, color: theme.dividerColor),
            for (final stop in route.stops)
              _StopRow(
                stop: stop,
                fieldStop: currentFieldDay == null
                    ? null
                    : fieldStopForRouteStop(stop, currentFieldDay.stops),
                active: _active,
                // A stop is workable only once everything before it is closed
                // out. Two stops in progress at once produce a day whose visits
                // cannot be attributed to a place or a time, and a rep who has
                // "arrived" at three clinics simultaneously.
                // A *pending* stop is blocked while another is mid-flow. A
                // completed or missed one is not waiting for anything, and
                // saying "Waiting for Dr Rekha" under a green tick was simply
                // wrong.
                locked: stop.isPending &&
                    inProgress != null &&
                    inProgress.id != stop.id,
                blockedBy: stop.isPending &&
                        inProgress != null &&
                        inProgress.id != stop.id
                    ? inProgress.name
                    : null,
                // The card above already offers this stop's action; a second
                // identical button in the list is how the same step got
                // performed twice.
                actionOnCard: nextRouteStop?.id == stop.id,
              ),
          ] else
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.lg),
              child: Text(
                'No stops are planned for today. You can still check in — the day '
                'will be flagged for route review.',
                style: AppTextStyles.bodySm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ),
          const SizedBox(height: AppSpacing.sm),
        ],
      ),
    );
  }
}

/// A short, non-interactive look at the day's shape, with a way to open it big.
///
/// A full-height interactive map on the main scroll fought the page for drag
/// gestures and pushed everything else below the fold.
class _MapPreview extends StatelessWidget {
  const _MapPreview({required this.route, required this.active});

  final LiveRoute route;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final placed = _placed(route);
    if (placed.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: SizedBox(
          height: 148,
          child: Stack(
            children: [
              Positioned.fill(
                child: IgnorePointer(
                  child: RouteMapView(route: route, interactive: false),
                ),
              ),
              Positioned(
                left: AppSpacing.sm,
                top: AppSpacing.sm,
                child: _TrackingChip(active: active),
              ),
              Positioned(
                right: AppSpacing.sm,
                bottom: AppSpacing.sm,
                child: FilledButton.tonalIcon(
                  // Rooted for the same reason as the reason dialog: this list
                  // rebuilds as stops change, and a dialog must not depend on
                  // inherited elements that can be torn down beneath it.
                  onPressed: () {
                    final rootContext = rootNavigatorKey.currentContext;
                    if (rootContext == null) return;
                    showDialog<void>(
                      context: rootContext,
                      builder: (_) =>
                          _FullMapDialog(route: route, active: active),
                    );
                  },
                  icon: const Icon(Icons.open_in_full_rounded, size: 16),
                  label: const Text('Full map'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TrackingChip extends ConsumerWidget {
  const _TrackingChip({required this.active});
  final bool active;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final position = ref.watch(currentFieldPositionProvider);
    final fresh = position != null &&
        DateTime.now().difference(position.timestamp).abs() <
            const Duration(minutes: 2);
    final label = fresh
        ? 'You are here · ±${position.accuracy.round()}m'
        : active
            ? 'Locating you'
            : 'Current location unavailable';
    return Material(
      color: Theme.of(context).colorScheme.surface,
      elevation: 2,
      borderRadius: BorderRadius.circular(AppRadius.full),
      child: Padding(
        padding:
            const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              fresh
                  ? Icons.my_location_rounded
                  : Icons.location_searching_rounded,
              size: 15,
              color: fresh ? AppColors.success : AppColors.warning,
            ),
            const SizedBox(width: AppSpacing.xs),
            Text(
              label,
              style:
                  AppTextStyles.labelSm.copyWith(fontWeight: FontWeight.w600),
            ),
          ],
        ),
      ),
    );
  }
}

class _FullMapDialog extends StatelessWidget {
  const _FullMapDialog({required this.route, required this.active});

  final LiveRoute route;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Dialog.fullscreen(
      child: Scaffold(
        appBar: AppBar(
          title: const Text("Today's route"),
          leading: IconButton(
            icon: const Icon(Icons.close_rounded),
            tooltip: 'Close',
            onPressed: () => Navigator.pop(context),
          ),
        ),
        body: Stack(
          children: [
            Positioned.fill(
                child: RouteMapView(
                    route: route,
                    interactive: true,
                    showLocationControls: true)),
            Positioned(
              left: AppSpacing.md,
              top: AppSpacing.md,
              child: _TrackingChip(active: active),
            ),
          ],
        ),
      ),
    );
  }
}

List<(LiveStop, LatLng)> _placed(LiveRoute route) => [
      for (final stop in route.stops)
        if (safeLatLng(stop.lat, stop.lng) case final point?) (stop, point),
    ];

/// The route drawn on a map.
///
/// Every coordinate goes through [safeLatLng] and the camera through
/// [SafeCamera]: a doctor with no geocode reports 0,0, a corrupt row can report
/// NaN, and a single-stop route has no span to fit — all three made flutter_map
/// ask for an infinite zoom and crash the frame.
class RouteMapView extends ConsumerStatefulWidget {
  const RouteMapView(
      {required this.route,
      required this.interactive,
      this.showLocationControls = false,
      super.key});

  final LiveRoute route;
  final bool interactive;
  final bool showLocationControls;

  @override
  ConsumerState<RouteMapView> createState() => _RouteMapViewState();
}

class _RouteMapViewState extends ConsumerState<RouteMapView> {
  final MapController _mapController = MapController();
  bool _mapReady = false;
  bool _fittedWithLocation = false;
  bool _following = false;

  @override
  void dispose() {
    _mapController.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final position = ref.read(currentFieldPositionProvider);
      final stale = position == null ||
          DateTime.now().difference(position.timestamp).abs() >
              const Duration(minutes: 2);
      if (stale) {
        unawaited(
            ref.read(fieldDayTrackingServiceProvider).refreshCurrentPosition());
      }
    });
  }

  @override
  void didUpdateWidget(covariant RouteMapView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.route.id != widget.route.id ||
        oldWidget.route.stops.length != widget.route.stops.length) {
      _fittedWithLocation = false;
      _scheduleFit(ref.read(currentFieldPositionProvider));
    }
  }

  void _scheduleFit(Position? position) {
    if (!_mapReady) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final points = <LatLng>[
        for (final entry in _placed(widget.route)) entry.$2,
        if (position != null)
          if (safeLatLng(position.latitude, position.longitude)
              case final current?)
            current,
      ];
      final camera = SafeCamera.forPoints(
        points,
        padding: const EdgeInsets.all(48),
      );
      if (camera.fit != null) {
        _mapController.fitCamera(camera.fit!);
      } else {
        _mapController.move(camera.center, camera.zoom);
      }
      _fittedWithLocation = position != null;
    });
  }

  void _showMyLocation(Position? position) {
    if (position == null) {
      unawaited(
          ref.read(fieldDayTrackingServiceProvider).refreshCurrentPosition());
      return;
    }
    final point = safeLatLng(position.latitude, position.longitude);
    if (point == null) return;
    setState(() => _following = true);
    _mapController.move(point, 16);
  }

  void _showFullRoute(Position? position) {
    setState(() => _following = false);
    _scheduleFit(position);
  }

  @override
  Widget build(BuildContext context) {
    final placed = _placed(widget.route);
    final position = ref.watch(currentFieldPositionProvider);
    final positionIsFresh = position != null &&
        DateTime.now().difference(position.timestamp).abs() <
            const Duration(minutes: 2);
    final current = !positionIsFresh
        ? null
        : safeLatLng(position.latitude, position.longitude);
    final camera = SafeCamera.forPoints(
      [
        ...placed.map((entry) => entry.$2),
        if (current != null) current,
      ],
      padding: const EdgeInsets.all(48),
    );
    if (_mapReady && current != null && !_fittedWithLocation) {
      _scheduleFit(position);
    } else if (_mapReady && current != null && _following) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _mapController.move(current, _mapController.camera.zoom);
      });
    }
    return Stack(
      children: [
        Positioned.fill(
          child: FlutterMap(
            mapController: _mapController,
            options: camera.toOptions(
              interactive: widget.interactive,
              onMapReady: () {
                _mapReady = true;
                _scheduleFit(position);
              },
              onPositionChanged: (_, hasGesture) {
                if (hasGesture && _following && mounted) {
                  setState(() => _following = false);
                }
              },
            ),
            children: [
              TileLayer(
                urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                userAgentPackageName: 'com.neusaat.avenza',
              ),
              if (current != null)
                CircleLayer(
                  circles: [
                    CircleMarker(
                      point: current,
                      radius: position!.accuracy.clamp(1, 500).toDouble(),
                      useRadiusInMeter: true,
                      color: AppColors.info.withValues(alpha: 0.12),
                      borderColor: AppColors.info.withValues(alpha: 0.35),
                      borderStrokeWidth: 1,
                    ),
                  ],
                ),
              PolylineLayer(
                polylines: [
                  if (placed.length > 1)
                    Polyline(
                      points: [for (final entry in placed) entry.$2],
                      color: AppColors.brand500,
                      strokeWidth: 4,
                      pattern: StrokePattern.dashed(segments: const [8, 6]),
                    ),
                ],
              ),
              MarkerLayer(
                markers: [
                  for (final (stop, point) in placed)
                    Marker(
                      point: point,
                      width: 34,
                      height: 34,
                      child: Container(
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          // Every pin used to be the same brand colour, so the map
                          // said nothing about how the day was going — a finished
                          // stop looked identical to one not started. Colour is the
                          // only thing a 34px circle can carry besides its number.
                          color: switch (stop.status) {
                            'completed' => AppColors.success,
                            'missed' => AppColors.danger,
                            'in_progress' => AppColors.warning,
                            _ => AppColors.brand600,
                          },
                          shape: BoxShape.circle,
                          border: Border.all(color: Colors.white, width: 3),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.2),
                              blurRadius: 8,
                              offset: const Offset(0, 3),
                            ),
                          ],
                        ),
                        child: Text(
                          '${stop.order}',
                          style: const TextStyle(
                              color: Colors.white,
                              fontWeight: FontWeight.w700,
                              fontSize: 11),
                        ),
                      ),
                    ),
                  if (current != null)
                    Marker(
                      point: current,
                      width: 44,
                      height: 44,
                      child: Semantics(
                        label: 'You are here',
                        child: Container(
                          margin: const EdgeInsets.all(8),
                          decoration: BoxDecoration(
                            color: AppColors.info,
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 3),
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.25),
                                blurRadius: 8,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
        if (widget.showLocationControls)
          Positioned(
            right: AppSpacing.md,
            bottom: AppSpacing.md,
            child: Column(
              children: [
                FloatingActionButton.small(
                  heroTag: null,
                  tooltip: 'My location',
                  onPressed: () => _showMyLocation(position),
                  child: Icon(_following
                      ? Icons.gps_fixed_rounded
                      : Icons.my_location_rounded),
                ),
                const SizedBox(height: AppSpacing.sm),
                FloatingActionButton.small(
                  heroTag: null,
                  tooltip: 'Show full route',
                  onPressed: () => _showFullRoute(position),
                  child: const Icon(Icons.zoom_out_map_rounded),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

/// One stop, with the single action it is actually waiting for.
class _StopRow extends ConsumerStatefulWidget {
  const _StopRow({
    required this.stop,
    required this.fieldStop,
    required this.active,
    this.locked = false,
    this.blockedBy,
    this.primaryOnly = false,
    this.actionOnCard = false,
  });

  final LiveStop stop;
  final FieldDayStopModel? fieldStop;
  final bool active;

  /// An earlier stop is still mid-flow, so this one cannot be started.
  final bool locked;

  /// Which stop is holding it up, named so the rep knows where to go back to.
  final String? blockedBy;

  /// This stop's action is already on the current-stop card above.
  ///
  /// The list row then shows status only. Two identical buttons for the same
  /// step is how a check-in got performed twice: the rep taps the card, sees no
  /// immediate change, and taps the one in the list.
  final bool actionOnCard;

  /// Render only the stage action, for the current-stop card.
  ///
  /// The card wants the one button the rep owes right now — Arrived, Check in,
  /// Log visit — without the name, status line and per-stop icons, which the
  /// card already shows above it.
  final bool primaryOnly;

  @override
  ConsumerState<_StopRow> createState() => _StopRowState();
}

class _StopRowState extends ConsumerState<_StopRow> {
  bool _busy = false;

  /// Opens the existing Log Visit flow for this stop.
  ///
  /// Routes to `/visits/new` — the same screen the Daily Plan uses. My Day does
  /// not get its own visit form.
  /// Perform the stage action, whatever it happens to be.
  ///
  /// `log` is the odd one out: it is a *navigation* step into the existing Log
  /// Visit flow, not a stop action on the API. Posting it hits
  /// `/field-days/:id/stops/:id/log`, which does not exist — a 404 the rep sees
  /// as "The requested information is no longer available."
  ///
  /// That happened because the card handled `log` and the list row did not. One
  /// dispatcher now serves both, so a new action cannot be wired up in one place
  /// and missed in the other.
  void _dispatch(
      BuildContext context, FieldDayStopModel? fieldStop, String action) {
    if (action == 'log') {
      unawaited(_logVisit(context));
      return;
    }
    if (fieldStop == null) return;
    unawaited(_run(fieldStop, action));
  }

  Future<void> _logVisit(BuildContext context) async {
    // The same hand-off for every client type, carrying id *and* type.
    //
    // Doctors used to go through `?doctorId=`, which made the visit screen fetch
    // `/doctors/:id` before it could preselect anything. That turned a wrong or
    // stale id into a 404 error screen rather than an open picker — and it is
    // how the waypoint-id bug became "The requested information is no longer
    // available." Passing what My Day already knows needs no request at all, so
    // there is nothing left to fail.
    final result = await context.push<VisitFlowResult>(
      '${AppRoutes.logVisit}'
      '?targetType=${Uri.encodeComponent(widget.stop.type)}'
      '&targetId=${Uri.encodeComponent(widget.stop.id)}'
      '&targetName=${Uri.encodeComponent(widget.stop.name)}',
    );
    if (!mounted) return;
    if (result?.queuedOffline == true) {
      final key = '${widget.stop.type}:${widget.stop.id}';
      ref.read(pendingMyDayVisitsProvider.notifier).state = {
        ...ref.read(pendingMyDayVisitsProvider),
        key,
      };
    }

    // Always refresh on return as a compatibility fallback for older visit
    // routes that do not yet provide a typed result. This changes no draft: the
    // child route has already closed, and only server-backed My Day providers
    // are reloaded.
    await Future.wait([
      ref.refresh(todaysRouteProvider.future),
      ref.refresh(dashboardSummaryProvider.future),
      ref.read(fieldDayControllerProvider.notifier).refresh(),
    ]);
  }

  /// The pending action for a stop, in the rep's terms.
  String _statusLine(String status, FieldDayStopModel? fieldStop) {
    if (fieldStop?.pendingSync == true) return 'Saved locally · Syncing automatically';
    // Outcome first: a completed or missed stop is finished, whatever else is
    // happening in the day.
    if (status == 'completed') return 'Completed';
    if (status == 'skipped') return 'Missed';
    if (widget.locked) {
      final blocker = widget.blockedBy;
      return blocker == null
          ? 'Waiting — finish the current stop'
          : 'Waiting for $blocker';
    }
    if (fieldStop == null) return 'Not started · tap Arrive when you get there';
    return switch (status) {
      'arrived' => 'Arrived · check in with a photo',
      'checked_in' => widget.stop.hasVisit
          ? 'Visit logged · mark the stop complete'
          : 'Checked in · log the visit',
      'completed' => 'Completed',
      'skipped' => 'Missed',
      _ => status.replaceAll('_', ' '),
    };
  }

  /// Names the stop that has to be finished first.
  ///
  /// A disabled control that does not say why is the same dead end as an
  /// unexplained error — the rep needs to know where to go back to.
  void _warnLocked(BuildContext context) {
    final blocker = widget.blockedBy;
    showAppSnack(
      context,
      blocker == null
          ? 'Finish the stop in progress before starting another.'
          : 'Finish $blocker before starting another stop.',
      error: true,
    );
  }

  Future<String?> _askReason(String title) async {
    // Shown from the root navigator, not this row.
    //
    // `showDialog` captures the inherited widgets of the context it is given and
    // re-applies them inside the overlay. Passing this row's context meant the
    // dialog depended on inherited elements belonging to a list row that gets
    // rebuilt away while the dialog is open — the lock state changes as the stop
    // moves through the flow — and tearing those down with a live dependent is
    // what trips `_dependents.isEmpty` in `InheritedElement.debugDeactivated()`.
    //
    // The root navigator's context outlives every screen, so nothing the dialog
    // depends on can disappear underneath it.
    final rootContext = rootNavigatorKey.currentContext;
    if (rootContext == null) return null;

    // Keep the draft as a plain value instead of a TextEditingController.
    // `showDialog` completes as soon as the route is popped, while its focused
    // TextField can still be unwinding focus and the IME during the exit
    // transition. Disposing a controller immediately after the await therefore
    // races that cleanup and causes "used after being disposed".
    var reason = '';
    final value = await showDialog<String>(
      context: rootContext,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          autofocus: true,
          maxLines: 3,
          onChanged: (value) => reason = value,
          decoration: const InputDecoration(
            labelText: 'Reason',
            hintText: 'Describe the route or visit change',
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(context, reason.trim()),
            child: const Text('Continue'),
          ),
        ],
      ),
    );
    return value == null || value.length < 3 ? null : value;
  }

  Future<bool> _askRetryLocation(String message) async {
    final rootContext = rootNavigatorKey.currentContext;
    if (rootContext == null) return false;
    return await showDialog<bool>(
          context: rootContext,
          builder: (context) => AlertDialog(
            title: const Text('Improve location accuracy'),
            content: Text(message),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Cancel'),
              ),
              FilledButton.icon(
                onPressed: () => Navigator.pop(context, true),
                icon: const Icon(Icons.my_location_rounded),
                label: const Text('Retry location'),
              ),
            ],
          ),
        ) ??
        false;
  }

  Future<void> _run(FieldDayStopModel stop, String action,
      {String? reason, PreparedFieldDayStopAction? prepared}) async {
    if (_busy) return;

    // Every step here suspends this widget: the camera switches activity, the
    // request is a round trip, the reason dialog is its own route — and the stop
    // list rebuilds around it as locks change. `showAppSnack` raises through the
    // app-level messenger for exactly that reason, so it does not matter whether
    // this row is still mounted when a message needs showing.
    void snack(String message, {bool error = false}) =>
        showGlobalSnack(message, error: error);

    setState(() => _busy = true);

    // Raised on the root navigator, and closed through the same key. Anchoring
    // it to this row would repeat the crash class already fixed here: the list
    // rebuilds while the request runs, and a dialog holding a dead row's
    // inherited widgets trips `_dependents.isEmpty`.
    final navigator = rootNavigatorKey.currentState;
    var barrierUp = false;
    if (navigator != null && !(ref.read(fieldDayConfigProvider).valueOrNull?.simplifiedStops ?? false)) {
      barrierUp = true;
      unawaited(showDialog<void>(
        context: navigator.context,
        barrierDismissible: false,
        useRootNavigator: true,
        builder: (_) => _BlockingProgress(label: _labelFor(action)),
      ));
    }

    final controller = ref.read(fieldDayControllerProvider.notifier);
    var draft = prepared;
    var handedToRetry = false;
    try {
      draft ??= await controller.prepareStopAction(
        stop,
        action,
        outcome: action == 'complete' ? {'status': 'meeting_completed'} : null,
      );
      final confirmed = await controller.submitPreparedStopAction(draft, reason: reason);
      // The route is derived from `/daily-plan`, not from the session, so the
      // controller updating its own state leaves the stop list, the next-stop
      // card and the progress counters showing the previous state until the rep
      // pulls to refresh. Invalidating here is what makes the day advance the
      // moment an action lands.
      ref.invalidate(todaysRouteProvider);
      snack(!confirmed ? 'Saved on this device · Syncing automatically'
          : action == 'complete' ? 'Meeting completed' : 'Stop updated');
    } catch (error) {
      final failure = ApiFailure.from(error);

      // Arriving away from the stop's checkpoint is a normal thing to do — the
      // clinic moved, the pin is wrong, the rep parked round the corner. The API
      // answers 422 asking for a reason, so ask for one and retry rather than
      // reporting a dead end the rep cannot act on.
      if (_needsReason(error, failure) && reason == null && draft != null) {
        // Hand the barrier over before asking. The retry below raises its own,
        // so leaving this one up would have `finally` pop a route the retry had
        // already closed — taking a real screen with it.
        if (barrierUp) {
          navigator?.pop();
          barrierUp = false;
        }
        if (mounted) setState(() => _busy = false);
        final details = _errorDetails(error);
        final distance = (details?['measuredDistanceMeters'] as num?)?.round();
        final radius = (details?['radiusMeters'] as num?)?.round();
        final title = distance == null || radius == null
            ? 'Why are you away from the stop?'
            : 'You appear ${distance}m away (checkpoint ${radius}m). Why?';
        final given = await _askReason(title);
        if (given == null) return;
        handedToRetry = true;
        return _run(stop, action, reason: given, prepared: draft);
      }

      if (_errorCode(error) == 'location_accuracy_low' ||
          error is FieldDayLocationAccuracyException) {
        if (barrierUp) {
          navigator?.pop();
          barrierUp = false;
        }
        if (draft != null) controller.discardPreparedStopAction(draft);
        draft = null;
        if (mounted) setState(() => _busy = false);
        final retry = await _askRetryLocation(failure.userMessage);
        if (retry) return _run(stop, action);
        return;
      }

      // Otherwise show what the server actually said. This used to print
      // `error.toString()` — a raw DioException, several lines of framework
      // text with the real message buried inside.
      snack(failure.userMessage, error: true);
    } finally {
      // Closed before anything else, and unconditionally: a barrier left up by
      // an error path is an app the rep cannot use at all.
      if (barrierUp) navigator?.pop();
      if (!handedToRetry && draft != null) {
        controller.discardPreparedStopAction(draft);
      }
      if (mounted) setState(() => _busy = false);
    }
  }

  /// What the barrier says, so the wait is attributable to the step taken.
  String _labelFor(String action) => switch (action) {
        'arrive' => 'Recording arrival…',
        'check-in' => 'Checking in…',
        'complete' => 'Completing stop…',
        'skip' => 'Marking as missed…',
        _ => 'Working…',
      };

  /// Whether the server is asking for a reason rather than refusing outright.
  ///
  /// Matched on the 422 plus the server's own wording. Kept narrow on purpose:
  /// re-prompting for any validation failure would loop the rep through a
  /// dialog that cannot fix the actual problem.
  String? _errorCode(Object error) {
    if (error is! DioException || error.response?.data is! Map) return null;
    return (error.response!.data as Map)['error']?.toString();
  }

  Map? _errorDetails(Object error) {
    if (error is! DioException || error.response?.data is! Map) return null;
    final details = (error.response!.data as Map)['details'];
    return details is Map ? details : null;
  }

  bool _needsReason(Object error, ApiFailure failure) =>
      failure.statusCode == 422 &&
      (_errorCode(error) == 'outside_checkpoint' ||
          failure.message.toLowerCase().contains('reason is required'));

  /// The single next step for this stop, as a label a rep can read.
  ({String action, String label, IconData icon})? get _nextAction {
    final stop = widget.fieldStop;
    if (stop == null || !widget.active || stop.isFinished) return null;
    // Locked while an earlier stop is mid-flow: Arrive -> Check-in -> Log Visit
    // -> Complete has to finish before another stop begins.
    if (widget.locked) return null;
    // Locked while an earlier stop is mid-flow: Arrive → Check-in → Log Visit →
    // Complete has to finish before another stop begins.

    return switch (stop.status) {
      'planned' => (
          action: 'arrive',
          label: 'Arrived',
          icon: Icons.near_me_rounded
        ),
      'arrived' => (
          action: 'check-in',
          label: 'Check in',
          icon: Icons.add_a_photo_outlined
        ),
      // Checked in, but nothing logged yet: the visit is what the stop exists
      // for, so Complete stays out of reach until it is recorded. `log` is a
      // navigation step rather than a server action — it opens the existing Log
      // Visit flow, and the visit it creates is what unlocks Complete.
      _ when !widget.stop.hasVisit => (
          action: 'log',
          label: 'Log visit',
          icon: Icons.edit_note_rounded
        ),
      _ => (
          action: 'complete',
          label: 'Complete',
          icon: Icons.task_alt_rounded
        ),
    };
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final fieldStop = widget.fieldStop;
    final status = fieldStop?.status ?? 'planned';
    final finished = fieldStop?.isFinished ?? false;
    final next = widget.actionOnCard ? null : _nextAction;

    // Card mode: just the stage action, full width. The name, status line and
    // per-stop icons all belong to the list row, and the card already shows the
    // stop's name above this.
    if (widget.primaryOnly) {
      if (next == null) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.only(top: AppSpacing.sm),
        child: FilledButton.icon(
          onPressed:
              _busy ? null : () => _dispatch(context, fieldStop, next.action),
          icon: _busy
              ? const SizedBox.square(
                  dimension: 16,
                  child: CircularProgressIndicator(strokeWidth: 2))
              : Icon(next.icon),
          label: Text(_busy ? 'Working…' : next.label),
        ),
      );
    }

    final tone = switch (status) {
      'completed' => AppColors.success,
      'skipped' => AppColors.danger,
      'checked_in' || 'arrived' => AppColors.brand500,
      _ => theme.colorScheme.onSurfaceVariant,
    };

    return Padding(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 34,
                height: 34,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: tone.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: finished
                    ? Icon(
                        status == 'skipped'
                            ? Icons.close_rounded
                            : Icons.check_rounded,
                        size: 18,
                        color: tone)
                    : Text('${widget.stop.order}',
                        style: AppTextStyles.headingSm.copyWith(color: tone)),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      widget.stop.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.bodyMd.copyWith(
                        fontWeight: FontWeight.w600,
                        decoration: status == 'skipped'
                            ? TextDecoration.lineThrough
                            : null,
                      ),
                    ),
                    const SizedBox(height: 2),
                    // What this stop is waiting for, not just what state it is
                    // in. "arrived" tells a rep where they are; "Check in with
                    // a photo" tells them what to do next, which is the thing
                    // they actually need at the door of a clinic.
                    Text(
                      _statusLine(status, fieldStop),
                      style: AppTextStyles.labelSm.copyWith(
                        color: widget.locked
                            ? theme.colorScheme.onSurfaceVariant
                                .withValues(alpha: 0.6)
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              // Navigate and log, side by side. Logging used to mean leaving My
              // Day for the Daily Plan menu and finding the stop again — for the
              // one action a rep performs at every single stop.
              IconButton(
                icon: const Icon(Icons.directions_rounded),
                tooltip: 'Navigate here',
                onPressed: !widget.active
                    ? () => warnNotCheckedIn(context)
                    : widget.locked
                        ? () => _warnLocked(context)
                        : () => openMapsTo(
                            context, widget.stop.lat, widget.stop.lng),
              ),
              // Only while the stop is not the one being worked: once it is
              // checked in, the labelled stage button below says "Log visit"
              // and this icon would be a second, quieter way to do the same.
              if (widget.stop.isPending && _nextAction?.action != 'log')
                IconButton(
                  icon: const Icon(Icons.edit_note_rounded),
                  tooltip: 'Log visit',
                  onPressed: !widget.active
                      ? () => warnNotCheckedIn(context)
                      : widget.locked
                          ? () => _warnLocked(context)
                          : () => _logVisit(context),
                ),
            ],
          ),
          if (next != null && fieldStop != null) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: FilledButton.tonalIcon(
                    onPressed: _busy
                        ? null
                        : () => _dispatch(context, fieldStop, next.action),
                    icon: _busy
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Icon(next.icon, size: 18),
                    label: Text(_busy ? 'Saving…' : next.label),
                  ),
                ),
                PopupMenuButton<String>(
                  tooltip: 'More stop actions',
                  enabled: !_busy,
                  onSelected: (value) async {
                    final reason = await _askReason(
                      value == 'skip'
                          ? 'Skip this stop'
                          : 'Report route change',
                    );
                    if (reason != null && mounted) {
                      await _run(
                          fieldStop, value == 'skip' ? 'skip' : 'check-in',
                          reason: reason);
                    }
                  },
                  itemBuilder: (_) => const [
                    PopupMenuItem(
                        value: 'deviation',
                        child: Text('Check in with route change')),
                    PopupMenuItem(
                        value: 'skip', child: Text('Skip with reason')),
                  ],
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
