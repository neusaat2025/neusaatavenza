import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/inventory_api.dart';
import '../../core/api/stockists_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/skeleton.dart';
import 'inventory_screen.dart';

/// Read-only — updated when a primary order dispatches. No create/edit/delete
/// on either platform.
class StockistInventoryTab extends ConsumerStatefulWidget {
  const StockistInventoryTab({super.key});

  @override
  ConsumerState<StockistInventoryTab> createState() => _StockistInventoryTabState();
}

class _StockistInventoryTabState extends ConsumerState<StockistInventoryTab>
    with AutomaticKeepAliveClientMixin {
  String _query = '';
  String? _stockistId;
  String? _productFilter;

  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final filter = StockistInventoryFilter(
      q: _query.isEmpty ? null : _query,
      stockistId: _stockistId,
    );
    final result = ref.watch(stockistInventoryProvider(filter));
    final stockists = ref.watch(stockistOptionsProvider).valueOrNull ?? const <StockistOption>[];

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
          child: Container(
            padding: const EdgeInsets.all(AppSpacing.sm),
            decoration: BoxDecoration(
              color: AppColors.info.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Text(
              'Stockist inventory is updated when a primary order is dispatched. '
              'Used to track distributor pipeline and avoid channel loading.',
              style: AppTextStyles.bodySm.copyWith(color: muted),
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              PrSearchField(
                hintText: 'Search…',
                recentKey: 'inventory_stockist',
                initialValue: _query,
                onChanged: (v) => setState(() => _query = v),
              ),
              const SizedBox(height: AppSpacing.sm),
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      isExpanded: true,
                      initialValue: _stockistId,
                      decoration: const InputDecoration(labelText: 'Stockist', isDense: true),
                      items: [
                        const DropdownMenuItem(value: null, child: Text('All stockists')),
                        for (final s in stockists) DropdownMenuItem(value: s.id, child: Text(s.label, overflow: TextOverflow.ellipsis)),
                      ],
                      onChanged: (v) => setState(() => _stockistId = v),
                    ),
                  ),
                ],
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
              title: 'Could not load stockist inventory',
              description: 'Check your connection and try again.',
            ),
            data: (all) {
              // Product filter is client-side, matching web — its options are
              // derived from the currently loaded items, not a separate call.
              final products = {for (final i in all) i.productName}.toList()..sort();
              final items = _productFilter == null
                  ? all
                  : all.where((i) => i.productName == _productFilter).toList();

              return Column(
                children: [
                  if (products.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
                      child: DropdownButtonFormField<String>(
                        isExpanded: true,
                        initialValue: _productFilter,
                        decoration: const InputDecoration(labelText: 'Product', isDense: true),
                        items: [
                          const DropdownMenuItem(value: null, child: Text('All products')),
                          for (final p in products) DropdownMenuItem(value: p, child: Text(p, overflow: TextOverflow.ellipsis)),
                        ],
                        onChanged: (v) => setState(() => _productFilter = v),
                      ),
                    ),
                  Expanded(
                    child: items.isEmpty
                        ? const EmptyStateView(
                            icon: Icons.warehouse_outlined,
                            title: 'No stockist inventory',
                            description: 'Dispatch a primary order to transfer company stock to a stockist.',
                          )
                        : PrRefreshIndicator(
                            onRefresh: () async => ref.invalidate(stockistInventoryProvider(filter)),
                            child: ListView.separated(
                              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                              itemCount: items.length,
                              separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                              itemBuilder: (context, i) {
                                final item = items[i];
                                return PrCard(
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(item.stockistName, style: AppTextStyles.headingSm),
                                            if (item.stockistCity != null)
                                              Text(item.stockistCity!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                                            const SizedBox(height: 2),
                                            Text(item.productName, style: AppTextStyles.bodyMd),
                                            Wrap(
                                              spacing: AppSpacing.sm,
                                              children: [
                                                if (item.productCategory != null)
                                                  Text(item.productCategory!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                                                if (item.batchNo != null)
                                                  Text(item.batchNo!, style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace')),
                                                if (item.batchExpiry != null)
                                                  Text('exp ${shortDateFmt.format(item.batchExpiry!)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                                              ],
                                            ),
                                          ],
                                        ),
                                      ),
                                      Text(item.units.quantity(item.quantity), style: AppTextStyles.headingMd),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ),
                  ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}
