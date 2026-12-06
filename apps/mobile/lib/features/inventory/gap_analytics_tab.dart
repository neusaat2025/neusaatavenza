import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/inventory_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'inventory_screen.dart';

final _monthFmt = DateFormat('yyyy-MM');

/// Primary–secondary sales gap by product, current month by default.
///
/// Web renders the top-10 comparison as a Recharts horizontal `BarChart`.
/// fl_chart (this project's only charting dependency) has no horizontal-bar
/// orientation to match that layout faithfully, so the comparison is drawn as
/// paired proportional bars instead — same information (primary vs secondary
/// per product, ranked by |gap|), without fighting the library's grain.
class GapAnalyticsTab extends ConsumerStatefulWidget {
  const GapAnalyticsTab({super.key});

  @override
  ConsumerState<GapAnalyticsTab> createState() => _GapAnalyticsTabState();
}

class _GapAnalyticsTabState extends ConsumerState<GapAnalyticsTab>
    with AutomaticKeepAliveClientMixin {
  DateTime _month = DateTime.now();

  @override
  bool get wantKeepAlive => true;

  bool get _isCurrentMonth =>
      _month.year == DateTime.now().year && _month.month == DateTime.now().month;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final result = ref.watch(gapAnalyticsProvider(_isCurrentMonth ? null : _monthFmt.format(_month)));

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const Icon(Icons.trending_up, size: 16, color: AppColors.brand500),
                  const SizedBox(width: AppSpacing.xs),
                  const Expanded(child: Text('Primary–Secondary Gap', style: AppTextStyles.headingSm)),
                  IconButton(
                    icon: const Icon(Icons.chevron_left),
                    onPressed: () => setState(() => _month = DateTime(_month.year, _month.month - 1)),
                  ),
                  Text(DateFormat('MMM yyyy').format(_month), style: AppTextStyles.labelMd),
                  IconButton(
                    icon: const Icon(Icons.chevron_right),
                    onPressed: _isCurrentMonth
                        ? null
                        : () => setState(() => _month = DateTime(_month.year, _month.month + 1)),
                  ),
                ],
              ),
              Text(
                'Positive gap = stockists holding more than chemists buying (channel-loaded). '
                'Negative = demand outpacing supply (stockout risk). Target: gap within 10–15% of primary.',
                style: AppTextStyles.labelSm.copyWith(color: muted),
              ),
            ],
          ),
        ),
        Expanded(
          child: result.when(
            loading: () => const Padding(
              padding: EdgeInsets.all(AppSpacing.lg),
              child: Column(children: [SkeletonCard(height: 72), SkeletonCard(height: 72)]),
            ),
            error: (_, __) => const EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: 'Could not load gap analytics',
              description: 'Check your connection and try again.',
            ),
            data: (items) {
              if (items.isEmpty) {
                return const EmptyStateView(
                  icon: Icons.trending_up,
                  title: 'No gap data for this month',
                  description: 'Gap analytics will appear once orders are dispatched or delivered.',
                );
              }
              final top10 = [...items]..sort((a, b) => b.gap.abs().compareTo(a.gap.abs()));
              return PrRefreshIndicator(
                onRefresh: () async => ref.invalidate(gapAnalyticsProvider(_isCurrentMonth ? null : _monthFmt.format(_month))),
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                  children: [
                    _GapChart(items: top10.take(10).toList()),
                    const SizedBox(height: AppSpacing.md),
                    for (final item in items) _GapCard(item: item),
                  ],
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _GapChart extends StatelessWidget {
  const _GapChart({required this.items});
  final List<GapItem> items;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final maxValue = items.fold<double>(
      1,
      (m, i) => [m, i.primarySales, i.secondarySales].reduce((a, b) => a > b ? a : b),
    );

    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Top 10 products by gap magnitude', style: AppTextStyles.labelMd),
          const SizedBox(height: AppSpacing.xs),
          Row(
            children: [
              _legendDot(AppColors.brand500, 'Primary'),
              const SizedBox(width: AppSpacing.md),
              _legendDot(AppColors.sales500, 'Secondary'),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          for (final item in items)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item.productName.length > 22 ? '${item.productName.substring(0, 20)}…' : item.productName,
                    style: AppTextStyles.labelSm.copyWith(color: muted),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  _barRow(item.primarySales, maxValue, AppColors.brand500),
                  const SizedBox(height: 2),
                  _barRow(item.secondarySales, maxValue, AppColors.sales500),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _legendDot(Color color, String label) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 4),
          Text(label, style: AppTextStyles.labelSm),
        ],
      );

  Widget _barRow(double value, double max, Color color) => LayoutBuilder(
        builder: (context, constraints) => Stack(
          children: [
            Container(
              height: 14,
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
            FractionallySizedBox(
              widthFactor: max <= 0 ? 0 : (value / max).clamp(0, 1),
              child: Container(
                height: 14,
                decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(2)),
              ),
            ),
          ],
        ),
      );
}

class _GapCard extends StatelessWidget {
  const _GapCard({required this.item});
  final GapItem item;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: PrCard(
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(item.productName, style: AppTextStyles.headingSm),
                  if (item.category != null)
                    Text(item.category!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                  const SizedBox(height: 2),
                  Text('Primary ${currencyFmt.format(item.primarySales)} · Secondary ${currencyFmt.format(item.secondarySales)}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
              ),
            ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  '${item.gap > 0 ? '+' : ''}${currencyFmt.format(item.gap.abs())}',
                  style: AppTextStyles.headingSm.copyWith(
                    color: item.gap < 0 ? AppColors.danger : (item.gap > 0 ? AppColors.warning : null),
                  ),
                ),
                const SizedBox(height: 2),
                _GapSignal(trend: item.trend),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _GapSignal extends StatelessWidget {
  const _GapSignal({required this.trend});
  final String trend;

  @override
  Widget build(BuildContext context) => switch (trend) {
        'loading' => const PrBadge('Channel-loaded', tone: PrBadgeTone.warning),
        'stockout_risk' => const PrBadge('Stockout risk', tone: PrBadgeTone.danger),
        _ => const PrBadge('Balanced', tone: PrBadgeTone.success),
      };
}
