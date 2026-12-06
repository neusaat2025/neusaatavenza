import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/detailing_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'detailing_screen.dart' show detailingReactionColor, detailingTypeIcon;

/// CLM analytics, mirroring web's console.
///
/// `GET /detailing/analytics` requires effective `detailing: full` access.
/// and mobile never called it — the whole engagement picture was web-only.
class DetailingAnalyticsTab extends ConsumerStatefulWidget {
  const DetailingAnalyticsTab({super.key});

  @override
  ConsumerState<DetailingAnalyticsTab> createState() => _DetailingAnalyticsTabState();
}

class _DetailingAnalyticsTabState extends ConsumerState<DetailingAnalyticsTab> {
  // Web defaults to the current month.
  late DateTime _from = DateTime(DateTime.now().year, DateTime.now().month, 1);
  late DateTime _to = DateTime.now();
  // Reach is the only ordering left; see the note where the chips were.
  static const String _sort = 'sessions';
  int _tab = 0;

  ClmQuery get _query => (from: _from, to: _to, sort: _sort);

  Future<void> _pickDate({required bool isFrom}) async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: isFrom ? _from : _to,
      firstDate: DateTime(now.year - 2),
      lastDate: now,
      selectableDayPredicate:
          isFrom ? null : (day) => !day.isBefore(_from),
    );
    if (picked == null || !mounted) return;
    setState(() {
      if (isFrom) {
        _from = picked;
      } else {
        _to = picked;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(detailingAnalyticsProvider(_query));
    final scheme = Theme.of(context).colorScheme;

    return PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(detailingAnalyticsProvider(_query)),
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [SkeletonCard(height: 118), SkeletonCard(height: 220)],
        ),
        error: (e, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load analytics",
              description: 'Pull down to try again.',
            ),
          ],
        ),
        data: (data) => ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
          children: [
            _dateBar(scheme),
            const SizedBox(height: AppSpacing.md),
            SizedBox(
              height: 118,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  // Session volume and average duration are gone by request:
                  // neither told anyone what to do next, and average view time
                  // is an especially weak proxy for a presentation that may sit
                  // open on a desk. Reach is the figure that drives action.
                  PrKpiCard(
                      label: 'Clients reached',
                      value: '${data.doctorsReached}',
                      icon: Icons.people_alt_outlined,
                      color: AppColors.info),
                  const SizedBox(width: AppSpacing.sm),
                  PrKpiCard(
                      label: 'Assets used',
                      value: '${data.assets.where((a) => a.sessions > 0).length}',
                      icon: Icons.folder_open_outlined,
                      color: AppColors.brand500),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            SegmentedButton<int>(
              segments: const [
                ButtonSegment(value: 0, label: Text('Assets')),
                ButtonSegment(value: 1, label: Text('Reps')),
                ButtonSegment(value: 2, label: Text('Reactions')),
              ],
              selected: {_tab},
              showSelectedIcon: false,
              onSelectionChanged: (s) => setState(() => _tab = s.first),
            ),
            const SizedBox(height: AppSpacing.md),
            switch (_tab) {
              1 => _reps(data, scheme),
              2 => _reactions(data, scheme),
              _ => _assets(data, scheme),
            },
          ],
        ),
      ),
    );
  }

  Widget _dateBar(ColorScheme scheme) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => _pickDate(isFrom: true),
                    icon: const Icon(Icons.event_outlined, size: 15),
                    label: Text(DateFormat('d MMM').format(_from),
                        style: AppTextStyles.labelSm),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => _pickDate(isFrom: false),
                    icon: const Icon(Icons.event_outlined, size: 15),
                    label: Text(DateFormat('d MMM').format(_to),
                        style: AppTextStyles.labelSm),
                  ),
                ),
              ],
            ),
            // The sort control offered "Sessions" and "Avg time" — the two
            // measures just removed. Ordering by reach is the only one left, so
            // it is applied rather than offered.
          ],
        ),
      );

  Widget _assets(ClmAnalytics data, ColorScheme scheme) {
    if (data.assets.isEmpty) {
      return _empty('No assets in this period.', scheme);
    }
    final max = data.assets
        .map((a) => a.sessions)
        .fold<int>(1, (m, v) => v > m ? v : m);
    return Column(
      children: [
        for (final a in data.assets)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: PrCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Icon(detailingTypeIcon(a.type),
                          size: 16, color: scheme.onSurfaceVariant),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(a.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.bodySm
                                .copyWith(fontWeight: FontWeight.w600)),
                      ),
                      Text('${a.sessions}',
                          style: AppTextStyles.bodySm
                              .copyWith(fontWeight: FontWeight.w700)),
                    ],
                  ),
                  const SizedBox(height: 6),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(AppRadius.full),
                    child: LinearProgressIndicator(
                      value: a.sessions / max,
                      minHeight: 6,
                      backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
                      valueColor: const AlwaysStoppedAnimation(AppColors.brand500),
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text('${a.sessions} presentation${a.sessions == 1 ? '' : 's'}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _reps(ClmAnalytics data, ColorScheme scheme) {
    if (data.repBreakdown.isEmpty) {
      return _empty('No rep activity in this period.', scheme);
    }
    return Column(
      children: [
        for (final r in data.repBreakdown)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: PrCard(
              child: Row(
                children: [
                  Expanded(
                    child: Text(r.repName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.bodySm
                            .copyWith(fontWeight: FontWeight.w600)),
                  ),
                  Text('${r.sessions} presentation${r.sessions == 1 ? '' : 's'}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _reactions(ClmAnalytics data, ColorScheme scheme) {
    if (data.reactionBreakdown.isEmpty) {
      return _empty('No reaction data in this period.', scheme);
    }
    final total = data.reactionBreakdown.fold<int>(0, (s, r) => s + r.count);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final r in data.reactionBreakdown)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: PrCard(
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                    decoration: BoxDecoration(
                      color: detailingReactionColor(r.reaction).withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Text(r.reaction,
                        style: AppTextStyles.labelSm
                            .copyWith(color: detailingReactionColor(r.reaction))),
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(AppRadius.full),
                      child: LinearProgressIndicator(
                        value: total == 0 ? 0 : r.count / total,
                        minHeight: 6,
                        backgroundColor: detailingReactionColor(r.reaction)
                            .withValues(alpha: 0.12),
                        valueColor: AlwaysStoppedAnimation(
                            detailingReactionColor(r.reaction)),
                      ),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Text('${r.count}',
                      style:
                          AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
                ],
              ),
            ),
          ),
        Text('$total total reactions recorded',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
      ],
    );
  }

  Widget _empty(String message, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
        child: Text(message,
            textAlign: TextAlign.center,
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
      );
}
