import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/inventory_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/skeleton.dart';
import 'inventory_screen.dart';

/// Shelf counts MRs record during field visits. The only write action here is
/// inline quantity edit — matches web exactly, which offers no create/delete,
/// only the "Update" link per row.
class ChemistInventoryTab extends ConsumerStatefulWidget {
  const ChemistInventoryTab({super.key});

  @override
  ConsumerState<ChemistInventoryTab> createState() => _ChemistInventoryTabState();
}

class _ChemistInventoryTabState extends ConsumerState<ChemistInventoryTab>
    with AutomaticKeepAliveClientMixin {
  String _query = '';
  String? _editingId;
  final _editController = TextEditingController();

  @override
  bool get wantKeepAlive => true;

  @override
  void dispose() {
    _editController.dispose();
    super.dispose();
  }

  Future<void> _confirmEdit(ChemistInventoryItem item) async {
    final quantity = int.tryParse(_editController.text);
    if (quantity == null || quantity < 0) return;
    try {
      final ok = await ref.read(inventoryApiProvider).updateChemistQuantity(
            unitVersion: item.units.version,
            chemistId: item.chemistId,
            productId: item.productId,
            quantity: quantity,
          );
      if (!mounted) return;
      setState(() => _editingId = null);
      showAppSnack(context, ok ? 'Shelf count updated' : 'Could not update the count.', error: !ok);
      ref.invalidate(chemistInventoryProvider);
    } on DioException catch (_) {
      if (!mounted) return;
      showAppSnack(context, 'Could not update the count.', error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final result = ref.watch(chemistInventoryProvider);

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
          child: result.whenOrNull(
                data: (all) {
                  final zeroCount = all.where((i) => i.isStockout).length;
                  return Container(
                    padding: const EdgeInsets.all(AppSpacing.sm),
                    decoration: BoxDecoration(
                      color: AppColors.info.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Text.rich(
                      TextSpan(
                        children: [
                          TextSpan(
                            text: 'Chemist inventory is what MRs count during field visits — units '
                                'on shelf. Low count = opportunity to push a secondary order from the '
                                'stockist.',
                            style: AppTextStyles.bodySm.copyWith(color: muted),
                          ),
                          if (zeroCount > 0)
                            TextSpan(
                              text: ' $zeroCount stockout${zeroCount == 1 ? '' : 's'} detected — push secondary orders.',
                              style: AppTextStyles.bodySm.copyWith(color: AppColors.danger, fontWeight: FontWeight.w700),
                            ),
                        ],
                      ),
                    ),
                  );
                },
              ) ??
              const SizedBox.shrink(),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
          child: PrSearchField(
            hintText: 'Filter by chemist or product…',
            recentKey: 'inventory_chemist',
            initialValue: _query,
            onChanged: (v) => setState(() => _query = v),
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
              title: 'Could not load chemist inventory',
              description: 'Check your connection and try again.',
            ),
            data: (all) {
              final query = _query.trim().toLowerCase();
              final items = query.isEmpty
                  ? all
                  : all
                      .where((i) =>
                          i.chemistName.toLowerCase().contains(query) ||
                          i.productName.toLowerCase().contains(query))
                      .toList();

              if (items.isEmpty) {
                return const EmptyStateView(
                  icon: Icons.medication_outlined,
                  title: 'No shelf counts',
                  description: 'MRs count units during visits and update via mobile app.',
                );
              }

              return PrRefreshIndicator(
                onRefresh: () async => ref.invalidate(chemistInventoryProvider),
                child: ListView.separated(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                  itemCount: items.length,
                  separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                  itemBuilder: (context, i) {
                    final item = items[i];
                    final editing = _editingId == item.id;
                    return PrCard(
                      accentColor: item.isStockout ? AppColors.danger : null,
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(item.chemistName, style: AppTextStyles.headingSm),
                                if (item.chemistCity != null)
                                  Text(item.chemistCity!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                                const SizedBox(height: 2),
                                Text(item.productName, style: AppTextStyles.bodyMd),
                                if (item.note != null && item.note!.isNotEmpty)
                                  Text(item.note!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                                Text('Updated ${shortDateFmt.format(item.updatedAt)}',
                                    style: AppTextStyles.labelSm.copyWith(color: muted, fontSize: 10)),
                              ],
                            ),
                          ),
                          if (editing)
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                SizedBox(
                                  width: 64,
                                  child: TextField(
                                    controller: _editController,
                                    autofocus: true,
                                    keyboardType: TextInputType.number,
                                    textAlign: TextAlign.center,
                                    decoration: const InputDecoration(isDense: true),
                                  ),
                                ),
                                IconButton(
                                  icon: const Icon(Icons.check, color: AppColors.success),
                                  onPressed: () => _confirmEdit(item),
                                ),
                                IconButton(
                                  icon: Icon(Icons.close, color: muted),
                                  onPressed: () => setState(() => _editingId = null),
                                ),
                              ],
                            )
                          else
                            Column(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(item.units.quantity(item.quantity),
                                        style: AppTextStyles.headingMd.copyWith(
                                          color: item.isStockout ? AppColors.danger : null,
                                        )),
                                    if (item.isStockout) ...[
                                      const SizedBox(width: 4),
                                      const PrBadge('Stockout', tone: PrBadgeTone.danger),
                                    ],
                                  ],
                                ),
                                TextButton(
                                  style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(0, 24)),
                                  onPressed: () => setState(() {
                                    _editingId = item.id;
                                    _editController.text = item.quantity.toString();
                                  }),
                                  child: const Text('Update'),
                                ),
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
}
