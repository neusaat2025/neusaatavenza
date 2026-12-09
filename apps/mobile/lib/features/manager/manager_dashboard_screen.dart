import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/dashboard_api.dart';
import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/premium_charts.dart';
import '../../shared/widgets/premium_dashboard_header.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../agent/agent_responsibility_card.dart';
import 'manager_models.dart';
import '../hr_self/hr_approval_counts.dart';
import '../companion/avi_dashboard_header.dart';
import '../field_day/field_day_status_card.dart';

final managerTeamStatusProvider = FutureProvider<List<RepStatus>>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final response = await dio.get<dynamic>('/team/status');
  final list = response.data is Map ? response.data['reps'] : response.data;
  if (list is! List) throw StateError('Invalid team status response');
  return list.whereType<Map>().map((item) => RepStatus.fromJson(Map<String, dynamic>.from(item))).toList();
});

final managerCoverageGapsProvider = FutureProvider<List<CoverageGap>>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final response = await dio.get<dynamic>('/team/coverage-gaps');
  final list = response.data is Map ? response.data['gaps'] : response.data;
  if (list is! List) throw StateError('Invalid coverage gaps response');
  return list.whereType<Map>().map((item) => CoverageGap.fromJson(Map<String, dynamic>.from(item))).toList();
});

class ManagerDashboardScreen extends ConsumerStatefulWidget {
  const ManagerDashboardScreen({super.key});

  @override
  ConsumerState<ManagerDashboardScreen> createState() => _ManagerDashboardScreenState();
}

class _ManagerDashboardScreenState extends ConsumerState<ManagerDashboardScreen> {
  int? _selectedRep;

  Future<void> _refresh() async {
    ref.read(aviRefreshProvider.notifier).state++;
    AppHaptics.light();
    ref.invalidate(managerTeamStatusProvider);
    ref.invalidate(managerCoverageGapsProvider);
    ref.invalidate(dashboardSummaryProvider);
    ref.invalidate(hrApprovalCountsProvider);
    await Future.wait([
      ref.read(managerTeamStatusProvider.future),
      ref.read(managerCoverageGapsProvider.future),
      ref.read(dashboardSummaryProvider.future),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final team = ref.watch(managerTeamStatusProvider);
    final gaps = ref.watch(managerCoverageGapsProvider);
    final aiAllowed = ref.watch(permissionsProvider).valueOrNull?.canAi() == true;
    return Scaffold(
      body: PrRefreshIndicator(
        onRefresh: _refresh,
        child: AdaptivePage(
          scrollable: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              AviDashboardHeader(
                fallback: PremiumDashboardHeader(
                  eyebrow: 'Manager command center',
                  title: 'Keep the field team moving',
                  subtitle: 'Execution, coverage, and exceptions requiring manager attention.',
                  icon: Icons.groups_2_outlined,
                  actions: [
                    DashboardHeaderAction(
                      onPressed: () => context.push('/manager/location-review'),
                      icon: Icons.location_searching_rounded,
                      label: 'Location review',
                    ),
                    DashboardHeaderAction(
                      onPressed: () => context.push('/dcr?status=submitted'),
                      icon: Icons.fact_check_outlined,
                      label: 'DCR approvals',
                      primary: true,
                    ),
                  ],
                ),
                companionFooter: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const SizedBox(height: AppSpacing.md),
                    const FieldDayStatusCard(),
                    // Preserve review shortcuts when Avi replaces the banner.
                    Wrap(spacing: 8, children: [
                      TextButton.icon(onPressed: () => context.push('/manager/location-review'), icon: const Icon(Icons.location_searching_rounded), label: const Text('Location review')),
                      TextButton.icon(onPressed: () => context.push('/dcr?status=submitted'), icon: const Icon(Icons.fact_check_outlined), label: const Text('DCR approvals')),
                    ]),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.xl),
              // A manager's decision queue was reachable only through the two
              // header buttons, and tour-plan and expense approvals had no
              // entry point on this screen at all.
              ref.watch(dashboardSummaryProvider).maybeWhen(
                    data: (summary) => summary.showsApprovals
                        ? Padding(
                            padding: const EdgeInsets.only(bottom: AppSpacing.xl),
                            child: _ApprovalsSummary(approvals: summary.approvals),
                          )
                        : const SizedBox.shrink(),
                    orElse: () => const SizedBox.shrink(),
                  ),
              team.when(
                loading: () => const _ManagerSkeleton(),
                error: (error, _) => EmptyStateView(
                  icon: Icons.cloud_off_outlined,
                  title: 'Could not load team status',
                  description: error.toString(),
                ),
                data: (rows) => _TeamWorkspace(
                  rows: rows,
                  selectedIndex: _selectedRep,
                  onSelected: (index) => setState(() => _selectedRep = index),
                ),
              ),
              const SizedBox(height: AppSpacing.xl),
              if (aiAllowed) const AgentResponsibilityCard(),
              if (aiAllowed) const SizedBox(height: AppSpacing.xl),
              gaps.when(
                loading: () => const SkeletonBox(height: 180),
                error: (error, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Could not load coverage gaps', description: error.toString()),
                data: (rows) => _CoveragePanel(rows: rows),
              ),
              const SizedBox(height: AppSpacing.xxxl),
            ],
          ),
        ),
      ),
    );
  }
}

class _TeamWorkspace extends StatelessWidget {
  const _TeamWorkspace({required this.rows, required this.selectedIndex, required this.onSelected});
  final List<RepStatus> rows;
  final int? selectedIndex;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) {
    final onTrack = rows.where((row) => row.healthColor == 'green').length;
    final atRisk = rows.where((row) => row.healthColor == 'amber').length;
    final delayed = rows.where((row) => row.healthColor == 'red').length;
    final visits = rows.fold<int>(0, (sum, row) => sum + row.visitsToday);
    final planned = rows.fold<int>(0, (sum, row) => sum + row.plannedToday);
    final pending = rows.fold<int>(0, (sum, row) => sum + row.dcrPending);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ResponsiveGrid(
          minItemWidth: 155,
          children: [
            MetricTile(label: 'Active team', value: '${rows.length}', icon: Icons.groups_2_outlined),
            MetricTile(label: 'Visits completed', value: '$visits', supporting: '$planned planned', icon: Icons.route_outlined, tone: AppColors.sales500),
            MetricTile(label: 'On track', value: '$onTrack', icon: Icons.verified_outlined, tone: AppColors.success),
            MetricTile(label: 'Pending DCRs', value: '$pending', icon: Icons.fact_check_outlined, tone: pending > 0 ? AppColors.warning : AppColors.success),
          ],
        ),
        const SizedBox(height: AppSpacing.xl),
        ResponsiveGrid(
          minItemWidth: 450,
          maxColumns: 2,
          spacing: AppSpacing.lg,
          children: [
            ChartPanel(
              title: 'Team execution',
              subtitle: 'Completed versus planned visits today',
              semanticSummary: '$visits of $planned planned visits completed across ${rows.length} representatives.',
              child: ExecutionComparisonChart(
                rows: [for (final row in rows) ComparisonDatum(label: row.name, primary: row.visitsToday.toDouble(), secondary: row.plannedToday.toDouble())],
                selectedIndex: selectedIndex,
                onSelected: onSelected,
              ),
            ),
            ChartPanel(
              title: 'Team health',
              subtitle: 'Current execution status',
              semanticSummary: '$onTrack on track, $atRisk at risk, and $delayed delayed.',
              child: PremiumDonutChart(
                centerValue: '${rows.length}',
                centerLabel: 'reps',
                segments: [
                  ChartSegment(label: 'On track', value: onTrack.toDouble(), color: AppColors.success),
                  ChartSegment(label: 'At risk', value: atRisk.toDouble(), color: AppColors.warning),
                  ChartSegment(label: 'Delayed', value: delayed.toDouble(), color: AppColors.danger),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.xl),
        const Text('Representatives today', style: AppTextStyles.titleLg),
        const SizedBox(height: AppSpacing.md),
        PrCard(
          padding: const EdgeInsets.all(AppSpacing.sm),
          child: rows.isEmpty
              ? const Padding(
                  padding: EdgeInsets.all(AppSpacing.xl),
                  child: Center(child: Text('No representative activity is available yet.')),
                )
              : Column(
                  children: [
                    for (var i = 0; i < rows.length; i++)
                      EntityRow(
                        title: rows[i].name,
                        subtitle: '${rows[i].visitsToday}/${rows[i].plannedToday} visits · ${rows[i].dcrPending} DCRs pending',
                        selected: selectedIndex == i,
                        leading: _HealthAvatar(rep: rows[i]),
                        trailing: StatusBadge(_healthLabel(rows[i].healthColor), tone: _healthTone(rows[i].healthColor)),
                        onTap: () => onSelected(i),
                      ),
                  ],
                ),
        ),
      ],
    );
  }
}

class _HealthAvatar extends StatelessWidget {
  const _HealthAvatar({required this.rep});
  final RepStatus rep;

  @override
  Widget build(BuildContext context) {
    final color = switch (rep.healthColor) {'green' => AppColors.success, 'amber' => AppColors.warning, _ => AppColors.danger};
    final parts = rep.name.trim().split(RegExp(r'\s+'));
    final initials = parts.isEmpty ? '?' : parts.length == 1 ? parts.first[0] : '${parts.first[0]}${parts.last[0]}';
    return CircleAvatar(
      backgroundColor: color.withValues(alpha: 0.1),
      foregroundColor: color,
      child: Text(initials.toUpperCase(), style: AppTextStyles.headingSm),
    );
  }
}

class _CoveragePanel extends StatelessWidget {
  const _CoveragePanel({required this.rows});
  final List<CoverageGap> rows;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PageHeader(title: 'Coverage exceptions', subtitle: rows.isEmpty ? 'No material gaps detected.' : '${rows.length} accounts require attention.'),
        const SizedBox(height: AppSpacing.md),
        if (rows.isEmpty)
          const PrCard(
            child: Row(children: [Icon(Icons.check_circle_outline_rounded, color: AppColors.success), SizedBox(width: AppSpacing.md), Expanded(child: Text('Coverage looks healthy this week.'))]),
          )
        else
          ResponsiveGrid(
            minItemWidth: 320,
            maxColumns: 3,
            children: [
              for (final gap in rows)
                PrCard(
                  accentColor: AppColors.warning,
                  child: Row(
                    children: [
                      CircleAvatar(backgroundColor: AppColors.brand50, child: Text(gap.tier, style: AppTextStyles.headingSm.copyWith(color: AppColors.brand600))),
                      const SizedBox(width: AppSpacing.md),
                      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(gap.doctorName, style: AppTextStyles.headingSm), Text(gap.reason, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant))])),
                      if (gap.daysSinceLastVisit != null) StatusBadge('${gap.daysSinceLastVisit}d', tone: StatusTone.warning),
                    ],
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

StatusTone _healthTone(String value) => switch (value) {'green' => StatusTone.success, 'amber' => StatusTone.warning, _ => StatusTone.danger};
String _healthLabel(String value) => switch (value) {'green' => 'On track', 'amber' => 'At risk', _ => 'Delayed'};

/// The manager's decision queue. Tour-plan and expense approvals previously
/// had no entry point on this screen at all.
class _ApprovalsSummary extends ConsumerWidget {
  const _ApprovalsSummary({required this.approvals});
  final ApprovalQueue approvals;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    // Leave and overtime are decided on My Leave / My Overtime; shown here
    // only where the plan and role include them.
    final hr = ref.watch(hrApprovalCountsProvider).valueOrNull;
    final total = approvalTotal(approvals.total, leave: hr?.leave, overtime: hr?.overtime);
    return PrCard(
      accentColor: AppColors.warning,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.approval_outlined, size: 18, color: AppColors.warning),
              const SizedBox(width: 6),
              const Text('Waiting on you', style: AppTextStyles.titleLg),
              const Spacer(),
              StatusBadge('$total pending', tone: StatusTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              _ApprovalTile(
                  label: 'DCRs',
                  count: approvals.dcrs,
                  icon: Icons.fact_check_outlined,
                  onTap: () => context.push('/dcr?status=submitted')),
              _ApprovalTile(
                  label: 'Expenses',
                  count: approvals.expenses,
                  icon: Icons.receipt_long_outlined,
                  onTap: () => context.push('/expenses')),
              _ApprovalTile(
                  label: 'Tour plans',
                  count: approvals.tourPlans,
                  icon: Icons.map_outlined,
                  onTap: () => context.push('/tour-plan')),
              if (hr?.leave != null)
                _ApprovalTile(
                    label: 'Leave',
                    count: hr!.leave!,
                    icon: Icons.event_busy_outlined,
                    onTap: () => context.push('/my-leave')),
              if (hr?.overtime != null)
                _ApprovalTile(
                    label: 'Overtime',
                    count: hr!.overtime!,
                    icon: Icons.more_time_outlined,
                    onTap: () => context.push('/my-overtime')),
            ],
          ),
          const SizedBox(height: 4),
          Text('Tap a queue to review and decide.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _ApprovalTile extends StatelessWidget {
  const _ApprovalTile({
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
                  color: active ? AppColors.warning : scheme.onSurfaceVariant),
              const SizedBox(height: 4),
              Text('$count',
                  style: AppTextStyles.titleLg.copyWith(
                    fontWeight: FontWeight.w800,
                    color: active ? null : scheme.onSurfaceVariant,
                  )),
              Text(label,
                  textAlign: TextAlign.center,
                  style: AppTextStyles.bodySm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}

class _ManagerSkeleton extends StatelessWidget {
  const _ManagerSkeleton();
  @override
  Widget build(BuildContext context) => const Column(children: [SkeletonBox(height: 96), SizedBox(height: AppSpacing.lg), SkeletonBox(height: 300), SizedBox(height: AppSpacing.lg), SkeletonBox(height: 240)]);
}
