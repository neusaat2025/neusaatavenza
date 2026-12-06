import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/products_api.dart';
import '../../core/models/product_units.dart';
import 'product_unit_fields.dart';
import '../../core/api/api_failure.dart';
import '../../core/theme/tokens.dart';
import '../sheet_insets.dart';

import 'unsaved_changes_guard.dart';
/// The fields the product form needs, independent of which list it was opened
/// from.
///
/// The form used to take an inventory `CompanyStockItem` directly, which tied
/// catalogue management to the Inventory Hub. Samples needs exactly the same
/// form over its own row type, and a second copy of a nine-field pricing form
/// is the kind of duplication that drifts.
class ProductFormSeed {
  const ProductFormSeed({
    this.units = const ProductUnits(),
    required this.id,
    required this.name,
    required this.category,
    required this.mrp,
    this.pts,
    this.ptr,
    this.hsnCode,
    this.gstPercent,
    this.packSize = 1,
    this.reorderThreshold = 50,
    this.purchaseRate,
    this.samplePackSize = 1,
    this.maxSamplePacksPerIssue = 3,
    this.maxSamplePacksRollingYear = 12,
    this.sampleUnitValue,
    this.sampleValuationBasis = 'purchase_rate',
    this.sampleRestricted = false,
  });

  final String id;
  final ProductUnits units;
  final String name;
  final String category;
  final double mrp;
  final double? pts;
  final double? ptr;
  final String? hsnCode;
  final double? gstPercent;
  final int packSize;
  final int reorderThreshold;
  final double? purchaseRate;
  final int samplePackSize;
  final int maxSamplePacksPerIssue;
  final int maxSamplePacksRollingYear;
  final double? sampleUnitValue;
  final String sampleValuationBasis;
  final bool sampleRestricted;

  factory ProductFormSeed.fromManaged(ManagedProduct product) => ProductFormSeed(
        units:product.units,
        id: product.id,
        name: product.name,
        category: product.category,
        mrp: product.mrp,
        purchaseRate: product.purchaseRate,
        pts: product.pts,
        ptr: product.ptr,
        hsnCode: product.hsnCode,
        gstPercent: product.gstPercent,
        packSize: product.packSize,
        reorderThreshold: product.reorderThreshold,
        samplePackSize: product.samplePackSize,
        maxSamplePacksPerIssue: product.maxSamplePacksPerIssue,
        maxSamplePacksRollingYear: product.maxSamplePacksRollingYear,
        sampleUnitValue: product.sampleUnitValue,
        sampleValuationBasis: product.sampleValuationBasis ?? 'purchase_rate',
        sampleRestricted: product.sampleRestricted,
      );
}

/// Create or edit a catalogue product.
///
/// Pops `true` when something was saved, so the caller can refresh.
class ProductFormSheet extends ConsumerStatefulWidget {
  const ProductFormSheet({this.existing, super.key});
  final ProductFormSeed? existing;

  @override
  ConsumerState<ProductFormSheet> createState() => _ProductFormSheetState();
}

class _ProductFormSheetState extends ConsumerState<ProductFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_gstPercent, _sampleValuationBasis, _sampleRestricted, _units.toJson()]);
  late ProductUnits _units = widget.existing?.units ?? const ProductUnits();


  late final _name = TextEditingController(text: widget.existing?.name ?? '');
  late final _category = TextEditingController(text: widget.existing?.category ?? '');
  late final _mrp = TextEditingController(text: widget.existing == null ? '' : widget.existing!.mrp.toStringAsFixed(2));
  late final _purchaseRate = TextEditingController(text: widget.existing?.purchaseRate?.toStringAsFixed(2) ?? '');
  late final _pts = TextEditingController(text: widget.existing?.pts?.toStringAsFixed(2) ?? '');
  late final _ptr = TextEditingController(text: widget.existing?.ptr?.toStringAsFixed(2) ?? '');
  late final _hsn = TextEditingController(text: widget.existing?.hsnCode ?? '');
  late final _packSize = TextEditingController(text: (widget.existing?.packSize ?? 1).toString());
  late final _reorder = TextEditingController(text: (widget.existing?.reorderThreshold ?? 50).toString());
  late final _samplePackSize = TextEditingController(text: (widget.existing?.samplePackSize ?? 1).toString());
  late final _maxSamplePacksPerIssue = TextEditingController(text: (widget.existing?.maxSamplePacksPerIssue ?? 3).toString());
  late final _maxSamplePacksRollingYear = TextEditingController(text: (widget.existing?.maxSamplePacksRollingYear ?? 12).toString());
  late final _sampleUnitValue = TextEditingController(text: widget.existing?.sampleUnitValue?.toStringAsFixed(2) ?? '');
  double? _gstPercent;
  late String _sampleValuationBasis;
  late bool _sampleRestricted;
  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.existing != null;

  @override
  void initState() {
    super.initState();
    _gstPercent = widget.existing?.gstPercent;
    _sampleValuationBasis = widget.existing?.sampleValuationBasis ?? 'purchase_rate';
    _sampleRestricted = widget.existing?.sampleRestricted ?? false;
  }

  @override
  void dispose() {
    for (final c in [_name, _category, _mrp, _purchaseRate, _pts, _ptr, _hsn, _packSize, _reorder,
      _samplePackSize, _maxSamplePacksPerIssue, _maxSamplePacksRollingYear, _sampleUnitValue]) {
      c.dispose();
    }
    super.dispose();
  }

  bool get _canSubmit =>
      (_isEdit || !_units.setupNeeded) &&
      ((_units.contentQuantity == null && _units.contentUnit == null) ||
        ((_units.contentQuantity ?? 0) > 0 && _units.contentUnit != null && !_units.setupNeeded)) &&
      _name.text.trim().isNotEmpty && _category.text.trim().isNotEmpty && (double.tryParse(_mrp.text) ?? 0) > 0 &&
      (int.tryParse(_samplePackSize.text) ?? 0) > 0 &&
      (int.tryParse(_maxSamplePacksPerIssue.text) ?? 0) > 0 &&
      (int.tryParse(_maxSamplePacksRollingYear.text) ?? 0) > 0;

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(productsApiProvider);
      final result = _isEdit
          ? await api.update(
              widget.existing!.id,
              units:_units,
              name: _name.text.trim(),
              category: _category.text.trim(),
              mrp: double.parse(_mrp.text),
              purchaseRate: double.tryParse(_purchaseRate.text),
              pts: double.tryParse(_pts.text),
              ptr: double.tryParse(_ptr.text),
              hsnCode: _hsn.text.trim().isEmpty ? null : _hsn.text.trim(),
              gstPercent: _gstPercent,
              packSize: int.tryParse(_packSize.text),
              reorderThreshold: int.tryParse(_reorder.text),
              samplePackSize: int.tryParse(_samplePackSize.text),
              maxSamplePacksPerIssue: int.tryParse(_maxSamplePacksPerIssue.text),
              maxSamplePacksRollingYear: int.tryParse(_maxSamplePacksRollingYear.text),
              sampleUnitValue: double.tryParse(_sampleUnitValue.text),
              sampleValuationBasis: _sampleValuationBasis,
              sampleRestricted: _sampleRestricted,
            )
          : await api.create(
              units:_units,
              name: _name.text.trim(),
              category: _category.text.trim(),
              mrp: double.parse(_mrp.text),
              purchaseRate: double.tryParse(_purchaseRate.text),
              pts: double.tryParse(_pts.text),
              ptr: double.tryParse(_ptr.text),
              hsnCode: _hsn.text.trim().isEmpty ? null : _hsn.text.trim(),
              gstPercent: _gstPercent,
              packSize: int.tryParse(_packSize.text) ?? 1,
              reorderThreshold: int.tryParse(_reorder.text) ?? 50,
              samplePackSize: int.tryParse(_samplePackSize.text) ?? 1,
              maxSamplePacksPerIssue: int.tryParse(_maxSamplePacksPerIssue.text) ?? 3,
              maxSamplePacksRollingYear: int.tryParse(_maxSamplePacksRollingYear.text) ?? 12,
              sampleUnitValue: double.tryParse(_sampleUnitValue.text),
              sampleValuationBasis: _sampleValuationBasis,
              sampleRestricted: _sampleRestricted,
            );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = _isEdit
            ? 'Failed to update product. Please try again.'
            : 'Failed to create product. Check all required fields.');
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

    return UnsavedChangesGuard(
        controllers: [_name, _category, _packSize, _hsn, _mrp, _purchaseRate, _ptr, _pts, _reorder,
          _samplePackSize, _maxSamplePacksPerIssue, _maxSamplePacksRollingYear, _sampleUnitValue],
        alsoDirty: () => _extras.isDirty,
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
              Text(_isEdit ? 'Edit: ${widget.existing!.name}' : 'Add New Product', style: AppTextStyles.headingLg),
              const SizedBox(height:AppSpacing.md),
              ProductUnitFields(initial:_units,onChanged:(value)=>setState(()=>_units=value)),
              const SizedBox(height: AppSpacing.sm),
              if (_isEdit)
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(
                    color: AppColors.info.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Text(
                    'Edit pricing and specs only. To change stock quantity use Adjust Stock '
                    'or record a GRN.',
                    style: AppTextStyles.bodySm.copyWith(color: muted),
                  ),
                ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _name,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(labelText: 'Product name *', hintText: 'e.g. Amoxicillin 500mg'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _category,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(labelText: 'Category *', hintText: 'e.g. Antibiotic'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                Expanded(
                  child: TextField(
                    controller: _mrp,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: const InputDecoration(labelText: 'MRP (₹) *', hintText: '0.00'),
                    onChanged: (_) => setState(() {}),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: TextField(
                    controller: _pts,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: const InputDecoration(labelText: 'PTS (₹)', hintText: '≈ MRP × 0.55'),
                  ),
                ),
              ]),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _purchaseRate,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(
                  labelText: 'Purchase rate (₹)',
                  helperText: 'Used for sample valuation when no specific sample value is configured.',
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                Expanded(
                  child: TextField(
                    controller: _ptr,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: const InputDecoration(labelText: 'PTR (₹)', hintText: '≈ MRP × 0.62'),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: TextField(
                    controller: _hsn,
                    style: const TextStyle(fontFamily: 'monospace'),
                    decoration: const InputDecoration(labelText: 'HSN Code', hintText: 'e.g. 30049099'),
                  ),
                ),
              ]),
              const SizedBox(height: AppSpacing.lg),
              const Divider(),
              const SizedBox(height: AppSpacing.sm),
              const Text('Free-sample controls', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.xs),
              Text('Applied only when this product is received as free-sample stock.',
                  style: AppTextStyles.bodySm.copyWith(color: muted)),
              if ((int.tryParse(_samplePackSize.text) ?? 1) != 1)
                Text('Legacy sample setting: ${_samplePackSize.text} units per sample pack. Existing sample limits are preserved.', style: AppTextStyles.bodySm),
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                Expanded(child: TextField(
                  controller: _maxSamplePacksPerIssue,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: 'Max packs per issue *'),
                  onChanged: (_) => setState(() {}),
                )),
              ]),
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                Expanded(child: TextField(
                  controller: _maxSamplePacksRollingYear,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: 'Rolling 12-month limit *'),
                  onChanged: (_) => setState(() {}),
                )),
                const SizedBox(width: AppSpacing.sm),
                Expanded(child: TextField(
                  controller: _sampleUnitValue,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  decoration: const InputDecoration(labelText: 'Sample unit value (₹)', hintText: 'Uses purchase rate if blank'),
                  onChanged: (value) => setState(() {
                    if (value.trim().isNotEmpty) _sampleValuationBasis = 'configured_sample_value';
                  }),
                )),
              ]),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                initialValue: _sampleValuationBasis,
                decoration: const InputDecoration(labelText: 'Valuation basis'),
                items: const [
                  DropdownMenuItem(value: 'purchase_rate', child: Text('Purchase rate')),
                  DropdownMenuItem(value: 'price_to_stockist', child: Text('Price to Stockist (PTS)')),
                  DropdownMenuItem(value: 'configured_sample_value', child: Text('Configured sample unit value')),
                ],
                onChanged: (value) => setState(() => _sampleValuationBasis = value ?? 'purchase_rate'),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<bool>(
                initialValue: _sampleRestricted,
                decoration: const InputDecoration(labelText: 'Sample eligibility'),
                items: const [
                  DropdownMenuItem(value: false, child: Text('Allowed')),
                  DropdownMenuItem(value: true, child: Text('Restricted / do not issue')),
                ],
                onChanged: (value) => setState(() => _sampleRestricted = value ?? false),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<double>(
                initialValue: _gstPercent,
                decoration: const InputDecoration(labelText: 'GST %', hintText: 'Select GST rate'),
                items: [
                  for (final rate in gstRates)
                    DropdownMenuItem(value: rate, child: Text('${rate.toStringAsFixed(0)}%')),
                ],
                onChanged: (v) => setState(() => _gstPercent = v),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _reorder,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Reorder threshold', hintText: '50'),
              ),
              if (!_isEdit) ...[
                const SizedBox(height: AppSpacing.md),
                Text(
                  'Product Master does not change physical stock. Receive the first batch with expiry and a receipt reference after saving.',
                  style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                ),
              ],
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
                          : Icon(_isEdit ? Icons.edit_outlined : Icons.add, size: 16),
                      label: Text(_saving ? 'Saving…' : (_isEdit ? 'Save Changes' : 'Add Product')),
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
