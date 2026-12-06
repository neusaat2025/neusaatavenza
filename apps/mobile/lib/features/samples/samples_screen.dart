import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/products_api.dart';
import '../../core/api/batches_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/samples_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/visits_api.dart' show doctorsQueryProvider;
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/csv_export.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/product_form_sheet.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'move_stock_sheet.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
final _inr = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _shortDate = DateFormat('d MMM yy');

PrBadgeTone sampleStatusTone(String status) => switch (status) {
      'critical' => PrBadgeTone.danger,
      'low' => PrBadgeTone.warning,
      _ => PrBadgeTone.success,
    };

Color sampleStatusColor(String status) => switch (status) {
      'critical' => AppColors.danger,
      'low' => AppColors.warning,
      _ => AppColors.success,
    };

/// Burn tone for an allocation row — web flags 90%+ as needing action.
Color allocationBurnColor(double fraction) {
  if (fraction >= 0.9) return AppColors.danger;
  if (fraction >= 0.7) return AppColors.warning;
  return AppColors.success;
}

class SamplesScreen extends ConsumerStatefulWidget {
  const SamplesScreen({super.key});

  @override
  ConsumerState<SamplesScreen> createState() => _SamplesScreenState();
}

class _SamplesScreenState extends ConsumerState<SamplesScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tab = TabController(length: 4, vsync: this);

  @override
  void dispose() {
    _tab.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    if (permissions?.isWarehouse ?? false) {
      return const DefaultTabController(length: 2, child: Scaffold(body: Column(children: [TabBar(tabs: [Tab(text: 'Inventory'), Tab(text: 'Headquarter stock')]), Expanded(child: TabBarView(children: [_InventoryTab(), _TerritoryStockTab()]))])));
    }
    // A job title must not silently widen this screen. Managers and reps with
    // ordinary Samples access share the same personal plan/usage workspace;
    // territory inventory, history and allocations require the explicit
    // Sample Operations permission configured in Access Control.
    if (!(permissions?.can('sample_operations') ?? false)) {
      return const Scaffold(
        resizeToAvoidBottomInset: false,
        body: _PlanUsageTab(),
      );
    }
    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size between the content and the
      // keyboard whenever a search field here was focused.
      resizeToAvoidBottomInset: false,
      body: Column(
        children: [
          TabBar(
            controller: _tab,
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: const [
              Tab(text: 'Inventory'),
              // Master, then where it physically is.
              Tab(text: 'Headquarters'),
              Tab(text: 'Headquarter Allocations'),
              Tab(text: 'History'),
            ],
          ),
          Expanded(
            child: TabBarView(
              controller: _tab,
              children: const [
                _InventoryTab(),
                _TerritoryStockTab(),
                _AllocationTab(),
                _HistoryTab(),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ── inventory ────────────────────────────────────────────────────────────

class _InventoryTab extends ConsumerStatefulWidget {
  const _InventoryTab();

  @override
  ConsumerState<_InventoryTab> createState() => _InventoryTabState();
}

class _InventoryTabState extends ConsumerState<_InventoryTab> {
  String _search = '';
  int _page = 1;

  SampleInventoryQuery get _query =>
      (search: _search.isEmpty ? null : _search, page: _page);

  bool get _canAdjust {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    return (permissions?.fulfilStock ?? false) ||
        (permissions?.can('sample_operations', AccessLevel.write) ?? false);
  }

  /// Catalogue actions follow the separate Product Master permission. Sample
  /// Operations access alone must not expose controls the API will reject.
  bool get _canManageCatalogue {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    return (permissions?.fulfilStock ?? false) ||
        (permissions?.can('products', AccessLevel.full) ?? false);
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _adjust(SampleStockItem item) async {
    final result = await showDialog<({String batchId, int delta, String reason})>(
      context: context,
      builder: (_) => _AdjustDialog(item: item),
    );
    if (result == null || !mounted) return;
    try {
      await ref.read(samplesApiProvider).adjust(
            productId: item.id,
            batchId: result.batchId,
            delta: result.delta,
            reason: result.reason,
          );
      ref.invalidate(sampleInventoryProvider(_query));
      if (mounted) showAppSnack(context, 'Stock adjusted');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not adjust stock'), error: true);
      }
    }
  }

  /// Add or edit a catalogue product.
  ///
  /// Web offers this inline on the Samples page; mobile had it only inside the
  /// Inventory Hub, so an admin looking at low sample stock had to leave the
  /// module to correct the product behind it. Both now open the same shared
  /// sheet rather than two copies of a nine-field pricing form.
  Future<void> _editProduct([SampleStockItem? item]) async {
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
    if (saved == true && mounted) {
      ref.invalidate(sampleInventoryProvider(_query));
      ref.invalidate(batchListProvider);
      ref.invalidate(managedProductsProvider);
      showAppSnack(context, item == null ? 'Product added' : 'Product updated');
    }
  }

  Future<void> _deleteProduct(SampleStockItem item) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete product?'),
        content: Text(
          '${item.name} will be removed from the catalogue. Sample records that '
          'already reference it are kept.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      final ok = await ref.read(productsApiProvider).delete(item.id);
      if (!mounted) return;
      if (ok) {
        ref.invalidate(sampleInventoryProvider(_query));
        showAppSnack(context, 'Product deleted');
      } else {
        showAppSnack(context, 'Could not delete product', error: true);
      }
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not delete product'), error: true);
      }
    }
  }

  /// Share the page as a CSV.
  ///
  /// Only what is loaded: the endpoint pages at 20, and silently exporting a
  /// different set from the one on screen would make the file untrustworthy.
  Future<void> _export(List<SampleStockItem> items) async {
    try {
      final shared = await shareCsv(
        filename: 'sample-inventory.csv',
        subject: 'Sample inventory',
        rows: [
          const ['Product', 'Category', 'MRP', 'Pack size', 'Stock', 'Reorder at', 'Status', 'Unit', 'Pack Contents'],
          for (final item in items)
            [item.name, item.category, item.mrp, item.packSize, item.stock,
             item.reorderThreshold, item.status, item.units.singular, item.units.contents],
        ],
      );
      if (!shared && mounted) showAppSnack(context, 'Nothing to export');
    } catch (e) {
      if (mounted) showAppSnack(context, _reason(e, 'Could not export'), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(sampleInventoryProvider(_query));
    final scheme = Theme.of(context).colorScheme;

    return PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(sampleInventoryProvider(_query)),
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [SkeletonCard(), SkeletonCard(), SkeletonCard()],
        ),
        error: (e, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load inventory",
              description: _reason(e, 'Pull down to try again.'),
            ),
          ],
        ),
        data: (page) => ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
          children: [
            _StockSummary(items: page.items, total: page.total),
            const SizedBox(height: AppSpacing.md),
            TextField(
              decoration: InputDecoration(
                hintText: 'Search products…',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: _search.isEmpty
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        onPressed: () => setState(() {
                          _search = '';
                          _page = 1;
                        }),
                      ),
              ),
              onSubmitted: (v) => setState(() {
                _search = v.trim();
                _page = 1;
              }),
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: Text(
                    _search.isEmpty
                        ? '${page.total} product${page.total == 1 ? '' : 's'}'
                        : '${page.total} result${page.total == 1 ? '' : 's'} for "$_search"',
                    style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                ),
                if (page.items.isNotEmpty)
                  TextButton.icon(
                    onPressed: () => _export(page.items),
                    icon: const Icon(Icons.ios_share_rounded, size: 16),
                    label: const Text('Export'),
                  ),
                if (_canManageCatalogue)
                  TextButton.icon(
                    onPressed: () => _editProduct(),
                    icon: const Icon(Icons.add_rounded, size: 18),
                    label: const Text('Add'),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            if (page.items.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.xl),
                child: EmptyStateView(
                  icon: Icons.inventory_2_outlined,
                  title: _search.isEmpty ? 'No products' : 'No products found',
                  description: _search.isEmpty
                      ? 'Sample stock appears here once products are set up.'
                      : 'No products match "$_search".',
                ),
              )
            else
              for (var i = 0; i < page.items.length; i++)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: _StockCard(
                    item: page.items[i],
                    canAdjust: _canAdjust,
                    canManage: _canManageCatalogue,
                    onAdjust: () => _adjust(page.items[i]),
                    onEdit: () => _editProduct(page.items[i]),
                    onDelete: () => _deleteProduct(page.items[i]),
                  ).animate(delay: (i.clamp(0, 12) * 30).ms).fadeIn(duration: 200.ms),
                ),
            if (page.totalPages > 1)
              _Pager(
                page: page.page,
                totalPages: page.totalPages,
                total: page.total,
                onPrevious: () => setState(() => _page -= 1),
                onNext: () => setState(() => _page += 1),
              ),
          ],
        ),
      ),
    );
  }
}

/// A fixed, square slot for the product image.
///
/// Fixed so every card is the same height whether or not a product has a
/// picture, and `contain` so a packshot is shown whole rather than cropped to
/// fill a box it does not match. A failed load falls back to the placeholder
/// instead of leaving a broken glyph where the product should be.
class _ProductThumb extends StatelessWidget {
  const _ProductThumb({this.url});

  final String? url;

  /// Fixed, so a row of cards keeps one rhythm regardless of image presence.
  static const double size = 48;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final placeholder = Icon(Icons.medication_outlined,
        size: size * 0.5, color: scheme.onSurfaceVariant.withValues(alpha: 0.5));

    return Container(
      width: size,
      height: size,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: (url == null || url!.isEmpty)
          ? Center(child: placeholder)
          : Image.network(
              url!,
              fit: BoxFit.contain,
              errorBuilder: (_, __, ___) => Center(child: placeholder),
              loadingBuilder: (context, child, progress) =>
                  progress == null ? child : Center(child: placeholder),
            ),
    );
  }
}

/// Stock at a glance, before the list of products.
///
/// The counts come from the page already on screen rather than a second
/// request, so they cannot disagree with the cards below them.
class _StockSummary extends StatelessWidget {
  const _StockSummary({required this.items, required this.total});

  final List<SampleStockItem> items;
  final int total;

  @override
  Widget build(BuildContext context) {
    final critical = items.where((i) => i.status == 'critical').length;
    final low = items.where((i) => i.status == 'low').length;
    final ok = items.where((i) => i.status == 'ok').length;

    Widget stat(String label, int value, Color color) => Expanded(
          child: Column(
            children: [
              Text(value.toString(),
                  style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
              Text(label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.85))),
            ],
          ),
        );

    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Sample stock',
              style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
          Text(
            // `total` is the whole catalogue; the breakdown describes the page
            // in hand, and saying so avoids implying otherwise.
            items.length == total
                ? '$total product${total == 1 ? '' : 's'}'
                : '${items.length} of $total shown',
            style: AppTextStyles.labelSm
                .copyWith(color: Colors.white.withValues(alpha: 0.85)),
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              stat('In stock', ok, Colors.white),
              stat('Low', low, Colors.white),
              stat('Critical', critical, Colors.white),
            ],
          ),
        ],
      ),
    );
  }
}

class _StockCard extends StatelessWidget {
  const _StockCard({
    required this.item,
    required this.canAdjust,
    required this.canManage,
    required this.onAdjust,
    required this.onEdit,
    required this.onDelete,
  });

  final SampleStockItem item;
  final bool canAdjust;
  final bool canManage;
  final VoidCallback onAdjust;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final tone = sampleStatusColor(item.status);

    return PrCard(
      accentColor: item.isCritical ? AppColors.danger : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              // The product itself. Mobile never showed the image at all, even
              // though the API has always returned one — a rep picking a sample
              // off a shelf recognises the pack before the name.
              _ProductThumb(url: item.imageUrl),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(item.name,
                        style: AppTextStyles.headingSm,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis),
                    Text(
                      [item.category, _inr.format(item.mrp)]
                          .where((s) => s.isNotEmpty)
                          .join(' · '),
                      style:
                          AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
              PrBadge(item.status, tone: sampleStatusTone(item.status)),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(item.units.quantity(item.stock),
                  style: AppTextStyles.headingMd.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(width: 5),
              Text('/ threshold ${item.reorderThreshold}',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              const Spacer(),
              if (canAdjust)
                TextButton.icon(
                  onPressed: onAdjust,
                  style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                  icon: const Icon(Icons.tune, size: 15),
                  label: const Text('Adjust'),
                ),
              // Catalogue edits sit behind an overflow rather than beside
              // Adjust: an admin corrects a price occasionally and moves stock
              // constantly, so the frequent action keeps the direct button.
              if (canManage)
                PopupMenuButton<String>(
                  tooltip: 'Product actions',
                  padding: EdgeInsets.zero,
                  onSelected: (value) => value == 'edit' ? onEdit() : onDelete(),
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: 'edit', child: Text('Edit product')),
                    PopupMenuItem(value: 'delete', child: Text('Delete product')),
                  ],
                ),
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: LinearProgressIndicator(
              value: item.stockFraction,
              minHeight: 6,
              backgroundColor: tone.withValues(alpha: 0.12),
              valueColor: AlwaysStoppedAnimation(tone),
            ),
          ),
        ],
      ),
    );
  }
}

/// Signed correction with a mandatory reason, as the API requires.
class _AdjustDialog extends ConsumerStatefulWidget {
  const _AdjustDialog({required this.item});
  final SampleStockItem item;

  @override
  ConsumerState<_AdjustDialog> createState() => _AdjustDialogState();
}

class _AdjustDialogState extends ConsumerState<_AdjustDialog> {
  final _delta = TextEditingController();
  final _reason = TextEditingController();
  bool _add = true;
  String? _batchId;

  @override
  void dispose() {
    _delta.dispose();
    _reason.dispose();
    super.dispose();
  }

  int get _magnitude => int.tryParse(_delta.text.trim()) ?? 0;

  /// The API requires a non-zero delta and a reason of at least two characters.
  @override
  Widget build(BuildContext context) {
    final batches = ref.watch(batchListProvider(BatchFilters(
      productId: widget.item.id,
      status: BatchStatus.active,
      stockClass: 'free_sample',
      inStockOnly: true,
    )));
    final eligible = [...(batches.valueOrNull?.items ?? const <Batch>[])]
      ..sort((a, b) => a.expiryDate.compareTo(b.expiryDate));
    final selectedBatchId = _batchId ?? eligible.firstOrNull?.id;
    final selectedBatch = eligible.where((batch) => batch.id == selectedBatchId).firstOrNull;
    final valid = selectedBatchId != null && _magnitude > 0 && _reason.text.trim().length >= 2 &&
        (_add || _magnitude <= (selectedBatch?.availableQty ?? 0));
    final resulting = widget.item.stock + (_add ? _magnitude : -_magnitude);
    return UnsavedChangesGuard(
        controllers: [_delta, _reason],
        child: AlertDialog(
        title: Text('Adjust ${widget.item.name}'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: true, label: Text('Add')),
                ButtonSegment(value: false, label: Text('Remove')),
              ],
              selected: {_add},
              showSelectedIcon: false,
              onSelectionChanged: (s) => setState(() => _add = s.first),
            ),
            const SizedBox(height: AppSpacing.sm),
            DropdownButtonFormField<String>(
              initialValue: selectedBatchId,
              isExpanded: true,
              decoration: const InputDecoration(
                labelText: 'Free-sample batch *',
                helperText: 'Earliest expiry is selected first.',
              ),
              items: [
                for (final entry in eligible.asMap().entries)
                  DropdownMenuItem(
                    value: entry.value.id,
                    child: Text(
                      '${entry.key == 0 ? 'Use first · ' : ''}${entry.value.batchNo} · ${entry.value.availableQty} left · exp ${_shortDate.format(entry.value.expiryDate)}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (value) => setState(() => _batchId = value),
            ),
            if (!batches.isLoading && eligible.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.xs),
                child: Text(
                  'No active free-sample batch is available. Receive one through GRN with stock class Free sample.',
                  style: AppTextStyles.labelSm.copyWith(color: AppColors.danger),
                ),
              ),
            const SizedBox(height: AppSpacing.sm),
            TextField(
              controller: _delta,
              autofocus: true,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(labelText: 'Quantity (${widget.item.units.plural})'),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: AppSpacing.sm),
            TextField(
              controller: _reason,
              decoration: const InputDecoration(
                labelText: 'Reason *',
                hintText: 'e.g. Damaged in transit',
              ),
              onChanged: (_) => setState(() {}),
            ),
            if (_magnitude > 0) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(
                !_add && _magnitude > (selectedBatch?.availableQty ?? 0)
                    ? 'Selected batch has only ${widget.item.units.quantity(selectedBatch?.availableQty ?? 0)}.'
                    : 'New master free-sample stock: ${widget.item.units.quantity(resulting)}',
                style: AppTextStyles.labelSm.copyWith(
                  color: !_add && _magnitude > (selectedBatch?.availableQty ?? 0)
                      ? AppColors.warning
                      : Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ],
            ],
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.maybePop(context), child: const Text('Cancel')),
          FilledButton(
            onPressed: valid
                ? () => Navigator.pop(context, (
                      batchId: selectedBatchId,
                      delta: _add ? _magnitude : -_magnitude,
                      reason: _reason.text.trim(),
                    ))
                : null,
            child: const Text('Apply'),
          ),
        ],
      ),
      );
  }
}

// ── allocation ───────────────────────────────────────────────────────────

class _AllocationTab extends ConsumerWidget {
  const _AllocationTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final territoryMode = ref
            .watch(permissionsProvider)
            .valueOrNull
            ?.can('sample_operations') ??
        false;
    if (!territoryMode) return const _PlanUsageTab();
    final async = ref.watch(territoryMode ? territorySampleBudgetProvider : sampleBudgetProvider);
    final scheme = Theme.of(context).colorScheme;
    // The endpoint returns bare allocation rows with no joined names, so both
    // are resolved from lists the app already has.
    final products = ref.watch(managedProductsProvider).valueOrNull ?? const [];
    final doctors = ref.watch(doctorsQueryProvider('')).valueOrNull ?? const [];
    final productName = {for (final p in products) p.id: p.name};
    final doctorName = {for (final d in doctors) d.id: d.name};

    return PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(
        territoryMode ? territorySampleBudgetProvider : sampleBudgetProvider,
      ),
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [SkeletonCard(height: 118), SkeletonCard(), SkeletonCard()],
        ),
        error: (e, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load your allocation",
              description: 'Pull down to try again.',
            ),
          ],
        ),
        data: (rows) {
          if (rows.isEmpty) {
            return ListView(
              padding: const EdgeInsets.all(AppSpacing.lg),
              children: const [
                SizedBox(height: 60),
                EmptyStateView(
                  icon: Icons.inventory_2_outlined,
                  title: 'No allocation yet',
                  description:
                      'Once doctor allocations are created, this shows burn rate and replenishment risk.',
                ),
              ],
            );
          }

          final allocated = rows.fold<int>(0, (s, r) => s + r.allocated);
          final used = rows.fold<int>(0, (s, r) => s + r.used);
          final highRisk = rows.where((r) => r.isHighBurn).length;
          final pct = allocated == 0 ? 0 : ((used / allocated) * 100).round();

          // Web groups by doctor and shows each doctor's burn.
          final byDoctor = <String, List<SampleAllocation>>{};
          for (final r in rows) {
            (byDoctor[r.doctorId] ??= []).add(r);
          }

          return ListView(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
            children: [
              SizedBox(
                height: 118,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    PrKpiCard(
                        label: 'Used vs allocated',
                        value: '$used',
                        icon: Icons.local_shipping_outlined,
                        color: AppColors.brand500,
                        trend: 'of $allocated'),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'Burn',
                        value: '$pct%',
                        icon: Icons.percent,
                        color: allocationBurnColor(allocated == 0 ? 0 : used / allocated)),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'High burn rows',
                        value: '$highRisk',
                        icon: Icons.warning_amber_outlined,
                        color: highRisk > 0 ? AppColors.danger : AppColors.success,
                        trend: 'at 90%+'),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'Product allocations',
                        value: '${rows.length}',
                        icon: Icons.inventory_2_outlined,
                        color: AppColors.info),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              for (final entry in byDoctor.entries)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: _DoctorAllocationCard(
                    doctorLabel: entry.value.first.doctorName ?? doctorName[entry.key] ?? 'Unknown doctor',
                    contextLabel: territoryMode
                        ? [entry.value.first.territoryName, entry.value.first.repName]
                            .whereType<String>()
                            .where((value) => value.isNotEmpty)
                            .join(' / ')
                        : null,
                    rows: entry.value,
                    productName: productName,
                    scheme: scheme,
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

class _PlanUsageTab extends ConsumerWidget {
  const _PlanUsageTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(samplePlanUsageProvider);
    final stockAsync = ref.watch(sampleStockProvider(null));
    return PrRefreshIndicator(
      onRefresh: () async {
        ref.invalidate(samplePlanUsageProvider);
        ref.invalidate(sampleStockProvider(null));
      },
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [SkeletonCard(height: 118), SkeletonCard(), SkeletonCard()],
        ),
        error: (_, __) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [EmptyStateView(
            icon: Icons.cloud_off_outlined,
            title: "Couldn't load plan and usage",
            description: 'Pull down to try again.',
          )],
        ),
        data: (summary) {
          final rows = summary.items;
          final shelves = stockAsync.valueOrNull ?? const <TerritoryShelf>[];
          if (rows.isEmpty &&
              shelves.isEmpty &&
              summary.territories.isEmpty) {
            return ListView(
              padding: const EdgeInsets.all(AppSpacing.lg),
              children: const [EmptyStateView(
                icon: Icons.inventory_2_outlined,
                title: 'No approved sample activity',
                description: 'Approved reservations, samples given, and usable Headquarter stock will appear here.',
              )],
            );
          }
          final planned = rows.map((r) => r.approvedLabel ?? const ProductUnits().quantity(r.approvedPlanned)).join(' · ');
          final given = rows.map((r) => r.givenLabel ?? const ProductUnits().quantity(r.samplesGiven)).join(' · ');
          final usable = ProductUnits.summary(rows.map((r)=>(quantity:r.usableTerritoryBalance,units:r.units)));
          return ListView(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
            children: [
              const Text('My Plan & Usage', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.xs),
              Text(
                'Only your assigned Headquarters, approved plans and actual sample movements.',
                style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
              const Text('Assigned Headquarters', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.sm),
              if (summary.territories.isEmpty)
                const PrCard(
                  child: Text(
                    'No Headquarter is assigned to your account. Ask your manager to update the Headquarter assignment.',
                  ),
                )
              else
                for (final territory in summary.territories)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: PrCard(
                      accentColor: territory.isPrimary
                          ? AppColors.brand500
                          : AppColors.info,
                      child: Row(
                        children: [
                          const Icon(Icons.map_outlined),
                          const SizedBox(width: AppSpacing.sm),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(territory.name,
                                    style: AppTextStyles.headingSm),
                                if (territory.city.isNotEmpty)
                                  Text(territory.city,
                                      style: AppTextStyles.bodySm.copyWith(
                                          color: Theme.of(context)
                                              .colorScheme
                                              .onSurfaceVariant)),
                              ],
                            ),
                          ),
                          if (territory.isPrimary)
                            const PrBadge('Primary', tone: PrBadgeTone.info),
                        ],
                      ),
                    ),
                  ),
              const SizedBox(height: AppSpacing.md),
              if (rows.isNotEmpty) ...[
                SizedBox(
                  height: 118,
                  child: ListView(scrollDirection: Axis.horizontal, children: [
                    PrKpiCard(label: 'Approved plan', value: planned, icon: Icons.event_available_outlined, color: AppColors.brand500),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(label: 'Samples given', value: given, icon: Icons.science_outlined, color: AppColors.success),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(label: 'Usable balance', value: usable, icon: Icons.inventory_2_outlined, color: AppColors.info),
                  ]),
                ),
                const SizedBox(height: AppSpacing.lg),
                const Text('Product plan & usage', style: AppTextStyles.headingSm),
                const SizedBox(height: AppSpacing.sm),
                for (final row in rows)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: PrCard(child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(row.productName, style: AppTextStyles.headingSm),
                        const SizedBox(height: AppSpacing.sm),
                        _usageLine('Upcoming reserved', row.reservedLabel ?? const ProductUnits().quantity(row.upcomingReserved)),
                        _usageLine('Given this month', row.givenLabel ?? const ProductUnits().quantity(row.samplesGiven)),
                        _usageLine('Plan remaining', row.remainingLabel ?? const ProductUnits().quantity(row.remainingApprovedPlan)),
                        _usageLine('Usable Headquarter stock', row.units.quantity(row.usableTerritoryBalance)),
                      ],
                    )),
                  ),
              ],
              const SizedBox(height: AppSpacing.lg),
              const Text('Headquarter sample availability',
                  style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.xs),
              Text(
                'Available stock and samples pending for upcoming planned visits in your assigned Headquarters.',
                style: AppTextStyles.bodySm.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.sm),
              if (stockAsync.isLoading)
                const SkeletonCard(height: 100)
              else if (stockAsync.hasError)
                PrCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Headquarter sample stock could not be loaded.'),
                      const SizedBox(height: AppSpacing.sm),
                      OutlinedButton.icon(
                        onPressed: () =>
                            ref.invalidate(sampleStockProvider(null)),
                        icon: const Icon(Icons.refresh),
                        label: const Text('Retry'),
                      ),
                    ],
                  ),
                )
              else if (shelves.isEmpty)
                const PrCard(
                    child: Text(
                        'No sample stock is available in your assigned Headquarters yet.'))
              else
                for (final shelf in shelves)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _PersonalTerritoryStockCard(shelf: shelf),
                  ),
            ],
          );
        },
      ),
    );
  }

  Widget _usageLine(String label, String value) => Padding(
        padding: const EdgeInsets.only(bottom: 4),
        child: Row(children: [Expanded(child: Text(label)), Text(value.toString(), style: AppTextStyles.labelMd)]),
      );
}

class _PersonalTerritoryStockCard extends StatelessWidget {
  const _PersonalTerritoryStockCard({required this.shelf});

  final TerritoryShelf shelf;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final pending = shelf.products.fold<int>(
        0, (sum, product) => sum + product.reserved);

    return PrCard(
      accentColor: shelf.totalAvailable > 0
          ? AppColors.success
          : AppColors.warning,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(Icons.map_outlined, size: 22),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(shelf.territoryName ?? 'Unnamed Headquarter',
                        style: AppTextStyles.headingSm),
                    if (shelf.territoryCity?.isNotEmpty ?? false)
                      Text(shelf.territoryCity!,
                          style: AppTextStyles.bodySm.copyWith(
                              color: scheme.onSurfaceVariant)),
                  ],
                ),
              ),
              Text('${shelf.products.length} products',
                  style: AppTextStyles.labelSm.copyWith(
                      color: scheme.onSurfaceVariant)),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(
                child: _TerritoryStockCount(
                  label: 'Available',
                  value: ProductUnits.summary(shelf.products.map((p)=>(quantity:p.available,units:p.units))),
                  color: AppColors.success,
                ),
              ),
              Expanded(
                child: _TerritoryStockCount(
                  label: 'Pending',
                  value: ProductUnits.summary(shelf.products.map((p)=>(quantity:p.reserved,units:p.units))),
                  color: pending > 0 ? AppColors.warning : AppColors.info,
                ),
              ),
              Expanded(
                child: _TerritoryStockCount(
                  label: 'On hand',
                  value: ProductUnits.summary(shelf.products.map((p)=>(quantity:p.onHand,units:p.units))),
                  color: AppColors.info,
                ),
              ),
            ],
          ),
          const Divider(height: AppSpacing.lg),
          if (shelf.products.isEmpty)
            Text('No sample products are stocked in this Headquarter.',
                style: AppTextStyles.bodySm.copyWith(
                    color: scheme.onSurfaceVariant))
          else ...[
            const Row(
              children: [
                Expanded(
                    child: Text('Product', style: AppTextStyles.labelSm)),
                SizedBox(
                    width: 72,
                    child: Text('Available',
                        textAlign: TextAlign.end,
                        style: AppTextStyles.labelSm)),
                SizedBox(
                    width: 64,
                    child: Text('Pending',
                        textAlign: TextAlign.end,
                        style: AppTextStyles.labelSm)),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            for (final product in shelf.products)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 5),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(product.productName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.bodySm),
                    ),
                    SizedBox(
                      width: 72,
                      child: Text(product.units.quantity(product.available),
                          textAlign: TextAlign.end,
                          style: AppTextStyles.labelMd.copyWith(
                              color: product.available > 0
                                  ? AppColors.success
                                  : scheme.onSurfaceVariant)),
                    ),
                    SizedBox(
                      width: 64,
                      child: Text(product.units.quantity(product.reserved),
                          textAlign: TextAlign.end,
                          style: AppTextStyles.labelMd.copyWith(
                              color: product.reserved > 0
                                  ? AppColors.warning
                                  : scheme.onSurfaceVariant)),
                    ),
                  ],
                ),
              ),
          ],
          if (pending > 0) ...[
            const SizedBox(height: AppSpacing.sm),
            Text(
              'Pending = planned for upcoming visits; stock is deducted only when handed over.',
              style: AppTextStyles.labelSm.copyWith(
                  color: scheme.onSurfaceVariant),
            ),
          ],
        ],
      ),
    );
  }
}

class _TerritoryStockCount extends StatelessWidget {
  const _TerritoryStockCount({
    required this.label,
    required this.value,
    required this.color,
  });

  final String label;
  final String value;
  final Color color;

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value.toString(),
              style: AppTextStyles.headingMd.copyWith(color: color)),
          Text(label,
              style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ],
      );
}

class _DoctorAllocationCard extends StatelessWidget {
  const _DoctorAllocationCard({
    required this.doctorLabel,
    this.contextLabel,
    required this.rows,
    required this.productName,
    required this.scheme,
  });

  final String doctorLabel;
  final String? contextLabel;
  final List<SampleAllocation> rows;
  final Map<String, String> productName;
  final ColorScheme scheme;

  @override
  Widget build(BuildContext context) {
    final allocated = rows.fold<int>(0, (s, r) => s + r.allocated);
    final used = rows.fold<int>(0, (s, r) => s + r.used);
    final fraction = allocated == 0 ? 0.0 : (used / allocated).clamp(0.0, 1.0);

    return PrCard(
      accentColor: allocationBurnColor(fraction),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(doctorLabel,
                    style: AppTextStyles.headingSm,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
              ),
              Text('$used / $allocated',
                  style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
            ],
          ),
          if (contextLabel?.isNotEmpty ?? false) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(contextLabel!, style: Theme.of(context).textTheme.bodySmall),
          ],
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: LinearProgressIndicator(
              value: fraction,
              minHeight: 6,
              backgroundColor: allocationBurnColor(fraction).withValues(alpha: 0.12),
              valueColor: AlwaysStoppedAnimation(allocationBurnColor(fraction)),
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          for (final r in rows)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(r.productName ?? productName[r.productId] ?? 'Unknown product',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.bodySm),
                  ),
                  if (r.isHighBurn) ...[
                    const PrBadge('High burn', tone: PrBadgeTone.danger),
                    const SizedBox(width: 6),
                  ],
                  Text('${r.balance} left',
                      style: AppTextStyles.labelSm.copyWith(
                        fontWeight: FontWeight.w600,
                        color: allocationBurnColor(r.usedFraction),
                      )),
                  const SizedBox(width: 6),
                  Text('${r.usedPercent}%',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

// ── history ──────────────────────────────────────────────────────────────

class _HistoryTab extends ConsumerStatefulWidget {
  const _HistoryTab();

  @override
  ConsumerState<_HistoryTab> createState() => _HistoryTabState();
}

class _HistoryTabState extends ConsumerState<_HistoryTab> {
  String _search = '';
  int _page = 1;

  SampleHistoryQuery get _query =>
      (q: _search.isEmpty ? null : _search, page: _page);

  /// Share the loaded page as a CSV, matching web's Export CSV.
  ///
  /// Columns mirror web's exactly — a manager comparing the two exports should
  /// not have to reconcile different headers.
  Future<void> _export(List<SampleTransaction> items) async {
    try {
      final shared = await shareCsv(
        filename: 'sample-history.csv',
        subject: 'Sample distribution history',
        rows: [
          const ['Date', 'Rep', 'Headquarter', 'Doctor', 'Product', 'Quantity', 'Unit', 'Pack Contents'],
          for (final item in items)
            [
              item.date.toIso8601String(),
              item.repName ?? '',
              item.territory ?? '',
              item.doctorName ?? '',
              item.productName,
              item.quantity, item.units.singular, item.units.contents,
            ],
        ],
      );
      if (!shared && mounted) showAppSnack(context, 'Nothing to export');
    } catch (e) {
      if (mounted) showAppSnack(context, 'Could not export', error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(sampleHistoryProvider(_query));
    final scheme = Theme.of(context).colorScheme;

    return PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(sampleHistoryProvider(_query)),
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [SkeletonCard(), SkeletonCard()],
        ),
        error: (e, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load history",
              description: 'Pull down to try again.',
            ),
          ],
        ),
        data: (page) => ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
          children: [
            TextField(
              decoration: InputDecoration(
                hintText: 'Search rep, doctor, product…',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: _search.isEmpty
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        onPressed: () => setState(() {
                          _search = '';
                          _page = 1;
                        }),
                      ),
              ),
              onSubmitted: (v) => setState(() {
                _search = v.trim();
                _page = 1;
              }),
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: Text('${page.total} issued record${page.total == 1 ? '' : 's'}',
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                ),
                if (page.items.isNotEmpty)
                  TextButton.icon(
                    onPressed: () => _export(page.items),
                    icon: const Icon(Icons.ios_share_rounded, size: 16),
                    label: const Text('Export'),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            if (page.items.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.xl),
                child: EmptyStateView(
                  icon: Icons.history_outlined,
                  title: _search.isEmpty ? 'No samples issued' : 'No matches',
                  description: _search.isEmpty
                      ? 'Samples handed over on a visit appear here.'
                      : 'Nothing matches "$_search".',
                ),
              )
            else
              for (var i = 0; i < page.items.length; i++)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: _HistoryCard(entry: page.items[i])
                      .animate(delay: (i.clamp(0, 12) * 30).ms)
                      .fadeIn(duration: 200.ms),
                ),
            if (page.totalPages > 1)
              _Pager(
                page: page.page,
                totalPages: page.totalPages,
                total: page.total,
                onPrevious: () => setState(() => _page -= 1),
                onNext: () => setState(() => _page += 1),
              ),
          ],
        ),
      ),
    );
  }
}

class _HistoryCard extends StatelessWidget {
  const _HistoryCard({required this.entry});
  final SampleTransaction entry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(entry.productName,
                    style: AppTextStyles.headingSm,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  [entry.doctorName, entry.repName, entry.territory]
                      .whereType<String>()
                      .where((s) => s.isNotEmpty)
                      .join(' · '),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                ),
                Text(DateFormat('d MMM yyyy').format(entry.date),
                    style:
                        AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          PrBadge(entry.units.quantity(entry.quantity), tone: PrBadgeTone.brand),
        ],
      ),
    );
  }
}

// ── shared ───────────────────────────────────────────────────────────────

class _Pager extends StatelessWidget {
  const _Pager({
    required this.page,
    required this.totalPages,
    required this.total,
    required this.onPrevious,
    required this.onNext,
  });

  final int page;
  final int totalPages;
  final int total;
  final VoidCallback onPrevious;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.md),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton(
            tooltip: 'Previous page',
            icon: const Icon(Icons.chevron_left),
            onPressed: page <= 1 ? null : onPrevious,
          ),
          Text('$page / $totalPages · $total total',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          IconButton(
            tooltip: 'Next page',
            icon: const Icon(Icons.chevron_right),
            onPressed: page >= totalPages ? null : onNext,
          ),
        ],
      ),
    );
  }
}

/// Where sample stock physically is.
///
/// Read-only on mobile: moving stock from the warehouse onto a shelf is admin
/// work, but a rep needs to see what their territory holds before they plan a
/// day around it — and an admin needs to be able to fix it from here.
///
/// Moving stock used to be web-only, so an admin in the field could see a shelf
/// was wrong and not touch it. The action below covers both directions: onto a
/// shelf, and back off it again.
class _TerritoryStockTab extends ConsumerWidget {
  const _TerritoryStockTab();

  /// Stock movement requires Full Sample Operations access (or warehouse
  /// custody); a manager title by itself grants nothing here.
  bool _canMoveStock(WidgetRef ref) {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    return (permissions?.fulfilStock ?? false) ||
        (permissions?.can('sample_operations', AccessLevel.full) ?? false);
  }

  Future<void> _openMoveSheet(BuildContext context, WidgetRef ref) async {
    final moved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => const MoveStockSheet(),
    );
    if (moved == true) ref.invalidate(sampleStockProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(sampleStockProvider(null));

    return Scaffold(
      // The shell above already resizes; this Scaffold exists only to hang the
      // action button off, so it must not resize a second time.
      resizeToAvoidBottomInset: false,
      backgroundColor: Colors.transparent,
      floatingActionButton: _canMoveStock(ref)
          ? FloatingActionButton.extended(
              onPressed: () => _openMoveSheet(context, ref),
              icon: const Icon(Icons.swap_horiz_rounded),
              label: const Text('Move stock'),
            )
          : null,
      body: PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(sampleStockProvider(null)),
      child: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            SkeletonCard(height: 88),
            SizedBox(height: AppSpacing.sm),
            SkeletonCard(height: 88),
          ],
        ),
        error: (error, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load Headquarter stock",
              description: ApiFailure.from(error).userMessage,
              action: OutlinedButton(
                onPressed: () => ref.invalidate(sampleStockProvider(null)),
                child: const Text('Retry'),
              ),
            ),
          ],
        ),
        data: (shelves) {
          if (shelves.isEmpty) {
            return ListView(
              padding: const EdgeInsets.all(AppSpacing.lg),
              children: const [
                EmptyStateView(
                  icon: Icons.warehouse_outlined,
                  title: 'No sample stock in your Headquarter yet',
                  description:
                      'Shelves start empty. An admin moves stock across from the '
                      'warehouse, and it shows here once they do.',
                ),
              ],
            );
          }

          final onHand = ProductUnits.summary(shelves.expand((s)=>s.products).map((p)=>(quantity:p.onHand,units:p.units)));
          final available = ProductUnits.summary(shelves.expand((s)=>s.products).map((p)=>(quantity:p.available,units:p.units)));

          return ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              Row(
                children: [
                  Expanded(
                    child: PrKpiCard(
                      label: 'On hand',
                      value: onHand,
                      icon: Icons.inventory_2_outlined,
                      color: AppColors.info,
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: PrKpiCard(
                      label: 'Available',
                      value: available,
                      icon: Icons.check_circle_outline,
                      // Amber when the two differ: the gap is stock already
                      // planned for a doctor, and a rep planning a day needs
                      // the second number rather than the first.
                      color: available == onHand ? AppColors.success : AppColors.warning,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.lg),
              for (final shelf in shelves) _ShelfCard(shelf: shelf),
            ],
          );
        },
      ),
      ),
    );
  }
}

class _ShelfCard extends StatelessWidget {
  const _ShelfCard({required this.shelf});
  final TerritoryShelf shelf;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(shelf.territoryName ?? 'Unnamed Headquarter',
                          style: AppTextStyles.headingSm),
                      Text(
                        '${shelf.territoryCity ?? '—'} · ${shelf.products.length} product'
                        '${shelf.products.length == 1 ? '' : 's'}',
                        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                      ),
                    ],
                  ),
                ),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(ProductUnits.summary(shelf.products.map((p)=>(quantity:p.available,units:p.units))), style: AppTextStyles.headingMd),
                    Text('of ${ProductUnits.summary(shelf.products.map((p)=>(quantity:p.onHand,units:p.units)))}',
                        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                  ],
                ),
              ],
            ),
            if (shelf.products.isNotEmpty) ...[
              const Divider(height: AppSpacing.lg),
              for (final product in shelf.products)
                _ShelfProductRow(product: product),
            ],
          ],
        ),
      ),
    );
  }
}

class _ShelfProductRow extends StatelessWidget {
  const _ShelfProductRow({required this.product});
  final SampleShelfProduct product;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      childrenPadding: const EdgeInsets.only(left: AppSpacing.md),
      title: Text(product.productName,
          style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
      subtitle: Text(
        '${product.units.quantity(product.available)} available, ${product.units.quantity(product.reserved)} reserved, '
        '${product.batches.length} batch${product.batches.length == 1 ? '' : 'es'}',
        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
      ),
      children: [
        for (var index = 0; index < product.batches.length; index++)
          _ShelfLineRow(line: product.batches[index], fefoPosition: index + 1),
      ],
    );
  }
}

class _ShelfLineRow extends StatelessWidget {
  const _ShelfLineRow({required this.line, this.fefoPosition});
  final SampleShelfLine line;
  final int? fefoPosition;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // Amber inside 90 days, red once past — the horizon the Expiry Tracker uses.
    final expiryTone = line.isExpired
        ? AppColors.danger
        : line.isNearExpiry
            ? AppColors.warning
            : scheme.onSurfaceVariant;

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Batch ${line.batchNo}', style: AppTextStyles.bodyMd),
                Row(
                  children: [
                    if (fefoPosition == 1) ...[
                      const PrBadge('Use first', tone: PrBadgeTone.warning),
                      const SizedBox(width: AppSpacing.xs),
                    ],
                    Text('FEFO ${fefoPosition ?? '—'}',
                        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                    const SizedBox(width: AppSpacing.xs),
                    Text(
                      line.isExpired
                          ? '· expired'
                          : line.isNearExpiry
                              ? '· ${line.daysToExpiry}d left'
                              : '',
                      style: AppTextStyles.labelSm.copyWith(color: expiryTone),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text('${line.available}',
                  style: AppTextStyles.headingSm.copyWith(color: AppColors.sales500)),
              if (line.reserved > 0)
                Text('${line.reserved} planned',
                    style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        ],
      ),
    );
  }
}
