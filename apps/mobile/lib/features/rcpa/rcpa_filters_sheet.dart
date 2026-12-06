import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:collection/collection.dart';

import '../../core/api/visits_api.dart' show doctorsQueryProvider;
import '../../core/api/territories_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

/// The filter set web offers above the RCPA table, plus the free-text `q`
/// the API also accepts.
class RcpaFilters {
  const RcpaFilters({
    this.doctorId,
    this.doctorName,
    this.brand,
    this.company,
    this.minRx,
    this.maxRx,
    this.q,
    this.territoryId,
    this.territoryName,
  });

  final String? doctorId;

  /// Kept alongside the id so the chip can name the doctor without a lookup.
  final String? doctorName;
  final String? brand;
  final String? company;
  final int? minRx;
  final int? maxRx;
  final String? q;
  final String? territoryId;
  final String? territoryName;

  int get activeCount => [
        doctorId != null,
        (brand ?? '').isNotEmpty,
        (company ?? '').isNotEmpty,
        minRx != null || maxRx != null,
        (q ?? '').isNotEmpty,
        territoryId != null,
      ].where((on) => on).length;

  bool get isActive => activeCount > 0;
}

class RcpaFiltersSheet extends ConsumerStatefulWidget {
  const RcpaFiltersSheet({required this.initial, super.key});
  final RcpaFilters initial;

  @override
  ConsumerState<RcpaFiltersSheet> createState() => _RcpaFiltersSheetState();
}

class _RcpaFiltersSheetState extends ConsumerState<RcpaFiltersSheet> {
  late String? _doctorId = widget.initial.doctorId;
  late String? _doctorName = widget.initial.doctorName;
  late String? _territoryId = widget.initial.territoryId;
  late String? _territoryName = widget.initial.territoryName;
  late final TextEditingController _brand =
      TextEditingController(text: widget.initial.brand ?? '');
  late final TextEditingController _company =
      TextEditingController(text: widget.initial.company ?? '');
  late final TextEditingController _q =
      TextEditingController(text: widget.initial.q ?? '');
  late final TextEditingController _minRx =
      TextEditingController(text: widget.initial.minRx?.toString() ?? '');
  late final TextEditingController _maxRx =
      TextEditingController(text: widget.initial.maxRx?.toString() ?? '');

  String _doctorSearch = '';
  String? _error;

  @override
  void dispose() {
    _brand.dispose();
    _company.dispose();
    _q.dispose();
    _minRx.dispose();
    _maxRx.dispose();
    super.dispose();
  }

  void _apply() {
    final min = int.tryParse(_minRx.text.trim());
    final max = int.tryParse(_maxRx.text.trim());
    // A reversed range returns nothing, which reads as "no data" rather than
    // a mistake — catch it here.
    if (min != null && max != null && min > max) {
      setState(() => _error = 'Minimum Rx cannot exceed the maximum.');
      return;
    }
    Navigator.of(context).pop(RcpaFilters(
      doctorId: _doctorId,
      doctorName: _doctorName,
      brand: _brand.text.trim().isEmpty ? null : _brand.text.trim(),
      company: _company.text.trim().isEmpty ? null : _company.text.trim(),
      minRx: min,
      maxRx: max,
      q: _q.text.trim().isEmpty ? null : _q.text.trim(),
      territoryId: _territoryId,
      territoryName: _territoryName,
    ));
  }

  void _clear() {
    setState(() {
      _doctorId = null;
      _doctorName = null;
      _territoryId = null;
      _territoryName = null;
      _brand.clear();
      _company.clear();
      _q.clear();
      _minRx.clear();
      _maxRx.clear();
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Filter RCPA', style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.md),
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TextField(
                      controller: _q,
                      decoration: const InputDecoration(
                        labelText: 'Search',
                        hintText: 'Brand, company or doctor',
                        prefixIcon: Icon(Icons.search),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.md),
                    _territoryField(),
                    const SizedBox(height: AppSpacing.md),
                    _doctorField(scheme),
                    const SizedBox(height: AppSpacing.md),
                    TextField(
                      controller: _brand,
                      decoration: const InputDecoration(labelText: 'Brand contains'),
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    TextField(
                      controller: _company,
                      decoration: const InputDecoration(labelText: 'Company contains'),
                    ),
                    const SizedBox(height: AppSpacing.md),
                    Text('RX PER MONTH',
                        style: AppTextStyles.labelSm.copyWith(
                          fontWeight: FontWeight.w800,
                          letterSpacing: 1,
                          color: scheme.onSurfaceVariant,
                        )),
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _minRx,
                            keyboardType: TextInputType.number,
                            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                            decoration: const InputDecoration(
                                labelText: 'Min', isDense: true),
                            onChanged: (_) => setState(() => _error = null),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: TextField(
                            controller: _maxRx,
                            keyboardType: TextInputType.number,
                            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                            decoration: const InputDecoration(
                                labelText: 'Max', isDense: true),
                            onChanged: (_) => setState(() => _error = null),
                          ),
                        ),
                      ],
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
                  child: PrButton('Clear all',
                      variant: PrButtonVariant.ghost, onPressed: _clear),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton('Apply', onPressed: _apply),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _territoryField() {
    final territories = ref.watch(operationalTerritoriesProvider);
    return territories.when(
      loading: () => const LinearProgressIndicator(),
      error: (_, __) => const Text('Headquarters could not be loaded'),
      data: (items) => DropdownButtonFormField<String?>(
        initialValue: items.any((item) => item.id == _territoryId) ? _territoryId : null,
        isExpanded: true,
        decoration: const InputDecoration(labelText: 'Headquarter'),
        items: [
          const DropdownMenuItem<String?>(value: null, child: Text('All my Headquarters')),
          for (final item in items)
            DropdownMenuItem<String?>(value: item.id, child: Text(item.name)),
        ],
        onChanged: (value) => setState(() {
          _territoryId = value;
          _territoryName = value == null
              ? null
              : items.where((item) => item.id == value).map((item) => item.name).firstOrNull;
          _doctorId = null;
          _doctorName = null;
        }),
      ),
    );
  }

  Widget _doctorField(ColorScheme scheme) {
    if (_doctorId != null) {
      return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.person_outline),
        title: Text(_doctorName ?? 'Doctor', style: AppTextStyles.bodyMd),
        subtitle: Text('Doctor',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
        trailing: IconButton(
          tooltip: 'Clear doctor',
          icon: const Icon(Icons.close, size: 18),
          onPressed: () => setState(() {
            _doctorId = null;
            _doctorName = null;
          }),
        ),
      );
    }
    final async = ref.watch(doctorsQueryProvider(_doctorSearch));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          decoration: const InputDecoration(
            labelText: 'Doctor',
            hintText: 'Search doctors…',
            isDense: true,
          ),
          onChanged: (v) => setState(() => _doctorSearch = v),
        ),
        if (_doctorSearch.isNotEmpty)
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 170),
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
              data: (doctors) => ListView.builder(
                shrinkWrap: true,
                itemCount: doctors.length,
                itemBuilder: (context, i) => ListTile(
                  dense: true,
                  title: Text(doctors[i].name, style: AppTextStyles.bodySm),
                  onTap: () => setState(() {
                    _doctorId = doctors[i].id;
                    _doctorName = doctors[i].name;
                    _doctorSearch = '';
                  }),
                ),
              ),
            ),
          ),
      ],
    );
  }
}
