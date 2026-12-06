import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/inventory_api.dart';
import '../../core/api/products_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/batches_api.dart';
import '../../core/api/samples_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/product_form_sheet.dart';
import '../../shared/widgets/skeleton.dart';
import 'inventory_screen.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
enum _SortOrder {
  name('Name A→Z'),
  stockAsc('Stock: Low first'),
  stockDesc('Stock: High first'),
  valueDesc('Value: High first');

  const _SortOrder(this.label);
  final String label;
}

/// Company Stock — products with an expandable batch breakdown per card.
///
/// Writing (Add/Edit/Delete product, GRN, Adjust) is admin-only server-side
/// (`requireRole(["admin","super_admin"])`); the actions are hidden rather
/// than offered-then-403'd, consistent with every other write action in this
/// app. Web shows them unconditionally and lets the API reject — mobile's
/// established convention (Stockists, Schemes, Orders) is to gate on the
/// permission instead, so that's what this does too.
class CompanyStockTab extends ConsumerStatefulWidget {
  const CompanyStockTab({this.lowStockOnly = false, super.key});
  final bool lowStockOnly;

  @override
  ConsumerState<CompanyStockTab> createState() => _CompanyStockTabState();
}

class _CompanyStockTabState extends ConsumerState<CompanyStockTab>
    with AutomaticKeepAliveClientMixin {
  String _query = '';
  String? _categoryFilter;
  _SortOrder _sort = _SortOrder.name;
  late bool _lowStockOnly = widget.lowStockOnly;
  final _expanded = <String>{};

  @override
  bool get wantKeepAlive => true;

  bool get _canManage {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('inventory', AccessLevel.full);
  }

  List<CompanyStockItem> _apply(List<CompanyStockItem> all) {
    var items = all;
    if (_categoryFilter != null) {
      items = items.where((p) => p.category == _categoryFilter).toList();
    }
    if (_lowStockOnly) {
      items = items.where((p) => p.isLow).toList();
    }
    final query = _query.trim().toLowerCase();
    if (query.isNotEmpty) {
      items = items
          .where((p) => p.name.toLowerCase().contains(query) || p.category.toLowerCase().contains(query))
          .toList();
    }
    final sorted = [...items];
    switch (_sort) {
      case _SortOrder.name:
        sorted.sort((a, b) => a.name.compareTo(b.name));
      case _SortOrder.stockAsc:
        sorted.sort((a, b) => a.stock.compareTo(b.stock));
      case _SortOrder.stockDesc:
        sorted.sort((a, b) => b.stock.compareTo(a.stock));
      case _SortOrder.valueDesc:
        sorted.sort((a, b) => b.stockValue.compareTo(a.stockValue));
    }
    return sorted;
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final company = ref.watch(companyStockProvider);
    final canManage = _canManage;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return company.when(
      loading: () => const _LoadingSkeleton(),
      error: (error, _) => EmptyStateView(
        icon: Icons.cloud_off_outlined,
        title: 'Could not load company stock',
        description: error is DioException && error.response?.statusCode == 403
            ? 'Your role does not have access to inventory.'
            : 'Check your connection and try again.',
      ),
      data: (all) {
        final lowStockCount = all.where((p) => p.isLow).length;
        final categories = {for (final p in all) if (p.category.isNotEmpty) p.category}.toList()..sort();
        final items = _apply(all);
        final totalUnits = ProductUnits.summary(all.map((p)=>(quantity:p.stock,units:p.units)));
        final totalValue = all.fold<double>(0, (s, p) => s + p.stockValue);

        return Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              child: Row(
                children: [
                  Icon(Icons.inventory_2_outlined, size: 14, color: muted),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      '$totalUnits · ${all.length} SKUs · ${currencyFmt.format(totalValue)} value',
                      style: AppTextStyles.labelSm.copyWith(color: muted),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 0),
              child: Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.sm,
                children: [
                  if (canManage && all.isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: () => _openGrn(),
                      icon: const Icon(Icons.add_box_outlined, size: 16),
                      label: const Text('Receive Stock (GRN)'),
                    ),
                  if (canManage)
                    OutlinedButton.icon(
                      onPressed: () => _openProductForm(),
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text('Add Product'),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  PrSearchField(
                    hintText: 'Filter by name or category…',
                    recentKey: 'inventory_company',
                    initialValue: _query,
                    onChanged: (v) => setState(() => _query = v),
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        PrFilterChips<String>(
                          scrollable: false,
                          options: [
                            const PrFilterOption(value: null, label: 'All categories'),
                            for (final c in categories) PrFilterOption(value: c, label: c),
                          ],
                          selected: _categoryFilter,
                          onSelected: (v) => setState(() => _categoryFilter = v),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        _SortMenu(value: _sort, onChanged: (v) => setState(() => _sort = v)),
                        if (lowStockCount > 0) ...[
                          const SizedBox(width: AppSpacing.sm),
                          FilterChip(
                            avatar: const Icon(Icons.warning_amber_rounded, size: 14),
                            label: Text('Low stock only ($lowStockCount)'),
                            selected: _lowStockOnly,
                            onSelected: (v) => setState(() => _lowStockOnly = v),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: items.isEmpty
                  ? EmptyStateView(
                      icon: Icons.inventory_2_outlined,
                      title: all.isEmpty ? 'No products yet' : 'No matching products',
                      description: all.isEmpty
                          ? 'Tap Add Product to get started.'
                          : 'No products match the current filters.',
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                      itemCount: items.length,
                      separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                      itemBuilder: (context, i) => _ProductCard(
                        item: items[i],
                        canManage: canManage,
                        expanded: _expanded.contains(items[i].id),
                        onToggleExpand: () => setState(() {
                          if (!_expanded.add(items[i].id)) _expanded.remove(items[i].id);
                        }),
                        onGrn: () => _openGrn(productId: items[i].id),
                        onAdjust: () => _openAdjust(items[i]),
                        onEdit: () => _openProductForm(item: items[i]),
                        onDelete: () => _confirmDelete(items[i]),
                      ),
                    ),
            ),
          ],
        );
      },
    );
  }

  void _refresh() {
    ref.invalidate(companyStockProvider);
    ref.invalidate(managedProductsProvider);
    ref.invalidate(batchListProvider);
    ref.invalidate(sampleInventoryProvider);
  }

  Future<void> _openGrn({String? productId}) async {
    final saved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _GrnSheet(defaultProductId: productId),
    );
    if (saved == true) _refresh();
  }

  Future<void> _openAdjust(CompanyStockItem item) async {
    final saved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _AdjustStockSheet(item: item),
    );
    if (saved == true) _refresh();
  }

  Future<void> _openProductForm({CompanyStockItem? item}) async {
    ProductFormSeed? seed;
    if (item != null) {
      try {
        final products = await ref.read(managedProductsProvider.future);
        final managed = products.where((product) => product.id == item.id).firstOrNull;
        if (managed == null) {
          if (mounted) showAppSnack(context, 'Product details are no longer available. Refresh and try again.', error: true);
          return;
        }
        seed = ProductFormSeed.fromManaged(managed);
      } catch (error) {
        if (mounted) showAppSnack(context, 'Could not load the complete Product Master record.', error: true);
        return;
      }
    }
    if (!mounted) return;
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => ProductFormSheet(
        existing: seed,
      ),
    );
    if (saved == true) _refresh();
  }

  Future<void> _confirmDelete(CompanyStockItem item) async {
    String? error;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Delete Product'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: const Text(
                  'This action cannot be undone. Deletion is blocked if the product has '
                  'linked orders, batches, or sample records. If blocked, use Adjust Stock '
                  'to write stock to zero instead.',
                  style: TextStyle(fontSize: 12),
                ),
              ),
              const SizedBox(height: AppSpacing.sm),
              Text('Delete ${item.name} (${item.category})?'),
              if (error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(error!, style: const TextStyle(color: AppColors.danger, fontSize: 12)),
              ],
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
              onPressed: () async {
                try {
                  final ok = await ref.read(productsApiProvider).delete(item.id);
                  if (ok && ctx.mounted) {
                    Navigator.of(ctx).pop(true);
                  } else {
                    setDialogState(() => error = 'Delete failed — product may have linked records.');
                  }
                } on DioException catch (e) {
                  final message = e.response?.data is Map ? (e.response!.data as Map)['error']?.toString() : null;
                  setDialogState(() => error = message ?? 'Delete failed — product may have linked records.');
                }
              },
              child: const Text('Delete Product'),
            ),
          ],
        ),
      ),
    );
    if (confirmed == true && mounted) {
      showAppSnack(context, 'Product deleted');
      _refresh();
    }
  }
}

class _LoadingSkeleton extends StatelessWidget {
  const _LoadingSkeleton();
  @override
  Widget build(BuildContext context) => const Padding(
        padding: EdgeInsets.all(AppSpacing.lg),
        child: Column(children: [
          SkeletonCard(height: 80),
          SizedBox(height: AppSpacing.sm),
          SkeletonCard(height: 80),
          SizedBox(height: AppSpacing.sm),
          SkeletonCard(height: 80),
        ]),
      );
}

class _SortMenu extends StatelessWidget {
  const _SortMenu({required this.value, required this.onChanged});
  final _SortOrder value;
  final ValueChanged<_SortOrder> onChanged;

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<_SortOrder>(
      initialValue: value,
      onSelected: onChanged,
      itemBuilder: (_) => [
        for (final order in _SortOrder.values)
          PopupMenuItem(value: order, child: Text(order.label)),
      ],
      child: Chip(
        avatar: const Icon(Icons.sort, size: 14),
        label: Text(value.label),
      ),
    );
  }
}

class _ProductCard extends StatelessWidget {
  const _ProductCard({
    required this.item,
    required this.canManage,
    required this.expanded,
    required this.onToggleExpand,
    required this.onGrn,
    required this.onAdjust,
    required this.onEdit,
    required this.onDelete,
  });

  final CompanyStockItem item;
  final bool canManage;
  final bool expanded;
  final VoidCallback onToggleExpand;
  final VoidCallback onGrn;
  final VoidCallback onAdjust;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final barColor = item.isCritical
        ? AppColors.danger
        : item.isLow
            ? AppColors.warning
            : AppColors.brand500;

    return PrCard(
      accentColor: item.isCritical ? AppColors.danger : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: AppSpacing.xs,
                  runSpacing: 4,
                  children: [
                    Text(item.name, style: AppTextStyles.headingSm),
                    if (item.category.isNotEmpty) PrBadge(item.category, tone: PrBadgeTone.neutral),
                    if (item.gstPercent != null)
                      Text('GST ${item.gstPercent!.toStringAsFixed(0)}%',
                          style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace')),
                    if (item.hsnCode != null && item.hsnCode!.isNotEmpty)
                      Text('HSN ${item.hsnCode}',
                          style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace')),
                  ],
                ),
              ),
              if (canManage)
                PopupMenuButton<String>(
                  icon: const Icon(Icons.more_vert, size: 18),
                  onSelected: (action) => switch (action) {
                    'grn' => onGrn(),
                    'adjust' => onAdjust(),
                    'edit' => onEdit(),
                    'delete' => onDelete(),
                    _ => null,
                  },
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: 'grn', child: Text('Quick GRN')),
                    PopupMenuItem(value: 'adjust', child: Text('Adjust stock')),
                    PopupMenuItem(value: 'edit', child: Text('Edit product')),
                    PopupMenuItem(value: 'delete', child: Text('Delete product')),
                  ],
                ),
            ],
          ),
          const SizedBox(height: 4),
          Wrap(
            spacing: AppSpacing.md,
            runSpacing: 2,
            children: [
              Text('MRP ${currencyFmt2.format(item.mrp)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
              if (item.pts != null)
                Text('PTS ${currencyFmt2.format(item.pts)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
              if (item.ptr != null)
                Text('PTR ${currencyFmt2.format(item.ptr)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
              Text('${item.units.contents.isEmpty ? item.units.singular : item.units.contents} · Reorder @ ${item.units.quantity(item.reorderThreshold)}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
              Text('Value ${currencyFmt.format(item.stockValue)}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.full),
                child: SizedBox(
                  width: 100,
                  height: 4,
                  child: LinearProgressIndicator(
                    value: item.stockBarPercent / 100,
                    backgroundColor: Theme.of(context).colorScheme.surfaceContainerHighest,
                    color: barColor,
                  ),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              Text(item.units.quantity(item.stock),
                  style: AppTextStyles.labelMd.copyWith(color: barColor, fontWeight: FontWeight.w700)),
              const SizedBox(width: AppSpacing.xs),
              if (item.isCritical)
                const PrBadge('Critical', tone: PrBadgeTone.danger)
              else if (item.isLow)
                const PrBadge('Low stock', tone: PrBadgeTone.warning),
              if (item.hasNearExpiryBatch) ...[
                const SizedBox(width: 4),
                const PrBadge('Near expiry', tone: PrBadgeTone.warning),
              ],
            ],
          ),
          if (item.batches.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Text('${item.batches.length} batch${item.batches.length == 1 ? '' : 'es'}',
                style: AppTextStyles.labelSm.copyWith(color: muted)),
            for (final b in item.batches.take(2))
              Text(
                '${b.batchNo} · ${b.daysLeft <= 0 ? 'Expired' : '${b.daysLeft}d'} · ${b.availableQty} avail',
                style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace', fontSize: 10),
              ),
            InkWell(
              onTap: onToggleExpand,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    AnimatedRotation(
                      turns: expanded ? 0.25 : 0,
                      duration: const Duration(milliseconds: 150),
                      child: const Icon(Icons.chevron_right, size: 14, color: AppColors.brand500),
                    ),
                    Text(
                      expanded ? 'Hide batches (${item.batches.length})' : 'Show all batches (${item.batches.length})',
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.brand500),
                    ),
                  ],
                ),
              ),
            ),
            if (expanded) _BatchBreakdownTable(batches: item.batches),
          ],
        ],
      ),
    );
  }
}

class _BatchBreakdownTable extends StatelessWidget {
  const _BatchBreakdownTable({required this.batches});
  final List<CompanyBatchSummary> batches;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Container(
      margin: const EdgeInsets.only(top: AppSpacing.xs),
      padding: const EdgeInsets.all(AppSpacing.sm),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(flex: 3, child: Text('Batch', style: AppTextStyles.labelSm.copyWith(color: muted))),
              Expanded(flex: 2, child: Text('Avail.', style: AppTextStyles.labelSm.copyWith(color: muted))),
              Expanded(flex: 3, child: Text('Expiry', style: AppTextStyles.labelSm.copyWith(color: muted))),
              Expanded(flex: 2, child: Text('Status', style: AppTextStyles.labelSm.copyWith(color: muted))),
            ],
          ),
          const Divider(height: AppSpacing.sm),
          for (final b in batches)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(
                children: [
                  Expanded(flex: 3, child: Text(b.batchNo, style: AppTextStyles.labelSm.copyWith(fontFamily: 'monospace'))),
                  Expanded(flex: 2, child: Text('${b.availableQty}', style: AppTextStyles.labelSm)),
                  Expanded(flex: 3, child: Text(shortDateFmt.format(b.expiryDate), style: AppTextStyles.labelSm)),
                  Expanded(
                    flex: 2,
                    child: _tierBadge(b),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _tierBadge(CompanyBatchSummary b) => switch (b.tier) {
        'expired' => const PrBadge('Expired', tone: PrBadgeTone.danger),
        'critical' => const PrBadge('Critical', tone: PrBadgeTone.danger),
        'warning' => const PrBadge('Near expiry', tone: PrBadgeTone.warning),
        _ => const PrBadge('Good', tone: PrBadgeTone.success),
      };
}

// ── GRN sheet ───────────────────────────────────────────────────────────

class _GrnSheet extends ConsumerStatefulWidget {
  const _GrnSheet({this.defaultProductId});
  final String? defaultProductId;

  @override
  ConsumerState<_GrnSheet> createState() => _GrnSheetState();
}

class _GrnSheetState extends ConsumerState<_GrnSheet> {
  String? _productId;
  final _batchNo = TextEditingController();
  final _receiptReference = TextEditingController();
  final _supplier = TextEditingController();
  final _notes = TextEditingController();
  String _stockClass = 'saleable';
  DateTime? _manufacturedDate;
  DateTime? _expiryDate;
  final _quantity = TextEditingController();
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _productId = widget.defaultProductId;
  }

  @override
  void dispose() {
    _batchNo.dispose();
    _quantity.dispose();
    _receiptReference.dispose();
    _supplier.dispose();
    _notes.dispose();
    super.dispose();
  }

  int get _qty => int.tryParse(_quantity.text) ?? 0;
  bool get _canSubmit => _productId != null && _batchNo.text.trim().isNotEmpty && _expiryDate != null && _receiptReference.text.trim().isNotEmpty && _qty > 0;

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final ok = await ref.read(inventoryApiProvider).receiveGrn(
            productId: _productId!,
            unitVersion: ref.read(companyStockProvider).valueOrNull?.where((p) => p.id == _productId).firstOrNull?.units.version,
            batchNo: _batchNo.text,
            expiryDate: _expiryDate!,
            quantity: _qty,
            manufacturedDate: _manufacturedDate,
            stockClass: _stockClass,
            receiptReference: _receiptReference.text,
            supplier: _supplier.text,
            notes: _notes.text,
          );
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Failed to record GRN.';
        });
      }
    } on DioException catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = ApiFailure.from(error).userMessage;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final company = ref.watch(companyStockProvider).valueOrNull ?? const <CompanyStockItem>[];
    final selected = company.where((p) => p.id == _productId).firstOrNull;

    return UnsavedChangesGuard(
        controllers: [_batchNo, _quantity, _receiptReference, _supplier, _notes],
        child: Padding(
        padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: AppSpacing.md),
                  decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
                ),
              ),
              const Text('Record GRN — Receive Stock', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.info.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text(
                  'A GRN (Goods Receipt Note) records incoming stock at your company '
                  'godown — from production, a warehouse, or a supplier.',
                  style: AppTextStyles.bodySm.copyWith(color: muted),
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              if (widget.defaultProductId != null)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(AppSpacing.md),
                  decoration: BoxDecoration(
                    color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Text(selected?.name ?? '', style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                )
              else
                DropdownButtonFormField<String>(
                  isExpanded: true,
                  initialValue: _productId,
                  decoration: const InputDecoration(labelText: 'Product *'),
                  items: [
                    for (final p in company)
                      DropdownMenuItem(
                        value: p.id,
                        child: Text('${p.name}${p.category.isNotEmpty ? ' — ${p.category}' : ''} · ${_productRef(p.id)} · MRP ${currencyFmt2.format(p.mrp)}',
                            overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: (v) => setState(() => _productId = v),
                ),
              if (selected != null) ...[
                const SizedBox(height: AppSpacing.xs),
                Text(
                  'Current stock: ${selected.units.quantity(selected.stock)}'
                  '${selected.pts != null ? ' · PTS: ${currencyFmt2.format(selected.pts)}' : ''}'
                  '${selected.ptr != null ? ' · PTR: ${currencyFmt2.format(selected.ptr)}' : ''}',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                ),
              ],
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                initialValue: _stockClass,
                decoration: const InputDecoration(labelText: 'Stock class *'),
                items: const [
                  DropdownMenuItem(value: 'saleable', child: Text('Saleable inventory')),
                  DropdownMenuItem(value: 'free_sample', child: Text('Free medical samples')),
                  DropdownMenuItem(value: 'promotional_input', child: Text('Promotional inputs')),
                ],
                onChanged: (value) => setState(() => _stockClass = value ?? 'saleable'),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _batchNo,
                textCapitalization: TextCapitalization.characters,
                inputFormatters: const [_UpperCaseFormatter()],
                decoration: const InputDecoration(
                  labelText: 'Batch number *',
                  hintText: 'e.g. B2025001',
                  helperText: 'Existing batch → quantity incremented. New batch → created.',
                ),
                style: const TextStyle(fontFamily: 'monospace'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  Expanded(
                    child: _DateField(
                      label: 'Manufacture date',
                      value: _manufacturedDate,
                      onPicked: (d) => setState(() => _manufacturedDate = d),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: _DateField(
                      label: 'Expiry date *',
                      value: _expiryDate,
                      onPicked: (d) => setState(() => _expiryDate = d),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _quantity,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(labelText: 'Quantity received (${selected?.units.plural ?? 'units'}) *', hintText: 'e.g. 500'),
                onChanged: (_) => setState(() {}),
              ),
              if (selected != null && _qty > 0)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xs),
                  child: Text('After GRN: ${selected.units.quantity(selected.stock + _qty)}',
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.success)),
                ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _receiptReference,
                decoration: const InputDecoration(labelText: 'Receipt / GRN reference *', hintText: 'GRN-2026-0012'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.sm),
              TextField(controller: _supplier, decoration: const InputDecoration(labelText: 'Supplier')),
              const SizedBox(height: AppSpacing.sm),
              TextField(controller: _notes, decoration: const InputDecoration(labelText: 'Receipt notes'), maxLines: 2),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () => Navigator.maybePop(context),
                      child: const Text('Cancel'),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: _saving || !_canSubmit ? null : _submit,
                      icon: _saving
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : const Icon(Icons.add_box_outlined, size: 16),
                      label: Text(_saving ? 'Recording…' : 'Record GRN'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }
}

class _UpperCaseFormatter extends TextInputFormatter {
  const _UpperCaseFormatter();
  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) =>
      newValue.copyWith(text: newValue.text.toUpperCase());
}

String _productRef(String id) => id.length <= 8 ? id : id.substring(id.length - 8);

class _DateField extends StatelessWidget {
  const _DateField({required this.label, required this.value, required this.onPicked});
  final String label;
  final DateTime? value;
  final ValueChanged<DateTime?> onPicked;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return InkWell(
      onTap: () async {
        final now = DateTime.now();
        final picked = await showDatePicker(
          context: context,
          initialDate: value ?? now,
          firstDate: DateTime(now.year - 2),
          lastDate: DateTime(now.year + 5),
        );
        onPicked(picked);
      },
      child: InputDecorator(
        decoration: InputDecoration(labelText: label, isDense: true),
        child: Text(
          value == null ? 'Select' : shortDateFmt.format(value!),
          style: AppTextStyles.bodySm.copyWith(color: value == null ? muted : null),
        ),
      ),
    );
  }
}

// ── Adjust stock sheet ─────────────────────────────────────────────────

class _AdjustStockSheet extends ConsumerStatefulWidget {
  const _AdjustStockSheet({required this.item});
  final CompanyStockItem item;

  @override
  ConsumerState<_AdjustStockSheet> createState() => _AdjustStockSheetState();
}

class _AdjustStockSheetState extends ConsumerState<_AdjustStockSheet> {
  bool _adding = true;
  final _quantity = TextEditingController();
  String? _reason;
  String? _batchId;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _quantity.dispose();
    super.dispose();
  }

  int get _qty => int.tryParse(_quantity.text) ?? 0;
  CompanyBatchSummary? get _selectedBatch {
    for (final batch in widget.item.batches) {
      if (batch.id == _batchId) return batch;
    }
    return null;
  }
  int get _afterStock => (_selectedBatch?.availableQty ?? 0) + (_adding ? _qty : -_qty);
  bool get _canSubmit => _batchId != null && _qty > 0 && _reason != null && _reason!.isNotEmpty && (_adding || _afterStock >= 0);

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final ok = await ref.read(inventoryApiProvider).adjustStock(
            unitVersion: widget.item.units.version,
            productId: widget.item.id,
            batchId: _batchId!,
            delta: _adding ? _qty : -_qty,
            reason: _reason!,
          );
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Adjustment failed. Please try again.';
        });
      }
    } on DioException catch (e) {
      if (!mounted) return;
      final message = e.response?.data is Map ? (e.response!.data as Map)['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? 'Adjustment failed. Please try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return UnsavedChangesGuard(
        controllers: [_quantity],
        child: Padding(
        padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: AppSpacing.md),
                  decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
                ),
              ),
              Text('Adjust Stock — ${widget.item.name}', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: _batchId,
                decoration: const InputDecoration(labelText: 'Batch *', helperText: 'Every correction is recorded against a physical batch.'),
                items: [
                  for (var i = 0; i < widget.item.batches.length; i++)
                    DropdownMenuItem(
                      value: widget.item.batches[i].id,
                      child: Text('${i == 0 ? 'Use first · ' : ''}${widget.item.batches[i].batchNo} · ${widget.item.batches[i].availableQty} free'),
                    ),
                ],
                onChanged: (v) => setState(() => _batchId = v),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  Expanded(
                    child: _InfoCell(label: 'Current', value: widget.item.units.quantity(widget.item.stock)),
                  ),
                  Expanded(
                    child: _InfoCell(label: 'Threshold', value: widget.item.units.quantity(widget.item.reorderThreshold)),
                  ),
                  if (_qty > 0)
                    Expanded(
                      child: _InfoCell(
                        label: 'After adjust',
                        value: widget.item.units.quantity(_afterStock),
                        warn: _afterStock < widget.item.reorderThreshold,
                      ),
                    ),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  Expanded(
                    child: _DirectionButton(
                      label: '+ Add stock',
                      active: _adding,
                      color: AppColors.brand500,
                      onTap: () => setState(() => _adding = true),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: _DirectionButton(
                      label: '− Remove stock',
                      active: !_adding,
                      color: AppColors.danger,
                      onTap: () => setState(() => _adding = false),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _quantity,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Quantity *', hintText: 'e.g. 100'),
                onChanged: (_) => setState(() {}),
              ),
              if (!_adding && _afterStock < 0)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text('Cannot remove more than this batch balance (${widget.item.units.quantity(_selectedBatch?.availableQty ?? 0)})',
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
                ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: _reason,
                decoration: const InputDecoration(labelText: 'Reason *', hintText: 'Select reason…'),
                items: [
                  for (final r in stockAdjustReasons) DropdownMenuItem(value: r, child: Text(r)),
                ],
                onChanged: (v) => setState(() => _reason = v),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(child: OutlinedButton(onPressed: () => Navigator.maybePop(context), child: const Text('Cancel'))),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: _saving || !_canSubmit ? null : _submit,
                      icon: _saving
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : const Icon(Icons.tune, size: 16),
                      label: Text(_saving ? 'Saving…' : 'Apply Adjustment'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }
}

class _InfoCell extends StatelessWidget {
  const _InfoCell({required this.label, required this.value, this.warn = false});
  final String label;
  final String value;
  final bool warn;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppTextStyles.labelSm.copyWith(color: muted)),
        Text(value, style: AppTextStyles.labelMd.copyWith(color: warn ? AppColors.warning : null)),
      ],
    );
  }
}

class _DirectionButton extends StatelessWidget {
  const _DirectionButton({required this.label, required this.active, required this.color, required this.onTap});
  final String label;
  final bool active;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: active ? color : Theme.of(context).colorScheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.md),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Center(
            child: Text(
              label,
              style: AppTextStyles.labelMd.copyWith(
                color: active ? Colors.white : Theme.of(context).colorScheme.onSurfaceVariant,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ── Add/Edit product sheet ─────────────────────────────────────────────
