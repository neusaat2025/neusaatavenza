import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';

/// The four things a planned day can contain.
///
/// `POST /tour-plan` has always accepted `doctorIds`, `chemistIds`,
/// `stockistIds` and `farmIds`, and `TourPlanDay` has always stored all four —
/// but the only way to add anything other than a doctor was the nearby panel,
/// which requires the client to be geocoded *and* inside the search radius. A
/// chemist with no saved coordinates simply could not be planned on either
/// platform.
const kStopTypes = VisitTargetType.values;

PrBadgeTone stopTypeTone(VisitTargetType type) => switch (type) {
      VisitTargetType.doctor => PrBadgeTone.brand,
      VisitTargetType.chemist => PrBadgeTone.info,
      VisitTargetType.stockist => PrBadgeTone.warning,
      VisitTargetType.farm => PrBadgeTone.success,
    };

IconData stopTypeIcon(VisitTargetType type) => switch (type) {
      VisitTargetType.doctor => Icons.medical_services_outlined,
      VisitTargetType.chemist => Icons.local_pharmacy_outlined,
      VisitTargetType.stockist => Icons.store_outlined,
      VisitTargetType.farm => Icons.agriculture_outlined,
    };

Color stopTypeColor(VisitTargetType type) => switch (type) {
      VisitTargetType.doctor => AppColors.brand500,
      VisitTargetType.chemist => AppColors.info,
      VisitTargetType.stockist => AppColors.warning,
      VisitTargetType.farm => AppColors.medicalGreen,
    };

/// The selected stops of a day, keyed by type.
///
/// A mutable holder rather than four loose sets: every caller needs all four
/// together, and passing them separately is how the chemist/stockist/farm
/// buckets came to be written but never read.
class StopSelection {
  StopSelection({
    Set<String>? doctors,
    Set<String>? chemists,
    Set<String>? stockists,
    Set<String>? farms,
  })  : doctors = doctors ?? {},
        chemists = chemists ?? {},
        stockists = stockists ?? {},
        farms = farms ?? {};

  final Set<String> doctors;
  final Set<String> chemists;
  final Set<String> stockists;
  final Set<String> farms;

  Set<String> forType(VisitTargetType type) => switch (type) {
        VisitTargetType.doctor => doctors,
        VisitTargetType.chemist => chemists,
        VisitTargetType.stockist => stockists,
        VisitTargetType.farm => farms,
      };

  bool contains(VisitTargetType type, String id) => forType(type).contains(id);

  /// Returns true when the stop ended up selected.
  bool toggle(VisitTargetType type, String id) {
    final bucket = forType(type);
    if (bucket.remove(id)) return false;
    bucket.add(id);
    return true;
  }

  void select(VisitTargetType type, String id) => forType(type).add(id);
  void deselect(VisitTargetType type, String id) => forType(type).remove(id);

  int get total => doctors.length + chemists.length + stockists.length + farms.length;
  bool get isEmpty => total == 0;

  /// `type:id` keys, which is how the map and the nearby list identify a stop.
  Set<String> get keys => {
        for (final type in kStopTypes)
          for (final id in forType(type)) '${type.wire}:$id',
      };

  void clear() {
    doctors.clear();
    chemists.clear();
    stockists.clear();
    farms.clear();
  }
}

/// Search and tick clients of any of the four types.
///
/// Doctors keep the tier filter and the gap/already-planned ranking that make
/// the list useful for coverage; the other three types have neither concept, so
/// their chrome is hidden rather than shown inert.
class StopPicker extends ConsumerStatefulWidget {
  const StopPicker({
    required this.selection,
    required this.editable,
    required this.onChanged,
    required this.territoryId,
    this.gapIds = const {},
    this.alreadyPlannedIds = const {},
    super.key,
  });

  final StopSelection selection;
  final bool editable;
  final VoidCallback onChanged;
  final String territoryId;

  /// Doctors due a visit this month but not yet seen.
  final Set<String> gapIds;

  /// Doctors already planned on another day of this month.
  final Set<String> alreadyPlannedIds;

  @override
  ConsumerState<StopPicker> createState() => _StopPickerState();
}

class _StopPickerState extends ConsumerState<StopPicker> {
  VisitTargetType _type = VisitTargetType.doctor;
  final _searchController = TextEditingController();
  String _search = '';
  String _tier = 'all';
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  /// Debounced so typing a doctor's name is one request, not one per keystroke.
  void _onSearchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (mounted) setState(() => _search = value.trim());
    });
  }

  void _switchType(VisitTargetType type) {
    if (_type == type) return;
    _debounce?.cancel();
    setState(() {
      _type = type;
      _tier = 'all';
      _search = '';
      _searchController.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          height: 38,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              for (final type in kStopTypes)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    avatar: Icon(
                      stopTypeIcon(type),
                      size: 15,
                      color: _type == type ? Colors.white : stopTypeColor(type),
                    ),
                    // The count travels on the chip, so a rep can see they have
                    // chemists planned without switching to that tab.
                    label: Text(
                      widget.selection.forType(type).isEmpty
                          ? '${type.label}s'
                          : '${type.label}s · ${widget.selection.forType(type).length}',
                    ),
                    selected: _type == type,
                    showCheckmark: false,
                    selectedColor: stopTypeColor(type),
                    labelStyle: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w600,
                      color: _type == type ? Colors.white : null,
                    ),
                    onSelected: (_) => _switchType(type),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        if (_type == VisitTargetType.doctor) ...[
          Row(
            children: [
              Expanded(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      for (final t in const ['all', 'A', 'B', 'C'])
                        Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: ChoiceChip(
                            label: Text(t == 'all' ? 'All categories' : 'Category $t'),
                            selected: _tier == t,
                            showCheckmark: false,
                            selectedColor: AppColors.brand500,
                            labelStyle: AppTextStyles.labelSm.copyWith(
                              fontWeight: FontWeight.w600,
                              color: _tier == t ? Colors.white : null,
                            ),
                            onSelected: (_) => setState(() => _tier = t),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
        ],
        if (widget.editable)
          TextField(
            controller: _searchController,
            decoration: InputDecoration(
              hintText: 'Search ${_type.label.toLowerCase()}s…',
              prefixIcon: const Icon(Icons.search),
              isDense: true,
              suffixIcon: _searchController.text.isEmpty
                  ? null
                  : IconButton(
                      icon: const Icon(Icons.close, size: 18),
                      onPressed: () {
                        _debounce?.cancel();
                        _searchController.clear();
                        setState(() => _search = '');
                      },
                    ),
            ),
            onChanged: (value) {
              // Rebuild immediately for the clear button, filter on the debounce.
              setState(() {});
              _onSearchChanged(value);
            },
          ),
        const SizedBox(height: AppSpacing.sm),
        _list(scheme),
      ],
    );
  }

  /// Doctors come from `doctorsQueryProvider`, which carries tier and city;
  /// the other three come from the shared visit-target lookup. Both are
  /// normalised to [_StopRow] so the list below needs no branch per source.
  AsyncValue<List<_StopRow>> _rows() {
    return ref.watch(visitTargetsProvider(VisitTargetQuery(
          _type,
          _search,
          territoryId: widget.territoryId,
        ))).whenData(
          (items) => [
            for (final t in items)
              _StopRow(
                id: t.id,
                name: t.name,
                subtitle: t.subtitle ?? '',
                tier: t.tier,
                hasCoordinates: t.latitude != null && t.longitude != null,
              ),
          ],
        );
  }

  Widget _list(ColorScheme scheme) {
    final async = _rows();
    return ConstrainedBox(
      constraints: const BoxConstraints(maxHeight: 280),
      child: Container(
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        clipBehavior: Clip.antiAlias,
        child: async.when(
          loading: () => const Padding(
            padding: EdgeInsets.all(AppSpacing.xl),
            child: Center(
              child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
            ),
          ),
          error: (error, _) => Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.cloud_off_outlined, size: 22, color: scheme.onSurfaceVariant),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  'Could not load ${_type.label.toLowerCase()}s',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                ),
                TextButton(
                  onPressed: () => ref.invalidate(visitTargetsProvider(VisitTargetQuery(
                    _type,
                    _search,
                    territoryId: widget.territoryId,
                  ))),
                  child: const Text('Retry'),
                ),
              ],
            ),
          ),
          data: (items) {
            final visible = _rank(items);
            if (visible.isEmpty) {
              return Padding(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: Center(
                  child: Text(
                    _search.isEmpty
                        ? 'No ${_type.label.toLowerCase()}s available'
                        : 'No ${_type.label.toLowerCase()}s match "$_search"',
                    textAlign: TextAlign.center,
                    style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                ),
              );
            }
            return ListView.builder(
              shrinkWrap: true,
              // Matches web's cap; beyond this the rep should be searching, not
              // scrolling.
              itemCount: visible.length > 100 ? 100 : visible.length,
              itemBuilder: (context, i) => _row(visible[i], scheme),
            );
          },
        ),
      ),
    );
  }

  Widget _row(_StopRow target, ColorScheme scheme) {
    final isDoctor = _type == VisitTargetType.doctor;
    final picked = widget.selection.contains(_type, target.id);
    final isGap = isDoctor && widget.gapIds.contains(target.id);
    final isPlanned = isDoctor && widget.alreadyPlannedIds.contains(target.id);

    return CheckboxListTile(
      dense: true,
      value: picked,
      onChanged: widget.editable
          ? (_) {
              setState(() => widget.selection.toggle(_type, target.id));
              widget.onChanged();
            }
          : null,
      tileColor: picked
          ? stopTypeColor(_type).withValues(alpha: 0.07)
          : isGap
              ? AppColors.warning.withValues(alpha: 0.05)
              : null,
      title: Text(
        target.name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
      ),
      subtitle: Row(
        children: [
          if (target.subtitle.isNotEmpty)
            Flexible(
              child: Text(
                target.subtitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
          if ((target.tier ?? '').isNotEmpty) ...[
            const SizedBox(width: 4),
            PrBadge(
              target.tier!,
              tone: target.tier == 'A'
                  ? PrBadgeTone.brand
                  : target.tier == 'B'
                      ? PrBadgeTone.info
                      : PrBadgeTone.neutral,
            ),
          ],
          if (isGap) ...[
            const SizedBox(width: 4),
            const PrBadge('Gap', tone: PrBadgeTone.warning),
          ],
          if (isPlanned) ...[
            const SizedBox(width: 4),
            const PrBadge('Planned', tone: PrBadgeTone.brand),
          ],
          // Without coordinates a stop can be planned but never mapped or
          // routed, which is worth knowing while planning rather than after.
          if (!target.hasCoordinates) ...[
            const SizedBox(width: 4),
            Icon(Icons.location_off_outlined, size: 13, color: scheme.onSurfaceVariant),
          ],
        ],
      ),
    );
  }

  /// Gap-and-unplanned first, then gaps, then unplanned, then the rest — so the
  /// doctors who most need this day surface at the top. Only doctors carry
  /// coverage state, so the other types sort by name.
  List<_StopRow> _rank(List<_StopRow> all) {
    final isDoctor = _type == VisitTargetType.doctor;
    final base = all
        .where((target) => !(isDoctor && _tier != 'all' && target.tier != _tier))
        .toList();

    base.sort((a, b) {
      if (isDoctor) {
        final aRank = (widget.gapIds.contains(a.id) ? 0 : 1) +
            (widget.alreadyPlannedIds.contains(a.id) ? 1 : 0);
        final bRank = (widget.gapIds.contains(b.id) ? 0 : 1) +
            (widget.alreadyPlannedIds.contains(b.id) ? 1 : 0);
        if (aRank != bRank) return aRank.compareTo(bRank);
      }
      return a.name.toLowerCase().compareTo(b.name.toLowerCase());
    });
    return base;
  }
}

/// One selectable client, normalised across the four entity types.
class _StopRow {
  const _StopRow({
    required this.id,
    required this.name,
    required this.subtitle,
    required this.hasCoordinates,
    this.tier,
  });

  final String id;
  final String name;
  final String subtitle;

  /// Doctors only — the other three have no tier concept.
  final String? tier;

  /// Whether the stop can be mapped and routed at all.
  final bool hasCoordinates;
}
