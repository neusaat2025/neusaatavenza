import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/batches_api.dart';
import '../../core/api/samples_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/territories_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/qty_stepper.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Which way the units are going.
///
/// One sheet rather than two, because the direction decides where the batches
/// come from: sending *out* draws on the warehouse, sending *back* draws on
/// what is actually on that shelf. Two sheets would have let those lists drift.
enum MoveDirection { out, back, writeOff }

/// Move sample stock between the master warehouse and a territory shelf.
///
/// Mobile had no way to move stock at all — the Territory tab was read-only, so
/// an admin in the field could see a shelf was wrong and not touch it. And
/// neither platform had the return path, though `POST /samples/return` has
/// existed all along: a transfer entered wrongly, the wrong territory, the
/// wrong batch, ten times the units, had no correction.
class MoveStockSheet extends ConsumerStatefulWidget {
  const MoveStockSheet({this.initialTerritoryId, super.key});

  /// Pre-selected when opened from a specific shelf.
  final String? initialTerritoryId;

  @override
  ConsumerState<MoveStockSheet> createState() => _MoveStockSheetState();
}

class _MoveStockSheetState extends ConsumerState<MoveStockSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_direction, _territoryId, _productId, _batchId, _qty]);


  MoveDirection _direction = MoveDirection.out;
  String? _territoryId;
  String? _productId;
  String? _batchId;
  bool _overrideFefo = false;
  int _qty = 0;
  final _note = TextEditingController();

  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _territoryId = widget.initialTerritoryId;
  }

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  ProductUnits get _units {
    if (!_sendingOut) return ref.read(sampleStockProvider(_territoryId)).valueOrNull?.expand((s)=>s.lines).where((l)=>l.productId==_productId).firstOrNull?.units ?? const ProductUnits();
    return ref.read(batchListProvider(BatchFilters(productId:_productId,status:BatchStatus.active,stockClass:'free_sample',inStockOnly:true))).valueOrNull?.items.firstOrNull?.units ?? const ProductUnits();
  }

  bool get _sendingOut => _direction == MoveDirection.out;

  /// Everything downstream of the direction is meaningless once it changes:
  /// the batch lists come from different places.
  void _setDirection(MoveDirection next) {
    setState(() {
      _direction = next;
      _productId = null;
      _batchId = null;
      _qty = 0;
      _error = null;
    });
  }

  Future<void> _submit() async {
    final territoryId = _territoryId;
    final productId = _productId;
    final batchId = _batchId;
    if (territoryId == null || productId == null || batchId == null || _qty <= 0) return;

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(samplesApiProvider);
      if (_sendingOut) {
        await api.transferToTerritory(
          territoryId: territoryId,
          productId: productId,
          batchId: batchId.isEmpty ? null : batchId,
          quantity: _qty,
          unitVersion: _units.version,
          note: _note.text.trim(),
          overrideFefo: _overrideFefo,
          overrideReason: _note.text.trim(),
        );
      } else {
        await api.returnFromTerritory(
          territoryId: territoryId,
          productId: productId,
          batchId: batchId,
          quantity: _qty,
          unitVersion: _units.version,
          note: _note.text.trim(),
          discard: _direction == MoveDirection.writeOff,
        );
      }
      ref.invalidate(sampleStockProvider);
      ref.invalidate(sampleInventoryProvider);
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = ApiFailure.from(error).userMessage;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final territories = ref.watch(assignableTerritoriesProvider);

    // The shelf, when returning: the only units there are to send back.
    final shelf = _territoryId == null || _sendingOut
        ? const AsyncValue<List<TerritoryShelf>>.data([])
        : ref.watch(sampleStockProvider(_territoryId));
    final shelfLines = shelf.valueOrNull?.expand((s) => s.lines).toList() ?? const <SampleShelfLine>[];

    // The warehouse, when sending out.
    final batches = _productId == null || !_sendingOut
        ? null
        : ref.watch(batchListProvider(BatchFilters(
            productId: _productId,
            status: BatchStatus.active,
            stockClass: 'free_sample',
            inStockOnly: true,
          )));

    return UnsavedChangesGuard(
        controllers: [_note],
        alsoDirty: () => _extras.isDirty,
        child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Move sample stock', style: AppTextStyles.titleLg),
              const SizedBox(height: AppSpacing.md),
  
              SegmentedButton<MoveDirection>(
                segments: const [
                  ButtonSegment(value: MoveDirection.out, label: Text('To Headquarter')),
                  ButtonSegment(value: MoveDirection.back, label: Text('Back')),
                  ButtonSegment(value: MoveDirection.writeOff, label: Text('Write off')),
                ],
                selected: {_direction},
                onSelectionChanged: (v) => _setDirection(v.first),
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(
                switch (_direction) {
                  MoveDirection.out =>
                    'Units leave the warehouse and land on that Headquarter shelf.',
                  MoveDirection.back =>
                    'Units come off the shelf and are credited back to the warehouse.',
                  MoveDirection.writeOff =>
                    'Units come off the shelf and are not credited anywhere — expired, damaged or lost.',
                },
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
  
              DropdownButtonFormField<String>(
                initialValue: _territoryId,
                decoration: const InputDecoration(labelText: 'Headquarter *'),
                items: [
                  for (final t in territories.valueOrNull ?? const <AssignableTerritory>[])
                    DropdownMenuItem(value: t.id, child: Text('${t.name} · ${t.city}')),
                ],
                onChanged: (v) => setState(() {
                  _territoryId = v;
                  _productId = null;
                  _batchId = null;
                  _qty = 0;
                }),
              ),
              const SizedBox(height: AppSpacing.md),
  
              if (_sendingOut)
                _MasterProductField(
                  productId: _productId,
                  onChanged: (v) => setState(() {
                    _productId = v;
                    _batchId = v == null ? null : '';
                    _overrideFefo = false;
                    _qty = 0;
                  }),
                )
              else
                DropdownButtonFormField<String>(
                  initialValue: _productId,
                  decoration: InputDecoration(
                    labelText: 'Product *',
                    helperText: _territoryId == null ? 'Pick a Headquarter first' : null,
                  ),
                  items: [
                    for (final line in {for (final l in shelfLines) l.productId: l}.values)
                      DropdownMenuItem(
                        value: line.productId,
                        child: Text('${line.productName} · ${line.units.quantity(line.onHand)} on shelf'),
                      ),
                  ],
                  onChanged: (v) => setState(() {
                    _productId = v;
                    _batchId = null;
                    _qty = 0;
                  }),
                ),
              const SizedBox(height: AppSpacing.md),
  
              if (_productId != null) ...[
                if (_sendingOut)
                  DropdownButtonFormField<String>(
                    initialValue: _batchId,
                    decoration: const InputDecoration(
                      labelText: 'Batch *',
                      helperText: 'Earliest expiry first.',
                    ),
                    items: [
                      const DropdownMenuItem(value: '', child: Text('Automatic FEFO — split if required')),
                      for (final entry in _usableBatches(batches?.valueOrNull?.items ?? const []).asMap().entries)
                        DropdownMenuItem(
                          value: entry.value.id,
                          child: Text('${entry.key == 0 ? 'Use first · ' : ''}${entry.value.batchNo} · ${entry.value.units.quantity(entry.value.availableQty)} left'),
                        ),
                    ],
                    onChanged: (v) => setState(() {
                      _batchId = v;
                      _overrideFefo = false;
                      _qty = 0;
                    }),
                  )
                else
                  DropdownButtonFormField<String>(
                    initialValue: _batchId,
                    decoration: const InputDecoration(labelText: 'Batch *'),
                    items: [
                      for (final l in _shelfBatches(shelfLines))
                        DropdownMenuItem(
                          value: l.batchId,
                          child: Text('${l.batchNo} · ${l.onHand} on shelf'),
                        ),
                    ],
                    onChanged: (v) => setState(() {
                      _batchId = v;
                      _qty = 0;
                    }),
                  ),
                const SizedBox(height: AppSpacing.md),
                if (_sendingOut && _batchId != null && _batchId!.isNotEmpty &&
                    _usableBatches(batches?.valueOrNull?.items ?? const []).firstOrNull?.id != _batchId) ...[
                  CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    value: _overrideFefo,
                    title: const Text('Override FEFO (audit note required)'),
                    onChanged: (v) => setState(() => _overrideFefo = v == true),
                  ),
                  const SizedBox(height: AppSpacing.sm),
                ],
              ],
  
              if (_batchId != null)
                QtyStepper(
                  label: 'Quantity (${_units.plural})',
                  unit: '${_units.quantity(_ceiling)} available',
                  value: _qty,
                  max: _ceiling,
                  onChanged: (v) => setState(() => _qty = v),
                ),
  
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _note,
                decoration: const InputDecoration(
                  labelText: 'Note',
                  helperText: 'Optional — shows on the stock ledger.',
                ),
                onChanged: (_) => setState(() {}),
              ),
  
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
  
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: PrButton(
                      'Cancel',
                      variant: PrButtonVariant.ghost,
                      onPressed: _saving ? null : () => Navigator.maybePop(context),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: PrButton(
                      switch (_direction) {
                        MoveDirection.out => 'Move',
                        MoveDirection.back => 'Return',
                        MoveDirection.writeOff => 'Write off',
                      },
                      loading: _saving,
                      variant: _direction == MoveDirection.writeOff
                          ? PrButtonVariant.destructive
                          : PrButtonVariant.primary,
                      onPressed: _ready && !_saving ? _submit : null,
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

  bool get _ready =>
      _territoryId != null && _productId != null && _batchId != null && _qty > 0 && _qty <= _ceiling &&
      (!_overrideFefo || _note.text.trim().isNotEmpty);

  /// Whichever side the units are leaving.
  ///
  /// `onHand`, not `available`: `available` subtracts what upcoming visits have
  /// planned, and a correction has to be able to take back stock somebody has
  /// already planned against — otherwise a mistyped transfer stays stuck until
  /// every plan referencing it expires.
  int get _ceiling {
    if (_batchId == null) return 0;
    if (_sendingOut) {
      final page = ref.read(batchListProvider(BatchFilters(
        productId: _productId,
        status: BatchStatus.active,
        stockClass: 'free_sample',
        inStockOnly: true,
      ))).valueOrNull;
      if (_batchId!.isEmpty) {
        return _usableBatches(page?.items ?? const <Batch>[]).fold(0, (sum, batch) => sum + batch.availableQty);
      }
      return (page?.items ?? const <Batch>[])
              .where((b) => b.id == _batchId)
              .map((b) => b.availableQty)
              .firstOrNull ??
          0;
    }
    final shelf = ref.read(sampleStockProvider(_territoryId)).valueOrNull ?? const [];
    return shelf
            .expand((s) => s.lines)
            .where((l) => l.batchId == _batchId)
            .map((l) => l.onHand)
            .firstOrNull ??
        0;
  }

  /// Earliest expiry first, and only lots with units and time left — the same
  /// FEFO order the server issues in, so moving stock out clears what would
  /// otherwise age out on a shelf.
  List<Batch> _usableBatches(List<Batch> rows) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    return rows.where((b) => b.stockClass == 'free_sample' && b.status == BatchStatus.active &&
      b.availableQty > 0 && !DateTime(b.expiryDate.year, b.expiryDate.month, b.expiryDate.day).isBefore(today)).toList()
      ..sort((a, b) => a.expiryDate.compareTo(b.expiryDate));
  }

  List<SampleShelfLine> _shelfBatches(List<SampleShelfLine> lines) =>
      lines.where((l) => l.productId == _productId && l.onHand > 0).toList()
        ..sort((a, b) => a.expiryDate.compareTo(b.expiryDate));
}

/// Product picker over the master warehouse, paged behind a simple search.
class _MasterProductField extends ConsumerWidget {
  const _MasterProductField({required this.productId, required this.onChanged});

  final String? productId;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page = ref.watch(sampleInventoryProvider((search: '', page: 1)));
    return DropdownButtonFormField<String>(
      initialValue: productId,
      decoration: const InputDecoration(labelText: 'Product *'),
      items: [
        for (final item in page.valueOrNull?.items ?? const <SampleStockItem>[])
          DropdownMenuItem(
            value: item.id,
            child: Text('${item.name} · ${_shortId(item.id)} · ${item.units.quantity(item.stock)} free samples'),
          ),
      ],
      onChanged: onChanged,
    );
  }
}

String _shortId(String id) => id.length <= 8 ? id : id.substring(id.length - 8);
