import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/batches_api.dart';
import '../../core/api/doctor_inventory_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/inventory_api.dart';
import '../../core/api/products_api.dart';
import '../../core/api/samples_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/skeleton.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
final _shortDate = DateFormat('d MMM yy');
final _longDate = DateFormat('d MMM yyyy');

enum _StatusView {
  active('Active'),
  critical('Critical ≤30d'),
  expiring('Expiring ≤90d'),
  quarantine('Quarantine'),
  expired('Expired'),
  recalled('Recalled');

  const _StatusView(this.label);
  final String label;
}

/// Batch Tracker — product batches, expiry dates, and batch-level status.
///
/// Was list-only on mobile via the generic module screen. Rebuilt with the
/// full workflow web has: create, edit (status + available qty only — dates,
/// batchNo, product and total quantity are immutable after creation, matching
/// the API's `UpdateBatch` schema), delete, and the recall confirmation flow.
/// Excel export/bulk-upload intentionally not ported — see
/// `inventory_screen.dart`'s module-level note for why.
class BatchesScreen extends ConsumerStatefulWidget {
  const BatchesScreen({this.expiringWithinDays, super.key});
  final int? expiringWithinDays;

  @override
  ConsumerState<BatchesScreen> createState() => _BatchesScreenState();
}

class _BatchesScreenState extends ConsumerState<BatchesScreen> {
  late BatchFilters _filters = widget.expiringWithinDays == null ? const BatchFilters() : BatchFilters(status: BatchStatus.active, expiringWithinDays: widget.expiringWithinDays);
  _StatusView? _statusView;
  String _query = '';

  bool get _canManage {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('batches', AccessLevel.full);
  }

  @override
  Widget build(BuildContext context) {
    final page = ref.watch(batchListProvider(_filters));
    final exceptions = ref.watch(inventoryExceptionsProvider);
    final canManage = _canManage;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: canManage
          ? FloatingActionButton.extended(
              onPressed: () => _openCreate(),
              icon: const Icon(Icons.add),
              label: const Text('Add Batch'),
            )
          : null,
      body: page.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ResponsiveGrid(
                minItemWidth: 140,
                children: [
                  SkeletonBox(height: 96, radius: AppRadius.lg),
                  SkeletonBox(height: 96, radius: AppRadius.lg),
                  SkeletonBox(height: 96, radius: AppRadius.lg),
                  SkeletonBox(height: 96, radius: AppRadius.lg),
                  SkeletonBox(height: 96, radius: AppRadius.lg),
                ],
              ),
              SizedBox(height: AppSpacing.md),
              SkeletonCard(height: 80),
              SkeletonCard(height: 80),
            ],
          ),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load batches',
          description: error is DioException && error.response?.statusCode == 403
              ? 'Your role does not have access to batch tracking.'
              : 'Check your connection and try again.',
        ),
        data: (result) {
          final all = result.items;
          final activeCount = all.where((b) => b.status == BatchStatus.active).length;
          final quarantCount = all.where((b) => b.status == BatchStatus.quarantine).length;
          final recalledCount = all.where((b) => b.status == BatchStatus.recalled).length;
          final criticalCount = all.where((b) => b.daysLeftNow >= 0 && b.daysLeftNow <= 30).length;
          final expiringSoon = all.where((b) => b.daysLeftNow >= 0 && b.daysLeftNow <= 90).length;

          var items = switch (_statusView) {
            _StatusView.active => all.where((b) => b.status == BatchStatus.active).toList(),
            _StatusView.critical => all.where((b) => b.daysLeftNow >= 0 && b.daysLeftNow <= 30).toList(),
            _StatusView.expiring => all.where((b) => b.daysLeftNow >= 0 && b.daysLeftNow <= 90).toList(),
            _StatusView.quarantine => all.where((b) => b.status == BatchStatus.quarantine).toList(),
            _StatusView.expired => all.where((b) => b.status == BatchStatus.expired).toList(),
            _StatusView.recalled => all.where((b) => b.status == BatchStatus.recalled).toList(),
            null => all,
          };
          final query = _query.trim().toLowerCase();
          if (query.isNotEmpty) {
            items = items
                .where((b) =>
                    b.batchNo.toLowerCase().contains(query) ||
                    (b.productName?.toLowerCase().contains(query) ?? false))
                .toList();
          }

          return PrRefreshIndicator(
            onRefresh: () async => ref.invalidate(batchListProvider(_filters)),
            child: CustomScrollView(
              slivers: [
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
                  sliver: SliverToBoxAdapter(
                    child: _KpiRow(
                      total: result.total,
                      active: activeCount,
                      quarantine: quarantCount,
                      recalled: recalledCount,
                      critical: criticalCount,
                    ),
                  ),
                ),
                if (expiringSoon > 0)
                  SliverPadding(
                    padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 0),
                    sliver: SliverToBoxAdapter(
                      child: _AlertBanner(
                        color: AppColors.warning,
                        text: '$expiringSoon batch${expiringSoon == 1 ? '' : 'es'} expiring within 90 days'
                            '${criticalCount > 0 ? ' — $criticalCount are critical (≤30 days)' : ''}',
                      ),
                    ),
                  ),
                if (recalledCount > 0)
                  SliverPadding(
                    padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 0),
                    sliver: SliverToBoxAdapter(
                      child: _AlertBanner(
                        color: AppColors.danger,
                        text: '$recalledCount batch${recalledCount == 1 ? '' : 'es'} under recall — ensure '
                            'these are quarantined and not dispatched',
                      ),
                    ),
                  ),
                if (exceptions.valueOrNull?.items.isNotEmpty == true)
                  SliverPadding(
                    padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, 0),
                    sliver: SliverToBoxAdapter(
                      child: _ExceptionQueue(
                        page: exceptions.valueOrNull!,
                        canResolve: canManage,
                        onResolve: _resolveException,
                      ),
                    ),
                  ),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
                  sliver: SliverToBoxAdapter(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        PrSearchField(
                          hintText: 'Batch no or product…',
                          recentKey: 'batches',
                          initialValue: _query,
                          onChanged: (v) => setState(() => _query = v),
                        ),
                        const SizedBox(height: AppSpacing.sm),
                        SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: PrFilterChips<_StatusView>(
                            options: [
                              const PrFilterOption(value: null, label: 'All statuses'),
                              for (final view in _StatusView.values)
                                PrFilterOption(value: view, label: view.label),
                            ],
                            selected: _statusView,
                            onSelected: (v) => setState(() => _statusView = v),
                          ),
                        ),
                        const SizedBox(height: AppSpacing.sm),
                        _ProductFilterField(
                          value: _filters.productId,
                          onChanged: (id) => setState(() => _filters = _filters.copyWith(productId: () => id, page: 1)),
                        ),
                      ],
                    ),
                  ),
                ),
                if (items.isEmpty)
                  SliverToBoxAdapter(
                    child: EmptyStateView(
                      icon: Icons.inventory_2_outlined,
                      title: 'No batches found',
                      description: all.isEmpty
                          ? 'Add product batches to enable expiry tracking and batch-level inventory control.'
                          : 'Try adjusting your filters.',
                      action: all.isEmpty && canManage
                          ? FilledButton.icon(onPressed: _openCreate, icon: const Icon(Icons.add), label: const Text('Add Batch'))
                          : null,
                    ),
                  )
                else
                  SliverList.separated(
                    itemCount: items.length,
                    separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (context, i) => Padding(
                      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                      child: _BatchCard(
                        batch: items[i],
                        canManage: canManage,
                        onEdit: () => _openEdit(items[i]),
                        onDelete: () => _confirmDelete(items[i]),
                      ),
                    ),
                  ),
                const SliverPadding(padding: EdgeInsets.only(bottom: AppSpacing.xxl)),
              ],
            ),
          );
        },
      ),
    );
  }

  void _refresh() {
    ref.invalidate(batchListProvider(_filters));
    ref.invalidate(inventoryExceptionsProvider);
    ref.invalidate(companyStockProvider);
    ref.invalidate(managedProductsProvider);
    ref.invalidate(sampleInventoryProvider);
  }

  Future<void> _resolveException(InventoryExceptionEntry item) async {
    final reason = TextEditingController();
    var resolution = item.canReallocate ? 'reallocated' : 'acknowledged';
    var saving = false;
    String? error;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheetContext) => StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          final options = <MapEntry<String, String>>[
            if (item.canReallocate) const MapEntry('reallocated', 'Release and reallocate by FEFO'),
            const MapEntry('supplier_return', 'Supplier return'),
            const MapEntry('write_off', 'Write off'),
            const MapEntry('destroyed', 'Destroyed'),
            const MapEntry('corrected', 'Balance corrected separately'),
            const MapEntry('acknowledged', 'Acknowledge / no stock movement'),
          ];
          return Padding(
            padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + MediaQuery.viewInsetsOf(sheetContext).bottom),
            child: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
                Text('Resolve ${item.batchNo}', style: AppTextStyles.headingLg),
                const SizedBox(height: AppSpacing.xs),
                Text('${item.productName} · ${item.type.replaceAll('_', ' ')}', style: AppTextStyles.bodySm),
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: resolution,
                  decoration: const InputDecoration(labelText: 'Resolution *'),
                  items: [for (final option in options) DropdownMenuItem(value: option.key, child: Text(option.value))],
                  onChanged: saving ? null : (value) => setSheetState(() => resolution = value ?? resolution),
                ),
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: reason,
                  maxLines: 3,
                  decoration: const InputDecoration(labelText: 'Audit reason *'),
                  onChanged: (_) => setSheetState(() {}),
                ),
                if (error != null) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Text(error!, style: const TextStyle(color: AppColors.danger)),
                ],
                const SizedBox(height: AppSpacing.lg),
                FilledButton(
                  onPressed: saving || reason.text.trim().length < 3 ? null : () async {
                    setSheetState(() { saving = true; error = null; });
                    try {
                      await ref.read(batchesApiProvider).resolveException(
                        item.id, resolution: resolution, reason: reason.text,
                      );
                      if (sheetContext.mounted) Navigator.of(sheetContext).pop(true);
                    } on DioException catch (e) {
                      setSheetState(() { saving = false; error = ApiFailure.from(e).userMessage; });
                    }
                  },
                  child: saving
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Text('Resolve exception'),
                ),
              ]),
            ),
          );
        },
      ),
    );
    reason.dispose();
    if (saved == true && mounted) {
      showAppSnack(context, 'Inventory exception resolved');
      _refresh();
    }
  }

  Future<void> _openCreate() async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const _BatchFormSheet(),
    );
    if (saved == true) _refresh();
  }

  Future<void> _openEdit(Batch batch) async {
    final saved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _EditBatchSheet(batch: batch),
    );
    if (saved == true) _refresh();
  }

  Future<void> _confirmDelete(Batch batch) async {
    String? error;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Delete batch'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${batch.productName ?? 'Product'} · ${batch.batchNo}',
                  style: const TextStyle(fontWeight: FontWeight.w600)),
              Text('Exp: ${_longDate.format(batch.expiryDate)} · ${batch.units.quantity(batch.quantity)} received',
                  style: AppTextStyles.labelSm),
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: const Text(
                  'This action cannot be undone. Any secondary orders or stockist inventory '
                  'linked to this batch will lose their batch reference — the order records '
                  'themselves are kept. For pharma audit compliance, consider setting status to '
                  'Expired or Recalled instead of deleting, to preserve the traceability trail.',
                  style: TextStyle(fontSize: 12),
                ),
              ),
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
                // Report what the server said, not a guess.
                //
                // Both branches used to claim "the batch may be referenced by
                // active records". No such check exists — `DELETE /batches/:id`
                // looks the row up and deletes it. The message was inherited
                // from the transport bug that made *every* delete fail, so a
                // permissions problem, a missing row and a network drop all
                // read as a dependency conflict that was never real.
                try {
                  final ok = await ref.read(batchesApiProvider).delete(batch.id);
                  if (ok && ctx.mounted) {
                    Navigator.of(ctx).pop(true);
                  } else {
                    setDialogState(() => error = 'Delete failed. Please try again.');
                  }
                } on DioException catch (e) {
                  final failure = ApiFailure.from(e);
                  setDialogState(() => error = failure.userMessage);
                }
              },
              child: const Text('Delete Batch'),
            ),
          ],
        ),
      ),
    );
    if (confirmed == true && mounted) {
      showAppSnack(context, 'Batch deleted');
      _refresh();
    }
  }
}

class _ExceptionQueue extends StatelessWidget {
  const _ExceptionQueue({required this.page, required this.canResolve, required this.onResolve});
  final InventoryExceptionPage page;
  final bool canResolve;
  final ValueChanged<InventoryExceptionEntry> onResolve;

  @override
  Widget build(BuildContext context) => PrCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const Icon(Icons.report_problem_outlined, color: AppColors.danger),
            const SizedBox(width: AppSpacing.sm),
            Expanded(child: Text('Expiry & stock exceptions (${page.total})', style: AppTextStyles.headingSm)),
          ]),
          const SizedBox(height: AppSpacing.xs),
          Text(
            'Dispatch stays blocked until affected reservations are reallocated or an audited disposition is recorded.',
            style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.sm),
          for (final item in page.items.take(5)) ...[
            const Divider(height: 16),
            Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${item.productName} · ${item.batchNo}', style: AppTextStyles.labelMd),
                Text(
                  '${item.type.replaceAll('_', ' ')}${item.referenceType == null ? '' : ' · ${item.referenceType!.replaceAll('_', ' ')}'}',
                  style: AppTextStyles.labelSm,
                ),
              ])),
              if (canResolve) TextButton(onPressed: () => onResolve(item), child: const Text('Resolve')),
            ]),
          ],
          if (page.total > 5) Text('+ ${page.total - 5} more exceptions', style: AppTextStyles.labelSm),
        ]),
      );
}

class _KpiRow extends StatelessWidget {
  const _KpiRow({
    required this.total,
    required this.active,
    required this.quarantine,
    required this.recalled,
    required this.critical,
  });

  final int total;
  final int active;
  final int quarantine;
  final int recalled;
  final int critical;

  @override
  Widget build(BuildContext context) {
    return ResponsiveGrid(
      minItemWidth: 140,
      children: [
        KpiMetricCard(
          title: 'Total',
          value: '$total',
          icon: Icons.inventory_2_outlined,
          accentColor: AppColors.brand500,
          subtitle: 'All batches',
        ),
        KpiMetricCard(
          title: 'Active',
          value: '$active',
          icon: Icons.check_circle_outline,
          accentColor: AppColors.success,
          subtitle: 'Dispatch-ready',
        ),
        KpiMetricCard(
          title: 'Quarantine',
          value: '$quarantine',
          icon: Icons.block_outlined,
          accentColor: quarantine > 0 ? AppColors.warning : AppColors.success,
          subtitle: quarantine > 0 ? 'Holding' : 'None held',
          trendText: quarantine > 0 ? 'Review' : 'Clear',
          isPositiveTrend: quarantine == 0,
        ),
        KpiMetricCard(
          title: 'Recalled',
          value: '$recalled',
          icon: Icons.dangerous_outlined,
          accentColor: recalled > 0 ? AppColors.danger : AppColors.success,
          subtitle: recalled > 0 ? 'Must not dispatch' : 'None recalled',
          trendText: recalled > 0 ? 'Quarantine' : 'Clear',
          isPositiveTrend: recalled == 0,
        ),
        KpiMetricCard(
          title: 'Critical ≤30d',
          value: '$critical',
          icon: Icons.timer_outlined,
          accentColor: critical > 0 ? AppColors.danger : AppColors.success,
          subtitle: 'Near expiry',
          trendText: critical > 0 ? 'Act now' : 'Clear',
          isPositiveTrend: critical == 0,
        ),
      ],
    );
  }
}

class _AlertBanner extends StatelessWidget {
  const _AlertBanner({required this.color, required this.text});
  final Color color;
  final String text;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(AppSpacing.sm),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(AppRadius.sm)),
        child: Row(
          children: [
            Icon(Icons.warning_amber_rounded, size: 16, color: color),
            const SizedBox(width: AppSpacing.xs),
            Expanded(child: Text(text, style: AppTextStyles.bodySm.copyWith(color: color))),
          ],
        ),
      );
}

class _ProductFilterField extends ConsumerWidget {
  const _ProductFilterField({required this.value, required this.onChanged});
  final String? value;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final products = ref.watch(productsProvider('')).valueOrNull ?? const <ProductSummary>[];
    return DropdownButtonFormField<String>(
      isExpanded: true,
      initialValue: value,
      decoration: const InputDecoration(labelText: 'Product', isDense: true),
      items: [
        const DropdownMenuItem(value: null, child: Text('All products')),
        for (final p in products) DropdownMenuItem(value: p.id, child: Text(p.name, overflow: TextOverflow.ellipsis)),
      ],
      onChanged: onChanged,
    );
  }
}

class _BatchCard extends StatelessWidget {
  const _BatchCard({required this.batch, required this.canManage, required this.onEdit, required this.onDelete});
  final Batch batch;
  final bool canManage;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return PrCard(
      accentColor: batch.status == BatchStatus.recalled ? AppColors.danger : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(batch.productName ?? 'Product', style: AppTextStyles.headingSm),
                    if (batch.productCategory != null)
                      Text(batch.productCategory!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    Text(batch.batchNo, style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace')),
                    Text(batch.stockClass.replaceAll('_', ' '), style: AppTextStyles.labelSm.copyWith(color: muted)),
                  ],
                ),
              ),
              _StatusBadge(batch.status),
              if (canManage)
                PopupMenuButton<String>(
                  icon: const Icon(Icons.more_vert, size: 18),
                  onSelected: (a) => a == 'edit' ? onEdit() : onDelete(),
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: 'edit', child: Text('Edit batch')),
                    PopupMenuItem(value: 'delete', child: Text('Delete batch')),
                  ],
                ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            spacing: AppSpacing.md,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (batch.manufacturedDate != null)
                Text('Mfg ${_shortDate.format(batch.manufacturedDate!)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.calendar_today_outlined, size: 12),
                  const SizedBox(width: 2),
                  Text('Exp ${_shortDate.format(batch.expiryDate)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
              ),
              _DaysLeftBadge(batch: batch),
              if (batch.useFirst)
                const PrBadge('Use first', tone: PrBadgeTone.success)
              else if (batch.fefoPosition != null)
                Text('FEFO #${batch.fefoPosition}', style: AppTextStyles.labelSm.copyWith(color: muted)),
              if (batch.isPastActive)
                const Tooltip(
                  message: 'Status is Active but batch has passed its expiry date — update status to Expired',
                  child: Icon(Icons.warning_amber_rounded, size: 14, color: AppColors.warning),
                ),
            ],
          ),
          const SizedBox(height: AppSpacing.xs),
          Row(
            children: [
              Text('Physical ${batch.units.quantity(batch.physicalOnHand)}', style: AppTextStyles.labelMd),
              const SizedBox(width: AppSpacing.md),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('Usable ${batch.units.quantity(batch.usableAvailable)}',
                      style: AppTextStyles.labelMd.copyWith(
                        color: batch.usableAvailable == 0 ? AppColors.danger : null,
                        fontWeight: FontWeight.w700,
                      )),
                  if (batch.usableAvailable == 0) ...[
                    const SizedBox(width: 2),
                    const Icon(Icons.warning_amber_rounded, size: 12, color: AppColors.danger),
                  ],
                ],
              ),
            ],
          ),
          if (batch.reservedQty > 0 || batch.heldQty > 0) ...[
            const SizedBox(height: AppSpacing.xs),
            Text('Reserved ${batch.units.quantity(batch.reservedQty)} · Held ${batch.units.quantity(batch.heldQty)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
          ],
          if (batch.receiptReference != null || batch.supplier != null) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(
              '${batch.receiptReference == null ? '' : 'GRN ${batch.receiptReference}'}'
              '${batch.receiptReference != null && batch.supplier != null ? ' · ' : ''}'
              '${batch.supplier ?? ''}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
          if (batch.receiptNotes != null && batch.receiptNotes!.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(batch.receiptNotes!, style: AppTextStyles.labelSm.copyWith(color: muted)),
          ],
        ],
      ),
    );
  }
}

class _DaysLeftBadge extends StatelessWidget {
  const _DaysLeftBadge({required this.batch});
  final Batch batch;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final d = batch.daysLeftNow;
    return switch (batch.expiryTier) {
      'expired' => const PrBadge('Expired', tone: PrBadgeTone.neutral),
      'danger' => Text('${d}d', style: AppTextStyles.labelMd.copyWith(color: AppColors.danger, fontWeight: FontWeight.w700)),
      'warning-bold' => Text('${d}d', style: AppTextStyles.labelMd.copyWith(color: AppColors.warning, fontWeight: FontWeight.w700)),
      'warning' => Text('${d}d', style: AppTextStyles.labelMd.copyWith(color: AppColors.warning)),
      _ => Text('${d}d', style: AppTextStyles.labelMd.copyWith(color: muted)),
    };
  }
}

class _StatusBadge extends StatelessWidget {
  const _StatusBadge(this.status);
  final BatchStatus status;

  @override
  Widget build(BuildContext context) => PrBadge(
        status.label,
        tone: switch (status) {
          BatchStatus.active => PrBadgeTone.success,
          BatchStatus.quarantine => PrBadgeTone.warning,
          BatchStatus.expired => PrBadgeTone.neutral,
          BatchStatus.recalled => PrBadgeTone.danger,
        },
      );
}

// ── Create batch sheet ─────────────────────────────────────────────────

class _BatchFormSheet extends ConsumerStatefulWidget {
  const _BatchFormSheet();

  @override
  ConsumerState<_BatchFormSheet> createState() => _BatchFormSheetState();
}

class _BatchFormSheetState extends ConsumerState<_BatchFormSheet> {
  String? _productId;
  final _batchNo = TextEditingController();
  final _receiptReference = TextEditingController();
  final _supplier = TextEditingController();
  final _receiptNotes = TextEditingController();
  String _stockClass = 'saleable';
  DateTime? _manufacturedDate;
  DateTime? _expiryDate;
  final _quantity = TextEditingController();
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _batchNo.dispose();
    _quantity.dispose();
    _receiptReference.dispose();
    _supplier.dispose();
    _receiptNotes.dispose();
    super.dispose();
  }

  bool get _canSubmit =>
      _productId != null && _batchNo.text.trim().isNotEmpty && _expiryDate != null &&
      _receiptReference.text.trim().isNotEmpty && (int.tryParse(_quantity.text) ?? 0) > 0;

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final result = await ref.read(batchesApiProvider).create(
            productId: _productId!,
            unitVersion: ref.read(productsProvider('')).valueOrNull?.where((product) => product.id == _productId).firstOrNull?.units.version,
            batchNo: _batchNo.text,
            expiryDate: _expiryDate!,
            quantity: int.parse(_quantity.text),
            manufacturedDate: _manufacturedDate,
            stockClass: _stockClass,
            receiptReference: _receiptReference.text,
            supplier: _supplier.text,
            receiptNotes: _receiptNotes.text,
          );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = 'Failed to create batch — batch number may already exist for this product.');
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
    final products = ref.watch(productsProvider('')).valueOrNull ?? const <ProductSummary>[];

    return UnsavedChangesGuard(
        controllers: [_batchNo, _quantity, _receiptReference, _supplier, _receiptNotes],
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
              const Text('Add product batch', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: _productId,
                decoration: const InputDecoration(labelText: 'Product *'),
                items: [for (final p in products) DropdownMenuItem(
                  value: p.id,
                  child: Text('${p.name}${p.category.isNotEmpty ? ' — ${p.category}' : ''} · ${_shortProductId(p.id)}', overflow: TextOverflow.ellipsis),
                )],
                onChanged: (v) => setState(() => _productId = v),
              ),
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
                inputFormatters: const [_UpperCaseFormatter()],
                style: const TextStyle(fontFamily: 'monospace'),
                decoration: const InputDecoration(labelText: 'Batch number *', hintText: 'B2025001'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                Expanded(
                  child: _DateField(label: 'Manufactured date', value: _manufacturedDate, onPicked: (d) => setState(() => _manufacturedDate = d)),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: _DateField(label: 'Expiry date *', value: _expiryDate, onPicked: (d) => setState(() => _expiryDate = d)),
                ),
              ]),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _quantity,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(
                  labelText: 'Received quantity (${products.where((product) => product.id == _productId).firstOrNull?.units.plural ?? 'units'}) *',
                  hintText: 'e.g. 1000',
                  helperText: 'Recorded as a receipt movement; corrections use an audited adjustment.',
                ),
                onChanged: (_) => setState(() {}),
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
              TextField(controller: _receiptNotes, decoration: const InputDecoration(labelText: 'Receipt notes'), maxLines: 2),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(children: [
                Expanded(child: OutlinedButton(onPressed: () => Navigator.maybePop(context), child: const Text('Cancel'))),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: FilledButton(
                    onPressed: _saving || !_canSubmit ? null : _submit,
                    child: _saving
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Text('Add Batch'),
                  ),
                ),
              ]),
            ],
          ),
        ),
      ),
      );
  }
}

String _shortProductId(String id) => id.length <= 8 ? id : id.substring(id.length - 8);

class _UpperCaseFormatter extends TextInputFormatter {
  const _UpperCaseFormatter();
  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) =>
      newValue.copyWith(text: newValue.text.toUpperCase());
}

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
          context: context, initialDate: value ?? now,
          firstDate: DateTime(now.year - 2), lastDate: DateTime(now.year + 5),
        );
        onPicked(picked);
      },
      child: InputDecorator(
        decoration: InputDecoration(labelText: label, isDense: true),
        child: Text(value == null ? 'Select' : _shortDate.format(value!),
            style: AppTextStyles.bodySm.copyWith(color: value == null ? muted : null)),
      ),
    );
  }
}

// ── Edit batch sheet (status + available qty, with recall guard) ───────

class _EditBatchSheet extends ConsumerStatefulWidget {
  const _EditBatchSheet({required this.batch});
  final Batch batch;

  @override
  ConsumerState<_EditBatchSheet> createState() => _EditBatchSheetState();
}

class _EditBatchSheetState extends ConsumerState<_EditBatchSheet> {
  late BatchStatus _status = widget.batch.status;
  final _statusReason = TextEditingController();
  String? _recallReason;
  bool _recallConfirmed = false;
  bool _saving = false;
  String? _error;

  bool get _isRecalling => _status == BatchStatus.recalled && widget.batch.status != BatchStatus.recalled;
  bool get _statusChanged => _status != widget.batch.status;
  bool get _canSubmit => _statusChanged && (_isRecalling
      ? (_recallReason != null && _recallReason!.isNotEmpty && _recallConfirmed)
      : _statusReason.text.trim().isNotEmpty);

  @override
  void dispose() {
    _statusReason.dispose();
    super.dispose();
  }

  void _onStatusChanged(BatchStatus? status) {
    setState(() {
      _status = status ?? _status;
      _recallReason = null;
      _recallConfirmed = false;
      _statusReason.clear();
    });
  }

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final result = await ref.read(batchesApiProvider).update(
            widget.batch.id,
            status: _status,
            reason: _isRecalling ? _recallReason! : _statusReason.text.trim(),
          );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = 'Failed to update batch.');
      }
    } on DioException catch (_) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = 'Failed to update batch.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final batch = widget.batch;

    return UnsavedChangesGuard(
        controllers: [_statusReason],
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
              Text('Edit batch — ${batch.batchNo}', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(batch.productName ?? 'Product', style: AppTextStyles.labelMd),
                    Text('Exp: ${_longDate.format(batch.expiryDate)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                    Text('Total received: ${batch.units.quantity(batch.quantity)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                    if (batch.manufacturedDate != null)
                      Text('Mfg: ${_longDate.format(batch.manufacturedDate!)}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                  ],
                ),
              ),
              if (batch.isPastActive) ...[
                const SizedBox(height: AppSpacing.sm),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(color: AppColors.warning.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(AppRadius.sm)),
                  child: const Text(
                    'This batch has passed its expiry date but status is still Active. '
                    'Update status to Expired to prevent dispatch.',
                    style: TextStyle(fontSize: 12, color: AppColors.warning),
                  ),
                ),
              ],
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<BatchStatus>(
                initialValue: _status,
                decoration: const InputDecoration(labelText: 'Status'),
                items: [for (final s in BatchStatus.values) DropdownMenuItem(value: s, child: Text(s.label))],
                onChanged: _onStatusChanged,
              ),
              if (_statusChanged && !_isRecalling) ...[
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: _statusReason,
                  maxLines: 2,
                  decoration: const InputDecoration(
                    labelText: 'Audit reason *',
                    helperText: 'Required for quarantine, reinstatement and other lifecycle changes.',
                  ),
                  onChanged: (_) => setState(() {}),
                ),
              ],
              if (_isRecalling) ...[
                const SizedBox(height: AppSpacing.md),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.md),
                  decoration: BoxDecoration(color: AppColors.danger.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(AppRadius.sm)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Row(
                        children: [
                          Icon(Icons.warning_amber_rounded, size: 16, color: AppColors.danger),
                          SizedBox(width: AppSpacing.xs),
                          Expanded(
                            child: Text(
                              'Initiating a recall is a serious action. This batch will be flagged as '
                              'recalled and must not be dispatched.',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppColors.danger),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      DropdownButtonFormField<String>(
                        isExpanded: true,
                        initialValue: _recallReason,
                        decoration: const InputDecoration(labelText: 'Recall reason *', hintText: 'Select reason…'),
                        items: [for (final r in recallReasons) DropdownMenuItem(value: r, child: Text(r))],
                        onChanged: (v) => setState(() => _recallReason = v),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      CheckboxListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        value: _recallConfirmed,
                        onChanged: (v) => setState(() => _recallConfirmed = v ?? false),
                        title: Text('I confirm batch ${batch.batchNo} must be recalled and immediately quarantined.',
                            style: const TextStyle(fontSize: 12)),
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: AppSpacing.md),
              Text('Free balance: ${batch.units.quantity(batch.availableQty)}. Use Inventory Hub → Adjust stock for an audited batch correction.', style: AppTextStyles.bodySm.copyWith(color: muted)),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(children: [
                Expanded(child: OutlinedButton(onPressed: () => Navigator.maybePop(context), child: const Text('Cancel'))),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: FilledButton(
                    style: _isRecalling ? FilledButton.styleFrom(backgroundColor: AppColors.danger) : null,
                    onPressed: _saving || !_canSubmit ? null : _submit,
                    child: _saving
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : Text(_isRecalling ? 'Initiate Recall' : 'Save status'),
                  ),
                ),
              ]),
            ],
          ),
        ),
      ),
      );
  }
}
