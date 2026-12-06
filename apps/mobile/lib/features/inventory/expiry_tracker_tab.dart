import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/inventory_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'inventory_screen.dart';

/// Read-only. Excel export intentionally not ported — see
/// `inventory_screen.dart`'s module-level note.
class ExpiryTrackerTab extends ConsumerStatefulWidget {
  const ExpiryTrackerTab({super.key});

  @override
  ConsumerState<ExpiryTrackerTab> createState() => _ExpiryTrackerTabState();
}

class _ExpiryTrackerTabState extends ConsumerState<ExpiryTrackerTab>
    with AutomaticKeepAliveClientMixin {
  int _days = 90;

  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final result = ref.watch(expiryTrackerProvider(_days));

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              result.whenOrNull(
                    data: (items) {
                      final critical = items.where((i) => i.daysLeft <= 30).length;
                      if (critical == 0) return null;
                      return Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                        child: Container(
                          padding: const EdgeInsets.all(AppSpacing.sm),
                          decoration: BoxDecoration(
                            color: AppColors.danger.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(AppRadius.sm),
                          ),
                          child: Row(
                            children: [
                              const Icon(Icons.warning_amber_rounded, size: 16, color: AppColors.danger),
                              const SizedBox(width: AppSpacing.xs),
                              Expanded(
                                child: Text(
                                  '$critical batch${critical == 1 ? '' : 'es'} expiring within 30 days — '
                                  'consider push-schemes or return to supplier.',
                                  style: AppTextStyles.bodySm.copyWith(color: AppColors.danger),
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ) ??
                  const SizedBox.shrink(),
              Row(
                children: [
                  Text('Show expiring within:', style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
              ),
              const SizedBox(height: 4),
              PrFilterChips<int>(
                scrollable: false,
                options: [for (final d in expiryWindowOptions) PrFilterOption(value: d, label: '${d}d')],
                selected: _days,
                onSelected: (v) => setState(() => _days = v ?? 90),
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
              title: 'Could not load the expiry tracker',
              description: 'Check your connection and try again.',
            ),
            data: (items) {
              if (items.isEmpty) {
                return EmptyStateView(
                  icon: Icons.inventory_2_outlined,
                  title: 'No batches expiring within $_days days',
                  description: 'Healthy inventory — no near-expiry batches at this threshold.',
                );
              }
              return PrRefreshIndicator(
                onRefresh: () async => ref.invalidate(expiryTrackerProvider(_days)),
                child: ListView.separated(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                  itemCount: items.length,
                  separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                  itemBuilder: (context, i) {
                    final b = items[i];
                    return PrCard(
                      accentColor: b.severity == 'critical' ? AppColors.danger : null,
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(b.productName, style: AppTextStyles.headingSm),
                                if (b.productCategory != null)
                                  Text(b.productCategory!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                                Text(b.batchNo,
                                    style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace')),
                                Text('Exp ${shortDateFmt.format(b.expiryDate)} · ${b.units.quantity(b.availableQty)} available',
                                    style: AppTextStyles.labelSm.copyWith(color: muted)),
                              ],
                            ),
                          ),
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              Text(
                                '${b.daysLeft}d',
                                style: AppTextStyles.headingSm.copyWith(
                                  color: b.daysLeft <= 30 ? AppColors.danger : AppColors.warning,
                                ),
                              ),
                              const SizedBox(height: 2),
                              PrBadge(b.severity, tone: _severityTone(b.severity)),
                            ],
                          ),
                        ],
                      ),
                    );
                  },
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  PrBadgeTone _severityTone(String severity) => switch (severity) {
        'critical' => PrBadgeTone.danger,
        'warning' => PrBadgeTone.warning,
        _ => PrBadgeTone.info,
      };
}
