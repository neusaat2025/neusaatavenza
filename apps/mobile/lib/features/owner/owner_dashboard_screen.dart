import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/dashboard_api.dart';
import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/premium_charts.dart';
import '../../shared/widgets/premium_dashboard_header.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_stat_row.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../agent/agent_responsibility_card.dart';

class ExecutiveSummary {
  const ExecutiveSummary({required this.bullets, required this.generatedAt});
  final List<String> bullets;
  final DateTime generatedAt;

  factory ExecutiveSummary.fromJson(Map<String, dynamic> json) => ExecutiveSummary(
        bullets: (json['bullets'] as List? ?? const []).cast<String>(),
        generatedAt: DateTime.tryParse(json['generatedAt'] as String? ?? '') ?? DateTime.now(),
      );
}

final executiveSummaryProvider = FutureProvider<ExecutiveSummary?>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final response = await dio.get<dynamic>('/analytics/executive-summary');
  if (response.data is Map<String, dynamic>) return ExecutiveSummary.fromJson(response.data as Map<String, dynamic>);
  throw StateError('Invalid executive summary response');
});

class OwnerDashboardScreen extends ConsumerWidget {
  const OwnerDashboardScreen({super.key});

  Future<void> _refresh(WidgetRef ref) async {
    ref.invalidate(executiveSummaryProvider);
    ref.invalidate(dashboardSummaryProvider);
    await Future.wait([
      ref.read(executiveSummaryProvider.future),
      ref.read(dashboardSummaryProvider.future),
    ]);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final executive = ref.watch(executiveSummaryProvider);
    final dashboard = ref.watch(dashboardSummaryProvider);
    final aiAllowed = ref.watch(permissionsProvider).valueOrNull?.canAi() == true;
    return Scaffold(
      body: PrRefreshIndicator(
        onRefresh: () => _refresh(ref),
        child: AdaptivePage(
          scrollable: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              PremiumDashboardHeader(
                eyebrow: 'Executive command center',
                title: 'Business performance in view',
                subtitle: 'Performance movement, operating risk, and decisions requiring attention.',
                icon: Icons.insights_rounded,
                actions: [
                  DashboardHeaderAction(onPressed: () => context.push('/reports'), icon: Icons.description_outlined, label: 'Reports', primary: true),
                ],
              ),
              const SizedBox(height: AppSpacing.xl),
              dashboard.when(
                loading: () => const _ExecutiveDashboardSkeleton(),
                error: (error, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Could not load business metrics', description: error.toString()),
                data: (summary) => _BusinessPerformance(summary: summary),
              ),
              const SizedBox(height: AppSpacing.xl),
              if (aiAllowed) const AgentResponsibilityCard(),
              if (aiAllowed) const SizedBox(height: AppSpacing.xl),
              PageHeader(
                title: 'Executive summary',
                subtitle: 'Generated from current authorized operating data.',
                actions: [IconButton(tooltip: 'Refresh summary', onPressed: () => ref.invalidate(executiveSummaryProvider), icon: const Icon(Icons.refresh_rounded))],
              ),
              const SizedBox(height: AppSpacing.md),
              executive.when(
                loading: () => const SkeletonBox(height: 260),
                error: (error, _) => PrErrorView.from(error, onRetry: () => ref.invalidate(executiveSummaryProvider)),
                data: (summary) => summary == null ? const _EmptySummary() : _BulletsCard(summary: summary),
              ),
              const SizedBox(height: AppSpacing.xl),
              const PageHeader(title: 'Decision workspaces', subtitle: 'Open the supporting analysis without losing dashboard context.'),
              const SizedBox(height: AppSpacing.md),
              ResponsiveGrid(
                minItemWidth: 280,
                maxColumns: 3,
                children: [
                  _LinkTile(icon: Icons.trending_up_rounded, title: 'Rep ROI', subtitle: 'Per-rep yield versus cost', tone: AppColors.success, onTap: () => context.push('/owner/rep-roi')),
                  _LinkTile(icon: Icons.radar_rounded, title: 'Competitor radar', subtitle: 'Share of voice by speciality', tone: AppColors.violet500, onTap: () => context.push('/owner/competitor-radar')),
                  _LinkTile(icon: Icons.inventory_2_outlined, title: 'Inventory risk', subtitle: 'Stock, batch, and expiry exposure', tone: AppColors.warning, onTap: () => context.push('/inventory')),
                ],
              ),
              const SizedBox(height: AppSpacing.xxxl),
            ],
          ),
        ),
      ),
    );
  }
}

class _BusinessPerformance extends StatelessWidget {
  const _BusinessPerformance({required this.summary});
  final DashboardSummary summary;

  @override
  Widget build(BuildContext context) {
    final values = summary.weeklySparkline;
    final points = [
      for (var i = 0; i < values.length; i++)
        ChartPoint(label: DateFormat.E().format(DateTime.now().subtract(Duration(days: values.length - 1 - i))), value: values[i]),
    ];
    final total = values.fold<double>(0, (sum, value) => sum + value);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // What is blocked on a decision, before the read-only metrics. This
        // was the one thing an owner opens the app for and the dashboard did
        // not carry it.
        if (summary.showsApprovals) ...[
          _ApprovalQueueCard(approvals: summary.approvals),
          const SizedBox(height: AppSpacing.lg),
        ],
        ResponsiveGrid(
          // 155 gives 2 columns at 360dp; maxColumns still caps wide screens
          // at 4, so only the phone case changes.
          minItemWidth: 155,
          children: [
            MetricTile(
                label: 'On duty now',
                value: '${summary.today.onDuty}',
                icon: Icons.how_to_reg_outlined,
                tone: summary.today.onDuty > 0 ? AppColors.success : AppColors.warning),
            MetricTile(label: 'Visits today', value: '${summary.visitsToday}', icon: Icons.event_available_outlined),
            MetricTile(label: 'Month visits', value: '${summary.monthVisits}', icon: Icons.show_chart_rounded, tone: AppColors.sales500),
            MetricTile(label: 'Active reps', value: '${summary.activeReps}', icon: Icons.groups_2_outlined, tone: AppColors.success),
            MetricTile(label: 'Pending DCRs', value: '${summary.pendingDcrs}', icon: Icons.fact_check_outlined, tone: summary.pendingDcrs > 0 ? AppColors.warning : AppColors.success),
          ],
        ),
        const SizedBox(height: AppSpacing.xl),
        ChartPanel(
          title: 'Field activity movement',
          subtitle: 'Available operating trend',
          trailing: const StatusBadge('Live', tone: StatusTone.success),
          semanticSummary: values.isEmpty ? 'No business trend data is available.' : '${total.round()} field visits across ${values.length} available days.',
          child: PremiumAreaChart(points: points, color: AppColors.sales500),
        ),
      ],
    );
  }
}

/// Everything blocked on an approval, with a route into each queue.
class _ApprovalQueueCard extends StatelessWidget {
  const _ApprovalQueueCard({required this.approvals});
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
              const Icon(Icons.approval_outlined, size: 18, color: AppColors.warning),
              const SizedBox(width: 6),
              const Text('Waiting on approval', style: AppTextStyles.titleLg),
              const Spacer(),
              StatusBadge('${approvals.total}', tone: StatusTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              _QueueTile(
                  label: 'DCRs',
                  count: approvals.dcrs,
                  icon: Icons.fact_check_outlined,
                  onTap: () => context.push('/dcr')),
              _QueueTile(
                  label: 'Expenses',
                  count: approvals.expenses,
                  icon: Icons.receipt_long_outlined,
                  onTap: () => context.push('/expenses')),
              _QueueTile(
                  label: 'Tour plans',
                  count: approvals.tourPlans,
                  icon: Icons.map_outlined,
                  onTap: () => context.push('/tour-plan')),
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

class _QueueTile extends StatelessWidget {
  const _QueueTile({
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

class _BulletsCard extends StatelessWidget {
  const _BulletsCard({required this.summary});
  final ExecutiveSummary summary;
  static const labels = ['Trend', 'Risk', 'Opportunity', 'Cost', 'Action'];
  static const icons = [Icons.show_chart, Icons.warning_amber_rounded, Icons.lightbulb_outline, Icons.account_balance_wallet_outlined, Icons.flag_outlined];
  static const colors = [AppColors.info, AppColors.danger, AppColors.success, AppColors.warning, AppColors.brand500];

  @override
  Widget build(BuildContext context) {
    final count = summary.bullets.length.clamp(0, 5);
    return PrCard(
      child: Column(
        children: [
          for (var i = 0; i < count; i++)
            PrStatRow(icon: icons[i], label: labels[i], value: summary.bullets[i], tone: colors[i])
                .animate()
                .fadeIn(delay: Duration(milliseconds: i * 60), duration: AppMotion.fast),
          const Divider(height: AppSpacing.xl),
          Align(
            alignment: Alignment.centerRight,
            child: Text('Updated ${DateFormat('d MMM, h:mm a').format(summary.generatedAt)}', style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ),
        ],
      ),
    );
  }
}

class _EmptySummary extends StatelessWidget {
  const _EmptySummary();
  @override
  Widget build(BuildContext context) => const PrCard(
        child: EmptyStateView(icon: Icons.auto_awesome_outlined, title: 'Summary being prepared', description: 'The executive summary will appear after current data is processed.'),
      );
}

class _LinkTile extends StatelessWidget {
  const _LinkTile({required this.icon, required this.title, required this.subtitle, required this.tone, required this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final Color tone;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => PrCard(
        onTap: onTap,
        child: Row(
          children: [
            Container(width: 40, height: 40, decoration: BoxDecoration(color: tone.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(AppRadius.md)), child: Icon(icon, color: tone, size: 21)),
            const SizedBox(width: AppSpacing.md),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: AppTextStyles.headingMd), Text(subtitle, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant))])),
            const Icon(Icons.arrow_forward_rounded, size: 18),
          ],
        ),
      );
}

class _ExecutiveDashboardSkeleton extends StatelessWidget {
  const _ExecutiveDashboardSkeleton();
  @override
  Widget build(BuildContext context) => const Column(children: [SkeletonBox(height: 96), SizedBox(height: AppSpacing.lg), SkeletonBox(height: 320)]);
}
