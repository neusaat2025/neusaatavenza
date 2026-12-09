import '../../shared/widgets/adaptive_layout.dart';
import '../samples/plan_samples_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:collection/collection.dart';
import 'package:intl/intl.dart';

import '../../core/api/territories_api.dart';
import '../../core/api/tour_plan_api.dart';
import '../../core/api/visits_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'location_planner.dart';
import 'route_planner.dart';
import 'plan_detailing_sheet.dart';
import 'stop_picker.dart';
import 'tour_calendar.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

enum _PlanningMode { browse, route, map }

/// What the sheet hands back when it closes.
sealed class DayEditorResult {
  const DayEditorResult();
}

class DaySaved extends DayEditorResult {
  const DaySaved(this.day, {this.persisted = false});
  final TourPlanDay day;
  final bool persisted;
}

class DayRemoved extends DayEditorResult {
  const DayRemoved();
}

class DaySaveIssue {
  const DaySaveIssue(
      {required this.message, this.code, this.doctorId, this.productId});
  final String message;
  final String? code;
  final String? doctorId;
  final String? productId;
}

/// Plan (or read) a single working day.
///
/// Three things were missing before, all of which the API and the day model
/// already supported:
///
///  * **Chemists, stockists and farms** could only be added through the nearby
///    panel, so a client with no saved coordinates could never be planned.
///  * **Territory** was accepted by `POST /tour-plan` and preserved on edit,
///    but there was no way to set it.
///  * **The visiting order** could only be produced by the optimiser, was never
///    shown, and could not be adjusted by hand.
class DayEditorSheet extends ConsumerStatefulWidget {
  const DayEditorSheet({
    required this.date,
    required this.editable,
    this.existing,
    this.gapIds = const {},
    this.alreadyPlannedIds = const {},
    this.persistDay,
    super.key,
  });

  final DateTime date;
  final TourPlanDay? existing;
  final bool editable;

  /// Doctors due a visit this month but not yet seen.
  final Set<String> gapIds;

  /// Doctors already planned on *another* day of this month.
  final Set<String> alreadyPlannedIds;
  final Future<DaySaveIssue?> Function(TourPlanDay day,
      {required bool replaceBlockedAllocation})? persistDay;

  @override
  ConsumerState<DayEditorSheet> createState() => _DayEditorSheetState();
}

class _DayEditorSheetState extends ConsumerState<DayEditorSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [
        _workType,
        _territoryId,
        _estimatedKm,
        _estimatedMinutes,
        (_selectedIds.toList()..sort()).join(','),
        _samples.entries
            .map((e) =>
                '${e.key}:${e.value.map((l) => '${l.batchId}x${l.quantity}').join(',')}')
            .join('|'),
        _detailings.entries.map((entry) => '${entry.key}:${entry.value.map((item) => item.assetId).join(',')}').join('|'),
      ]);

  late String _workType = widget.existing?.workType ?? 'field';
  late final StopSelection _selection = StopSelection(
    doctors: {...?widget.existing?.doctorIds},
    chemists: {...?widget.existing?.chemistIds},
    stockists: {...?widget.existing?.stockistIds},
    farms: {...?widget.existing?.farmIds},
  );
  late List<String>? _routeOrder = widget.existing?.routeOrder == null
      ? null
      : [...widget.existing!.routeOrder!];
  late double? _estimatedKm = widget.existing?.estimatedKm;

  /// Samples picked for this day, per doctor, held until the plan is saved.
  ///
  /// Seeded from the day the editor was opened with, so re-opening a day shows
  /// what was picked last time — including selections that have not reached the
  /// server yet, which is the whole point of holding them here.
  late final Map<String, List<PlannedSampleLine>> _samples = _groupByDoctor(
    widget.existing?.samplePlans ?? const <PlannedSampleLine>[],
  );
  late final Map<String, List<PlannedDetailingLine>> _detailings = {
    for (final item in widget.existing?.detailingPlans ?? const <PlannedDetailingLine>[])
      '${item.targetType}:${item.targetId}': [
        ...?widget.existing?.detailingPlans.where((candidate) =>
          candidate.targetType == item.targetType && candidate.targetId == item.targetId),
      ],
  };

  /// What every *other* doctor on this day is holding, by product.
  Map<String, int> _holdsExcluding(String doctorId) {
    final out = <String, int>{};
    for (final entry in _samples.entries) {
      if (entry.key == doctorId) continue;
      for (final line in entry.value) {
        out[line.productId] = (out[line.productId] ?? 0) + line.quantity;
      }
    }
    return out;
  }

  static Map<String, List<PlannedSampleLine>> _groupByDoctor(
      List<PlannedSampleLine> lines) {
    final out = <String, List<PlannedSampleLine>>{};
    for (final line in lines) {
      (out[line.doctorId] ??= []).add(line);
    }
    return out;
  }

  int? _estimatedMinutes;
  late String? _territoryId = widget.existing?.territoryId;
  late final TextEditingController _notes =
      TextEditingController(text: widget.existing?.notes ?? '');

  /// The three pickers share one canonical [StopSelection], so switching modes
  /// never duplicates or discards a client.
  _PlanningMode _planningMode = _PlanningMode.browse;

  /// The location planner has taken over the sheet with a full-height map.
  ///
  /// While true the sheet hides its other controls and stops scrolling, so the
  /// planner gets a bounded box. That is what lets the map's stop callout — and
  /// its Add button — stay on screen when a marker is tapped.
  bool _mapExpanded = false;
  bool _saving = false;
  DaySaveIssue? _saveIssue;
  String? _activityError;
  final _activityFocus = FocusNode();
  bool get _requiresActivity =>
      ['office', 'meeting', 'training', 'travel'].contains(_workType);

  /// Keeps the planner's State alive when it moves between the scrolling body
  /// and the expanded one. Without a GlobalKey, re-parenting rebuilds it from
  /// scratch and the rep loses their centre, their loaded stops and their
  /// selection the moment they expand the map.
  final _plannerKey = GlobalKey();
  final Map<String, String> _routeClientNames = {};

  @override
  void dispose() {
    _activityFocus.dispose();
    _notes.dispose();
    super.dispose();
  }

  void _onSelectionChanged() {
    setState(() {
      // A stop that is no longer selected cannot stay in the sequence. Newly
      // selected Route/Browse clients are appended while the relative order of
      // retained stops stays stable.
      final order = _routeOrder;
      if (order != null) {
        final selected = _selectedIds;
        final next = order.where(selected.contains).toList();
        next.addAll(selected.where((id) => !next.contains(id)));
        final changed = next.length != order.length ||
            List.generate(next.length, (i) => next[i] != order[i]).any((v) => v);
        _routeOrder = next.length < 2 ? null : next;
        if (changed) {
          _estimatedKm = null;
          _estimatedMinutes = null;
        }
        if (next.length < 2) {
          _routeOrder = null;
        }
      } else {
        // An estimate only describes the exact membership it was calculated
        // for. Selection changes invalidate it even when no explicit order was
        // retained.
        _estimatedKm = null;
        _estimatedMinutes = null;
      }
      _samples.removeWhere((doctorId, _) => !_selection.doctors.contains(doctorId));
      _detailings.removeWhere((key, _) {
        final split = key.split(':');
        if (split.length != 2) return true;
        return !_selectionForType(split.first).contains(split.last);
      });
    });
  }

  Set<String> _selectionForType(String type) => switch (type) {
    'doctor' => _selection.doctors,
    'chemist' => _selection.chemists,
    'stockist' => _selection.stockists,
    'farm' => _selection.farms,
    _ => const <String>{},
  };

  String _typeForId(String id) {
    if (_selection.doctors.contains(id)) return 'doctor';
    if (_selection.chemists.contains(id)) return 'chemist';
    if (_selection.stockists.contains(id)) return 'stockist';
    return 'farm';
  }

  Set<String> get _selectedIds => {
        ..._selection.doctors,
        ..._selection.chemists,
        ..._selection.stockists,
        ..._selection.farms,
      };

  TourPlanDay _candidate({bool replaceBlockedAllocation = false}) {
    final isField = _workType == 'field';
    return TourPlanDay(
      date: widget.date,
      workType: _workType,
      // A non-field day carries no stops — the pickers are hidden for
      // office/leave/holiday, so anything picked before switching is
      // dropped rather than saved invisibly.
      doctorIds: isField ? _selection.doctors.toList() : const [],
      chemistIds: isField ? _selection.chemists.toList() : const [],
      stockistIds: isField ? _selection.stockists.toList() : const [],
      farmIds: isField ? _selection.farms.toList() : const [],
      routeOrder:
          isField && (_routeOrder?.isNotEmpty ?? false) ? _routeOrder : null,
      estimatedKm: isField ? _estimatedKm : null,
      territoryId: isField ? _territoryId : null,
      jointWithId: widget.existing?.jointWithId,
      notes: _notes.text.trim().isEmpty ? null : _notes.text.trim(),
      // Dropped along with the stops on a non-field day, and dropped for
      // any doctor no longer on the day — otherwise removing a doctor would
      // leave their samples reserved against a call that is not happening.
      samplePlans: isField && _canPlanSamples
          ? [
              for (final entry in _samples.entries)
                if (_selection.doctors.contains(entry.key))
                  ...entry.value.map((line) => replaceBlockedAllocation
                      ? line.copyWith(replaceBlockedAllocation: true)
                      : line),
            ]
          : const [],
      detailingPlans: isField && _canPlanDetailing
          ? [for (final entry in _detailings.entries)
              if (entry.key.split(':').length == 2 &&
                  _selectionForType(entry.key.split(':').first).contains(entry.key.split(':').last))
                ...entry.value]
          : const [],
    );
  }

  Future<void> _save({bool replaceBlockedAllocation = false}) async {
    final length = _notes.text.trim().length;
    if (_requiresActivity && (length < 5 || length > 1000)) {
      setState(() => _activityError =
          'Describe the ${workTypeLabel(_workType).toLowerCase()} activity in 5 to 1,000 characters to save this day.');
      _activityFocus.requestFocus();
      return;
    }
    final candidate =
        _candidate(replaceBlockedAllocation: replaceBlockedAllocation);
    final persist = widget.persistDay;
    if (persist == null) {
      Navigator.of(context).pop(DaySaved(candidate));
      return;
    }
    setState(() {
      _saving = true;
      _saveIssue = null;
    });
    final issue = await persist(candidate,
        replaceBlockedAllocation: replaceBlockedAllocation);
    if (!mounted) return;
    if (issue == null) {
      Navigator.of(context).pop(DaySaved(candidate, persisted: true));
    } else {
      setState(() {
        _saving = false;
        _saveIssue = issue;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(permissionsProvider); // planning options follow the plan
    final scheme = Theme.of(context).colorScheme;
    final historicalDay = widget.existing?.workType == 'leave' ||
        widget.existing?.workType == 'holiday';
    final editable = widget.editable && !historicalDay;
    final title = widget.existing == null
        ? 'Plan a working day'
        : editable
            ? 'Edit planned day'
            : 'Planned day';

    // One instance, mounted in whichever branch is active. The GlobalKey is what
    // lets it move between them without losing its map state.
    final operational = ref.watch(operationalTerritoriesProvider).valueOrNull ??
        const <OperationalTerritory>[];
    OperationalTerritory? selectedTerritory;
    for (final territory in operational) {
      if (territory.id == _territoryId) selectedTerritory = territory;
    }
    final planner = LocationPlanner(
      key: _plannerKey,
      selection: _selection,
      routeOrder: _routeOrder,
      estimatedKm: _estimatedKm,
      territoryId: _territoryId,
      territoryLatitude: selectedTerritory?.latitude,
      territoryLongitude: selectedTerritory?.longitude,
      onChanged: _onSelectionChanged,
      onExpandedChanged: (expanded) => setState(() => _mapExpanded = expanded),
      onRoute: (result) => setState(() {
        _routeOrder = [...result.order];
        _estimatedKm = result.estimatedKm;
        _estimatedMinutes = result.estimatedMinutes;
      }),
    );

    return UnsavedChangesGuard(
      controllers: [_notes],
      alsoDirty: () => _extras.isDirty,
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(title, style: AppTextStyles.headingLg),
                        const SizedBox(height: 2),
                        Text(
                          DateFormat('EEEE, d MMMM yyyy').format(widget.date),
                          style: AppTextStyles.bodySm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                  if (_workType == 'field' && !_selection.isEmpty)
                    PrBadge('${_selection.total} stops',
                        tone: PrBadgeTone.brand),
                ],
              ),
              const SizedBox(height: AppSpacing.lg),
              // Expanded map takes the sheet body: no scroll view, so the planner
              // gets a bounded height and the map's Add callout stays on screen.
              // Everything else is reachable again one tap later, by collapsing.
              if (_mapExpanded && editable && _planningMode == _PlanningMode.map)
                Expanded(child: planner)
              else
                Flexible(
                  child: SingleChildScrollView(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          '${historicalDay ? '${workTypeLabel(_workType)} — historical entry, read-only. ' : ''}'
                          'Apply for leave under My Leave. Planning a day does not mark attendance.',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        const SizedBox(height: AppSpacing.sm),
                        _workTypePicker(editable),
                        if (_workType == 'field') ...[
                          const SizedBox(height: AppSpacing.md),
                          _territoryPicker(scheme, editable),
                          const SizedBox(height: AppSpacing.md),
                          if (editable) ...[
                            _modeToggle(scheme),
                            const SizedBox(height: AppSpacing.md),
                          ],
                          if (_territoryId == null)
                            Container(
                              padding: const EdgeInsets.all(AppSpacing.md),
                              decoration: BoxDecoration(
                                color: scheme.errorContainer
                                    .withValues(alpha: 0.35),
                                borderRadius:
                                    BorderRadius.circular(AppRadius.md),
                              ),
                              child: const Text(
                                  'Select a Headquarter before adding clients or samples.'),
                            )
                          else if (editable && _planningMode == _PlanningMode.map)
                            planner
                          else if (editable && _planningMode == _PlanningMode.route)
                            RoutePlanner(
                              key: ValueKey('route-planner-$_territoryId'),
                              territoryId: _territoryId!,
                              selection: _selection,
                              planningActionsBuilder: (client) => _clientPlanningActions(client.id, editable),
                              onChanged: (clients) {
                                _routeClientNames
                                  ..clear()
                                  ..addEntries(clients.map((client) => MapEntry(client.id, client.name)));
                                _onSelectionChanged();
                              },
                            )
                          else
                            StopPicker(
                              selection: _selection,
                              editable: editable,
                              territoryId: _territoryId!,
                              gapIds: widget.gapIds,
                              alreadyPlannedIds: widget.alreadyPlannedIds,
                              onChanged: _onSelectionChanged,
                            ),
                          if (!_selection.isEmpty) ...[
                            const SizedBox(height: AppSpacing.md),
                            _sequence(scheme, editable),
                          ],
                        ],
                        const SizedBox(height: AppSpacing.md),
                        TextField(
                          controller: _notes,
                          focusNode: _activityFocus,
                          enabled: editable,
                          minLines: 2,
                          maxLines: 4,
                          maxLength: _workType == 'field' ? 4000 : 1000,
                          decoration: InputDecoration(
                            labelText: [
                              'office',
                              'meeting',
                              'training',
                              'travel'
                            ].contains(_workType)
                                ? 'Planned activity *'
                                : 'Notes',
                            hintText: !editable ? '—' : _requiresActivity
                                ? 'What will you do on this day?'
                                : 'Optional notes for this day',
                            helperText: _requiresActivity
                                ? 'Required: 5 to 1,000 characters. Include the purpose and location or people involved.'
                                : null,
                            helperMaxLines: 3,
                            errorText: _requiresActivity ? _activityError : null,
                            errorMaxLines: 3,
                          ),
                          onChanged: (_) {
                            if (_activityError != null) {
                              setState(() => _activityError = null);
                            }
                          },
                        ),
                      ],
                    ),
                  ),
                ),
              const SizedBox(height: AppSpacing.lg),
              _footer(editable),
            ],
          ),
        ),
      ),
    );
  }

  Widget _workTypePicker(bool editable) {
    final brightness = Theme.of(context).brightness;
    return Wrap(
      spacing: AppSpacing.sm,
      runSpacing: AppSpacing.sm,
      children: [
        for (final wt in kWorkTypes)
          Builder(builder: (context) {
            final s = styleFor(wt);
            final active = _workType == wt;
            return ChoiceChip(
              label: Text(s.label),
              avatar: Icon(s.icon, size: 15, color: active ? s.color : null),
              selected: active,
              onSelected:
                  editable ? (_) => setState(() => _workType = wt) : null,
              selectedColor: s.fill(brightness),
              side: BorderSide(
                color: active
                    ? s.border(brightness)
                    : Theme.of(context).dividerColor,
                width: active ? 1.5 : 1,
              ),
              labelStyle: AppTextStyles.bodySm.copyWith(
                fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                color: active ? s.color : null,
              ),
            );
          }),
      ],
    );
  }

  /// The territory this day covers.
  ///
  /// `DayInput.territoryId` has always been accepted and stored, and the day
  /// was careful to preserve it on edit — but nothing could ever set it, so it
  /// was null on every plan either platform has produced.
  Widget _territoryPicker(ColorScheme scheme, bool editable) {
    final territories = ref.watch(operationalTerritoriesProvider).valueOrNull ??
        const <OperationalTerritory>[];
    if (territories.isEmpty) return const SizedBox.shrink();
    if (_territoryId == null) {
      final primary =
          territories.where((territory) => territory.isPrimary).firstOrNull;
      if (primary != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _territoryId == null) {
            setState(() => _territoryId = primary.id);
          }
        });
      }
    }
    return DropdownButtonFormField<String?>(
      initialValue:
          territories.any((t) => t.id == _territoryId) ? _territoryId : null,
      isExpanded: true,
      decoration: const InputDecoration(
        labelText: 'Headquarter',
        prefixIcon: Icon(Icons.map_outlined),
        isDense: true,
      ),
      items: [
        const DropdownMenuItem<String?>(
            value: null, child: Text('Select Headquarter')),
        for (final territory in territories)
          DropdownMenuItem<String?>(
            value: territory.id,
            child: Text(
              '${territory.name}${territory.isPrimary ? ' · Primary' : territory.isHead ? ' · Head' : ''}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
      ],
      onChanged: editable ? _changeTerritory : null,
    );
  }

  Future<void> _changeTerritory(String? value) async {
    if (value == _territoryId) return;
    if (!_selection.isEmpty || _samples.isNotEmpty || _detailings.isNotEmpty) {
      final clear = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Change Headquarter?'),
          content: const Text(
            'Selected clients, planned samples and e-detailing belong to the current Headquarter and will be cleared.',
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Keep editing')),
            FilledButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Change and clear')),
          ],
        ),
      );
      if (clear != true || !mounted) return;
    }
    setState(() {
      _territoryId = value;
      _selection.clear();
      _samples.clear();
      _detailings.clear();
      _routeClientNames.clear();
      _routeOrder = null;
      _estimatedKm = null;
      _estimatedMinutes = null;
    });
  }

  Widget _modeToggle(ColorScheme scheme) => SegmentedButton<_PlanningMode>(
        style: const ButtonStyle(visualDensity: VisualDensity.compact),
        segments: const [
          ButtonSegment(
            value: _PlanningMode.browse,
            icon: Icon(Icons.list_alt_rounded, size: 16),
            label: Text('Browse'),
          ),
          ButtonSegment(
            value: _PlanningMode.route,
            icon: Icon(Icons.signpost_outlined, size: 16),
            label: Text('Route'),
          ),
          ButtonSegment(
            value: _PlanningMode.map,
            icon: Icon(Icons.place_outlined, size: 16),
            label: Text('Map'),
          ),
        ],
        selected: {_planningMode},
        onSelectionChanged: (value) =>
            setState(() => _planningMode = value.first),
      );

  /// The day's visiting order, reorderable by hand.
  ///
  /// The optimiser was previously the only thing that could set `routeOrder`,
  /// and the result was never shown — so a rep who knew the area better than
  /// OSRM had no way to say so.
  /// Sample and e-detailing planning are Pro features (Samples, e-Detailing).
  bool get _canPlanSamples =>
      ref.read(permissionsProvider).valueOrNull?.can('samples', AccessLevel.write) == true;
  bool get _canPlanDetailing =>
      ref.read(permissionsProvider).valueOrNull?.can('detailing') == true;

  Widget _clientPlanningActions(String id, bool editable) {
    return Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                    if (_canPlanSamples && _selection.doctors.contains(id)) _PlannedSamplesLine(
                          doctorId: id,
                          date: widget.date,
                          editable: editable,
                          draft: _samples[id] ?? const [],
                          otherHolds: _holdsExcluding(id),
                          onChanged: (lines) => setState(() {
                            // Zeroes are kept out of the draft: the picker
                            // returns every batch it showed, and storing the
                            // empty ones would make an untouched doctor look
                            // planned.
                            final kept =
                                lines.where((l) => l.quantity > 0).toList();
                            if (kept.isEmpty) {
                              _samples.remove(id);
                            } else {
                              _samples[id] = kept;
                            }
                          }),
                        ),
                    if (_canPlanDetailing) _PlanDetailingChip(
                      targetType: _typeForId(id), targetId: id, editable: editable,
                      draft: _detailings['${_typeForId(id)}:$id'] ?? const [],
                      suggestedProductIds: _selection.doctors.contains(id)
                        ? (_samples[id] ?? const []).map((line) => line.productId).toSet() : const {},
                      onChanged: (lines) => setState(() {
                        final key = '${_typeForId(id)}:$id';
                        if (lines.isEmpty) { _detailings.remove(key); } else { _detailings[key] = lines; }
                      }),
                    ),
                  ]);
  }

  /// The day's visiting order, reorderable by hand.
  ///
  /// The optimiser was previously the only thing that could set `routeOrder`,
  /// and the result was never shown, so a rep who knew the area better than
  /// OSRM had no way to say so.
  Widget _sequence(ColorScheme scheme, bool editable) {
    final ids = _routeOrder ?? _selectedIds.toList();
    final names = ref.watch(_stopNamesProvider(_territoryId));

    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: Theme.of(context).dividerColor),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.xs),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _routeOrder == null ? 'Selected stops' : 'Visiting order',
                    style: AppTextStyles.bodySm
                        .copyWith(fontWeight: FontWeight.w700),
                  ),
                ),
                if (_estimatedKm != null)
                  PrBadge(
                    _estimatedMinutes == null
                        ? '${_estimatedKm!.toStringAsFixed(1)} km'
                        : '${_estimatedKm!.toStringAsFixed(1)} km · ${_estimatedMinutes}m',
                    tone: PrBadgeTone.brand,
                  ),
              ],
            ),
          ),
          if (_routeOrder != null && editable)
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.md, 0, AppSpacing.md, AppSpacing.xs),
              child: Text(
                'Drag to change the order.',
                style: AppTextStyles.labelSm
                    .copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 220),
            child: ReorderableListView.builder(
              shrinkWrap: true,
              buildDefaultDragHandles: editable,
              itemCount: ids.length,
              // `onReorderItem`, not `onReorder`: it already accounts for the
              // removed item, so the off-by-one dance the old callback needed
              // is gone.
              onReorderItem: (oldIndex, newIndex) {
                if (!editable) return;
                setState(() {
                  final list = [...ids];
                  list.insert(newIndex, list.removeAt(oldIndex));
                  _routeOrder = list;
                  // A hand-sorted order is no longer the optimiser's, so its
                  // distance estimate no longer describes it.
                  _estimatedKm = null;
                  _estimatedMinutes = null;
                });
              },
              itemBuilder: (context, i) {
                final id = ids[i];
                return ListTile(
                  key: ValueKey(id),
                  dense: true,
                  leading: CircleAvatar(
                    radius: 12,
                    backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
                    child: Text('${i + 1}',
                        style: AppTextStyles.labelSm.copyWith(
                            color: AppColors.brand600,
                            fontWeight: FontWeight.w800)),
                  ),
                  title: Text(
                    names[id] ?? _routeClientNames[id] ?? 'Selected stop',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodySm,
                  ),
                  // Only doctors take planned samples. The subtitle was unused,
                  // which is what makes this the natural place for it rather
                  // than a second screen.
                  subtitle: _clientPlanningActions(id, editable),
                  trailing: editable
                      ? IconButton(
                          tooltip: 'Remove from day',
                          visualDensity: VisualDensity.compact,
                          icon: const Icon(Icons.close_rounded, size: 16),
                          onPressed: () {
                            setState(() {
                              for (final type in kStopTypes) {
                                _selection.deselect(type, id);
                              }
                            });
                            _onSelectionChanged();
                          },
                        )
                      : null,
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _footer(bool editable) {
    if (!editable) {
      return PrButton('Close',
          variant: PrButtonVariant.secondary,
          fullWidth: true,
          onPressed: () => Navigator.maybePop(context));
    }
    return Column(
      children: [
        if (_saveIssue != null) ...[
          Container(
            width: double.infinity,
            margin: const EdgeInsets.only(bottom: AppSpacing.sm),
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              color: AppColors.danger.withValues(alpha: 0.08),
              border:
                  Border.all(color: AppColors.danger.withValues(alpha: 0.3)),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(_saveIssue!.message,
                  style:
                      AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              if (_saveIssue!.code == 'reservation_blocked') ...[
                const SizedBox(height: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: _saving
                      ? null
                      : () => _save(replaceBlockedAllocation: true),
                  icon: const Icon(Icons.autorenew_rounded),
                  label: const Text('Release and reallocate using FEFO'),
                ),
              ],
            ]),
          ),
        ],
        Row(
          children: [
            Expanded(
              child: PrButton('Cancel',
                  variant: PrButtonVariant.ghost,
                  onPressed: () => Navigator.maybePop(context)),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              flex: 2,
              child: PrButton(
                  widget.existing == null ? 'Add day' : 'Save changes',
                  loading: _saving,
                  onPressed:
                      _saving || (_workType == 'field' && _territoryId == null)
                          ? null
                          : _save),
            ),
          ],
        ),
        if (widget.existing != null) ...[
          const SizedBox(height: AppSpacing.sm),
          TextButton.icon(
            icon: const Icon(Icons.delete_outline,
                size: 16, color: AppColors.danger),
            label: const Text('Remove day',
                style: TextStyle(color: AppColors.danger)),
            onPressed: () => Navigator.of(context).pop(const DayRemoved()),
          ),
        ],
      ],
    );
  }
}

/// Names for the ids in the sequence list.
///
/// The plan stores ids only, so without this the list can show a position but
/// not who is at it. Built from the four already-cached target lists, so it
/// costs no extra request in the common case.
final _stopNamesProvider =
    Provider.family<Map<String, String>, String?>((ref, territoryId) {
  final names = <String, String>{};
  for (final type in kStopTypes) {
    final targets = ref
        .watch(visitTargetsProvider(VisitTargetQuery(
          type,
          '',
          territoryId: territoryId,
        )))
        .valueOrNull;
    for (final target in targets ?? const []) {
      names[target.id] = target.name;
    }
  }
  return names;
});

/// Planned samples for one doctor on one day, as a line under their name.
///
/// A summary plus a tap target rather than an inline editor: the sequence list
/// is a reorderable list, and putting steppers inside its rows would fight the
/// drag handles for every touch.
class _PlannedSamplesLine extends ConsumerWidget {
  const _PlannedSamplesLine({
    required this.doctorId,
    required this.date,
    required this.editable,
    required this.draft,
    required this.otherHolds,
    required this.onChanged,
  });

  final String doctorId;
  final DateTime date;
  final bool editable;

  /// What the day editor is holding for this doctor, unsaved.
  ///
  /// Read from here rather than from `samplePlansProvider` so the row reflects
  /// what the rep has just picked. Reading the server meant a fresh selection
  /// showed nothing until the plan was saved — and the picker used to save
  /// immediately, which is exactly the behaviour being removed.
  final List<PlannedSampleLine> draft;

  /// Units the rest of this day's draft holds, by product.
  ///
  /// None of it has reached the server yet — the day persists when it closes —
  /// so the shelf figure cannot know about it. Without this, planning for one
  /// doctor and then opening the next on the same day offered the same units
  /// twice and the save refused the second one.
  final Map<String, int> otherHolds;

  final ValueChanged<List<PlannedSampleLine>> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final mine = draft.where((l) => l.quantity > 0).toList();
    final units = mine.fold<int>(0, (n, l) => n + l.quantity);

    // A read-only row with nothing planned has nothing to offer, so it stays
    // plain text rather than pretending to be a control.
    if (!editable && units == 0) {
      return Padding(
        padding: const EdgeInsets.only(top: AppSpacing.xs),
        child: Row(
          children: [
            Icon(Icons.medication_outlined,
                size: 14, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.xs),
            Text('No samples planned',
                style: AppTextStyles.labelMd
                    .copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      );
    }

    final planned = units > 0;

    // A chip rather than a line of 12px text.
    //
    // This was an icon and a label at `labelSm` inside a two-pixel padding, so
    // the whole tap target was about 16dp tall — a third of the 48dp minimum —
    // and it did not read as tappable at all. The chip gives it a real height,
    // a border, and a fill once something is planned, so a day with samples on
    // it is visible at a glance down the list.
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.xs),
      child: Align(
        alignment: Alignment.centerLeft,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Material(
              color: planned
                  ? AppColors.sales500.withValues(alpha: 0.10)
                  : Colors.transparent,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(AppRadius.full),
                side: BorderSide(
                  color: planned
                      ? AppColors.sales500.withValues(alpha: 0.34)
                      : scheme.outlineVariant,
                ),
              ),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: editable
                    ? () async {
                        final picked =
                            await showAdaptiveSheet<List<PlannedSampleLine>>(
                          guarded: true,
                          context: context,
                          builder: (_) => PlanSamplesSheet(
                            doctorId: doctorId,
                            date: date,
                            initial: draft,
                            otherHolds: otherHolds,
                          ),
                        );
                        if (picked != null) onChanged(picked);
                      }
                    : null,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 36),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                        horizontal: AppSpacing.md, vertical: AppSpacing.xs),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          planned
                              ? Icons.medication_rounded
                              : Icons.add_rounded,
                          size: 16,
                          color: planned
                              ? AppColors.sales500
                              : scheme.onSurfaceVariant,
                        ),
                        const SizedBox(width: AppSpacing.xs),
                        Flexible(
                          child: Text(
                            planned
                                ? '${mine.map((sample) => sample.units.quantity(sample.quantity)).join(' · ')} · ${mine.length} product'
                                    '${mine.length == 1 ? '' : 's'}'
                                : 'Add samples',
                            style: AppTextStyles.labelMd.copyWith(
                              fontWeight: FontWeight.w600,
                              color: planned
                                  ? AppColors.sales500
                                  : scheme.onSurfaceVariant,
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            if (!editable && mine.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.xs),
              for (final sample in mine)
                Padding(
                  padding:
                      const EdgeInsets.only(left: AppSpacing.xs, bottom: 2),
                  child: Text(
                    '${sample.productName ?? 'Sample'} · ${sample.units.quantity(sample.quantity)}',
                    style: AppTextStyles.labelSm.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class _PlanDetailingChip extends StatelessWidget {
  const _PlanDetailingChip({required this.targetType, required this.targetId,
    required this.editable, required this.draft, required this.suggestedProductIds,
    required this.onChanged});
  final String targetType;
  final String targetId;
  final bool editable;
  final List<PlannedDetailingLine> draft;
  final Set<String> suggestedProductIds;
  final ValueChanged<List<PlannedDetailingLine>> onChanged;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final planned = draft.isNotEmpty;
    if (!editable && !planned) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.xs),
      child: Material(
        color: planned ? AppColors.brand500.withValues(alpha: 0.10) : Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.full),
          side: BorderSide(color: planned ? AppColors.brand500.withValues(alpha: 0.34) : scheme.outlineVariant)),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: editable ? () async {
            final picked = await showAdaptiveSheet<List<PlannedDetailingLine>>(
              guarded: true, context: context,
              builder: (_) => PlanDetailingSheet(targetType: targetType, targetId: targetId,
                initial: draft, suggestedProductIds: suggestedProductIds),
            );
            if (picked != null) onChanged(picked);
          } : null,
          child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 36),
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.xs),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(planned ? Icons.slideshow_rounded : Icons.add_rounded, size: 16,
                  color: planned ? AppColors.brand600 : scheme.onSurfaceVariant),
                const SizedBox(width: AppSpacing.xs),
                Flexible(child: Text(planned
                  ? '${draft.length} e-detailing material${draft.length == 1 ? '' : 's'}'
                  : 'Plan e-detailing', style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w600,
                    color: planned ? AppColors.brand600 : scheme.onSurfaceVariant))),
              ])),
          ),
        ),
      ),
    );
  }
}
