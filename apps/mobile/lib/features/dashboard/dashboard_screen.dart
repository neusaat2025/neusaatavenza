import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/dashboard_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/daily_plan_api.dart';
import '../../core/location/location_integrity_service.dart';
import '../../core/router/app_router.dart' show AppRoutes;
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/premium_charts.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/quick_action_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/format/work_type.dart';
import '../agent/agent_responsibility_card.dart';
import '../ai/daily_brief/daily_brief_card.dart';
import '../ai/daily_brief/daily_brief_service.dart';
import '../auth/auth_notifier.dart';
import '../field_day/field_day_status_card.dart';
import '../companion/avi_dashboard_header.dart';

class DashboardScreen extends ConsumerWidget {
  const DashboardScreen({super.key});

  String _greeting() {
    final hour = DateTime.now().hour;
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final summary = ref.watch(dashboardSummaryProvider);
    return Scaffold(
      // Inside AppShell, which already resizes for the keyboard.
      resizeToAvoidBottomInset: false,
      body: PrRefreshIndicator(
        onRefresh: () {
          ref.read(aviRefreshProvider.notifier).state++;
          return ref.refresh(dashboardSummaryProvider.future);
        },
        child: AdaptivePage(
          scrollable: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              AviDashboardHeader(
                fallback: _OperationalHeader(
                  greeting: _greeting(),
                  name: user?.name ?? 'Rep',
                  visitsToday: summary.valueOrNull?.visitsToday,
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              const FieldDayStatusCard(),
              const SizedBox(height: AppSpacing.xl),
              summary.when(
                loading: () => const _DashboardSkeleton(),
                error: (error, _) => EmptyStateView(
                  icon: Icons.cloud_off_outlined,
                  title: 'Could not load dashboard',
                  description: error.toString(),
                  action: OutlinedButton.icon(
                    onPressed: () => ref.invalidate(dashboardSummaryProvider),
                    icon: const Icon(Icons.refresh_rounded),
                    label: const Text('Retry'),
                  ),
                ),
                data: (data) => _DashboardBody(summary: data),
              ),
              // Clearance for the extended "Start visit" FAB (56 tall + 16
              // inset). xxxl (48) left it sitting on top of the last card.
              const SizedBox(height: 96),
            ],
          ),
        ),
      ),
    );
  }
}

class _OperationalHeader extends StatelessWidget {
  const _OperationalHeader(
      {required this.greeting, required this.name, this.visitsToday});
  final String greeting;
  final String name;
  final int? visitsToday;

  @override
  Widget build(BuildContext context) {
    final firstName = name.trim().split(RegExp(r'\s+')).firstOrNull ?? name;
    final date = DateFormat('EEEE, d MMMM').format(DateTime.now());
    return Container(
      padding: const EdgeInsets.all(AppSpacing.xl),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.xl),
        boxShadow: AppElevation.level2(Brightness.light),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final compact = constraints.maxWidth < 620;
          final identity = Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(date.toUpperCase(),
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.76))),
              const SizedBox(height: AppSpacing.sm),
              Text('$greeting, $firstName',
                  style: AppTextStyles.displayLg.copyWith(color: Colors.white)),
              const SizedBox(height: AppSpacing.xs),
              Text('Your field day, priorities, and progress in one place.',
                  style: AppTextStyles.bodyMd
                      .copyWith(color: Colors.white.withValues(alpha: 0.82))),
            ],
          );
          final status = Container(
            padding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.md, vertical: AppSpacing.sm),
            decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(AppRadius.md)),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.route_outlined, color: Colors.white, size: 19),
                const SizedBox(width: AppSpacing.sm),
                Text(
                    visitsToday == null
                        ? 'Updating today'
                        : '$visitsToday visits today',
                    style:
                        AppTextStyles.headingSm.copyWith(color: Colors.white)),
              ],
            ),
          );
          if (compact) {
            return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  identity,
                  const SizedBox(height: AppSpacing.lg),
                  status
                ]);
          }
          return Row(children: [
            Expanded(child: identity),
            const SizedBox(width: AppSpacing.xl),
            status
          ]);
        },
      ),
    ).animate().fadeIn(duration: AppMotion.normal);
  }
}

class _DashboardBody extends ConsumerWidget {
  const _DashboardBody({required this.summary});
  final DashboardSummary summary;

  List<ChartPoint> get _visitPoints {
    final values = summary.weeklySparkline;
    return [
      for (var i = 0; i < values.length; i++)
        ChartPoint(
          label: DateFormat.E().format(
              DateTime.now().subtract(Duration(days: values.length - 1 - i))),
          value: values[i],
        ),
    ];
  }

  /// Visits over the 7 days the sparkline covers.
  double get _weekTotal =>
      summary.weeklySparkline.fold<double>(0, (sum, value) => sum + value);

  /// Today measured against the average of the preceding days.
  ///
  /// This is the only comparison `/dashboard/summary` supports — it carries a
  /// 7-day series and nothing from the period before it, so a genuine
  /// week-over-week delta cannot be computed here.
  double? get _priorDailyAverage {
    final values = summary.weeklySparkline;
    if (values.length < 2) return null;
    final prior = values.sublist(0, values.length - 1);
    return prior.fold<double>(0, (sum, v) => sum + v) / prior.length;
  }

  bool get _todayAboveAverage {
    final average = _priorDailyAverage;
    return average != null && summary.visitsToday >= average;
  }

  String? get _todayVsAverage {
    final average = _priorDailyAverage;
    if (average == null || average == 0) return null;
    final delta = ((summary.visitsToday - average) / average) * 100;
    // Under a percentage point either way is noise, not a trend.
    if (delta.abs() < 1) return 'On par';
    return '${delta > 0 ? '+' : ''}${delta.round()}% vs avg';
  }

  String get _trendSummary {
    final values = summary.weeklySparkline;
    if (values.isEmpty) return 'No weekly visit trend is available yet.';
    final total = values.fold<double>(0, (sum, value) => sum + value);
    if (values.length == 1) {
      return '${values.first.round()} visits recorded for the available day.';
    }
    final movement = values.last - values.first;
    final direction = movement > 0
        ? 'up'
        : movement < 0
            ? 'down'
            : 'unchanged';
    return '${total.round()} visits across ${values.length} days; activity is $direction from the first day.';
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final aiAllowed =
        ref.watch(permissionsProvider).valueOrNull?.canAi() == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Today first: the field user opens the app to answer "what is left
        // on my round?", which nothing on this screen previously showed.
        _TodayCard(today: summary.today, scope: summary.scope),
        const SizedBox(height: AppSpacing.md),
        if (summary.scope == DashboardScope.self &&
            const {'office', 'meeting', 'training', 'travel'}
                .contains(summary.attendance?.workType)) ...[
          NonFieldWorkRecordCard(attendance: summary.attendance!),
          const SizedBox(height: AppSpacing.md),
        ],
        if (summary.showsApprovals) ...[
          _ApprovalsCard(approvals: summary.approvals),
          const SizedBox(height: AppSpacing.md),
        ] else if (!summary.myActions.isEmpty) ...[
          _MyActionsCard(actions: summary.myActions),
          const SizedBox(height: AppSpacing.md),
        ],
        ResponsiveGrid(
          minItemWidth: 155,
          children: [
            // The trend and progress values here used to be literals — "+12%",
            // "+8%", `progress: 0.74`, "100% Active" — rendered in the same
            // style as the real counts beside them. A rep read them as
            // measured. Nothing in `/dashboard/summary` supports a
            // period-over-period delta, so the only honest trend is the one
            // the 7-day sparkline actually contains.
            KpiMetricCard(
              title: "Today's Calls",
              value: '${summary.visitsToday}',
              icon: Icons.event_available_rounded,
              accentColor: AppColors.brand500,
              subtitle: 'Scheduled visits',
              trendText: _todayVsAverage,
              isPositiveTrend: _todayAboveAverage,
              onTap: () => context.push('/visits'),
            ),
            KpiMetricCard(
              title: "Month Visits",
              value: '${summary.monthVisits}',
              icon: Icons.show_chart_rounded,
              accentColor: AppColors.sales500,
              // There is no coverage target on this payload, so the card no
              // longer implies one with a fixed 74% bar.
              subtitle: 'Completed this month',
              onTap: () => context.push('/coverage'),
            ),
            KpiMetricCard(
              title: "Pending DCRs",
              value: '${summary.pendingDcrs}',
              icon: Icons.fact_check_rounded,
              accentColor: summary.pendingDcrs > 0
                  ? AppColors.warning
                  : AppColors.success,
              subtitle:
                  summary.pendingDcrs == 0 ? 'All cleared' : 'Action needed',
              trendText: summary.pendingDcrs == 0 ? '0 Due' : 'High Priority',
              isPositiveTrend: summary.pendingDcrs == 0,
              onTap: () => context.push('/dcr'),
            ),
            // "Active Field Reps" on a rep's own dashboard is themselves —
            // always 0 or 1 — now that the endpoint is scoped to the caller.
            if (summary.showsActiveReps)
              KpiMetricCard(
                title: 'Active Field Reps',
                value: '${summary.activeReps}',
                icon: Icons.people_alt_rounded,
                accentColor: AppColors.success,
                subtitle: 'Checked in · ${summary.scope.qualifier}',
                onTap: () => context.push('/live'),
              )
            else
              KpiMetricCard(
                title: 'Visits This Week',
                value: '${_weekTotal.round()}',
                icon: Icons.calendar_view_week_rounded,
                accentColor: AppColors.success,
                subtitle: 'Last 7 days',
                onTap: () => context.push('/visits'),
              ),
          ],
        ),
        const SizedBox(height: AppSpacing.xl),
        ResponsiveGrid(
          minItemWidth: 440,
          maxColumns: 2,
          spacing: AppSpacing.lg,
          children: [
            ChartPanel(
              title: 'Visit performance',
              subtitle:
                  'Last ${summary.weeklySparkline.length.clamp(1, 7)} available days',
              semanticSummary: _trendSummary,
              child: PremiumAreaChart(points: _visitPoints),
            ),
            _PriorityWorkspace(summary: summary),
          ],
        ),
        const SizedBox(height: AppSpacing.xl),
        const PageHeader(
            title: 'Quick Field Actions',
            subtitle:
                'Start essential daily workflows with single-tap precision.'),
        const SizedBox(height: AppSpacing.md),
        const _QuickActions(),
        const SizedBox(height: AppSpacing.xl),
        if (aiAllowed) const AgentResponsibilityCard(),
        if (aiAllowed) const SizedBox(height: AppSpacing.lg),
        if (aiAllowed)
          DailyBriefCard(
            inputBuilder: () async => DailyBriefInput(
              yesterdayVisits: summary.visitsToday,
              pendingDcrs: summary.pendingDcrs,
              pendingExpenses: 0,
              monthlyTargetPct: 0,
              upcomingVisitsToday: summary.recentActivity
                  .map((entry) => entry.title)
                  .take(5)
                  .toList(),
              unacknowledgedAlerts:
                  summary.alerts.map((entry) => entry.message).toList(),
            ),
          ),
        const SizedBox(height: AppSpacing.xl),
        ResponsiveGrid(
          minItemWidth: 420,
          maxColumns: 2,
          spacing: AppSpacing.lg,
          children: [
            _AlertsPanel(alerts: summary.alerts),
            _ActivityPanel(activity: summary.recentActivity),
          ],
        ),
      ],
    );
  }
}

class _PriorityWorkspace extends StatelessWidget {
  const _PriorityWorkspace({required this.summary});
  final DashboardSummary summary;

  @override
  Widget build(BuildContext context) {
    final pending = summary.pendingDcrs;
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text('Today at a glance', style: AppTextStyles.headingMd),
          const SizedBox(height: 2),
          Text('Keep the next field action obvious.',
              style: AppTextStyles.labelMd.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: AppSpacing.lg),
          _PriorityRow(
            icon: Icons.route_outlined,
            title: 'Review daily plan',
            subtitle: 'Confirm coverage before the next call',
            tone: AppColors.brand500,
            onTap: () => context.push('/daily-plan'),
          ),
          const Divider(height: AppSpacing.xl),
          _PriorityRow(
            icon: Icons.fact_check_outlined,
            title: pending == 0
                ? 'DCRs are current'
                : '$pending DCRs need attention',
            subtitle: pending == 0
                ? 'No pending field reports'
                : 'Complete reports while visit details are fresh',
            tone: pending == 0 ? AppColors.success : AppColors.warning,
            onTap: () => context.push('/dcr'),
          ),
          const Divider(height: AppSpacing.xl),
          // This pushed `/live` — the manager's team map — with no permission
          // check, so every rep who tapped it landed on Access Denied. Their
          // own route lives at `/my-day`.
          _PriorityRow(
            icon: Icons.route_outlined,
            title: 'Open my route',
            subtitle: 'See stops and navigate to the next account',
            tone: AppColors.sales500,
            onTap: () => context.push(AppRoutes.myDay),
          ),
        ],
      ),
    );
  }
}

class _PriorityRow extends StatelessWidget {
  const _PriorityRow(
      {required this.icon,
      required this.title,
      required this.subtitle,
      required this.tone,
      required this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final Color tone;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: AppSpacing.xs),
          child: Row(
            children: [
              Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                      color: tone.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(AppRadius.md)),
                  child: Icon(icon, color: tone, size: 19)),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text(title, style: AppTextStyles.headingSm),
                    Text(subtitle,
                        style: AppTextStyles.bodySm.copyWith(
                            color:
                                Theme.of(context).colorScheme.onSurfaceVariant))
                  ])),
              const Icon(Icons.chevron_right_rounded),
            ],
          ),
        ),
      );
}

class _QuickActions extends ConsumerWidget {
  const _QuickActions();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final perms = ref.watch(permissionsProvider).valueOrNull;
    final aiAllowed = perms?.canAi() == true;
    // Orders and RCPA are Pro features: no shortcut when the plan leaves them out.
    final canOrder = perms?.can('secondary_orders', AccessLevel.write) == true;
    final canRcpa = perms?.can('rcpa', AccessLevel.write) == true;
    return ResponsiveGrid(
      minItemWidth: 140,
      maxColumns: 4,
      spacing: AppSpacing.md,
      children: [
        QuickActionCard(
          title: 'Start Visit',
          subtitle: 'GPS Check-in',
          icon: Icons.play_arrow_rounded,
          color: AppColors.brand500,
          onTap: () => context.push('/visits/new'),
        ),
        QuickActionCard(
          title: 'Doctor Directory',
          subtitle: '360 Profiles',
          icon: Icons.person_search_rounded,
          color: AppColors.sales500,
          onTap: () => context.push('/doctors'),
        ),
        if (canOrder)
        QuickActionCard(
          title: 'Place Order',
          subtitle: 'POB Entry',
          icon: Icons.shopping_cart_rounded,
          color: AppColors.violet500,
          onTap: () => context.push('/pob/new'),
        ),
        QuickActionCard(
          title: 'Scan Expense',
          subtitle: 'OCR Receipt',
          icon: Icons.receipt_long_rounded,
          color: AppColors.warning,
          onTap: () => context.push('/expenses/new'),
        ),
        QuickActionCard(
          title: 'Tour Plan',
          subtitle: 'Route Schedule',
          icon: Icons.map_rounded,
          color: AppColors.info,
          onTap: () => context.push('/tour-plan'),
        ),
        if (canRcpa)
        QuickActionCard(
          title: 'RCPA Entry',
          subtitle: 'Competitor rx',
          icon: Icons.analytics_rounded,
          color: AppColors.success,
          onTap: () => context.push('/rcpa'),
        ),
        QuickActionCard(
          title: 'File DCR',
          subtitle: 'Daily report',
          icon: Icons.assignment_rounded,
          color: AppColors.brand600,
          onTap: () => context.push('/dcr'),
        ),
        if (aiAllowed)
          QuickActionCard(
            title: 'AI Hub',
            subtitle: 'Voice Brief',
            icon: Icons.auto_awesome_rounded,
            color: AppColors.violet500,
            onTap: () => context.push('/ai-hub'),
          ),
      ],
    );
  }
}

/// The authoritative record for an approved non-field day. It deliberately
/// links to Daily Plan rather than a DCR: office, meeting, training and travel
/// work is completed by attendance evidence plus an outcome, not zero visits.
class NonFieldWorkRecordCard extends ConsumerStatefulWidget {
  const NonFieldWorkRecordCard({super.key, required this.attendance, this.onUpdated});
  final VoidCallback? onUpdated;

  final DashboardAttendance attendance;

  @override
  ConsumerState<NonFieldWorkRecordCard> createState() =>
      _NonFieldWorkRecordCardState();
}

class _NonFieldWorkRecordCardState
    extends ConsumerState<NonFieldWorkRecordCard> {
  bool _submitting = false;

  DashboardAttendance get attendance => widget.attendance;

  static String _label(String value) => value
      .split('_')
      .map((part) =>
          part.isEmpty ? part : '${part[0].toUpperCase()}${part.substring(1)}')
      .join(' ');

  Future<void> _submitOutcome() async {
    if (_submitting) return;
    final controller = TextEditingController();
    final outcome = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Submit completed outcome'),
        content: TextField(
          controller: controller,
          minLines: 2,
          maxLines: 4,
          maxLength: 1000,
          decoration: const InputDecoration(
            labelText: 'Completed outcome',
            hintText: 'What was completed or achieved today?',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () {
              final value = controller.text.trim();
              if (value.length >= 5 && value.length <= 1000) {
                Navigator.pop(dialogContext, value);
              }
            },
            child: const Text('Submit'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (outcome == null || !mounted) return;

    setState(() => _submitting = true);
    try {
      final integrity =
          await ref.read(locationIntegrityServiceProvider).capture();
      if (integrity == null) {
        throw StateError(
            'A fresh precise location is required to confirm this activity.');
      }
      if (integrity.vpnActive) {
        throw StateError(
            'VPN is active. Turn it off before confirming this activity.');
      }
      if (integrity.isMocked) {
        throw StateError(
            'Location could not be verified. Disable mock location and retry.');
      }
      final date = dayKey(DateTime.now());
      await ref.read(dailyPlanApiProvider).confirmActivity(date, {
        'summary': outcome,
        'evidence': integrity.toJson(),
      });
      ref.invalidate(dashboardSummaryProvider);
      widget.onUpdated?.call();
      ref.invalidate(dailyPlanProvider((date: date, repId: null)));
      if (mounted) {
        showAppSnack(context, 'Completed outcome submitted.');
      }
    } catch (error) {
      if (mounted) {
        final message = error is StateError
            ? error.message
            : ApiFailure.from(error).userMessage;
        showAppSnack(context, message, error: true);
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final review = attendance.state == 'review_required';
    final complete = attendance.state == 'completed';
    final tone = review
        ? PrBadgeTone.warning
        : complete
            ? PrBadgeTone.success
            : PrBadgeTone.info;
    return PrCard(
      accentColor: review
          ? AppColors.warning
          : complete
              ? AppColors.success
              : AppColors.info,
      child: Padding(
          padding: const EdgeInsets.all(AppSpacing.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [
                const Icon(Icons.assignment_turned_in_outlined,
                    size: 18, color: AppColors.info),
                const SizedBox(width: AppSpacing.sm),
                const Expanded(
                    child: Text('Non-field work record',
                        style: AppTextStyles.headingSm)),
                PrBadge(_label(attendance.state), tone: tone),
              ]),
              if (attendance.plannedActivity?.trim().isNotEmpty == true) ...[
                const SizedBox(height: AppSpacing.sm),
                Text('Planned activity',
                    style: AppTextStyles.labelSm
                        .copyWith(color: scheme.onSurfaceVariant)),
                Text(attendance.plannedActivity!, style: AppTextStyles.bodySm),
              ],
              if (attendance.completedOutcome?.trim().isNotEmpty == true) ...[
                const SizedBox(height: AppSpacing.sm),
                Text('Completed outcome',
                    style: AppTextStyles.labelSm
                        .copyWith(color: scheme.onSurfaceVariant)),
                Text(attendance.completedOutcome!, style: AppTextStyles.bodySm),
              ] else if (attendance.state == 'awaiting_confirmation') ...[
                const SizedBox(height: AppSpacing.sm),
                Text(
                    'Add your completed outcome to finish today\'s work record.',
                    style: AppTextStyles.bodySm
                        .copyWith(color: AppColors.warning)),
              ],
              if (review) ...[
                const SizedBox(height: AppSpacing.sm),
                Text('Review: ${attendance.currentReviewerName ?? 'Manager'}',
                    style: AppTextStyles.bodySm
                        .copyWith(color: AppColors.warning)),
                if (attendance.decisionComment?.trim().isNotEmpty == true)
                  Text(attendance.decisionComment!,
                      style: AppTextStyles.bodySm),
              ],
              const SizedBox(height: AppSpacing.md),
              if (attendance.state == 'awaiting_confirmation')
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: _submitting ? null : _submitOutcome,
                    icon: _submitting
                        ? const SizedBox.square(
                            dimension: 16,
                            child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.task_alt_rounded),
                    label: Text(_submitting
                        ? 'Submitting…'
                        : 'Submit completed outcome'),
                  ),
                )
              else
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: () => context.push('/daily-plan'),
                    child: const Text('View workday details'),
                  ),
                ),
            ],
          ),
        ),
    );
  }
}

/// Today's round, with attendance. The dashboard payload carried none of this
/// before — a rep could not see how far through their day they were without
/// opening the visits list.
class _TodayCard extends StatelessWidget {
  const _TodayCard({required this.today, required this.scope});

  final TodaySnapshot today;
  final DashboardScope scope;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final onDuty = today.onDuty > 0;

    return PrCard(
      accentColor: today.isClear ? AppColors.success : AppColors.brand500,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Text("Today's approved plan",
                  style: AppTextStyles.headingSm),
              const Spacer(),
              // Attendance: a field day started and not yet checked out.
              PrBadge(
                onDuty
                    ? (scope == DashboardScope.self
                        ? 'On duty'
                        : '${today.onDuty} on duty')
                    : 'Not checked in',
                tone: onDuty ? PrBadgeTone.success : PrBadgeTone.neutral,
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text('${today.plannedCompleted}',
                  style: AppTextStyles.displayMd
                      .copyWith(color: AppColors.brand500)),
              Text(' / ${today.total} stops completed',
                  style: AppTextStyles.bodySm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(
              value: today.progress,
              minHeight: 6,
              backgroundColor: Theme.of(context).dividerColor,
              color: today.isClear ? AppColors.success : AppColors.brand500,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            today.planStatus != 'approved'
                ? 'No approved plan for today.'
                : today.workType != 'field'
                    ? '${workTypeDisplayLabel(today.workType)} day · attendance${today.attendanceRequired ? ' required' : ' not required'}.'
                    : today.isClear
                        ? 'All planned calls complete${today.additionalCompleted > 0 ? ' · ${today.additionalCompleted} additional' : ''}.'
                        : '${today.plannedRemaining} planned visit${today.plannedRemaining == 1 ? '' : 's'} still to go${today.additionalCompleted > 0 ? ' · ${today.additionalCompleted} additional completed' : ''}.',
            style:
                AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
          ),
        ],
      ),
    );
  }
}

/// A manager's decision queue, tapping straight through to each module.
class _ApprovalsCard extends StatelessWidget {
  const _ApprovalsCard({required this.approvals});
  final ApprovalQueue approvals;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: AppColors.warning,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.approval_outlined,
                  size: 17, color: AppColors.warning),
              const SizedBox(width: 6),
              const Text('Waiting on you', style: AppTextStyles.headingSm),
              const Spacer(),
              PrBadge('${approvals.total}', tone: PrBadgeTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              _CountAction(
                label: 'DCRs',
                count: approvals.dcrs,
                icon: Icons.fact_check_outlined,
                onTap: () => context.push('/dcr?status=submitted'),
              ),
              _CountAction(
                label: 'Expenses',
                count: approvals.expenses,
                icon: Icons.receipt_long_outlined,
                onTap: () => context.push('/expenses'),
              ),
              _CountAction(
                label: 'Tour plans',
                count: approvals.tourPlans,
                icon: Icons.map_outlined,
                onTap: () => context.push('/tour-plan'),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text('Tap a queue to review and decide.',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

/// The rep's own backlog — work nobody else can clear for them.
class _MyActionsCard extends StatelessWidget {
  const _MyActionsCard({required this.actions});
  final MyActions actions;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: AppColors.info,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.checklist_rounded, size: 17, color: AppColors.info),
              SizedBox(width: 6),
              Text('Your to-do', style: AppTextStyles.headingSm),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              _CountAction(
                label: 'Draft DCRs',
                count: actions.draftDcrs,
                icon: Icons.edit_note_outlined,
                onTap: () => context.push('/dcr'),
              ),
              _CountAction(
                label: 'Claims pending',
                count: actions.pendingExpenses,
                icon: Icons.receipt_long_outlined,
                onTap: () => context.push('/expenses'),
              ),
              _CountAction(
                label: 'Visits left',
                count: actions.visitsRemaining,
                icon: Icons.event_available_outlined,
                onTap: () => context.push('/visits'),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text('Clear these to close out your day.',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

/// One tappable count inside the approvals / to-do cards.
class _CountAction extends StatelessWidget {
  const _CountAction({
    required this.label,
    required this.count,
    required this.icon,
    required this.onTap,
  });

  final String label;
  final int count;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // A zero count is shown but muted — the absence of work is information,
    // and hiding it would make the row jump about between refreshes.
    final active = count > 0;
    return Expanded(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
          child: Column(
            children: [
              Icon(icon,
                  size: 18,
                  color: active ? AppColors.brand500 : scheme.onSurfaceVariant),
              const SizedBox(height: 4),
              Text('$count',
                  style: AppTextStyles.headingSm.copyWith(
                    fontWeight: FontWeight.w800,
                    color: active ? null : scheme.onSurfaceVariant,
                  )),
              Text(label,
                  textAlign: TextAlign.center,
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}

class _AlertsPanel extends StatelessWidget {
  const _AlertsPanel({required this.alerts});
  final List<AlertEntry> alerts;

  static Color _colorFor(AlertTone tone) => switch (tone) {
        AlertTone.danger => AppColors.danger,
        AlertTone.warn => AppColors.warning,
        AlertTone.info => AppColors.info,
      };

  static IconData _iconFor(AlertTone tone) => switch (tone) {
        AlertTone.danger => Icons.error_outline_rounded,
        AlertTone.warn => Icons.warning_amber_rounded,
        AlertTone.info => Icons.info_outline_rounded,
      };

  @override
  Widget build(BuildContext context) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Alerts', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.md),
            if (alerts.isEmpty)
              const _QuietState(
                  icon: Icons.notifications_none_rounded,
                  message: 'No active alerts')
            else
              // `alerts` was hardcoded to `[]` server-side, so this panel had
              // only ever rendered its empty state. It now carries a title, a
              // body and a severity from real Alert / FieldDayAlert rows.
              for (final alert in alerts.take(5))
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.md),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(_iconFor(alert.tone),
                          color: _colorFor(alert.tone), size: 19),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(alert.message,
                                style: AppTextStyles.bodySm
                                    .copyWith(fontWeight: FontWeight.w600)),
                            if ((alert.detail ?? '').isNotEmpty)
                              Text(
                                alert.detail!,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.labelSm.copyWith(
                                  color: Theme.of(context)
                                      .colorScheme
                                      .onSurfaceVariant,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
          ],
        ),
      );
}

class _ActivityPanel extends StatelessWidget {
  const _ActivityPanel({required this.activity});
  final List<ActivityEntry> activity;

  @override
  Widget build(BuildContext context) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Recent activity', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.md),
            if (activity.isEmpty)
              const _QuietState(
                  icon: Icons.history_rounded,
                  message: 'No recent field activity')
            else
              Timeline(
                entries: [
                  for (final entry in activity.take(5))
                    TimelineEntry(
                      title: entry.title,
                      subtitle: [
                        if (entry.subtitle != null) entry.subtitle!,
                        _relativeTime(entry.at)
                      ].join(' · '),
                    ),
                ],
              ),
          ],
        ),
      );
}

class _QuietState extends StatelessWidget {
  const _QuietState({required this.icon, required this.message});
  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
        child: Column(children: [
          Icon(icon, color: Theme.of(context).colorScheme.onSurfaceVariant),
          const SizedBox(height: AppSpacing.sm),
          Text(message,
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant))
        ]),
      );
}

class _DashboardSkeleton extends StatelessWidget {
  const _DashboardSkeleton();
  @override
  Widget build(BuildContext context) => const Column(
        children: [
          SkeletonBox(height: 96),
          SizedBox(height: AppSpacing.lg),
          SkeletonBox(height: 300),
          SizedBox(height: AppSpacing.lg),
          SkeletonBox(height: 180),
        ],
      );
}

String _relativeTime(DateTime at) {
  final difference = DateTime.now().difference(at);
  if (difference.inMinutes < 1) return 'just now';
  if (difference.inMinutes < 60) return '${difference.inMinutes}m ago';
  if (difference.inHours < 24) return '${difference.inHours}h ago';
  return DateFormat('d MMM').format(at);
}
