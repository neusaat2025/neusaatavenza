import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/rcpa_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'rcpa_detail_sheet.dart';
import 'rcpa_filters_sheet.dart';
import 'rcpa_form_sheet.dart';

/// Web's thresholds: 30+ is a displacement target, 10+ worth watching.
Color rcpaQtyColor(int qty) {
  if (qty >= 30) return AppColors.danger;
  if (qty >= 10) return AppColors.warning;
  return AppColors.textMutedLight;
}

PrBadgeTone rcpaQtyTone(int qty) {
  if (qty >= 30) return PrBadgeTone.danger;
  if (qty >= 10) return PrBadgeTone.warning;
  return PrBadgeTone.neutral;
}

class RcpaScreen extends ConsumerStatefulWidget {
  const RcpaScreen({super.key});

  @override
  ConsumerState<RcpaScreen> createState() => _RcpaScreenState();
}

class _RcpaScreenState extends ConsumerState<RcpaScreen> {
  RcpaFilters _filters = const RcpaFilters();
  int _page = 1;

  RcpaQuery get _query => (
        doctorId: _filters.doctorId,
        brand: _filters.brand,
        company: _filters.company,
        minRx: _filters.minRx,
        maxRx: _filters.maxRx,
        q: _filters.q,
        territoryId: _filters.territoryId,
        page: _page,
      );

  void _refresh() => ref.invalidate(rcpaPageProvider(_query));

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _openFilters() async {
    final result = await showAdaptiveSheet<RcpaFilters>(
      context: context,
      builder: (_) => RcpaFiltersSheet(initial: _filters),
    );
    if (result == null || !mounted) return;
    setState(() {
      _filters = result;
      _page = 1;
    });
  }

  Future<void> _add() async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      // Guarded sheet: a drag would pop past its discard prompt.
      enableDrag: false,
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.94),
      builder: (_) => const RcpaFormSheet(),
    );
    if (saved == true && mounted) {
      _refresh();
      showAppSnack(context, 'RCPA entry saved');
    }
  }

  Future<void> _openDetail(RcpaEntry entry) async {
    final changed = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      // Guarded sheet: a drag would pop past its discard prompt.
      enableDrag: false,
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.94),
      builder: (_) => RcpaDetailSheet(entry: entry),
    );
    if (changed == true && mounted) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(rcpaPageProvider(_query));

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _add,
        icon: const Icon(Icons.add),
        label: const Text('New entry'),
      ),
      body: PrRefreshIndicator(
        onRefresh: () async => _refresh(),
        child: async.when(
          loading: () => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: const [
              SkeletonCard(height: 118),
              SizedBox(height: AppSpacing.md),
              SkeletonCard(),
              SkeletonCard(),
            ],
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load RCPA",
                description: _reason(e, 'Pull down to try again.'),
                action: OutlinedButton(onPressed: _refresh, child: const Text('Retry')),
              ),
            ],
          ),
          data: (pageData) => ListView(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
            children: [
              _summary(pageData.summary),
              const SizedBox(height: AppSpacing.md),
              _filterBar(pageData),
              const SizedBox(height: AppSpacing.md),
              if (pageData.items.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xl),
                  child: EmptyStateView(
                    icon: Icons.insights_outlined,
                    title: 'No RCPA entries',
                    description: _filters.isActive
                        ? 'No entries match your filters.'
                        : 'Log competitor prescriptions to surface displacement opportunities.',
                    action: _filters.isActive
                        ? OutlinedButton(
                            onPressed: () => setState(() {
                              _filters = const RcpaFilters();
                              _page = 1;
                            }),
                            child: const Text('Clear filters'),
                          )
                        : OutlinedButton(
                            onPressed: _add, child: const Text('Add first entry')),
                  ),
                )
              else
                for (var i = 0; i < pageData.items.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _RcpaCard(
                      entry: pageData.items[i],
                      onTap: () => _openDetail(pageData.items[i]),
                    ).animate(delay: (i.clamp(0, 12) * 35).ms).fadeIn(duration: 200.ms),
                  ),
              if (pageData.totalPages > 1) _pager(pageData),
            ],
          ),
        ),
      ),
    );
  }

  /// Tenant-wide rollup from the server.
  ///
  /// This used to be summed from whatever rows were loaded, so the headline
  /// figure only ever covered the first page and understated the real total.
  Widget _summary(RcpaSummary summary) {
    final top = summary.topCompetitors;
    return SizedBox(
      height: 118,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: [
          PrKpiCard(
            label: 'Competitor Rx / month',
            value: NumberFormat.decimalPattern('en_IN').format(summary.totalRxPerMonth),
            icon: Icons.trending_up,
            color: AppColors.danger,
          ),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
            label: 'Doctors with competitors',
            value: '${summary.doctorsWithCompetitors}',
            icon: Icons.people_alt_outlined,
            color: AppColors.warning,
          ),
          // Web shows the top two by Rx volume.
          for (final c in top.take(2)) ...[
            const SizedBox(width: AppSpacing.sm),
            PrKpiCard(
              label: c.company,
              value: '${c.rxPerMonth}',
              icon: Icons.business_outlined,
              color: AppColors.brand500,
              trend: 'Rx / month',
            ),
          ],
        ],
      ),
    );
  }

  Widget _filterBar(RcpaPage pageData) {
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        Expanded(
          child: OutlinedButton.icon(
            onPressed: _openFilters,
            icon: const Icon(Icons.tune, size: 18),
            label: Text(_filters.activeCount == 0
                ? 'Filters'
                : 'Filters · ${_filters.activeCount}'),
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        if (_filters.isActive)
          TextButton.icon(
            onPressed: () => setState(() {
              _filters = const RcpaFilters();
              _page = 1;
            }),
            style: TextButton.styleFrom(foregroundColor: AppColors.danger),
            icon: const Icon(Icons.close, size: 15),
            label: const Text('Clear'),
          )
        else
          Text('${pageData.total} entries',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
      ],
    );
  }

  Widget _pager(RcpaPage pageData) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.md),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton(
            tooltip: 'Previous page',
            icon: const Icon(Icons.chevron_left),
            onPressed: pageData.page <= 1 ? null : () => setState(() => _page -= 1),
          ),
          Text('${pageData.page} / ${pageData.totalPages} · ${pageData.total} entries',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          IconButton(
            tooltip: 'Next page',
            icon: const Icon(Icons.chevron_right),
            onPressed: !pageData.hasMore ? null : () => setState(() => _page += 1),
          ),
        ],
      ),
    );
  }
}

class _RcpaCard extends StatelessWidget {
  const _RcpaCard({required this.entry, required this.onTap});
  final RcpaEntry entry;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: rcpaQtyColor(entry.qtyPerMonth),
      onTap: onTap,
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(entry.brand,
                          style: AppTextStyles.headingSm,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                    ),
                    if (entry.isOwn) ...[
                      const SizedBox(width: 5),
                      const PrBadge('Ours', tone: PrBadgeTone.brand),
                    ],
                  ],
                ),
                Text(entry.company,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(Icons.person_outline, size: 13, color: scheme.onSurfaceVariant),
                    const SizedBox(width: 3),
                    Flexible(
                      child: Text(entry.doctorName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant)),
                    ),
                    if (entry.chemistName != null) ...[
                      const SizedBox(width: AppSpacing.sm),
                      Icon(Icons.storefront_outlined,
                          size: 13, color: scheme.onSurfaceVariant),
                      const SizedBox(width: 3),
                      Flexible(
                        child: Text(entry.chemistName!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant)),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 2),
                Text(DateFormat('d MMM yyyy').format(entry.date),
                    style:
                        AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          PrBadge('${entry.qtyPerMonth} Rx/mo', tone: rcpaQtyTone(entry.qtyPerMonth)),
        ],
      ),
    );
  }
}
