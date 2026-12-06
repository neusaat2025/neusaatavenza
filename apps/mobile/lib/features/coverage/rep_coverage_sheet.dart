import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/coverage_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/skeleton.dart';
import 'coverage_widgets.dart';

/// What the sheet asks the caller to do after it closes.
enum RepSheetAction { editTargets }

/// A manager's drill-in on one rep's coverage.
///
/// `/coverage/rep/:id` and `/coverage/rep/:id/gaps` have always been there;
/// mobile called neither, so a manager could not see any individual's
/// scorecard or overdue list on a phone.
class RepCoverageSheet extends ConsumerWidget {
  const RepCoverageSheet({
    required this.repId,
    required this.repName,
    required this.month,
    required this.onPlanVisit,
    super.key,
  });

  final String repId;
  final String repName;
  final String month;

  /// Opens visit planning for a doctor id.
  final void Function(String doctorId) onPlanVisit;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final query = (repId: repId, month: month);
    final detail = ref.watch(repCoverageProvider(query));
    final gaps = ref.watch(repCoverageGapsProvider(query));

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.track_changes_outlined,
                    size: 18, color: AppColors.brand500),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(repName,
                          style: AppTextStyles.headingMd,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                      Text('Coverage · ${formatCoverageMonth(month)}',
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant)),
                    ],
                  ),
                ),
                detail.maybeWhen(
                  data: (d) => PrBadge('${d.metrics.coveragePct}%',
                      tone: coverageTone(d.metrics.coveragePct)),
                  orElse: () => const SizedBox.shrink(),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            Flexible(
              child: SingleChildScrollView(
                child: detail.when(
                  loading: () => const Column(children: [
                    SkeletonCard(height: 72),
                    SizedBox(height: AppSpacing.sm),
                    SkeletonCard(height: 120),
                  ]),
                  error: (e, _) => Padding(
                    padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                    child: Text("Couldn't load this rep's coverage.",
                        textAlign: TextAlign.center,
                        style: AppTextStyles.bodySm
                            .copyWith(color: scheme.onSurfaceVariant)),
                  ),
                  data: (d) => Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          _stat(context, 'Doctors met',
                              '${d.metrics.visited}/${d.metrics.universe}'),
                          const SizedBox(width: AppSpacing.sm),
                          _stat(context, 'Calls', '${d.metrics.totalCalls}'),
                          const SizedBox(width: AppSpacing.sm),
                          _stat(context, 'Missed', '${d.metrics.missedCount}'),
                        ],
                      ),
                      const SizedBox(height: AppSpacing.lg),
                      Text('BY TIER',
                          style: AppTextStyles.labelSm.copyWith(
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.2,
                            color: scheme.onSurfaceVariant,
                          )),
                      const SizedBox(height: AppSpacing.sm),
                      for (final t in const ['A', 'B', 'C'])
                        TierCard(
                          tier: t,
                          data: d.metrics.tier(t),
                          freqTarget: d.plan.freqFor(t),
                        ),
                      const SizedBox(height: AppSpacing.sm),
                      _gapsSection(context, gaps, scheme),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: PrButton('Close',
                      variant: PrButtonVariant.ghost,
                      onPressed: () => Navigator.of(context).pop()),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton(
                    'Edit targets',
                    variant: PrButtonVariant.secondary,
                    icon: const Icon(Icons.tune, size: 16),
                    onPressed: detail.hasValue
                        ? () => Navigator.of(context).pop(RepSheetAction.editTargets)
                        : null,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _gapsSection(
      BuildContext context, AsyncValue<List<CoverageGap>> gaps, ColorScheme scheme) {
    return gaps.when(
      loading: () => const SkeletonCard(height: 64),
      error: (e, _) => Text('Could not load overdue doctors.',
          style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
      data: (items) {
        if (items.isEmpty) {
          return Text('All doctors met this month.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant));
        }
        // Web caps the drawer list at 10 and counts the rest.
        final shown = items.take(10).toList();
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('OVERDUE DOCTORS (${items.length})',
                style: AppTextStyles.labelSm.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                  color: scheme.onSurfaceVariant,
                )),
            const SizedBox(height: AppSpacing.sm),
            for (final g in shown)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: GapTile(
                  gap: g,
                  dense: true,
                  onPlanVisit: () {
                    Navigator.of(context).pop();
                    onPlanVisit(g.doctorId);
                  },
                ),
              ),
            if (items.length > shown.length)
              Text('+${items.length - shown.length} more overdue',
                  textAlign: TextAlign.center,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          ],
        );
      },
    );
  }

  Widget _stat(BuildContext context, String label, String value) {
    final scheme = Theme.of(context).colorScheme;
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Column(
          children: [
            Text(value, style: AppTextStyles.headingMd),
            const SizedBox(height: 2),
            Text(label,
                textAlign: TextAlign.center,
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }
}

/// "August 2026" from `2026-08`; empty means the current month.
String formatCoverageMonth(String month) {
  final source = month.isEmpty ? DateTime.now() : DateTime.tryParse('$month-01');
  if (source == null) return month;
  const names = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return '${names[source.month - 1]} ${source.year}';
}
