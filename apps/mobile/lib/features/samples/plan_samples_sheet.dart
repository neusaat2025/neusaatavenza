import 'package:flutter/foundation.dart' show mapEquals;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/samples_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/qty_stepper.dart';
import '../../shared/widgets/skeleton.dart';
import '../../core/api/tour_plan_api.dart';
import '../../core/models/product_units.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

/// Choose what to carry for one doctor on one day.
///
/// Drawn from the territory shelf rather than the master warehouse, because
/// that is what the rep can physically reach. Each row is a product; the
/// server resolves its batch allocation using FEFO when the plan is saved.
///
/// **Returns a selection; saves nothing.** It used to write to the server the
/// moment it closed, which reserved stock immediately — so a rep who opened the
/// picker, chose ten units and then abandoned the day left ten units held
/// against a day nobody ever planned. The tour plan around it is a local draft
/// persisted by an explicit save, and this now follows the same rule: the
/// caller holds the selection and the day writes it when the plan is saved.
///
/// Nothing is deducted even then. A plan is only a plan — the units stay on the
/// shelf until the visit hands them over — and `available` elsewhere subtracts
/// these rows at read time. That is why a plan whose day passes needs no
/// cleanup: it simply stops counting.
/// Batch count above which the picker offers a search field.
///
/// Roughly where the list stops fitting: the sheet is capped at a little over
/// half the screen and the rows are two lines each, so about six is the point a
/// rep starts scrolling to find a product. Below that everything is already on
/// screen and a search box would only take the top of the sheet.
///
/// One row per product. A full territory shelf still passes this quickly.
const int _searchFrom = 5;

class PlanSamplesSheet extends ConsumerStatefulWidget {
  const PlanSamplesSheet({
    required this.doctorId,
    required this.date,
    this.initial = const [],
    this.otherHolds = const {},
    super.key,
  });

  final String doctorId;
  final DateTime date;

  /// The draft the caller is already holding for this doctor.
  final List<PlannedSampleLine> initial;

  /// Units the rest of this day's draft is already holding, by product.
  ///
  /// Those picks have not reached the server yet — the day persists when it
  /// closes — so the shelf figure does not know about them. Without this,
  /// planning for one doctor and then opening the next on the same day offered
  /// the same units twice, and the save then refused the second one.
  final Map<String, int> otherHolds;

  @override
  ConsumerState<PlanSamplesSheet> createState() => _PlanSamplesSheetState();
}

class _PlanSamplesSheetState extends ConsumerState<PlanSamplesSheet> {
  /// Product quantities; batch allocation is an automatic FEFO detail.
  final Map<String, int> _qty = {};
  bool _seeded = false;
  String? _error;

  /// What this plan already had saved, keyed by product.
  ///
  /// Kept apart from [_qty] deliberately. The server's `reserved` already
  /// subtracts these rows, so `available` under-counts by exactly this much and
  /// the ceiling has to add it back. Adding the *live* [_qty] back instead made
  /// the ceiling grow with every keystroke — set 8 of 8 and the limit became
  /// 16, then 24 — so a plan could be saved for far more than the shelf holds.
  final Map<String, int> _savedQty = {};
  final Map<String, List<PlannedBatchAllocation>> _savedAllocations = {};
  final Map<String, List<PlannedBatchAllocation>> _overrideAllocations = {};
  final Map<String, String> _overrideReasons = {};
  bool _overrideChanged = false;

  /// The quantities this sheet opened with, so leaving is only questioned when
  /// something actually changed.
  ///
  /// Taken here rather than by [FormExtras], because the seed arrives with the
  /// async shelf — a baseline captured at first build would be the empty map and
  /// every sheet would read as dirty the moment its stock loaded.
  final Map<String, int> _openedWith = {};

  /// Filters the batch list. A territory carrying a full catalogue puts dozens
  /// of batches in this sheet, and scrolling for one product is not a search.
  final _searchCtrl = TextEditingController();
  String _search = '';

  /// Seed from the caller's draft first, then from what the server already has.
  ///
  /// The draft wins: it is what the rep has picked in this editing session and
  /// has not saved yet. Reading only the server was the reason reopening showed
  /// zero — the caller had the selection and this sheet never asked for it.
  ///
  /// `_savedQty` tracks the *persisted* figure separately, because the server's
  /// `reserved` already subtracts those rows from `available`; the ceiling has
  /// to add them back. Adding the live `_qty` back instead made the ceiling grow
  /// with every keystroke.
  void _seed(List<PlannedSample> saved) {
    if (_seeded) return;
    _seeded = true;
    for (final p in saved) {
      if (p.doctorId == widget.doctorId) {
        _qty[p.productId] = (_qty[p.productId] ?? 0) + p.plannedQty;
        _savedQty[p.productId] = (_savedQty[p.productId] ?? 0) + p.plannedQty;
        (_savedAllocations[p.productId] ??= []).add(PlannedBatchAllocation(
          batchId: p.batchId,
          batchNo: p.batchNo,
          quantity: p.plannedQty,
        ));
      }
    }
    final initialByProduct = <String, int>{};
    for (final line in widget.initial) {
      initialByProduct[line.productId] =
          (initialByProduct[line.productId] ?? 0) + line.quantity;
    }
    for (final entry in initialByProduct.entries) {
      _qty[entry.key] = entry.value;
    }
    for (final line in widget.initial) {
      if (line.allocations.isNotEmpty) {
        _savedAllocations[line.productId] = line.allocations;
        _savedQty[line.productId] =
            line.allocations.fold(0, (sum, row) => sum + row.quantity);
      }
      if (line.allocationMode == 'audited_override') {
        _overrideAllocations[line.productId] = line.allocations;
        if (line.overrideReason != null)
          _overrideReasons[line.productId] = line.overrideReason!;
      }
    }
    _openedWith.addAll(_qty);
  }

  /// A quantity was typed, raised or cleared and not handed back yet.
  ///
  /// The search box is deliberately not part of this: a typed query is not work
  /// to lose, and asking about it would make the search feel like a trap.
  bool get _selectionChanged =>
      !mapEquals(_qty, _openedWith) || _overrideChanged;

  /// Hand the selection back. Nothing is written here.
  ///
  /// Every batch on screen is returned, including the ones left at zero: that
  /// is how unticking a product removes a line the caller was already holding,
  /// without needing a separate delete.
  void _apply(List<SampleShelfProduct> products) {
    Navigator.of(context).pop([
      for (final product in products)
        if ((_qty[product.productId] ?? 0) > 0)
          PlannedSampleLine(
            doctorId: widget.doctorId,
            productId: product.productId,
            productName: product.productName,
            units: product.units,
            unitVersion: product.units.version,
            quantity: _qty[product.productId]!,
            allocations: _overrideAllocations[product.productId] ??
                _savedAllocations[product.productId] ??
                const [],
            allocationMode: _overrideAllocations.containsKey(product.productId)
                ? 'audited_override'
                : 'automatic_fefo',
            overrideReason: _overrideReasons[product.productId],
          ),
    ]);
  }

  String _allocationPreview(SampleShelfProduct product) {
    var remaining = _qty[product.productId] ?? 0;
    if (remaining == 0) return 'select a quantity';
    final parts = <String>[];
    var heldElsewhere = widget.otherHolds[product.productId] ?? 0;
    for (final batch in product.batches) {
      final fromBatch =
          (batch.available - heldElsewhere).clamp(0, batch.available);
      heldElsewhere = (heldElsewhere - batch.available).clamp(0, 1 << 30);
      final savedHere = (_savedAllocations[product.productId] ??
              const <PlannedBatchAllocation>[])
          .where((allocation) => allocation.batchId == batch.batchId)
          .fold<int>(0, (sum, allocation) => sum + allocation.quantity);
      final capacity = fromBatch + savedHere;
      final take = remaining.clamp(0, capacity);
      if (take > 0) parts.add('${batch.batchNo} × $take');
      remaining -= take;
      if (remaining == 0) break;
    }
    return parts.join(' + ');
  }

  Future<void> _chooseOverride(SampleShelfProduct product) async {
    final quantity = _qty[product.productId] ?? 0;
    if (quantity <= 0) return;
    int savedIn(String batchId) =>
        (_savedAllocations[product.productId] ?? const [])
            .where((allocation) => allocation.batchId == batchId)
            .fold(0, (sum, allocation) => sum + allocation.quantity);
    final usable = product.batches
        .where((batch) =>
            !batch.expiryDate.isBefore(DateTime(
                widget.date.year, widget.date.month, widget.date.day)) &&
            batch.available + savedIn(batch.batchId) >= quantity)
        .toList();
    if (usable.isEmpty) {
      setState(() => _error =
          'No single usable batch can cover this quantity. Use automatic FEFO.');
      return;
    }
    String batchId =
        _overrideAllocations[product.productId]?.firstOrNull?.batchId ??
            usable.first.batchId;
    final reason =
        TextEditingController(text: _overrideReasons[product.productId] ?? '');
    final chosen = await showDialog<({String batchId, String reason})>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text('Choose batch · ${product.productName}'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              DropdownButtonFormField<String>(
                initialValue: batchId,
                decoration: const InputDecoration(labelText: 'Batch *'),
                items: [
                  for (final batch in usable)
                    DropdownMenuItem(
                      value: batch.batchId,
                      child: Text(
                          '${batch.batchNo} · ${batch.available + savedIn(batch.batchId)} available'),
                    ),
                ],
                onChanged: (value) {
                  if (value != null) setDialogState(() => batchId = value);
                },
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: reason,
                autofocus: true,
                maxLength: 500,
                decoration: const InputDecoration(
                  labelText: 'Override reason *',
                  hintText: 'Explain why this batch should be used',
                ),
                onChanged: (_) => setDialogState(() {}),
              ),
            ],
          ),
          actions: [
            TextButton(
                // Closes only this reason dialog (it has no PopScope); spelled
                // maybePop like every other Cancel in a guarded sheet.
                onPressed: () => Navigator.maybePop(context),
                child: const Text('Cancel')),
            FilledButton(
              onPressed: reason.text.trim().length < 3
                  ? null
                  : () => Navigator.pop(
                      context, (batchId: batchId, reason: reason.text.trim())),
              child: const Text('Use this batch'),
            ),
          ],
        ),
      ),
    );
    reason.dispose();
    if (chosen == null || !mounted) return;
    final row = usable.firstWhere((batch) => batch.batchId == chosen.batchId);
    setState(() {
      _overrideAllocations[product.productId] = [
        PlannedBatchAllocation(
          batchId: row.batchId,
          batchNo: row.batchNo,
          expiryDate: row.expiryDate,
          quantity: quantity,
        )
      ];
      _overrideReasons[product.productId] = chosen.reason;
      _overrideChanged = true;
      _error = null;
    });
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    final canOverrideFefo = permissions?.isWarehouse == true ||
        permissions?.can('batches', AccessLevel.full) == true;
    // The one shelf this plan would draw on, resolved server-side by the same
    // call the save uses. This used to read `sampleStockProvider(null)`, which
    // is "every shelf you may see" — for an admin, every territory in the
    // tenant. So the planner offered stock the plan had nothing to do with and
    // the save then refused it.
    final availability = ref.watch(
      sampleAvailabilityProvider(
          (date: widget.date, doctorId: widget.doctorId)),
    );
    final planned = ref.watch(samplePlansProvider(widget.date));

    return UnsavedChangesGuard(
      controllers: const [],
      alsoDirty: () => _selectionChanged,
      title: 'Discard these quantities?',
      message:
          'The samples you picked here have not been added to the day yet.',
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
          child: availability.when(
            loading: () => const SkeletonCard(height: 200),
            error: (error, _) => EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load your Headquarter stock",
              description: ApiFailure.from(error).userMessage,
            ),
            data: (shelf) {
              // An error is seeded as empty rather than left unseeded, so a failed
              // plan lookup still lets the day be planned from scratch instead of
              // blocking on it.
              if (planned.hasValue) {
                _seed(planned.value!);
              } else if (planned.hasError) {
                _seed(const []);
              }

              final products = shelf.products;
              int freeFor(SampleShelfProduct product) => (product.available -
                      (widget.otherHolds[product.productId] ?? 0))
                  .clamp(0, product.available);

              final stocked = products
                  .where((product) => product.batches
                      .any((batch) => !batch.isExpired && batch.onHand > 0))
                  .toList();
              final query = _search.trim().toLowerCase();
              final usable = query.isEmpty
                  ? stocked
                  : stocked
                      .where((product) =>
                          product.productName.toLowerCase().contains(query) ||
                          product.batches.any((batch) =>
                              batch.batchNo.toLowerCase().contains(query)))
                      .toList();
              final total = _qty.values.fold<int>(0, (n, q) => n + q);

              return Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('PLAN SAMPLES',
                      style: AppTextStyles.labelSm.copyWith(
                        fontWeight: FontWeight.w800,
                        letterSpacing: 1.2,
                        color: scheme.onSurfaceVariant,
                      )),
                  const SizedBox(height: 2),
                  const Text('What to carry for this call',
                      style: AppTextStyles.headingMd),
                  const SizedBox(height: AppSpacing.lg),
                  if (!shelf.hasTerritory)
                    // The title stays general and the server's message carries
                    // the specifics, because there are three quite different
                    // reasons: the rep holds nothing, the rep holds several and
                    // the day names none, or — for an admin, who holds none by
                    // design — the doctor itself has no territory. A fixed title
                    // was wrong for two of the three.
                    EmptyStateView(
                      icon: Icons.map_outlined,
                      title: 'No sample shelf for this call',
                      description: shelf.message ??
                          'There is no sample shelf to plan from for this date.',
                    )
                  else ...[
                    if (stocked.length > _searchFrom) ...[
                      TextField(
                        controller: _searchCtrl,
                        decoration: InputDecoration(
                          isDense: true,
                          hintText: 'Search product or batch',
                          prefixIcon: const Icon(Icons.search, size: 18),
                          suffixIcon: _search.isEmpty
                              ? null
                              : IconButton(
                                  icon: const Icon(Icons.clear, size: 18),
                                  onPressed: () => setState(() {
                                    _searchCtrl.clear();
                                    _search = '';
                                  }),
                                ),
                        ),
                        onChanged: (v) => setState(() => _search = v),
                      ),
                      const SizedBox(height: AppSpacing.md),
                    ],
                  ],
                  if (!shelf.hasTerritory)
                    const SizedBox.shrink()
                  else if (stocked.isEmpty)
                    EmptyStateView(
                      icon: Icons.inventory_2_outlined,
                      title: 'Nothing available to plan',
                      description:
                          '${shelf.territoryName ?? 'This Headquarter'} has no unexpired '
                          'sample stock. An admin moves stock across from the warehouse.',
                    )
                  else if (usable.isEmpty)
                    Padding(
                      padding:
                          const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                      child: Text(
                        'No product or batch matches "$_search".',
                        style: AppTextStyles.bodySm
                            .copyWith(color: scheme.onSurfaceVariant),
                      ),
                    )
                  else
                    Flexible(
                      child: ListView.builder(
                        shrinkWrap: true,
                        itemCount: usable.length,
                        itemBuilder: (context, i) {
                          final product = usable[i];
                          // Never more than the shelf can cover, plus what this
                          // plan already had saved — otherwise re-opening a plan
                          // for 5 with 3 left would silently clamp it to 3.
                          //
                          // `_savedQty`, not `_qty`: the live value grows as the
                          // user types, and feeding it back here made the ceiling
                          // chase it upward without limit.
                          //
                          // `freeFor`, not `line.available`: the rest of today's
                          // draft has not reached the server yet, so the shelf
                          // figure does not know about it. Without this the same
                          // units were offered to a second doctor on the same day.
                          final free = freeFor(product);
                          final ceiling =
                              free + (_savedQty[product.productId] ?? 0);
                          final override =
                              _overrideAllocations[product.productId];
                          return Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              QtyStepper(
                                label: product.productName,
                                unit: override == null
                                      ? '${product.units.quantity(free)} available · FEFO ${_allocationPreview(product)}'
                                      : '${product.units.quantity(free)} available · ${override.map((row) => '${row.batchNo ?? row.batchId} × ${row.quantity}').join(' + ')}',
                                value: _qty[product.productId] ?? 0,
                                max: ceiling,
                                onChanged: (v) => setState(() {
                                  _qty[product.productId] = v;
                                  final overrideTotal = override?.fold<int>(
                                        0,
                                        (sum, row) => sum + row.quantity,
                                      ) ??
                                      0;
                                  if (override != null && overrideTotal != v) {
                                    _overrideAllocations
                                        .remove(product.productId);
                                    _overrideReasons.remove(product.productId);
                                    _overrideChanged = true;
                                  }
                                }),
                                trailing: PrBadge(
                                  override == null ? 'Auto FEFO' : 'Override',
                                  tone: override == null
                                      ? PrBadgeTone.info
                                      : PrBadgeTone.warning,
                                ),
                              ),
                              if (canOverrideFefo &&
                                  (_qty[product.productId] ?? 0) > 0)
                                Align(
                                  alignment: Alignment.centerRight,
                                  child: TextButton.icon(
                                    onPressed: override == null
                                        ? () => _chooseOverride(product)
                                        : () => setState(() {
                                              _overrideAllocations
                                                  .remove(product.productId);
                                              _overrideReasons
                                                  .remove(product.productId);
                                              _overrideChanged = true;
                                            }),
                                    icon: Icon(
                                      override == null
                                          ? Icons.swap_horiz_outlined
                                          : Icons.auto_awesome_outlined,
                                      size: 18,
                                    ),
                                    label: Text(
                                      override == null
                                          ? 'Choose another batch'
                                          : 'Return to automatic FEFO',
                                    ),
                                  ),
                                ),
                            ],
                          );
                        },
                      ),
                    ),
                  if (_error != null) ...[
                    const SizedBox(height: AppSpacing.sm),
                    Text(_error!,
                        style: AppTextStyles.bodySm
                            .copyWith(color: AppColors.danger)),
                  ],
                  const SizedBox(height: AppSpacing.lg),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          total == 0
                              ? 'Nothing planned'
                              : ProductUnits.summary(products.where((product)=>(_qty[product.productId] ?? 0)>0)
                                  .map((product)=>(quantity:_qty[product.productId] ?? 0,units:product.units))),
                          style: AppTextStyles.bodySm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                      ),
                      PrButton('Cancel',
                          variant: PrButtonVariant.ghost,
                          // maybePop, so Cancel goes through the same guard as
                          // back and the barrier rather than re-stating when
                          // this sheet counts as dirty.
                          onPressed: () => Navigator.maybePop(context)),
                      const SizedBox(width: AppSpacing.sm),
                      PrButton(
                        // "Done", not "Save": nothing is written until the tour
                        // plan itself is saved, and calling this Save was most of
                        // why it looked as though picking samples took stock.
                        'Done',
                        onPressed:
                            usable.isEmpty ? null : () => _apply(products),
                      ),
                    ],
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}
