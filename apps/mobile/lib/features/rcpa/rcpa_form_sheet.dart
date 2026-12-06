import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/chemists_api.dart';
import '../../core/api/products_api.dart';
import '../../core/api/rcpa_api.dart';
import '../../core/api/visits_api.dart' show Doctor, doctorsQueryProvider;
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Log one audited prescription line.
///
/// Mobile could only ever record a competitor: `source`, `productId` and
/// `chemistId` were absent from the model and the form, so the API's
/// own-product branch — where brand and company are derived from the product
/// master — was unreachable, and the *chemist* the audit came from was never
/// captured despite RCPA standing for Retail Chemist Prescription Audit.
class RcpaFormSheet extends ConsumerStatefulWidget {
  const RcpaFormSheet({super.key});

  @override
  ConsumerState<RcpaFormSheet> createState() => _RcpaFormSheetState();
}

class _RcpaFormSheetState extends ConsumerState<RcpaFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_doctor, _source, _productId, _chemistId, _qty]);


  Doctor? _doctor;
  RcpaSource _source = RcpaSource.thirdParty;
  String? _productId;
  String? _chemistId;
  int _qty = 10;

  final _brand = TextEditingController();
  final _company = TextEditingController();
  final _notes = TextEditingController();
  final _qtyController = TextEditingController(text: '10');

  String _doctorSearch = '';
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _brand.dispose();
    _company.dispose();
    _notes.dispose();
    _qtyController.dispose();
    super.dispose();
  }

  /// Mirrors the API's `superRefine`: an own-product line needs a product, a
  /// competitor line needs both brand and company.
  bool get _valid {
    if (_doctor == null || _qty <= 0) return false;
    return _source == RcpaSource.own
        ? (_productId ?? '').isNotEmpty
        : _brand.text.trim().isNotEmpty && _company.text.trim().isNotEmpty;
  }

  Future<void> _save() async {
    if (!_valid) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(rcpaApiProvider).create(
            doctorId: _doctor!.id,
            source: _source,
            qtyPerMonth: _qty,
            productId: _productId,
            brand: _brand.text.trim(),
            company: _company.text.trim(),
            chemistId: _chemistId,
            notes: _notes.text.trim(),
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      final message = e is DioException && e.response?.data is Map
          ? (e.response!.data as Map)['message']?.toString()
          : null;
      if (mounted) setState(() => _error = message ?? 'Could not save this entry.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return UnsavedChangesGuard(
        controllers: [_brand, _company, _notes],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('New RCPA entry', style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text('What is this doctor prescribing, and how much.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _doctorField(scheme),
                      const SizedBox(height: AppSpacing.md),
                      _label('Source', scheme),
                      SegmentedButton<RcpaSource>(
                        segments: const [
                          ButtonSegment(
                              value: RcpaSource.thirdParty, label: Text('Competitor')),
                          ButtonSegment(value: RcpaSource.own, label: Text('Our product')),
                        ],
                        selected: {_source},
                        showSelectedIcon: false,
                        onSelectionChanged: (s) => setState(() {
                          _source = s.first;
                          _error = null;
                        }),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      if (_source == RcpaSource.own)
                        _productField(scheme)
                      else ...[
                        TextField(
                          controller: _brand,
                          enabled: !_saving,
                          textCapitalization: TextCapitalization.words,
                          decoration: const InputDecoration(
                            labelText: 'Competitor brand *',
                            hintText: 'e.g. Amlodac',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                        const SizedBox(height: AppSpacing.sm),
                        TextField(
                          controller: _company,
                          enabled: !_saving,
                          textCapitalization: TextCapitalization.words,
                          decoration: const InputDecoration(
                            labelText: 'Company *',
                            hintText: 'e.g. Zydus',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                      ],
                      const SizedBox(height: AppSpacing.md),
                      _chemistField(scheme),
                      const SizedBox(height: AppSpacing.md),
                      _qtyField(scheme),
                      const SizedBox(height: AppSpacing.md),
                      TextField(
                        controller: _notes,
                        enabled: !_saving,
                        maxLines: 2,
                        maxLength: 1000,
                        decoration: const InputDecoration(
                          labelText: 'Notes',
                          hintText: 'Optional context for this reading',
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: PrButton('Cancel',
                        variant: PrButtonVariant.ghost,
                        onPressed: _saving ? null : () => Navigator.maybePop(context)),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    flex: 2,
                    child: PrButton('Save entry',
                        loading: _saving, onPressed: _valid ? _save : null),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }

  Widget _doctorField(ColorScheme scheme) {
    if (_doctor != null) {
      return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.person_outline),
        title: Text(_doctor!.name, style: AppTextStyles.bodyMd),
        subtitle: Text('Doctor *',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
        trailing: TextButton(
          onPressed: _saving ? null : () => setState(() => _doctor = null),
          child: const Text('Change'),
        ),
      );
    }
    final async = ref.watch(doctorsQueryProvider(_doctorSearch));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _label('Doctor *', scheme),
        TextField(
          decoration: const InputDecoration(
            hintText: 'Search doctors…',
            prefixIcon: Icon(Icons.search),
            isDense: true,
          ),
          onChanged: (v) => setState(() => _doctorSearch = v),
        ),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 190),
          child: async.when(
            loading: () => const Padding(
              padding: EdgeInsets.all(AppSpacing.md),
              child: Center(
                child: SizedBox(
                    width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
              ),
            ),
            error: (e, _) => Padding(
              padding: const EdgeInsets.all(AppSpacing.sm),
              child: Text('Could not load doctors',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
            ),
            data: (doctors) => doctors.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(AppSpacing.md),
                    child: Text('No doctors match',
                        style:
                            AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
                  )
                : ListView.builder(
                    shrinkWrap: true,
                    itemCount: doctors.length,
                    itemBuilder: (context, i) {
                      final d = doctors[i];
                      return ListTile(
                        dense: true,
                        title: Text(d.name, style: AppTextStyles.bodySm),
                        subtitle: Text(
                          [d.specialty, d.city].whereType<String>().join(' · '),
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                        onTap: () => setState(() {
                          _doctor = d;
                          _doctorSearch = '';
                        }),
                      );
                    },
                  ),
          ),
        ),
      ],
    );
  }

  Widget _productField(ColorScheme scheme) {
    final products = ref.watch(managedProductsProvider).valueOrNull ?? const [];
    final selected = products.where((p) => p.id == _productId).firstOrNull;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _label('Our product *', scheme),
        if (products.isEmpty)
          Text('No products available.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          DropdownButtonFormField<String>(
            initialValue: _productId,
            isExpanded: true,
            decoration: const InputDecoration(isDense: true),
            hint: const Text('Select a product'),
            items: [
              for (final p in products)
                DropdownMenuItem(value: p.id, child: Text(p.name, overflow: TextOverflow.ellipsis)),
            ],
            onChanged: _saving ? null : (v) => setState(() => _productId = v),
          ),
        if (selected != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text('Brand and company are taken from the product master.',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          ),
      ],
    );
  }

  Widget _chemistField(ColorScheme scheme) {
    final chemists = ref.watch(chemistsListProvider).valueOrNull ?? const [];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _label('Chemist audited', scheme),
        if (chemists.isEmpty)
          Text('No chemists available.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          DropdownButtonFormField<String>(
            initialValue: _chemistId,
            isExpanded: true,
            decoration: const InputDecoration(isDense: true),
            hint: const Text('Optional'),
            items: [
              const DropdownMenuItem(value: null, child: Text('Not specified')),
              for (final c in chemists)
                DropdownMenuItem(value: c.id, child: Text(c.name, overflow: TextOverflow.ellipsis)),
            ],
            onChanged: _saving ? null : (v) => setState(() => _chemistId = v),
          ),
      ],
    );
  }

  /// A slider plus a field: most readings are small round numbers, but a
  /// high-volume chemist needs an exact figure without dragging.
  Widget _qtyField(ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _label('Prescriptions per month · $_qty Rx', scheme),
          Row(
            children: [
              Expanded(
                child: Slider(
                  value: _qty.clamp(0, 100).toDouble(),
                  max: 100,
                  divisions: 100,
                  label: '$_qty',
                  onChanged: _saving
                      ? null
                      : (v) {
                          final next = v.round();
                          setState(() {
                            _qty = next;
                            _qtyController.text = '$next';
                            _qtyController.selection = TextSelection.collapsed(
                              offset: _qtyController.text.length,
                            );
                          });
                        },
                ),
              ),
              SizedBox(
                width: 64,
                child: TextField(
                  controller: _qtyController,
                  textAlign: TextAlign.center,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: const InputDecoration(
                    isDense: true,
                    hintText: 'Rx',
                  ),
                  onChanged: (raw) {
                    // Commit on every edit. Relying on onSubmitted meant the
                    // old slider value was saved when the user tapped Save
                    // without pressing the keyboard action first.
                    setState(() => _qty = int.tryParse(raw) ?? 0);
                  },
                ),
              ),
            ],
          ),
        ],
      );

  Widget _label(String text, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: 4),
        child: Text(text.toUpperCase(),
            style: AppTextStyles.labelSm.copyWith(
              fontWeight: FontWeight.w800,
              letterSpacing: 1,
              color: scheme.onSurfaceVariant,
            )),
      );
}
