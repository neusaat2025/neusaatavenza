import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';
import 'visits_list_screen.dart' show visitEntityLabel, visitStatusLabel;

/// The filter set web offers above the visit table.
class VisitFilters {
  const VisitFilters({
    this.visitType = '',
    this.city = '',
    this.status = '',
    this.from,
    this.to,
  });

  /// doctor | chemist | stockist | farm — the entity-type filter, applied
  /// server-side as `visitType`.
  final String visitType;
  final String city;
  final String status;
  final DateTime? from;
  final DateTime? to;

  VisitFilters copyWith({
    String? visitType,
    String? city,
    String? status,
    DateTime? from,
    DateTime? to,
    bool clearFrom = false,
    bool clearTo = false,
  }) =>
      VisitFilters(
        visitType: visitType ?? this.visitType,
        city: city ?? this.city,
        status: status ?? this.status,
        from: clearFrom ? null : (from ?? this.from),
        to: clearTo ? null : (to ?? this.to),
      );
}

/// Entity type / city / status / date-range — every one applied server-side.
///
/// The doctor and rep pickers are gone. They offered *names* gathered from the
/// rows already on screen, and the API filters by id, so they could neither be
/// sent to the server nor list anyone who was not already visible. Search does
/// this properly: it matches name, code and city across all four entity types
/// plus the rep, across the whole dataset.
///
/// A phone has no room for five side-by-side comboboxes, so they live in a
/// sheet and the applied ones show as removable chips on the list.
class VisitFiltersSheet extends StatefulWidget {
  const VisitFiltersSheet({
    required this.initial,
    required this.entityTypeOptions,
    required this.cityOptions,
    required this.statusOptions,
    super.key,
  });

  final VisitFilters initial;
  /// doctor | chemist | stockist | farm.
  final List<String> entityTypeOptions;
  final List<String> cityOptions;
  final List<String> statusOptions;

  @override
  State<VisitFiltersSheet> createState() => _VisitFiltersSheetState();
}

class _VisitFiltersSheetState extends State<VisitFiltersSheet> {
  late VisitFilters _draft = widget.initial;

  Future<void> _pickDate({required bool isFrom}) async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: (isFrom ? _draft.from : _draft.to) ?? now,
      firstDate: DateTime(now.year - 2),
      lastDate: DateTime(now.year + 2),
      // "To" cannot precede "From" — web enforces the same with `min`.
      selectableDayPredicate: isFrom
          ? null
          : (day) => _draft.from == null || !day.isBefore(_draft.from!),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _draft = isFrom ? _draft.copyWith(from: picked) : _draft.copyWith(to: picked);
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
            const Text('Filter visits', style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.md),
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _picker(
                      label: 'Entity type',
                      value: _draft.visitType,
                      options: widget.entityTypeOptions,
                      display: visitEntityLabel,
                      onChanged: (v) => setState(() => _draft = _draft.copyWith(visitType: v)),
                    ),
                    _picker(
                      label: 'City',
                      value: _draft.city,
                      options: widget.cityOptions,
                      onChanged: (v) => setState(() => _draft = _draft.copyWith(city: v)),
                    ),
                    _picker(
                      label: 'Status',
                      value: _draft.status,
                      options: widget.statusOptions,
                      display: visitStatusLabel,
                      onChanged: (v) => setState(() => _draft = _draft.copyWith(status: v)),
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    Text('SCHEDULED BETWEEN',
                        style: AppTextStyles.labelSm.copyWith(
                          fontWeight: FontWeight.w800,
                          letterSpacing: 1,
                          color: scheme.onSurfaceVariant,
                        )),
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        Expanded(
                          child: _dateButton(
                            label: _draft.from == null
                                ? 'From date'
                                : DateFormat('d MMM yyyy').format(_draft.from!),
                            isSet: _draft.from != null,
                            onTap: () => _pickDate(isFrom: true),
                            onClear: () => setState(() => _draft = _draft.copyWith(clearFrom: true)),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: _dateButton(
                            label: _draft.to == null
                                ? 'To date'
                                : DateFormat('d MMM yyyy').format(_draft.to!),
                            isSet: _draft.to != null,
                            onTap: () => _pickDate(isFrom: false),
                            onClear: () => setState(() => _draft = _draft.copyWith(clearTo: true)),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: PrButton('Clear all',
                      variant: PrButtonVariant.ghost,
                      onPressed: () => setState(() => _draft = const VisitFilters())),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton('Apply',
                      onPressed: () => Navigator.of(context).pop(_draft)),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  /// Options come from the loaded page, so an empty list means there is
  /// nothing to filter on yet — hide the control rather than show a dead one.
  Widget _picker({
    required String label,
    required String value,
    required List<String> options,
    required ValueChanged<String> onChanged,
    String Function(String)? display,
  }) {
    if (options.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label.toUpperCase(),
              style: AppTextStyles.labelSm.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 1,
                color: scheme.onSurfaceVariant,
              )),
          const SizedBox(height: 6),
          SizedBox(
            height: 36,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    label: const Text('All'),
                    selected: value.isEmpty,
                    onSelected: (_) => onChanged(''),
                    showCheckmark: false,
                    labelStyle: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w600,
                      color: value.isEmpty ? Colors.white : null,
                    ),
                    selectedColor: AppColors.brand500,
                  ),
                ),
                for (final option in options)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: ChoiceChip(
                      label: Text(display?.call(option) ?? option),
                      selected: value == option,
                      // Tapping the active chip clears it, as web's combobox does.
                      onSelected: (_) => onChanged(value == option ? '' : option),
                      showCheckmark: false,
                      labelStyle: AppTextStyles.labelSm.copyWith(
                        fontWeight: FontWeight.w600,
                        color: value == option ? Colors.white : null,
                      ),
                      selectedColor: AppColors.brand500,
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _dateButton({
    required String label,
    required bool isSet,
    required VoidCallback onTap,
    required VoidCallback onClear,
  }) {
    return OutlinedButton(
      onPressed: onTap,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.event_outlined, size: 15),
          const SizedBox(width: 5),
          Flexible(
            child: Text(label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.labelSm),
          ),
          if (isSet)
            GestureDetector(
              onTap: onClear,
              child: const Padding(
                padding: EdgeInsets.only(left: 4),
                child: Icon(Icons.close, size: 14),
              ),
            ),
        ],
      ),
    );
  }
}
