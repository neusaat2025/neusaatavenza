import 'package:flutter/material.dart';
import '../../core/models/product_units.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:uuid/uuid.dart';

import '../../core/api/daily_plan_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/router/app_router.dart';
import '../../core/location/location_integrity_service.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/format/work_type.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'day_progress_ring.dart';
import 'day_route_map.dart';
import '../live/my_day_route_section.dart' show canWorkStops, warnNotCheckedIn;
import '../field_day/field_day_controller.dart';
import 'planner_engine.dart';

/// Reasons a stop can be dropped, mapped to the API's `missedReason` enum.
const _missedReasons = <String, String>{
  'Doctor unavailable': 'doctor_unavailable',
  'Out of area': 'other',
  'Re-scheduled': 'rescheduled',
  'Other': 'other',
};

final _currency = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

/// The rep's day: a suggested running order to work through, and the record of
/// what actually happened.
///
/// The two halves used to live on different platforms — mobile had only the
/// forward-looking route, web only the backward-looking summary. Both are here
/// now, as one scroll: plan at the top while the day is ahead of you, results
/// below as they accumulate.
class DayPlannerScreen extends ConsumerStatefulWidget {
  const DayPlannerScreen({super.key});

  @override
  ConsumerState<DayPlannerScreen> createState() => _DayPlannerScreenState();
}

class _DayPlannerScreenState extends ConsumerState<DayPlannerScreen> {
  late DateTime _date = DateTime.now();
  List<PlannedSlot>? _reordered;
  bool _savingOrder = false;

  /// Null means "my own day". Managers can switch to a report's.
  String? _repId;
  bool _attendanceAction = false;

  bool get _isToday {
    final now = DateTime.now();
    return _date.year == now.year && _date.month == now.month && _date.day == now.day;
  }

  bool get _isManager {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    return role == 'manager' || role == 'admin' || role == 'super_admin';
  }

  /// Planner controls can only belong to today's signed-in rep. The approved
  /// field work type is checked after the day response loads.
  bool get _isOwnToday => _isToday && _repId == null;

  DayQuery get _query => (date: dayKey(_date), repId: _repId);

  void _shiftDay(int delta) {
    AppHaptics.light();
    setState(() {
      _date = DateTime(_date.year, _date.month, _date.day + delta);
      _reordered = null;
    });
  }

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: _date,
      firstDate: DateTime(now.year - 1),
      lastDate: DateTime(now.year + 1, 12, 31),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _date = picked;
      _reordered = null;
    });
  }

  Future<void> _attendance(DailyPlan plan) async {
    if (_attendanceAction || _repId != null || !_isToday) return;
    setState(() => _attendanceAction = true);
    try {
      if (plan.attendance.canCheckIn) {
        await ref.read(fieldDayControllerProvider.notifier).startDay();
      } else if (plan.attendance.canCheckOut) {
        await ref.read(fieldDayControllerProvider.notifier).checkout();
      } else if (plan.attendance.canConfirmActivity) {
        final controller = TextEditingController();
        final summary = await showDialog<String>(context: context, builder: (context) => AlertDialog(
          title: const Text('Confirm work activity'),
          content: TextField(controller: controller, minLines: 2, maxLines: 4, maxLength: 1000,
            decoration: const InputDecoration(labelText: 'Completed outcome', hintText: 'What was completed or achieved today?')),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
            FilledButton(onPressed: () {
              final value = controller.text.trim();
              if (value.length >= 5 && value.length <= 1000) Navigator.pop(context, value);
            }, child: const Text('Confirm')),
          ],
        ));
        controller.dispose();
        if (summary == null || !mounted) return;
        final integrity = await ref.read(locationIntegrityServiceProvider).capture();
        if (integrity == null) throw StateError('A fresh precise location is required to confirm this activity.');
        if (integrity.vpnActive) throw StateError('VPN is active. Turn it off before confirming this activity.');
        if (integrity.isMocked) throw StateError('Location could not be verified. Disable mock location and retry.');
        await ref.read(dailyPlanApiProvider).confirmActivity(plan.date, {
          'clientMutationId': const Uuid().v4(),
          'summary': summary,
          'evidence': integrity.toJson(),
        });
      }
      ref.invalidate(dailyPlanProvider(_query));
    } catch (error) {
      if (mounted) {
        final message = error is StateError
            ? error.message
            : ApiFailure.from(error).userMessage;
        showAppSnack(context, message, error: true);
      }
    } finally {
      if (mounted) setState(() => _attendanceAction = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final summary = ref.watch(dailyPlanProvider(_query));
    final showFieldPlanner =
        _isOwnToday && (summary.valueOrNull?.hasApprovedFieldRoute ?? false);

    return Scaffold(
      // Inside AppShell, which already resizes for the keyboard.
      resizeToAvoidBottomInset: false,
      // Adding a visit always writes against the signed-in rep, so don't
      // offer it while a manager is reading someone else's day.
      floatingActionButton: showFieldPlanner
          ? FloatingActionButton.extended(
              onPressed: () {
                AppHaptics.medium();
                // Straight to the visit workflow, not the doctor directory.
                //
                // This used to push `/doctors`, so "Add visit" landed the rep in
                // a browsing list; they then tapped a doctor and arrived at
                // `/visits/new?doctorId=…` anyway. `VisitLoggingScreen` already
                // has its own doctor search — `doctorId` only *preselects* one —
                // so the directory hop was a detour to the same screen.
                //
                // `mode=plan` because this is the planner: it schedules a visit
                // rather than recording one that already happened.
                context.push('${AppRoutes.logVisit}?mode=plan');
              },
              icon: const Icon(Icons.add),
              label: const Text('Add visit'),
            )
          : null,
      body: PrRefreshIndicator(
        onRefresh: () async {
          ref.invalidate(dailyPlanProvider(_query));
          if (_isToday) {
            setState(() => _reordered = null);
            ref.invalidate(todayPlanProvider);
            ref.invalidate(plannerSuggestionsProvider);
          }
        },
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            SliverToBoxAdapter(child: _header(summary.value)),
            // The suggested route only makes sense for the day you are about
            // to work; a past day is a record, not a plan.
            if (showFieldPlanner) ..._plannerSlivers(),
            ..._summarySlivers(summary),
            const SliverToBoxAdapter(child: SizedBox(height: 96)),
          ],
        ),
      ),
    );
  }

  // ── header ─────────────────────────────────────────────────────────────

  Widget _header(DailyPlan? plan) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final weather = ref.watch(weatherProvider).valueOrNull;
    final reps = _isManager ? (ref.watch(dayRepsProvider).valueOrNull ?? const <DayRep>[]) : const <DayRep>[];
    return _PlannerHeader(
      userName: user?.name ?? 'Rep',
      date: _date,
      isToday: _isToday,
      plan: plan,
      weather: _isOwnToday && (plan?.hasApprovedFieldRoute ?? false)
          ? weather
          : null,
      reps: reps,
      selectedRepId: _repId,
      onSelectRep: (id) => setState(() {
        _repId = id;
        _reordered = null;
      }),
      onPrev: () => _shiftDay(-1),
      onNext: () => _shiftDay(1),
      onPickDate: _pickDate,
      onToday: _isToday ? null : () => setState(() => _date = DateTime.now()),
    );
  }

  // ── suggested route ────────────────────────────────────────────────────

  List<Widget> _plannerSlivers() {
    final planAsync = ref.watch(todayPlanProvider);
    final suggestions = ref.watch(plannerSuggestionsProvider).valueOrNull ?? const [];

    return [
      if (suggestions.isNotEmpty)
        SliverToBoxAdapter(child: _SuggestionsRow(suggestions: suggestions)),
      planAsync.when(
        loading: () => const SliverToBoxAdapter(child: _RouteSkeleton()),
        error: (e, _) => SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: PrCard(
              child: Column(
                children: [
                  const Icon(Icons.cloud_off_outlined, size: 28, color: AppColors.textMutedLight),
                  const SizedBox(height: AppSpacing.sm),
                  const Text("Couldn't build a suggested route",
                      style: AppTextStyles.headingSm, textAlign: TextAlign.center),
                  const SizedBox(height: 4),
                  Text('Your logged activity below is unaffected.',
                      textAlign: TextAlign.center,
                      style: AppTextStyles.bodySm.copyWith(
                          color: Theme.of(context).colorScheme.onSurfaceVariant)),
                  const SizedBox(height: AppSpacing.sm),
                  OutlinedButton(
                    onPressed: () => ref.invalidate(todayPlanProvider),
                    child: const Text('Retry'),
                  ),
                ],
              ),
            ),
          ),
        ),
        data: (plan) {
          final slots = _reordered ?? plan.slots;
          if (slots.isEmpty) {
            return const SliverToBoxAdapter(child: SizedBox.shrink());
          }
          return SliverToBoxAdapter(child: _routeCard(plan, slots));
        },
      ),
    ];
  }

  Widget _routeCard(DayPlan plan, List<PlannedSlot> slots) {
    final scheme = Theme.of(context).colorScheme;
    final hours = (plan.totalMinutes / 60).toStringAsFixed(1);
    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
      child: PrCard(
        padding: EdgeInsets.zero,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.sm),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('Suggested route', style: AppTextStyles.headingSm),
                        const SizedBox(height: 2),
                        Text(
                          [
                            '${slots.length} stops',
                            // Only quote a distance when stops actually have
                            // coordinates — otherwise "0.0 km" reads as free.
                            if (plan.hasRouteData) '${plan.totalKm} km',
                            '~$hours hrs',
                          ].join(' · '),
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                  if (_savingOrder)
                    const SizedBox(
                        width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  else
                    IconButton(
                      tooltip: 'Rebuild route',
                      icon: const Icon(Icons.auto_fix_high_outlined, size: 20),
                      onPressed: () {
                        AppHaptics.medium();
                        setState(() => _reordered = null);
                        ref.invalidate(todayPlanProvider);
                      },
                    ),
                ],
              ),
            ),
            // The map the header has always promised. Sits between the
            // "Suggested route · N stops · X km" summary and the list it
            // describes, so the numbers, the pins and the rows are one thing.
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.md),
              // No pin tap handler: the rows below are the action surface
              // (Start / Skip), and a pin that responds to touch by doing
              // nothing is worse than one that plainly does not.
              child: DayRouteMap(slots: slots),
            ),
            ReorderableListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              buildDefaultDragHandles: false,
              padding: EdgeInsets.zero,
              itemCount: slots.length,
              // onReorderItem (not onReorder) hands back a newIndex already
              // corrected for the removed item, so no manual fixup here.
              onReorderItem: (oldIndex, newIndex) =>
                  _onReorder(plan, slots, oldIndex, newIndex),
              itemBuilder: (context, i) => _SlotTile(
                key: ValueKey(slots[i].doctorId),
                slot: slots[i],
                index: i,
                isLast: i == slots.length - 1,
                showTravel: plan.hasRouteData,
                onStart: () => _startVisit(slots[i]),
                onSkip: () => _skipVisit(slots[i]),
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.md),
              child: Text('Drag a stop to reorder — the order is saved for today.',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _onReorder(
      DayPlan plan, List<PlannedSlot> slots, int oldIndex, int newIndex) async {
    AppHaptics.light();
    final next = [...slots];
    next.insert(newIndex, next.removeAt(oldIndex));

    // Re-time the day so the clock and travel legs follow the new order,
    // rather than leaving stale times attached to moved stops.
    final rebuilt = ref.read(plannerEngineProvider).reschedule(plan, next);
    setState(() {
      _reordered = rebuilt.slots;
      _savingOrder = true;
    });

    try {
      await ref
          .read(plannerEngineProvider)
          .saveOrder([for (final s in rebuilt.slots) s.doctorId]);
    } catch (_) {
      if (mounted) {
        showAppSnack(context, 'Order saved on this device only', error: true);
      }
    } finally {
      if (mounted) setState(() => _savingOrder = false);
    }
  }

  void _startVisit(PlannedSlot slot) {
    // Same gate as My Day: a visit logged with no active check-in is recorded
    // against no session, and the GPS trail that makes it verifiable does not
    // exist. Blocking here means the rep finds out before they drive, rather
    // than after filling in a form the server will not accept.
    final fieldDay = ref.read(fieldDayControllerProvider).valueOrNull;
    if (!canWorkStops(fieldDay)) {
      warnNotCheckedIn(context);
      return;
    }
    // A stop already closed out opens its existing visit instead of starting a
    // second one. This is the other half of hiding Start on a completed stop:
    // the tile no longer offers it, and a stop reached any other way — a stale
    // list, a fast double tap — still cannot produce a duplicate call.
    if (slot.status == PlannedSlotStatus.done) {
      showAppSnack(context, 'Already logged for ${slot.doctorName}.');
      return;
    }
    AppHaptics.medium();

    // The stop type travels with the id. This sent `doctorId=` for every stop,
    // so a chemist, stockist or farm arrived at the form as a doctor id that
    // matches no doctor — leaving the rep to search for the client by hand,
    // which is how the same client got logged more than once.
    final query = slot.stopType == 'doctor'
        ? 'doctorId=${Uri.encodeQueryComponent(slot.doctorId)}'
        : 'targetType=${Uri.encodeQueryComponent(slot.stopType)}'
            '&targetId=${Uri.encodeQueryComponent(slot.doctorId)}'
            '&targetName=${Uri.encodeQueryComponent(slot.doctorName)}';
    context.push('${AppRoutes.visits}/new?$query');
  }

  Future<void> _skipVisit(PlannedSlot slot) async {
    AppHaptics.light();
    final label = await showModalBottomSheet<String>(
      context: context,
      useRootNavigator: true,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: EdgeInsets.only(bottom: sheetBottomInset(sheetContext)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Skip ${slot.doctorName}?', style: AppTextStyles.headingSm),
                    const SizedBox(height: 2),
                    Text('This is recorded as a missed visit so coverage stays accurate.',
                        style: AppTextStyles.bodySm.copyWith(
                            color: Theme.of(sheetContext).colorScheme.onSurfaceVariant)),
                  ],
                ),
              ),
              for (final reason in _missedReasons.keys)
                ListTile(
                  title: Text(reason),
                  onTap: () => Navigator.pop(sheetContext, reason),
                ),
            ],
          ),
        ),
      ),
    );
    if (label == null || !mounted) return;

    try {
      await ref
          .read(plannerEngineProvider)
          .markMissed(slot.doctorId, _missedReasons[label] ?? 'other');
      if (!mounted) return;
      setState(() => slot.status = PlannedSlotStatus.skipped);
      ref.invalidate(dailyPlanProvider(_query));
      showAppSnack(context, 'Marked as missed');
    } catch (e) {
      if (mounted) showAppSnack(context, 'Could not record that: $e', error: true);
    }
  }

  // ── day summary ────────────────────────────────────────────────────────

  List<Widget> _summarySlivers(AsyncValue<DailyPlan> async) {
    return [
      async.when(
        loading: () => const SliverToBoxAdapter(child: _SummarySkeleton()),
        error: (e, _) => const SliverToBoxAdapter(
          child: Padding(
            padding: EdgeInsets.all(AppSpacing.lg),
            child: EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load this day",
              description: 'Pull down to try again.',
            ),
          ),
        ),
        data: (plan) {
          if (plan.isEmpty && !_isToday) {
            return const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.all(AppSpacing.lg),
                child: EmptyStateView(
                  icon: Icons.event_busy_outlined,
                  title: 'Nothing recorded',
                  description: 'No plan, visits or expenses for this day.',
                ),
              ),
            );
          }
          return SliverList.list(children: [
            _AttendanceCard(plan: plan, busy: _attendanceAction,
              onAction: _isOwnToday ? () => _attendance(plan) : null),
            if (plan.hasApprovedFieldRoute && plan.plannedStops.isNotEmpty)
              _PlannedStopsCard(plan: plan),
            if (plan.completedVisits.isNotEmpty) _VisitsCard(plan: plan),
            // Sample evidence belongs to field calls. The old card also showed
            // generated monthly doctor budgets on office days, where "198 / 198"
            // looked like today's activity or usable territory stock.
            if (plan.hasApprovedFieldRoute && plan.samplesGiven.isNotEmpty)
              _SamplesCard(plan: plan),
            if (plan.expenses.isNotEmpty) _ExpensesCard(plan: plan),
            if ((plan.notes ?? '').isNotEmpty) _NotesCard(notes: plan.notes!),
          ]);
        },
      ),
    ];
  }
}

class _AttendanceCard extends StatelessWidget {
  const _AttendanceCard({required this.plan, required this.busy, this.onAction});
  final DailyPlan plan;
  final bool busy;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final nonField = ['office', 'meeting', 'training', 'travel'].contains(plan.workType);
    final leave = ['leave', 'holiday'].contains(plan.workType);
    final label = plan.workType == null ? 'No approved plan' : '${workTypeDisplayLabel(plan.workType)} day';
    final detail = plan.workType == null
        ? 'Attendance cannot start until an approved tour-plan revision exists.'
        : leave
            ? 'No check-in is required for this approved ${workTypeDisplayLabel(plan.workType)} day.'
            : switch (plan.attendance.state) {
                'not_started' => nonField ? 'One verified check-in is required today.' : 'Check in to begin the approved field day.',
                'checked_in' => 'Checked in. Check out when today’s approved work is complete.',
                'awaiting_confirmation' => 'Checkout recorded. Add a short activity confirmation to complete attendance.',
                'completed' => 'Attendance requirements are complete.',
                'review_required' => 'Attendance was recorded but needs manager review.',
                _ => plan.attendance.state.replaceAll('_', ' '),
              };
    final action = plan.attendance.canCheckIn ? 'Check in'
        : plan.attendance.canCheckOut ? 'Check out'
        : plan.attendance.canConfirmActivity ? 'Confirm activity' : null;
    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.md),
      child: PrCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [const Icon(Icons.badge_outlined, size: 20), const SizedBox(width: AppSpacing.sm),
            Expanded(child: Text(label, style: AppTextStyles.headingMd)),
            PrBadge(plan.attendance.state.replaceAll('_', ' '), tone: plan.attendance.state == 'completed' ? PrBadgeTone.success : PrBadgeTone.info)]),
          const SizedBox(height: AppSpacing.sm),
          Text(detail, style: AppTextStyles.bodySm),
          if (nonField && (plan.plannedActivity ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            const Text('Planned activity', style: AppTextStyles.labelSm),
            Text(plan.plannedActivity!, style: AppTextStyles.bodySm),
          ],
          if (nonField && (plan.completedOutcome ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            const Text('Completed outcome', style: AppTextStyles.labelSm),
            Text(plan.completedOutcome!, style: AppTextStyles.bodySm),
          ],
          if (plan.attendance.reviewReasons.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Text('Review: ${plan.attendance.reviewReasons.map((reason) => reason.replaceAll('_', ' ')).join(', ')}',
              style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.error)),
          ],
          if (plan.attendance.currentReviewerName != null) ...[
            const SizedBox(height: AppSpacing.xs),
            Text('With ${plan.attendance.currentReviewerName}', style: AppTextStyles.labelSm),
          ] else if (plan.attendance.decisionComment != null) ...[
            const SizedBox(height: AppSpacing.xs),
            Text('Decision: ${plan.attendance.decisionComment}', style: AppTextStyles.labelSm),
          ],
          if (action != null && onAction != null) ...[
            const SizedBox(height: AppSpacing.md),
            FilledButton(onPressed: busy ? null : onAction, child: Text(busy ? 'Please wait…' : action)),
          ],
        ]),
      ),
    );
  }
}

// ── header ───────────────────────────────────────────────────────────────

class _PlannerHeader extends StatelessWidget {
  const _PlannerHeader({
    required this.userName,
    required this.date,
    required this.isToday,
    required this.onPrev,
    required this.onNext,
    required this.onPickDate,
    required this.reps,
    required this.onSelectRep,
    this.selectedRepId,
    this.onToday,
    this.plan,
    this.weather,
  });

  final String userName;
  final DateTime date;
  final bool isToday;
  final DailyPlan? plan;
  final WeatherSnapshot? weather;

  /// Empty for a rep — only managers can switch whose day they are looking at.
  final List<DayRep> reps;
  final String? selectedRepId;
  final ValueChanged<String?> onSelectRep;

  final VoidCallback onPrev;
  final VoidCallback onNext;
  final VoidCallback onPickDate;
  final VoidCallback? onToday;

  String _greeting() {
    final h = DateTime.now().hour;
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  /// Whose day is on screen. Shown only when the caller has reports.
  Widget _repMenu(BuildContext context) {
    final selected = reps.where((r) => r.id == selectedRepId).firstOrNull;
    return PopupMenuButton<String>(
      tooltip: "View a rep's day",
      onSelected: (value) => onSelectRep(value.isEmpty ? null : value),
      itemBuilder: (context) => [
        const PopupMenuItem(value: '', child: Text('My day')),
        for (final r in reps) PopupMenuItem(value: r.id, child: Text(r.name)),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.14),
          borderRadius: BorderRadius.circular(AppRadius.sm),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.person_outline, size: 14, color: Colors.white),
            const SizedBox(width: 5),
            Text(selected?.name ?? 'My day',
                style: AppTextStyles.labelSm.copyWith(
                    color: Colors.white, fontWeight: FontWeight.w600)),
            const Icon(Icons.arrow_drop_down, size: 16, color: Colors.white),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    // Stops closed out, not visits logged. `completedCount` includes walk-ins
    // and any duplicate call, so against a four-stop plan it read "9/4".
    final done = plan == null
        ? 0
        : (plan!.plannedCount > 0
            ? plan!.plannedCompletedCount
            : plan!.completedVisits.length);
    final target = plan == null
        ? 0
        : (plan!.plannedCount > 0 ? plan!.plannedCount : plan!.completedVisits.length);

    return Container(
      margin: const EdgeInsets.all(AppSpacing.lg),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _NavButton(icon: Icons.chevron_left, onPressed: onPrev, tooltip: 'Previous day'),
              Expanded(
                child: GestureDetector(
                  onTap: onPickDate,
                  behavior: HitTestBehavior.opaque,
                  child: Column(
                    children: [
                      Text(
                        isToday ? 'Today' : DateFormat('EEEE').format(date),
                        style: AppTextStyles.labelMd.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        DateFormat('d MMM yyyy').format(date),
                        style: AppTextStyles.labelSm
                            .copyWith(color: Colors.white.withValues(alpha: 0.85)),
                      ),
                    ],
                  ),
                ),
              ),
              _NavButton(icon: Icons.chevron_right, onPressed: onNext, tooltip: 'Next day'),
            ],
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (onToday != null)
                TextButton(
                  onPressed: onToday,
                  style: TextButton.styleFrom(
                    foregroundColor: Colors.white,
                    visualDensity: VisualDensity.compact,
                  ),
                  child: const Text('Jump to today'),
                ),
              if (reps.isNotEmpty) _repMenu(context),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // Greet the viewer only on their own day — greeting them
                    // by name over a report's day reads as if it were theirs.
                    if (isToday && selectedRepId == null)
                      Text('${_greeting()}, $userName',
                          style: AppTextStyles.displayMd
                              .copyWith(color: Colors.white, fontSize: 21)),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 14,
                      runSpacing: 6,
                      children: [
                        // All four, always — matching web's Planned /
                        // Completed / Missed / Expenses strip.
                        //
                        // These used to be hidden when zero, so a day with
                        // nothing missed and nothing claimed showed one figure
                        // and the rest vanished. That reads as "the app is not
                        // tracking this", which is exactly how it was reported
                        // (TC04: "Planned, Completed, Missed, Expenses are
                        // missing"). A zero is information: "0 missed" is a
                        // good day, not an absent feature.
                        _Stat(
                            icon: Icons.place_outlined,
                            label: '${plan?.plannedCount ?? 0} planned'),
                        _Stat(
                            icon: Icons.check_circle_outline,
                            label: '$done completed'),
                        _Stat(
                            icon: Icons.cancel_outlined,
                            label: '${plan?.missedCount ?? 0} missed'),
                        // Only when there are any: an "0 extra" on a day worked
                        // exactly to plan is noise, unlike "0 missed", which is
                        // a result the rep is judged on.
                        if ((plan?.extraVisitCount ?? 0) > 0)
                          _Stat(
                              icon: Icons.add_circle_outline,
                              label: '${plan!.extraVisitCount} extra'),
                        _Stat(
                            icon: Icons.receipt_long_outlined,
                            label: _currency.format(plan?.totalExpense ?? 0)),
                      ],
                    ),
                  ],
                ),
              ),
              if (target > 0) ...[
                const SizedBox(width: AppSpacing.md),
                DayProgressRing(progress: plan!.progress, done: done, total: target),
              ],
            ],
          ),
          if (weather != null) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Icon(weather!.isAdverse ? Icons.umbrella_outlined : Icons.wb_sunny_outlined,
                    size: 14, color: Colors.white.withValues(alpha: 0.9)),
                const SizedBox(width: 5),
                Text(
                  '${weather!.tempC.round()}° · ${weather!.summary}'
                  '${weather!.isAdverse ? ' — plan for delays' : ''}',
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.9)),
                ),
              ],
            ),
          ],
        ],
      ),
    ).animate().fadeIn(duration: 320.ms).slideY(begin: -0.04);
  }
}

class _NavButton extends StatelessWidget {
  const _NavButton({required this.icon, required this.onPressed, required this.tooltip});
  final IconData icon;
  final VoidCallback onPressed;
  final String tooltip;

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: tooltip,
        onPressed: onPressed,
        visualDensity: VisualDensity.compact,
        style: IconButton.styleFrom(
          foregroundColor: Colors.white,
          backgroundColor: Colors.white.withValues(alpha: 0.14),
        ),
        icon: Icon(icon, size: 20),
      );
}

class _Stat extends StatelessWidget {
  const _Stat({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: Colors.white.withValues(alpha: 0.85)),
          const SizedBox(width: 4),
          Text(label,
              style: AppTextStyles.labelMd
                  .copyWith(color: Colors.white, fontWeight: FontWeight.w600)),
        ],
      );
}

// ── suggested route pieces ───────────────────────────────────────────────

class _SuggestionsRow extends StatelessWidget {
  const _SuggestionsRow({required this.suggestions});
  final List<PlannerSuggestion> suggestions;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 44,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
        itemCount: suggestions.length,
        separatorBuilder: (_, __) => const SizedBox(width: 8),
        itemBuilder: (context, i) {
          final s = suggestions[i];
          return ActionChip(
            avatar: const Icon(Icons.lightbulb_outline, size: 16, color: AppColors.warning),
            label: Text(s.title,
                style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w600)),
            tooltip: s.subtitle,
            onPressed: () {
              AppHaptics.light();
              context.push('${AppRoutes.doctors}/${s.doctorId}');
            },
          );
        },
      ),
    );
  }
}

class _SlotTile extends StatelessWidget {
  const _SlotTile({
    required this.slot,
    required this.index,
    required this.isLast,
    required this.showTravel,
    required this.onStart,
    required this.onSkip,
    super.key,
  });

  final PlannedSlot slot;
  final int index;
  final bool isLast;
  final bool showTravel;
  final VoidCallback onStart;
  final VoidCallback onSkip;

  Color _tierColor() => switch (slot.tier) {
        'A' => AppColors.success,
        'B' => AppColors.brand500,
        _ => AppColors.textMutedLight,
      };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final skipped = slot.status == PlannedSlotStatus.skipped;
    // `_fromPlannedStop` maps the server's stop status onto all four values,
    // but this tile only ever read `skipped` — so a stop the plan already knew
    // was completed still offered Start and Skip, inviting a duplicate visit.
    final done = slot.status == PlannedSlotStatus.done;
    final enRoute = slot.status == PlannedSlotStatus.enRoute;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (index > 0 && slot.travelMinutesFromPrev > 0)
          Padding(
            padding: const EdgeInsets.only(left: 52, bottom: 2),
            child: Row(
              children: [
                Icon(Icons.arrow_downward, size: 11, color: scheme.onSurfaceVariant),
                const SizedBox(width: 4),
                Text(
                  showTravel && slot.distanceKmFromPrev > 0
                      ? '~${slot.travelMinutesFromPrev} min · ${slot.distanceKmFromPrev.toStringAsFixed(1)} km'
                      : '~${slot.travelMinutesFromPrev} min travel',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
        Opacity(
          opacity: skipped ? 0.5 : 1,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: 2),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Timeline rail: order number over the scheduled time.
                SizedBox(
                  width: 40,
                  child: Column(
                    children: [
                      Container(
                        width: 26,
                        height: 26,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: _tierColor().withValues(alpha: 0.15),
                          shape: BoxShape.circle,
                        ),
                        child: Text('${index + 1}',
                            style: AppTextStyles.labelSm.copyWith(
                                fontWeight: FontWeight.w800, color: _tierColor())),
                      ),
                      const SizedBox(height: 2),
                      Text(DateFormat('h:mm').format(slot.startAt),
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant, fontSize: 10)),
                    ],
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(slot.doctorName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.bodyMd
                                    .copyWith(fontWeight: FontWeight.w700)),
                          ),
                          PrBadge('Category ${slot.tier}',
                              tone: slot.tier == 'A'
                                  ? PrBadgeTone.success
                                  : slot.tier == 'B'
                                      ? PrBadgeTone.brand
                                      : PrBadgeTone.neutral),
                        ],
                      ),
                      if ((slot.specialty ?? slot.clinicName) != null)
                        Text(
                          [slot.specialty, slot.clinicName]
                              .whereType<String>()
                              .join(' · '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                      if (slot.aiTip != null) ...[
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            const Icon(Icons.auto_awesome, size: 11, color: AppColors.info),
                            const SizedBox(width: 4),
                            Flexible(
                              child: Text(slot.aiTip!,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTextStyles.labelSm.copyWith(
                                      color: AppColors.info, fontWeight: FontWeight.w600)),
                            ),
                          ],
                        ),
                      ],
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          if (done)
                            const PrBadge('Completed', tone: PrBadgeTone.success)
                          else if (skipped)
                            const PrBadge('Skipped', tone: PrBadgeTone.warning)
                          else if (enRoute) ...[
                            // Started but not finished. Skip is gone — a stop
                            // already under way is not one to write off — but
                            // Start remains, as the way back into the visit.
                            const PrBadge('In progress', tone: PrBadgeTone.info),
                            const SizedBox(width: AppSpacing.sm),
                            TextButton(
                              onPressed: onStart,
                              style: TextButton.styleFrom(
                                  visualDensity: VisualDensity.compact),
                              child: const Text('Resume'),
                            ),
                          ] else ...[
                            FilledButton.tonalIcon(
                              onPressed: onStart,
                              icon: const Icon(Icons.play_arrow_rounded, size: 16),
                              label: const Text('Start'),
                              style: FilledButton.styleFrom(
                                  visualDensity: VisualDensity.compact),
                            ),
                            const SizedBox(width: AppSpacing.sm),
                            TextButton(
                              onPressed: onSkip,
                              style:
                                  TextButton.styleFrom(visualDensity: VisualDensity.compact),
                              child: const Text('Skip'),
                            ),
                          ],
                          const Spacer(),
                          Text('${slot.estimatedMinutes} min',
                              style: AppTextStyles.labelSm
                                  .copyWith(color: scheme.onSurfaceVariant)),
                        ],
                      ),
                    ],
                  ),
                ),
                ReorderableDragStartListener(
                  index: index,
                  child: Padding(
                    padding: const EdgeInsets.only(left: 4, top: 4),
                    child: Icon(Icons.drag_handle,
                        size: 20, color: scheme.onSurfaceVariant.withValues(alpha: 0.6)),
                  ),
                ),
              ],
            ),
          ),
        ),
        if (!isLast) Divider(height: AppSpacing.md, color: Theme.of(context).dividerColor),
      ],
    );
  }
}

// ── day summary cards ────────────────────────────────────────────────────

class _SummaryCard extends StatelessWidget {
  const _SummaryCard({required this.title, required this.trailing, required this.child});
  final String title;
  final Widget? trailing;
  final Widget child;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
        child: PrCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(child: Text(title, style: AppTextStyles.headingSm)),
                  if (trailing != null) trailing!,
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              child,
            ],
          ),
        ),
      );
}

class _PlannedStopsCard extends StatelessWidget {
  const _PlannedStopsCard({required this.plan});
  final DailyPlan plan;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // Each stop's own status, resolved server-side by matching the stop to its
    // visit on target id.
    //
    // This used to build a set of visited *names* and tick a stop whose name
    // appeared in it. Two chemists in the same town share a name often enough
    // that the wrong one got ticked — sending the rep to a client they had
    // already seen, and marking one they had not.

    return _SummaryCard(
      title: 'Planned stops',
      trailing: PrBadge('${plan.plannedCount}', tone: PrBadgeTone.info),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final s in plan.plannedStops)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Icon(
                    switch (s.status) {
                      'completed' => Icons.check_circle,
                      'missed' => Icons.cancel_outlined,
                      'in_progress' => Icons.timelapse_rounded,
                      _ => Icons.radio_button_unchecked,
                    },
                    size: 16,
                    color: switch (s.status) {
                      'completed' => AppColors.success,
                      'missed' => AppColors.danger,
                      'in_progress' => AppColors.warning,
                      _ => scheme.onSurfaceVariant.withValues(alpha: 0.5),
                    },
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: Text(s.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.bodySm),
                  ),
                  PrBadge(s.type, tone: _stopTone(s.type)),
                ],
              ),
            ),
          if (plan.estimatedKm != null)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text('Estimated route: ${plan.estimatedKm} km',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ),
        ],
      ),
    );
  }

  static PrBadgeTone _stopTone(String type) => switch (type) {
        'chemist' => PrBadgeTone.info,
        'stockist' => PrBadgeTone.warning,
        'farm' => PrBadgeTone.success,
        _ => PrBadgeTone.brand,
      };
}

class _VisitsCard extends StatelessWidget {
  const _VisitsCard({required this.plan});
  final DailyPlan plan;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return _SummaryCard(
      title: 'Visits',
      trailing: PrBadge('${plan.completedCount} done', tone: PrBadgeTone.success),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final v in plan.completedVisits)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(v.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.bodySm),
                        if (v.completedAt != null || v.scheduledAt != null)
                          Text(
                            DateFormat('h:mm a')
                                .format((v.completedAt ?? v.scheduledAt)!),
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant),
                          ),
                      ],
                    ),
                  ),
                  PrBadge(
                    v.status,
                    tone: v.isCompleted
                        ? PrBadgeTone.success
                        : v.isMissed
                            ? PrBadgeTone.warning
                            : PrBadgeTone.neutral,
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _SamplesCard extends StatelessWidget {
  const _SamplesCard({required this.plan});
  final DailyPlan plan;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return _SummaryCard(
      title: 'Samples given today',
      trailing: plan.samplesGiven.isEmpty
          ? null
          : PrBadge(
              ProductUnits.summary(plan.samplesGiven.map((s) => (quantity:s.quantity,units:s.units))),
              tone: PrBadgeTone.brand),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (plan.samplesGiven.isEmpty)
            Text('No samples handed out.',
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
          else
            for (final s in plan.samplesGiven)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 3),
                child: Row(
                  children: [
                    Expanded(
                        child: Text(s.product,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.bodySm)),
                    Text(s.units.quantity(s.quantity),
                        style: AppTextStyles.bodySm
                            .copyWith(fontWeight: FontWeight.w700)),
                  ],
                ),
              ),
        ],
      ),
    );
  }
}

class _ExpensesCard extends StatelessWidget {
  const _ExpensesCard({required this.plan});
  final DailyPlan plan;

  @override
  Widget build(BuildContext context) {
    return _SummaryCard(
      title: 'Expenses',
      trailing: Text(_currency.format(plan.totalExpense),
          style: AppTextStyles.headingSm.copyWith(fontWeight: FontWeight.w700)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final e in plan.expenses)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      '${e.category[0].toUpperCase()}${e.category.substring(1)}'
                      '${e.isAllowance ? ' (allowance)' : ''}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.bodySm,
                    ),
                  ),
                  Text(_currency.format(e.amount), style: AppTextStyles.bodySm),
                  const SizedBox(width: AppSpacing.sm),
                  PrBadge(
                    e.status,
                    tone: e.status == 'approved'
                        ? PrBadgeTone.success
                        : e.status == 'rejected'
                            ? PrBadgeTone.danger
                            : PrBadgeTone.neutral,
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _NotesCard extends StatelessWidget {
  const _NotesCard({required this.notes});
  final String notes;

  @override
  Widget build(BuildContext context) => _SummaryCard(
        title: 'Notes',
        trailing: null,
        child: Text(notes, style: AppTextStyles.bodySm),
      );
}

// ── skeletons ────────────────────────────────────────────────────────────

class _RouteSkeleton extends StatelessWidget {
  const _RouteSkeleton();
  @override
  Widget build(BuildContext context) => const Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
        child: SkeletonBox(height: 220),
      );
}

class _SummarySkeleton extends StatelessWidget {
  const _SummarySkeleton();
  @override
  Widget build(BuildContext context) => const Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
        child: Column(children: [
          SkeletonBox(height: 120),
          SizedBox(height: AppSpacing.md),
          SkeletonBox(height: 120),
        ]),
      );
}
