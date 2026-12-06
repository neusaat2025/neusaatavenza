import 'package:flutter/material.dart';

import '../../core/api/coverage_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';

PrBadgeTone tierTone(String? tier) => switch (tier) {
      'A' => PrBadgeTone.brand,
      'B' => PrBadgeTone.info,
      _ => PrBadgeTone.neutral,
    };

/// Tone for a coverage percentage, matching web's 80/60 thresholds.
PrBadgeTone coverageTone(int pct) => pct >= 80
    ? PrBadgeTone.success
    : pct >= 60
        ? PrBadgeTone.warning
        : PrBadgeTone.danger;

/// Tone for an overdue count — clean, some, or a lot.
PrBadgeTone overdueTone(int count) => count > 5
    ? PrBadgeTone.danger
    : count > 0
        ? PrBadgeTone.warning
        : PrBadgeTone.success;

/// Per-tier coverage *and* call-frequency compliance.
///
/// Mobile previously drew only a visited/universe bar, which answered "did we
/// reach them" but not "often enough" — the question the per-tier targets
/// exist to answer.
class TierCard extends StatelessWidget {
  const TierCard({
    required this.tier,
    required this.data,
    required this.freqTarget,
    super.key,
  });

  final String tier;
  final CoverageTier data;
  final int freqTarget;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final noData = data.visited == 0;
    final met = data.meetsFrequency(freqTarget);

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                PrBadge('Category $tier', tone: tierTone(tier)),
                const Spacer(),
                Text('${data.pct}%',
                    style: AppTextStyles.headingSm.copyWith(fontWeight: FontWeight.w700)),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.full),
              child: LinearProgressIndicator(
                value: data.pct / 100,
                minHeight: 8,
                backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
                valueColor: const AlwaysStoppedAnimation(AppColors.brand500),
              ),
            ),
            const SizedBox(height: 6),
            Text('${data.visited} of ${data.universe} doctors met',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            const SizedBox(height: AppSpacing.sm),
            Container(
              padding: const EdgeInsets.symmetric(
                  horizontal: AppSpacing.sm, vertical: AppSpacing.sm),
              decoration: BoxDecoration(
                color: scheme.onSurface.withValues(alpha: 0.04),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('CALL FREQUENCY',
                            style: AppTextStyles.labelSm.copyWith(
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.8,
                              fontSize: 9,
                              color: scheme.onSurfaceVariant,
                            )),
                        const SizedBox(height: 2),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.baseline,
                          textBaseline: TextBaseline.alphabetic,
                          children: [
                            Text(noData ? '—' : '${data.avgCalls}×',
                                style: AppTextStyles.bodyMd
                                    .copyWith(fontWeight: FontWeight.w700)),
                            const SizedBox(width: 5),
                            Text('/ $freqTarget× target',
                                style: AppTextStyles.labelSm
                                    .copyWith(color: scheme.onSurfaceVariant)),
                          ],
                        ),
                      ],
                    ),
                  ),
                  PrBadge(
                    noData
                        ? 'No data'
                        : met
                            ? 'On track'
                            : 'Below target',
                    tone: noData
                        ? PrBadgeTone.neutral
                        : met
                            ? PrBadgeTone.success
                            : PrBadgeTone.warning,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 6),
            Text('${data.totalCalls} total call${data.totalCalls == 1 ? '' : 's'} this month',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }
}

/// One overdue doctor, with the action web offers on the same row.
class GapTile extends StatelessWidget {
  const GapTile({
    required this.gap,
    required this.onPlanVisit,
    this.dense = false,
    super.key,
  });

  final CoverageGap gap;

  /// Opens visit planning for this doctor. Null hides the action.
  final VoidCallback? onPlanVisit;
  final bool dense;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final days = gap.gapDays ?? 0;
    final severe = days > 30;

    return PrCard(
      accentColor: severe ? AppColors.danger : AppColors.warning,
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(gap.name,
                          style: AppTextStyles.headingSm,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                    ),
                    if (gap.hasOverduePlan) ...[
                      const SizedBox(width: 5),
                      const PrBadge('Overdue plan', tone: PrBadgeTone.warning),
                    ],
                  ],
                ),
                Text(
                  [gap.specialty, gap.city].whereType<String>().join(' · '),
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                if (!dense)
                  Text(
                    gap.lastVisitAt == null
                        ? 'Never visited'
                        : 'Last visit ${_fmtDate(gap.lastVisitAt!)}',
                    style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (gap.tier != null) ...[
                    PrBadge('Category ${gap.tier}', tone: tierTone(gap.tier)),
                    const SizedBox(width: 4),
                  ],
                  PrBadge(gap.gapDays != null ? '${gap.gapDays}d' : '—',
                      tone: severe ? PrBadgeTone.danger : PrBadgeTone.warning),
                ],
              ),
              if (onPlanVisit != null) ...[
                const SizedBox(height: 4),
                TextButton.icon(
                  onPressed: onPlanVisit,
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    foregroundColor:
                        gap.hasOverduePlan ? AppColors.warning : AppColors.brand500,
                  ),
                  icon: Icon(
                      gap.hasOverduePlan
                          ? Icons.event_repeat_outlined
                          : Icons.event_available_outlined,
                      size: 14),
                  // Web relabels the action when a plan already lapsed.
                  label: Text(gap.hasOverduePlan ? 'Reschedule' : 'Plan visit',
                      style: AppTextStyles.labelSm
                          .copyWith(fontWeight: FontWeight.w600)),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  static String _fmtDate(DateTime d) =>
      '${d.day.toString().padLeft(2, '0')} '
      '${const [
        'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
      ][d.month - 1]} ${d.year}';
}
