import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/daily_plan_api.dart';
import '../../core/api/dashboard_api.dart';
import '../../core/api/dio_client.dart';
import '../../core/api/field_day_api.dart';
import '../../core/location/field_day_tracking_service.dart';
import '../../core/rbac/permissions.dart';
import '../../core/router/app_router.dart' show AppRoutes;
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/animated_counter.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/quick_action_card.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import '../field_day/field_day_action_button.dart';
import '../field_day/field_day_controller.dart';
import '../field_day/field_day_progress.dart';
import 'my_day_route_section.dart';
import '../../shared/format/day_time.dart';
import '../../shared/format/work_type.dart';

class LiveStop {
  const LiveStop({
    required this.id,
    required this.name,
    required this.lat,
    required this.lng,
    required this.order,
    this.status = 'planned',
    this.type = 'doctor',
    this.visitId,
  });

  final String id;
  final String name;
  final double lat;
  final double lng;
  final int order;

  /// planned | in_progress | completed | missed, from the approved plan.
  ///
  /// Without this the "next stop" came from the field-day session's own
  /// counter, which knows nothing about logged visits — so a stop stayed
  /// "next" after the rep had already completed it.
  final String status;

  /// doctor | chemist | stockist | farm.
  final String type;

  /// The visit this stop has produced, if any.
  ///
  /// Server-derived on `/daily-plan` by matching the stop to its visit. It is
  /// what tells the flow whether the rep still owes a Log Visit before the stop
  /// can be completed.
  final String? visitId;

  bool get hasVisit => (visitId ?? '').isNotEmpty;

  bool get isDone => status == 'completed';
  bool get isMissed => status == 'missed';
  bool get isPending => !isDone && !isMissed;

  factory LiveStop.fromJson(Map<String, dynamic> json) => LiveStop(
        // `id` on a route waypoint is the *waypoint's* id, not the doctor's.
        // Using it meant Log Visit asked `/doctors/<waypointId>`, which 404s —
        // surfacing to the rep as "The requested information is no longer
        // available." The stop's identity is the client it refers to.
        id: (json['doctorId'] ?? json['id']) as String? ?? '',
        name: (json['doctorName'] ?? json['name']) as String? ?? 'Stop',
        lat: (json['lat'] as num?)?.toDouble() ?? 0,
        lng: (json['lng'] as num?)?.toDouble() ?? 0,
        order: (json['order'] as num?)?.toInt() ?? 0,
      );
}

class LiveRoute {
  const LiveRoute({required this.id, required this.date, required this.stops});

  final String id;
  final DateTime date;
  final List<LiveStop> stops;
}

/// Today's stops for My Day.
///
/// The approved tour plan comes first. This used to read `/routes` only, and a
/// `Route` cannot represent anything but a doctor — `RouteWaypoint.doctorId` is
/// non-nullable, so `materialiseRoutesForPlan` reads `day.doctorIds` alone and
/// skips a day that has none. A rep whose approved day was three chemists and a
/// stockist therefore opened My Day to an empty route, and one with a single
/// doctor saw only the doctor.
///
/// `/daily-plan` has no such limit: it returns all four client types in the
/// plan's own order, now with coordinates. `/routes` stays the fallback for a
/// day with no approved plan.
/// A visiting order chosen for today by optimising from a start point.
///
/// Held in memory for the day rather than persisted. The approved plan's own
/// `routeOrder` is what a manager signed off, and `/planner/reorder` — the only
/// existing save — writes to a Redis key read by `/planner/today`, the scored
/// doctor slate, which is not the source My Day uses. Writing there would look
/// like saving while changing nothing, so the order applies to today's working
/// sequence and says as much.
final myDayOrderProvider = StateProvider<List<String>?>((ref) => null);

/// Builds today's route from the approved plan, or null when there is none.
///
/// Stops with no saved coordinates are dropped *for the map*, matching what the
/// `/routes` path already did — but note the plan itself still lists them, so
/// the Daily Plan screen shows a stop that cannot be navigated to rather than
/// pretending it is not in the day.
///
/// Any failure returns null so My Day falls back to `/routes` rather than
/// showing an empty day on a flaky connection.
Future<LiveRoute?> _approvedRouteForToday(Ref ref) async {
  try {
    final now = DateTime.now();
    final date = '${now.year.toString().padLeft(4, '0')}-'
        '${now.month.toString().padLeft(2, '0')}-'
        '${now.day.toString().padLeft(2, '0')}';
    final plan = await ref.read(dailyPlanApiProvider).day(date);
    final mappable = plan.mappableStops;
    if (mappable.isEmpty) return null;
    final pendingVisits = ref.watch(pendingMyDayVisitsProvider);
    final fieldSession = ref.watch(fieldDayControllerProvider).valueOrNull;
    final confirmedKeys = {
      for (final stop in mappable)
        if ((stop.visitId ?? '').isNotEmpty) '${stop.type}:${stop.id}',
    };
    if (pendingVisits.any(confirmedKeys.contains)) {
      final remaining = pendingVisits.difference(confirmedKeys);
      Future<void>.microtask(() {
        if (ref.read(pendingMyDayVisitsProvider) == pendingVisits) {
          ref.read(pendingMyDayVisitsProvider.notifier).state = remaining;
        }
      });
    }

    // A chosen order re-sequences the stops; without one the plan's own order
    // stands, which is what the manager approved.
    final chosen = ref.watch(myDayOrderProvider);
    final ordered = [...mappable];
    if (chosen != null && chosen.isNotEmpty) {
      final rank = {for (var i = 0; i < chosen.length; i++) chosen[i]: i};
      ordered.sort((a, b) =>
          (rank[a.id] ?? 1 << 30).compareTo(rank[b.id] ?? 1 << 30));
    }

    var order = 0;
    return LiveRoute(
      id: 'plan:$date',
      date: now,
      stops: [
        for (final stop in ordered)
          LiveStop(
            id: stop.id,
            name: stop.name,
            lat: stop.lat!,
            lng: stop.lng!,
            order: order++,
            status: fieldSession?.stops.where((s) => s.entityType == stop.type &&
                (s.entityId == stop.id || s.sourceStopId == '${stop.type}:${stop.id}') && s.isFinished).firstOrNull?.status == 'completed'
                ? 'completed' : stop.status,
            type: stop.type,
            visitId: stop.visitId ??
                (pendingVisits.contains('${stop.type}:${stop.id}')
                    ? 'offline:pending'
                    : null),
          ),
      ],
    );
  } catch (_) {
    return null;
  }
}

final todaysRouteProvider = FutureProvider<LiveRoute?>((ref) async {
  final changes = DailyPlanApi.updates.stream.listen((_) => ref.invalidateSelf());
  ref.onDispose(changes.cancel);
  final dio = ref.watch(apiClientProvider);

  final planned = await _approvedRouteForToday(ref);
  if (planned != null) return planned;


  final response = await dio.get<dynamic>('/routes');
  final routes = response.data;
  if (routes is! List) return null;
  final now = DateTime.now();
  Map<String, dynamic>? today;
  for (final raw in routes.whereType<Map>()) {
    final item = Map<String, dynamic>.from(raw);
    final date = DateTime.tryParse(item['date']?.toString() ?? '')?.toLocal();
    if (date != null && date.year == now.year && date.month == now.month && date.day == now.day) {
      today = item;
      break;
    }
  }
  if (today == null) return null;
  final waypoints = (today['waypoints'] as List?) ?? const [];
  return LiveRoute(
    id: today['id'] as String? ?? '',
    date: DateTime.tryParse(today['date']?.toString() ?? '') ?? now,
    stops: waypoints
        .whereType<Map>()
        .map((item) => LiveStop.fromJson(Map<String, dynamic>.from(item)))
        .where((stop) => stop.lat != 0 || stop.lng != 0)
        .toList(),
  );
});

/// My Day — the rep's operational dashboard.
///
/// This screen used to be a map with a stop list under it and nothing else: no
/// greeting, no progress, no way to see how long you had worked or how far you
/// had travelled, and the check-out control was hidden on phone widths. It is
/// now built around the question a rep actually opens it to answer — "what do I
/// do next, and where am I against today?" — with the check-in control as the
/// single most prominent thing on the page.
///
/// It reads three providers, all shared with other screens so navigating here
/// from the dashboard costs no extra requests.
class LiveScreen extends ConsumerStatefulWidget {
  const LiveScreen({super.key});

  @override
  ConsumerState<LiveScreen> createState() => _LiveScreenState();
}

class _LiveScreenState extends ConsumerState<LiveScreen> {
  /// Re-renders the worked-time counter while a check-in is open. A minute is
  /// as fine as the display gets, so anything faster is wasted frames.
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    _ticker = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted && ref.read(fieldDayControllerProvider).valueOrNull?.active == true) {
        setState(() {});
      }
    });
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  Future<void> _refresh() async {
    await Future.wait([
      ref.refresh(todaysRouteProvider.future),
      ref.refresh(dashboardSummaryProvider.future),
      ref.read(fieldDayControllerProvider.notifier).refresh(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final fieldDay = ref.watch(fieldDayControllerProvider);
    final route = ref.watch(todaysRouteProvider);
    final summary = ref.watch(dashboardSummaryProvider);
    final todayPlan = ref.watch(dailyPlanProvider((date: dayKey(DateTime.now()), repId: null)));

    // Checking in or out changes today's numbers — attendance, and the visit
    // counts a rep is about to add to. Refreshing them here is what removes the
    // need to pull down after every action.
    ref.listen(fieldDayProgressProvider, (previous, next) {
      if (next.succeeded && previous?.succeeded != true) {
        ref.invalidate(dashboardSummaryProvider);
        ref.invalidate(todaysRouteProvider);
      }
    });

    final session = fieldDay.valueOrNull;

    return Scaffold(
      body: PrRefreshIndicator(
        onRefresh: _refresh,
        child: AdaptivePage(
          scrollable: true,
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.xxxl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _Greeting(name: user?.name, session: session),
              const SizedBox(height: AppSpacing.lg),
              _CheckInCard(session: session, loading: fieldDay.isLoading && session == null),
              const SizedBox(height: AppSpacing.lg),
              _TodayProgress(summary: summary, session: session, route: route.valueOrNull),
              const SizedBox(height: AppSpacing.lg),
              route.when(
                loading: () => const SkeletonCard(height: 220),
                error: (error, _) => PrErrorView.from(
                  error,
                  onRetry: () => ref.invalidate(todaysRouteProvider),
                ),
                data: (value) => value == null || value.stops.isEmpty
                    ? _NoRouteCard(
                        plan: todayPlan.valueOrNull,
                        onRefresh: () {
                          ref.invalidate(todaysRouteProvider);
                          ref.invalidate(dailyPlanProvider((date: dayKey(DateTime.now()), repId: null)));
                        },
                        onOpenDay: () => context.push(AppRoutes.dailyPlan),
                      )
                    : MyDayRouteSection(route: value, fieldDay: session),
              ),
              const SizedBox(height: AppSpacing.lg),
              _QuickActions(session: session),
              const SizedBox(height: AppSpacing.lg),
              summary.when(
                loading: () => const Column(
                  children: [SkeletonCard(height: 120), SizedBox(height: AppSpacing.lg), SkeletonCard(height: 140)],
                ),
                error: (_, __) => const SizedBox.shrink(),
                data: (data) => Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (!data.myActions.isEmpty) ...[
                      _MyTasks(actions: data.myActions),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    if (data.showsApprovals) ...[
                      _Approvals(queue: data.approvals),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    if (data.alerts.isNotEmpty) ...[
                      _Alerts(alerts: data.alerts),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    if (data.recentActivity.isNotEmpty) _RecentActivity(entries: data.recentActivity),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Greeting, date, and the one-word answer to "am I on the clock?".
class _Greeting extends StatelessWidget {
  const _Greeting({required this.name, required this.session});

  final String? name;
  final FieldDaySessionModel? session;

  static String _timeOfDay() {
    final hour = DateTime.now().hour;
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  @override
  Widget build(BuildContext context) {
    final firstName = (name ?? 'there').split(' ').first;
    final active = session?.active == true;
    final paused = session?.paused == true;
    final (statusLabel, statusIcon) = active
        ? ('On duty', Icons.radio_button_checked_rounded)
        : paused
            ? ('On break', Icons.pause_circle_outline_rounded)
            : ('Not checked in', Icons.radio_button_unchecked_rounded);

    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.hero,
        borderRadius: BorderRadius.circular(AppRadius.xl),
        boxShadow: AppElevation.level2(Brightness.light),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            DateFormat('EEEE, d MMMM').format(DateTime.now()).toUpperCase(),
            style: AppTextStyles.labelSm.copyWith(color: Colors.white.withValues(alpha: 0.76)),
          ),
          const SizedBox(height: AppSpacing.xs),
          Text(
            '${_timeOfDay()}, $firstName',
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTextStyles.displayMd.copyWith(color: Colors.white),
          ),
          const SizedBox(height: AppSpacing.md),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 6),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.16),
              borderRadius: BorderRadius.circular(AppRadius.full),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(statusIcon, size: 15, color: Colors.white),
                const SizedBox(width: AppSpacing.xs),
                Text(statusLabel, style: AppTextStyles.labelSm.copyWith(color: Colors.white, fontWeight: FontWeight.w700)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The single most important control on the screen, plus the numbers it earns.
class _CheckInCard extends StatelessWidget {
  const _CheckInCard({required this.session, required this.loading});

  final FieldDaySessionModel? session;
  final bool loading;

  static String _duration(Duration value) {
    final hours = value.inHours;
    final minutes = value.inMinutes % 60;
    return hours > 0 ? '${hours}h ${minutes}m' : '${minutes}m';
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const SkeletonCard(height: 190);

    final theme = Theme.of(context);
    final active = session?.active == true;
    final paused = session?.paused == true;
    final accent = active
        ? AppColors.success
        : paused
            ? AppColors.warning
            : AppColors.brand500;

    final heading = session == null
        ? 'Ready for field work'
        : active
            ? 'You are checked in'
            : paused
                ? 'Checked out'
                : 'Field day ${session!.status.replaceAll('_', ' ')}';

    final sub = session == null
        ? 'Verify your identity and start recording your route.'
        : active
            ? 'Since ${DateFormat.jm().format((session!.openSegment?.startedAt ?? session!.startedAt).toLocal())} · route recording'
            : paused
                ? 'Check in again whenever you resume — your stops are kept.'
                : 'This day has been closed.';

    return PrCard(
      accentColor: accent,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  gradient: AppGradients.tonal(accent, theme.brightness),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Icon(
                  active
                      ? Icons.my_location_rounded
                      : paused
                          ? Icons.pause_circle_outline_rounded
                          : Icons.badge_outlined,
                  color: accent,
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(heading, style: AppTextStyles.headingMd),
                    const SizedBox(height: 2),
                    Text(
                      sub,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (session != null) ...[
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                _Stat(label: 'Worked', value: _duration(session!.workedToday()), icon: Icons.schedule_rounded),
                _Stat(
                  label: 'Distance',
                  value: '${session!.distanceKm.toStringAsFixed(1)} km',
                  icon: Icons.route_rounded,
                ),
                _Stat(
                  label: 'Check-ins',
                  value: '${session!.sessionCount}',
                  icon: Icons.login_rounded,
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            _GpsLine(session: session!),
          ],
          const SizedBox(height: AppSpacing.lg),
          FieldDayActionButton(session: session),
        ],
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value, required this.icon});

  final String label;
  final String value;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 16, color: theme.colorScheme.onSurfaceVariant),
          const SizedBox(height: AppSpacing.xs),
          Text(value, style: AppTextStyles.headingMd),
          Text(label, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

/// Whether location evidence is actually reaching the server.
///
/// `trackingHealth` is a raw server string that used to be rendered verbatim in
/// a badge — "review" told a rep nothing. This says what it means for them.
class _GpsLine extends ConsumerWidget {
  const _GpsLine({required this.session});

  final FieldDaySessionModel session;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tracking = ref.watch(fieldTrackingHealthProvider);
    final (serverIcon, serverTone, serverText) = switch (session) {
      _ when !session.active => (Icons.location_disabled_rounded, theme.colorScheme.onSurfaceVariant, 'Location is not being recorded'),
      _ when session.trackingHealth == 'offline' => (Icons.cloud_off_rounded, AppColors.warning, 'Offline — your route is saved and will sync'),
      _ when session.trackingHealth != 'healthy' => (Icons.gpp_maybe_outlined, AppColors.warning, 'GPS signal is weak — move to open sky if you can'),
      _ => (Icons.gps_fixed_rounded, AppColors.success, 'GPS good — route recording normally'),
    };
    final (icon, tone, text) = switch ((tracking.captureState, tracking.uploadState)) {
      _ when !session.active && tracking.pendingPoints > 0 =>
        (Icons.cloud_upload_outlined, AppColors.warning,
          'Checked out · ${tracking.pendingPoints} route point${tracking.pendingPoints == 1 ? '' : 's'} waiting to sync'),
      _ when !session.active => (serverIcon, serverTone, serverText),
      _ when tracking.rejectedPoints > 0 =>
        (Icons.report_problem_outlined, AppColors.warning,
          '${tracking.rejectedPoints} tracking point${tracking.rejectedPoints == 1 ? '' : 's'} need review'),
      (FieldCaptureState.permissionRequired, _) =>
        (Icons.location_disabled_rounded, AppColors.danger, 'Location permission is required'),
      (FieldCaptureState.stalled, _) =>
        (Icons.location_disabled_rounded, AppColors.danger,
          tracking.lastError ?? 'GPS recording stopped · Tap Retry'),
      (FieldCaptureState.starting, _) =>
        (Icons.gps_not_fixed_rounded, AppColors.info, 'Starting GPS recording…'),
      (FieldCaptureState.weakGps, _) =>
        (Icons.gpp_maybe_outlined, AppColors.warning,
          'GPS recording · Accuracy is low${tracking.accuracyMeters == null ? '' : ' (±${tracking.accuracyMeters!.round()} m)'}'),
      (FieldCaptureState.recording, FieldUploadState.synced) =>
        (Icons.gps_fixed_rounded, AppColors.success, 'GPS recording · All points synced'),
      (FieldCaptureState.recording, FieldUploadState.pending) when tracking.waitingForScheduledUpload =>
        (Icons.schedule_rounded, AppColors.success,
          'GPS recording locally · Waiting for scheduled sync'),
      (FieldCaptureState.recording, _) =>
        (Icons.cloud_off_rounded, AppColors.warning,
          'GPS recording locally · ${tracking.pendingPoints} point${tracking.pendingPoints == 1 ? '' : 's'} waiting to sync'),
      _ => (serverIcon, serverTone, serverText),
    };
    final actionable = session.active && !tracking.healthy &&
        tracking.health != FieldTrackingHealth.starting;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      child: Row(
        children: [
          Icon(icon, size: 16, color: tone),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(text, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
          ),
          if (actionable)
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (tracking.captureState == FieldCaptureState.stalled &&
                    tracking.locationServiceEnabled)
                  TextButton(
                    onPressed: () => ref
                        .read(fieldDayTrackingServiceProvider)
                        .openRequiredSettings(),
                    child: const Text('Settings'),
                  ),
                TextButton(
                  onPressed: tracking.captureState == FieldCaptureState.permissionRequired ||
                          !tracking.locationServiceEnabled
                      ? () => ref
                          .read(fieldDayTrackingServiceProvider)
                          .openRequiredSettings()
                      : () => ref.read(fieldDayTrackingServiceProvider).retry(),
                  child: Text(tracking.captureState == FieldCaptureState.permissionRequired ||
                          !tracking.locationServiceEnabled
                      ? 'Settings'
                      : 'Retry'),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

/// Progress against today's approved plan.
///
/// The counters used to come from `/dashboard`'s `today` block while the route
/// below them came from the approved plan — two different sources, so the card
/// read "Planned 0 · All done" above a route saying "2 of 4 done · 2 left".
/// `/dashboard` counts `Visit` rows with status `planned`, and this app only
/// creates a visit when one is logged, so that number is structurally zero.
///
/// The plan is the one source of truth: it is what the manager approved and
/// what the route renders. Unplanned calls are deliberately excluded — they are
/// not part of the plan and must not inflate it.
class _TodayProgress extends StatelessWidget {
  const _TodayProgress({required this.summary, required this.session, this.route});

  final AsyncValue<DashboardSummary> summary;
  final FieldDaySessionModel? session;

  /// Today's approved stops. Null when there is no plan, in which case the
  /// dashboard's own totals are the only thing to show.
  final LiveRoute? route;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final data = summary.valueOrNull;
    if (summary.isLoading && data == null) return const SkeletonCard(height: 130);
    if (data == null) return const SizedBox.shrink();

    final today = data.today;

    // Plan-derived when there is a plan; the dashboard's own numbers otherwise.
    final stops = route?.stops ?? const <LiveStop>[];
    final hasPlan = stops.isNotEmpty;
    // Without a route, every figure comes from the dashboard's plan totals, so
    // "N to go" and "All done" cannot disagree (`isClear` reads
    // `plannedRemaining`; an older API's `planned` count stands in for it).
    final plannedTotal = hasPlan ? stops.length : today.total;
    final completed = hasPlan ? stops.where((s) => s.isDone).length : today.plannedCompleted;
    final missed = stops.where((s) => s.isMissed).length;
    final remaining = hasPlan ? stops.where((s) => s.isPending).length : today.plannedRemaining;
    final progress = hasPlan
        ? (plannedTotal == 0 ? 0.0 : (completed + missed) / plannedTotal)
        : today.progress;
    final allDone = hasPlan ? remaining == 0 : today.isClear;

    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Expanded(child: Text("Today's progress", style: AppTextStyles.headingMd)),
              StatusBadge(
                allDone ? 'All done' : '$remaining to go',
                tone: allDone ? StatusTone.success : StatusTone.info,
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: progress),
              duration: AppMotion.slow,
              curve: AppMotion.curveOut,
              builder: (context, value, _) => LinearProgressIndicator(
                value: value,
                minHeight: 8,
                backgroundColor: theme.colorScheme.onSurface.withValues(alpha: 0.08),
                valueColor: const AlwaysStoppedAnimation(AppColors.medicalGreen),
              ),
            ),
          ),
          const SizedBox(height: AppSpacing.lg),
          Row(
            children: [
              _Counter(label: 'Completed', value: completed, tone: AppColors.medicalGreen),
              _Counter(label: 'Planned', value: plannedTotal, tone: AppColors.info),
              // "Stops done" duplicated Completed once both came from the plan.
              // Remaining is the number a rep actually needs mid-day.
              _Counter(label: 'Remaining', value: remaining, tone: AppColors.brand500),
              if (missed > 0)
                _Counter(label: 'Missed', value: missed, tone: AppColors.danger),
            ],
          ),
        ],
      ),
    );
  }
}

class _Counter extends StatelessWidget {
  const _Counter({required this.label, required this.value, required this.tone});

  final String label;
  final int value;
  final Color tone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AnimatedCounter(
            value: value,
            style: AppTextStyles.displayMd.copyWith(color: tone),
          ),
          Text(label, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _NoRouteCard extends StatelessWidget {
  const _NoRouteCard({required this.onRefresh, required this.onOpenDay, this.plan});
  final VoidCallback onRefresh;
  final VoidCallback onOpenDay;
  final DailyPlan? plan;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final workType = plan?.workType;
    final nonField = ['office', 'meeting', 'training', 'travel'].contains(workType);
    final leave = ['leave', 'holiday'].contains(workType);
    final title = workType == null
        ? 'No approved plan'
        : nonField
            ? '${workTypeDisplayLabel(workType)} day'
            : leave
                ? workTypeDisplayLabel(workType)
                : 'Approved field day — no route stops';
    final description = workType == null
        ? 'There is no approved tour-plan revision for today. Attendance cannot start yet.'
        : leave
            ? 'No attendance check-in is required today.'
            : nonField
                ? switch (plan!.attendance.state) {
                    'not_started' => 'One verified check-in is required. Open Daily Plan to begin.',
                    'checked_in' => 'You are checked in. Check out when the activity is complete.',
                    'awaiting_confirmation' => 'Checkout is recorded. Add the short activity confirmation in Daily Plan.',
                    'completed' => 'Today’s attendance requirements are complete.',
                    'review_required' => 'Attendance is recorded and waiting for manager review.',
                    _ => plan!.attendance.state.replaceAll('_', ' '),
                  }
                : 'The approved field plan contains no client stops. Open Daily Plan for details.';
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(Icons.map_outlined, color: theme.colorScheme.onSurfaceVariant),
              const SizedBox(width: AppSpacing.md),
              Expanded(child: Text(title, style: AppTextStyles.headingMd)),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            description,
            style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.md),
          Wrap(spacing: AppSpacing.sm, children: [
            if (workType != null && !leave)
              FilledButton.icon(onPressed: onOpenDay, icon: const Icon(Icons.today_outlined), label: const Text('Open Daily Plan')),
            OutlinedButton.icon(onPressed: onRefresh, icon: const Icon(Icons.refresh_rounded), label: const Text('Check again')),
          ]),
        ],
      ),
    );
  }
}

/// One tap to the things a rep does most, filtered by what they may open and
/// what makes sense right now.
class _QuickActions extends ConsumerWidget {
  const _QuickActions({required this.session});

  final FieldDaySessionModel? session;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    if (permissions == null) return const SizedBox.shrink();

    final checkedIn = session?.active == true;
    // Logging work while checked out would be recorded against no session, so
    // those actions are hidden rather than shown and then rejected.
    final entries = <({String module, String label, IconData icon, Color color, String route, bool show})>[
      (module: 'visits', label: 'New visit', icon: Icons.add_location_alt_outlined, color: AppColors.brand500, route: AppRoutes.logVisit, show: checkedIn),
      (module: 'dcr', label: 'DCR', icon: Icons.fact_check_outlined, color: AppColors.info, route: AppRoutes.dcr, show: true),
      (module: 'expenses', label: 'Expense', icon: Icons.receipt_long_outlined, color: AppColors.sales500, route: AppRoutes.addExpense, show: true),
      (module: 'orders', label: 'Order', icon: Icons.shopping_cart_outlined, color: AppColors.sales600, route: AppRoutes.orders, show: true),
      (module: 'samples', label: 'Samples', icon: Icons.medication_outlined, color: AppColors.medicalGreen, route: AppRoutes.samples, show: true),
      (module: 'daily_plan', label: 'Daily plan', icon: Icons.today_outlined, color: AppColors.brand600, route: AppRoutes.dailyPlan, show: true),
      (module: 'tour_plan', label: 'Tour plan', icon: Icons.calendar_month_outlined, color: AppColors.info, route: AppRoutes.tourPlan, show: true),
      (module: 'live', label: 'Team map', icon: Icons.location_on_outlined, color: AppColors.warning, route: AppRoutes.live, show: true),
    ];

    final visible = entries
        .where((entry) => entry.show && permissions.can(entry.module))
        .toList();
    if (visible.isEmpty) return const SizedBox.shrink();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('QUICK ACTIONS', style: AppTextStyles.overline.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.md),
        ResponsiveGrid(
          minItemWidth: 104,
          maxColumns: 4,
          spacing: AppSpacing.md,
          children: [
            for (final entry in visible)
              QuickActionCard(
                title: entry.label,
                icon: entry.icon,
                color: entry.color,
                onTap: () => context.push(entry.route),
              ),
          ],
        ),
      ],
    );
  }
}

/// Work only this user can clear.
class _MyTasks extends StatelessWidget {
  const _MyTasks({required this.actions});
  final MyActions actions;

  @override
  Widget build(BuildContext context) {
    final rows = <({String label, int count, IconData icon, String route})>[
      if (actions.visitsRemaining > 0)
        (label: 'Visits still to log', count: actions.visitsRemaining, icon: Icons.event_note_outlined, route: AppRoutes.visits),
      if (actions.draftDcrs > 0)
        (label: 'DCRs in draft', count: actions.draftDcrs, icon: Icons.fact_check_outlined, route: AppRoutes.dcr),
      if (actions.pendingExpenses > 0)
        (label: 'Expenses awaiting approval', count: actions.pendingExpenses, icon: Icons.receipt_long_outlined, route: AppRoutes.expenses),
    ];
    if (rows.isEmpty) return const SizedBox.shrink();

    return PrCard(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
            child: Text('Needs your attention', style: AppTextStyles.headingMd),
          ),
          for (final row in rows)
            ListTile(
              leading: Icon(row.icon, color: AppColors.brand600),
              title: Text(row.label, style: AppTextStyles.bodyMd),
              trailing: StatusBadge('${row.count}', tone: StatusTone.warning),
              onTap: () => context.push(row.route),
            ),
        ],
      ),
    );
  }
}

/// Manager-only: what is waiting on a decision.
class _Approvals extends StatelessWidget {
  const _Approvals({required this.queue});
  final ApprovalQueue queue;

  @override
  Widget build(BuildContext context) {
    return PrCard(
      accentColor: AppColors.warning,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.approval_outlined, color: AppColors.warning),
              const SizedBox(width: AppSpacing.md),
              const Expanded(child: Text('Waiting on you', style: AppTextStyles.headingMd)),
              StatusBadge('${queue.total}', tone: StatusTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.sm,
            children: [
              if (queue.dcrs > 0)
                ActionChip(
                  avatar: const Icon(Icons.fact_check_outlined, size: 16),
                  label: Text('${queue.dcrs} DCRs'),
                  onPressed: () => context.push(AppRoutes.managerDcrApproval),
                ),
              if (queue.expenses > 0)
                ActionChip(
                  avatar: const Icon(Icons.receipt_long_outlined, size: 16),
                  label: Text('${queue.expenses} expenses'),
                  onPressed: () => context.push(AppRoutes.expenses),
                ),
              if (queue.tourPlans > 0)
                ActionChip(
                  avatar: const Icon(Icons.calendar_month_outlined, size: 16),
                  label: Text('${queue.tourPlans} tour plans'),
                  onPressed: () => context.push(AppRoutes.tourPlan),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _Alerts extends StatelessWidget {
  const _Alerts({required this.alerts});
  final List<AlertEntry> alerts;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('ALERTS', style: AppTextStyles.overline.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.md),
        for (final alert in alerts.take(3))
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: PrCard(
              accentColor: switch (alert.tone) {
                AlertTone.danger => AppColors.danger,
                AlertTone.warn => AppColors.warning,
                AlertTone.info => AppColors.info,
              },
              padding: const EdgeInsets.all(AppSpacing.md),
              child: Row(
                children: [
                  Icon(
                    alert.tone == AlertTone.danger ? Icons.error_outline_rounded : Icons.info_outline_rounded,
                    size: 18,
                    color: alert.tone == AlertTone.danger ? AppColors.danger : AppColors.warning,
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(alert.message, style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600)),
                        if (alert.detail != null)
                          Text(
                            alert.detail!,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class _RecentActivity extends StatelessWidget {
  const _RecentActivity({required this.entries});
  final List<ActivityEntry> entries;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return PrCard(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
            child: Text('Recent activity', style: AppTextStyles.headingMd),
          ),
          for (final entry in entries.take(5))
            ListTile(
              dense: true,
              leading: const Icon(Icons.check_circle_outline_rounded, size: 20, color: AppColors.medicalGreen),
              title: Text(entry.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppTextStyles.bodySm),
              subtitle: entry.subtitle == null ? null : Text(entry.subtitle!, maxLines: 1, overflow: TextOverflow.ellipsis),
              trailing: Text(
                // The list spans days: a bare time would read as today.
                dayTimeLabel(entry.at),
                style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ),
        ],
      ),
    );
  }
}
