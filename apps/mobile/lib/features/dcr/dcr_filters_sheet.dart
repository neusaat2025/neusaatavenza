import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/daily_plan_api.dart' show dayRepsProvider;
import '../../core/api/dcr_api.dart';
import '../../core/api/visits_api.dart'
    show VisitTargetQuery, VisitTargetType, VisitTargetTypeX, visitTargetsProvider;
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

/// The filter set web offers above the DCR table.
class DcrFilters {
  const DcrFilters({
    this.status,
    this.mrId,
    this.entityType,
    this.entityId,
    this.entityName,
    this.from,
    this.to,
  });

  final DcrStatus? status;
  final String? mrId;

  /// The client the day was spent on — any of the four types.
  ///
  /// This was `doctorId`, and it was both the only entity filter offered and a
  /// dead one: the API resolved it through `visit.doctorId`, the legacy
  /// per-visit link, which is null on every day-level report. Choosing a doctor
  /// always returned an empty list.
  final VisitTargetType? entityType;
  final String? entityId;

  /// Carried so the chip on the list can name the client without refetching.
  final String? entityName;

  final DateTime? from;
  final DateTime? to;

  DcrFilters copyWith({
    DcrStatus? status,
    String? mrId,
    VisitTargetType? entityType,
    String? entityId,
    String? entityName,
    DateTime? from,
    DateTime? to,
    bool clearStatus = false,
    bool clearMr = false,
    bool clearEntity = false,
    bool clearFrom = false,
    bool clearTo = false,
  }) =>
      DcrFilters(
        status: clearStatus ? null : (status ?? this.status),
        mrId: clearMr ? null : (mrId ?? this.mrId),
        entityType: clearEntity ? null : (entityType ?? this.entityType),
        entityId: clearEntity ? null : (entityId ?? this.entityId),
        entityName: clearEntity ? null : (entityName ?? this.entityName),
        from: clearFrom ? null : (from ?? this.from),
        to: clearTo ? null : (to ?? this.to),
      );
}

/// Status / rep / doctor / date range — every filter `GET /dcr` accepts.
///
/// Mobile previously offered status tabs plus four fixed date ranges applied
/// *on the client* to whatever the first 100 rows happened to be, so a report
/// outside that window was simply unreachable. All of these narrow the query
/// server-side now.
class DcrFiltersSheet extends ConsumerStatefulWidget {
  const DcrFiltersSheet({
    required this.initial,
    this.canFilterByRep = false,
    super.key,
  });

  final DcrFilters initial;

  /// `/team` returns only the caller for a rep, so the picker would be a
  /// one-option no-op for them.
  final bool canFilterByRep;

  @override
  ConsumerState<DcrFiltersSheet> createState() => _DcrFiltersSheetState();
}

class _DcrFiltersSheetState extends ConsumerState<DcrFiltersSheet> {
  late DcrFilters _draft = widget.initial;

  /// Which client table the picker is searching. Seeded from the applied
  /// filter so reopening the sheet lands on the type already chosen.
  late VisitTargetType? _entityType = widget.initial.entityType;
  final _entitySearch = TextEditingController();
  String _entityQuery = '';

  @override
  void dispose() {
    _entitySearch.dispose();
    super.dispose();
  }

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
      _draft = isFrom ? _draft.copyWith(from: picked) : _draft.copyWith(to: picked);
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final reps = widget.canFilterByRep
        ? (ref.watch(dayRepsProvider).valueOrNull ?? const [])
        : const [];

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Filter reports', style: AppTextStyles.headingLg),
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
                              () => setState(() => _draft = _draft.copyWith(clearStatus: true))),
                          for (final s in DcrStatus.values)
                            _chip(s.label, _draft.status == s, () {
                              setState(() => _draft = _draft.status == s
                                  ? _draft.copyWith(clearStatus: true)
                                  : _draft.copyWith(status: s));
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
                                () => setState(() => _draft = _draft.copyWith(clearMr: true))),
                            for (final r in reps)
                              _chip(r.name, _draft.mrId == r.id, () {
                                setState(() => _draft = _draft.mrId == r.id
                                    ? _draft.copyWith(clearMr: true)
                                    : _draft.copyWith(mrId: r.id));
                              }),
                          ],
                        ),
                      ),
                      const SizedBox(height: AppSpacing.md),
                    ],
                    _label('Client type', scheme),
                    SizedBox(
                      height: 36,
                      child: ListView(
                        scrollDirection: Axis.horizontal,
                        children: [
                          for (final t in VisitTargetType.values)
                            _chip(t.label, _entityType == t, () {
                              setState(() {
                                // Switching type drops the chosen client: an id
                                // from one table means nothing in another.
                                _entityType = _entityType == t ? null : t;
                                _draft = _draft.copyWith(clearEntity: true);
                                _entitySearch.clear();
                              });
                            }),
                        ],
                      ),
                    ),
                    if (_entityType != null) ...[
                      const SizedBox(height: AppSpacing.sm),
                      TextField(
                        controller: _entitySearch,
                        onChanged: (v) => setState(() => _entityQuery = v.trim()),
                        decoration: InputDecoration(
                          // Searched server-side, so the list is not limited to
                          // whichever forty records happened to load.
                          hintText: 'Search ${_entityType!.label.toLowerCase()}s',
                          prefixIcon: const Icon(Icons.search, size: 20),
                          isDense: true,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(AppRadius.md),
                          ),
                        ),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      Consumer(
                        builder: (context, ref, _) {
                          final targets = ref
                              .watch(visitTargetsProvider(
                                  VisitTargetQuery(_entityType!, _entityQuery)))
                              .value;
                          if (targets == null) {
                            return const Padding(
                              padding: EdgeInsets.symmetric(vertical: AppSpacing.sm),
                              child: LinearProgressIndicator(minHeight: 2),
                            );
                          }
                          if (targets.isEmpty) {
                            return Text('No matches.',
                                style: AppTextStyles.labelSm
                                    .copyWith(color: scheme.onSurfaceVariant));
                          }
                          return SizedBox(
                            height: 36,
                            child: ListView(
                              scrollDirection: Axis.horizontal,
                              children: [
                                for (final t in targets.take(40))
                                  _chip(t.name, _draft.entityId == t.id, () {
                                    setState(() => _draft = _draft.entityId == t.id
                                        ? _draft.copyWith(clearEntity: true)
                                        : _draft.copyWith(
                                            entityType: _entityType,
                                            entityId: t.id,
                                            entityName: t.name,
                                          ));
                                  }),
                              ],
                            ),
                          );
                        },
                      ),
                      const SizedBox(height: AppSpacing.md),
                    ],
                    _label('Report date between', scheme),
                    Row(
                      children: [
                        Expanded(
                          child: _dateButton(
                            label: _draft.from == null
                                ? 'From date'
                                : DateFormat('d MMM yyyy').format(_draft.from!),
                            isSet: _draft.from != null,
                            onTap: () => _pickDate(isFrom: true),
                            onClear: () =>
                                setState(() => _draft = _draft.copyWith(clearFrom: true)),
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
                            onClear: () =>
                                setState(() => _draft = _draft.copyWith(clearTo: true)),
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
                      onPressed: () => setState(() => _draft = const DcrFilters())),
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

  Widget _dateButton({
    required String label,
    required bool isSet,
    required VoidCallback onTap,
    required VoidCallback onClear,
  }) =>
      OutlinedButton(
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
