import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/daily_plan_api.dart' show dayRepsProvider;
import '../../core/api/expenses_api.dart';
import '../../core/api/visits_api.dart' show doctorsQueryProvider;
import '../../core/theme/tokens.dart';
import '../../core/rbac/permissions.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

/// The filter set web offers above the claims table.
class ExpenseFilters {
  const ExpenseFilters({
    this.status,
    this.mrId,
    this.mrName,
    this.doctorId,
    this.doctorName,
    this.from,
    this.to,
  });

  final ExpenseStatus? status;
  final String? mrId;
  final String? mrName;
  final String? doctorId;
  final String? doctorName;
  final DateTime? from;
  final DateTime? to;

  int get activeCount => [
        status != null,
        mrId != null,
        doctorId != null,
        from != null || to != null,
      ].where((on) => on).length;

  bool get isActive => activeCount > 0;
}

class ExpenseFiltersSheet extends ConsumerStatefulWidget {
  const ExpenseFiltersSheet({
    required this.initial,
    this.canFilterByRep = false,
    super.key,
  });

  final ExpenseFilters initial;

  /// `/team` returns only the caller for a rep, so the picker would be a
  /// one-option no-op for them.
  final bool canFilterByRep;

  @override
  ConsumerState<ExpenseFiltersSheet> createState() => _ExpenseFiltersSheetState();
}

class _ExpenseFiltersSheetState extends ConsumerState<ExpenseFiltersSheet> {
  late ExpenseFilters _draft = widget.initial;
  String _doctorSearch = '';
  String? _error;

  Future<void> _pickDate({required bool isFrom}) async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: (isFrom ? _draft.from : _draft.to) ?? now,
      firstDate: DateTime(now.year - 2),
      lastDate: DateTime(now.year + 1),
      selectableDayPredicate: isFrom
          ? null
          : (day) => _draft.from == null || !day.isBefore(_draft.from!),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _draft = _copy(from: isFrom ? picked : _draft.from, to: isFrom ? _draft.to : picked);
      _error = null;
    });
  }

  ExpenseFilters _copy({
    ExpenseStatus? status,
    String? mrId,
    String? mrName,
    String? doctorId,
    String? doctorName,
    DateTime? from,
    DateTime? to,
  }) =>
      ExpenseFilters(
        status: status,
        mrId: mrId,
        mrName: mrName,
        doctorId: doctorId,
        doctorName: doctorName,
        from: from,
        to: to,
      );

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final reps = widget.canFilterByRep
        ? (ref.watch(dayRepsProvider).valueOrNull ?? const [])
        : const [];
    final warehouse = ref.watch(permissionsProvider).valueOrNull?.isWarehouse ?? false;
    final doctors = warehouse ? const [] : ref.watch(doctorsQueryProvider(_doctorSearch)).valueOrNull ?? const [];

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Filter claims', style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.md),
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _label('Status', scheme),
                    SizedBox(
                      height: 36,
                      child: ListView(
                        scrollDirection: Axis.horizontal,
                        children: [
                          _chip('All', _draft.status == null,
                              () => setState(() => _draft = _copy(
                                    mrId: _draft.mrId,
                                    mrName: _draft.mrName,
                                    doctorId: _draft.doctorId,
                                    doctorName: _draft.doctorName,
                                    from: _draft.from,
                                    to: _draft.to,
                                  ))),
                          for (final s in ExpenseStatus.values)
                            _chip(s.label, _draft.status == s, () {
                              setState(() => _draft = _copy(
                                    status: _draft.status == s ? null : s,
                                    mrId: _draft.mrId,
                                    mrName: _draft.mrName,
                                    doctorId: _draft.doctorId,
                                    doctorName: _draft.doctorName,
                                    from: _draft.from,
                                    to: _draft.to,
                                  ));
                            }),
                        ],
                      ),
                    ),
                    const SizedBox(height: AppSpacing.md),
                    if (widget.canFilterByRep && reps.isNotEmpty) ...[
                      _label('Rep (MR)', scheme),
                      SizedBox(
                        height: 36,
                        child: ListView(
                          scrollDirection: Axis.horizontal,
                          children: [
                            _chip('All reps', _draft.mrId == null,
                                () => setState(() => _draft = _copy(
                                      status: _draft.status,
                                      doctorId: _draft.doctorId,
                                      doctorName: _draft.doctorName,
                                      from: _draft.from,
                                      to: _draft.to,
                                    ))),
                            for (final r in reps)
                              _chip(r.name, _draft.mrId == r.id, () {
                                final clearing = _draft.mrId == r.id;
                                setState(() => _draft = _copy(
                                      status: _draft.status,
                                      mrId: clearing ? null : r.id,
                                      mrName: clearing ? null : r.name,
                                      doctorId: _draft.doctorId,
                                      doctorName: _draft.doctorName,
                                      from: _draft.from,
                                      to: _draft.to,
                                    ));
                              }),
                          ],
                        ),
                      ),
                      const SizedBox(height: AppSpacing.md),
                    ],
                    if (!warehouse) ...[
                    _label('Doctor', scheme),
                    if (_draft.doctorId != null)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        leading: const Icon(Icons.person_outline),
                        title: Text(_draft.doctorName ?? 'Doctor',
                            style: AppTextStyles.bodySm),
                        trailing: IconButton(
                          tooltip: 'Clear doctor',
                          icon: const Icon(Icons.close, size: 18),
                          onPressed: () => setState(() => _draft = _copy(
                                status: _draft.status,
                                mrId: _draft.mrId,
                                mrName: _draft.mrName,
                                from: _draft.from,
                                to: _draft.to,
                              )),
                        ),
                      )
                    else ...[
                      TextField(
                        decoration: const InputDecoration(
                          hintText: 'Search doctors…',
                          prefixIcon: Icon(Icons.search),
                          isDense: true,
                        ),
                        onChanged: (v) => setState(() => _doctorSearch = v),
                      ),
                      if (_doctorSearch.isNotEmpty)
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxHeight: 160),
                          child: ListView.builder(
                            shrinkWrap: true,
                            itemCount: doctors.length,
                            itemBuilder: (context, i) => ListTile(
                              dense: true,
                              title: Text(doctors[i].name, style: AppTextStyles.bodySm),
                              onTap: () => setState(() {
                                _draft = _copy(
                                  status: _draft.status,
                                  mrId: _draft.mrId,
                                  mrName: _draft.mrName,
                                  doctorId: doctors[i].id,
                                  doctorName: doctors[i].name,
                                  from: _draft.from,
                                  to: _draft.to,
                                );
                                _doctorSearch = '';
                              }),
                            ),
                          ),
                        ),
                    ],
                    const SizedBox(height: AppSpacing.md),
                    ],
                    _label('Claim date between', scheme),
                    Row(
                      children: [
                        Expanded(
                          child: _dateButton(
                            _draft.from == null
                                ? 'From date'
                                : DateFormat('d MMM yyyy').format(_draft.from!),
                            () => _pickDate(isFrom: true),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Expanded(
                          child: _dateButton(
                            _draft.to == null
                                ? 'To date'
                                : DateFormat('d MMM yyyy').format(_draft.to!),
                            () => _pickDate(isFrom: false),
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
                      variant: PrButtonVariant.ghost,
                      onPressed: () =>
                          setState(() => _draft = const ExpenseFilters())),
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

  Widget _label(String text, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text(text.toUpperCase(),
            style: AppTextStyles.labelSm.copyWith(
              fontWeight: FontWeight.w800,
              letterSpacing: 1,
              color: scheme.onSurfaceVariant,
            )),
      );

  Widget _chip(String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6),
        child: ChoiceChip(
          label: Text(label),
          selected: selected,
          onSelected: (_) => onTap(),
          showCheckmark: false,
          selectedColor: AppColors.brand500,
          labelStyle: AppTextStyles.labelSm.copyWith(
            fontWeight: FontWeight.w600,
            color: selected ? Colors.white : null,
          ),
        ),
      );

  Widget _dateButton(String label, VoidCallback onTap) => OutlinedButton.icon(
        onPressed: onTap,
        icon: const Icon(Icons.event_outlined, size: 15),
        label: Text(label,
            maxLines: 1, overflow: TextOverflow.ellipsis, style: AppTextStyles.labelSm),
      );
}
