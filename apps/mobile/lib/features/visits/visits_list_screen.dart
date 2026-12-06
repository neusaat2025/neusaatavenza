import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'visit_filters_sheet.dart';

const _statusOptions = ['planned', 'in_progress', 'completed', 'missed'];

/// Server page size. Also the cut-off for the entrance animation: replaying it
/// on appended rows makes the list flicker as it grows.
const _kPageSize = 20;

/// The four visitable entity types, as the API names them.
const visitEntityOptions = ['doctor', 'chemist', 'stockist', 'farm'];

String visitEntityLabel(String type) => switch (type) {
      'chemist' => 'Chemist',
      'stockist' => 'Stockist',
      'farm' => 'Farm',
      _ => 'Doctor',
    };

PrBadgeTone visitEntityTone(String type) => switch (type) {
      'chemist' => PrBadgeTone.brand,
      'stockist' => PrBadgeTone.neutral,
      'farm' => PrBadgeTone.success,
      _ => PrBadgeTone.info,
    };

String visitStatusLabel(String status) => switch (status) {
      'completed' => 'Completed',
      'in_progress' => 'In Progress',
      'planned' => 'Planned',
      'missed' => 'Missed',
      _ => status,
    };

PrBadgeTone visitStatusTone(String status) => switch (status) {
      'completed' => PrBadgeTone.success,
      'in_progress' => PrBadgeTone.brand,
      'missed' => PrBadgeTone.danger,
      _ => PrBadgeTone.info,
    };

Color visitStatusColor(String status) => switch (status) {
      'completed' => AppColors.success,
      'in_progress' => AppColors.brand500,
      'missed' => AppColors.danger,
      _ => AppColors.info,
    };

IconData visitStatusIcon(String status) => switch (status) {
      'completed' => Icons.check_circle_outline,
      'in_progress' => Icons.directions_walk_outlined,
      'missed' => Icons.cancel_outlined,
      _ => Icons.schedule_outlined,
    };

class VisitsListScreen extends ConsumerStatefulWidget {
  const VisitsListScreen({super.key});

  @override
  ConsumerState<VisitsListScreen> createState() => _VisitsListScreenState();
}

class _VisitsListScreenState extends ConsumerState<VisitsListScreen> {
  // All of these are server parameters now. They used to be split: dates went
  // to the API and everything else filtered the loaded page, so a status filter
  // searched one page of a much larger set and reported the rest as absent.
  int _page = 1;
  DateTime? _from;
  DateTime? _to;
  String _city = '';
  String _status = '';
  String _visitType = '';

  /// What the user has typed, and the debounced value actually queried.
  final _searchController = TextEditingController();
  String _search = '';
  Timer? _debounce;

  /// Pages already loaded, appended as the user scrolls.
  final List<Visit> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    // A request per keystroke would be one per character over the whole
    // dataset; 300ms is long enough to finish a word.
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted) return;
      setState(() {
        _search = value.trim();
        _resetPaging();
      });
    });
  }

  /// Any filter change starts the list again — page 3 of an old result set
  /// describes nothing in a new one.
  void _resetPaging() {
    _page = 1;
    _loaded.clear();
    _loadedThrough = 0;
  }

  VisitListQuery get _query => (
        page: _page,
        from: _from,
        to: _to,
        status: _status,
        visitType: _visitType,
        city: _city,
        q: _search,
      );

  bool get _hasFilter =>
      _city.isNotEmpty ||
      _status.isNotEmpty ||
      _visitType.isNotEmpty ||
      _search.isNotEmpty ||
      _from != null ||
      _to != null;

  int get _activeFilterCount => [
        _city.isNotEmpty,
        _status.isNotEmpty,
        _visitType.isNotEmpty,
        _from != null || _to != null,
      ].where((on) => on).length;

  void _clearFilters() {
    setState(() {
      _city = '';
      _status = '';
      _visitType = '';
      _search = '';
      _searchController.clear();
      _from = null;
      _to = null;
      _resetPaging();
    });
  }

  /// Accumulate each server page as it arrives, so scrolling extends the list
  /// rather than replacing it.
  List<Visit> _accumulate(VisitPage page) {
    if (page.page > _loadedThrough) {
      _loaded.addAll(page.items);
      _loadedThrough = page.page;
    } else if (page.page == 1) {
      _loaded
        ..clear()
        ..addAll(page.items);
      _loadedThrough = 1;
    }
    return List.unmodifiable(_loaded);
  }

  void _loadMore(VisitPage page) {
    if (_loadingMore || !page.hasMore) return;
    _loadingMore = true;
    // After the frame: this is called from a scroll callback during build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        _page = page.page + 1;
        _loadingMore = false;
      });
    });
  }

  Future<void> _openFilters(List<Visit> loaded) async {
    List<String> optionsOf(String? Function(Visit) pick) =>
        (loaded.map(pick).whereType<String>().where((s) => s.isNotEmpty).toSet().toList()
          ..sort());

    final result = await showAdaptiveSheet<VisitFilters>(
      context: context,
      builder: (_) => VisitFiltersSheet(
        initial: VisitFilters(
          visitType: _visitType,
          city: _city,
          status: _status,
          from: _from,
          to: _to,
        ),
        entityTypeOptions: visitEntityOptions,
        cityOptions: optionsOf((v) => v.city),
        statusOptions: _statusOptions,
      ),
    );
    if (result == null || !mounted) return;
    setState(() {
      _city = result.city;
      _status = result.status;
      _visitType = result.visitType;
      _from = result.from;
      _to = result.to;
      // *Every* filter restarts paging, not only the dates. Applying a status
      // filter while on page 3 used to request page 3 of the new result set and
      // keep the already-accumulated rows, so the screen went on showing the
      // old unfiltered visits — the "apply does nothing" report.
      _resetPaging();
    });
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(visitsPageProvider(_query));

    // Fold whatever has arrived into the accumulated list *before* deciding what
    // to render. Going through `async.when` meant every page change swapped the
    // whole list for skeletons — a new page is a new provider key, so it starts
    // in `loading` — which rebuilt the ListView from nothing and threw the rep
    // back to the top of the list mid-scroll.
    final pageData = async.valueOrNull;
    if (pageData != null) _accumulate(pageData);
    final rows = List<Visit>.unmodifiable(_loaded);

    final firstLoad = rows.isEmpty && async.isLoading;
    final failed = rows.isEmpty && async.hasError;

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size between the content and the
      // keyboard whenever a search field here was focused.
      resizeToAvoidBottomInset: false,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => context.push('/visits/new'),
        icon: const Icon(Icons.add),
        label: const Text('Log visit'),
      ),
      body: PrRefreshIndicator(
        onRefresh: () async => ref.invalidate(visitsPageProvider(_query)),
        child: firstLoad
            ? ListView(
                padding: const EdgeInsets.all(AppSpacing.lg),
                children: const [
                  SkeletonCard(height: 56),
                  SizedBox(height: AppSpacing.md),
                  SkeletonCard(),
                  SkeletonCard(),
                  SkeletonCard(),
                ],
              )
            : failed
                ? ListView(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    children: [
                      EmptyStateView(
                        icon: Icons.cloud_off_outlined,
                        title: "Couldn't load visits",
                        description: 'Pull down to try again.',
                        action: OutlinedButton(
                          onPressed: () => ref.invalidate(visitsPageProvider(_query)),
                          child: const Text('Retry'),
                        ),
                      ),
                    ],
                  )
                : NotificationListener<ScrollNotification>(
                    onNotification: (n) {
                      // Within 400px of the end: fetch the next page before the
                      // rep reaches the bottom, so scrolling never stalls.
                      if (pageData != null &&
                          n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
                        _loadMore(pageData);
                      }
                      return false;
                    },
                    child: ListView(
                      padding: const EdgeInsets.fromLTRB(
                          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
                      children: [
                        _filterBar(pageData, rows.length),
                        const SizedBox(height: AppSpacing.md),
                        if (rows.isEmpty)
                          Padding(
                            padding: const EdgeInsets.only(top: AppSpacing.xl),
                            child: EmptyStateView(
                              icon: Icons.event_note_outlined,
                              title: _hasFilter
                                  ? 'No visits match your filters'
                                  : 'No visits scheduled',
                              description: _hasFilter
                                  ? 'Try adjusting or clearing the filters above.'
                                  : 'Plan your first visit to start tracking field activity.',
                              action: _hasFilter
                                  ? OutlinedButton(
                                      onPressed: _clearFilters,
                                      child: const Text('Clear filters'),
                                    )
                                  : null,
                            ),
                          )
                        else
                          for (var i = 0; i < rows.length; i++)
                            Padding(
                              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                              // Animate only the first page. Re-running the
                              // entrance on appended rows makes the list flicker
                              // as it grows.
                              child: i < _kPageSize
                                  ? (_VisitCard(visit: rows[i])
                                      .animate(delay: (i.clamp(0, 12) * 40).ms)
                                      .fadeIn(duration: 220.ms)
                                      .slideY(begin: 0.05))
                                  : _VisitCard(visit: rows[i]),
                            ),
                        if (pageData?.hasMore ?? false)
                          const Padding(
                            padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                            child: Center(
                              child: SizedBox.square(
                                dimension: 20,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              ),
                            ),
                          )
                        else if (rows.isNotEmpty)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                            child: Center(
                              child: Text(
                                '${rows.length} of ${pageData?.total ?? rows.length} shown',
                                style: AppTextStyles.labelSm.copyWith(
                                    color: Theme.of(context).colorScheme.onSurfaceVariant),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
      ),
    );
  }

  /// The quick filters, in the order a rep works a day.
  List<({String label, bool active, VoidCallback apply})> get _quickFilters {
    final today = DateTime.now();
    final isToday = _from != null &&
        _to != null &&
        _from!.year == today.year &&
        _from!.month == today.month &&
        _from!.day == today.day;
    return [
      (label: 'All', active: !_hasFilter, apply: _clearFilters),
      (
        label: 'Today',
        active: isToday,
        apply: () => setState(() {
              _from = DateTime(today.year, today.month, today.day);
              _to = DateTime(today.year, today.month, today.day, 23, 59, 59);
              _resetPaging();
            })
      ),
      for (final st in _statusOptions)
        (
          label: visitStatusLabel(st),
          active: _status == st,
          apply: () => setState(() {
                // Tapping the active one clears it, so a quick filter is never
                // a trap that needs the full sheet to undo.
                _status = _status == st ? '' : st;
                _resetPaging();
              })
        ),
    ];
  }

  Widget _searchField() {
    final scheme = Theme.of(context).colorScheme;
    return TextField(
      controller: _searchController,
      onChanged: _onSearchChanged,
      textInputAction: TextInputAction.search,
      decoration: InputDecoration(
        // Named for what it actually matches, so the rep knows a code or a city
        // will work without opening the filter sheet.
        hintText: 'Search name, code, city or rep',
        prefixIcon: const Icon(Icons.search, size: 20),
        suffixIcon: _searchController.text.isEmpty
            ? null
            : IconButton(
                icon: const Icon(Icons.close, size: 18),
                tooltip: 'Clear search',
                onPressed: () {
                  _searchController.clear();
                  _onSearchChanged('');
                },
              ),
        isDense: true,
        filled: true,
        fillColor: scheme.surfaceContainerHighest.withValues(alpha: 0.4),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.md),
          borderSide: BorderSide.none,
        ),
      ),
    );
  }

  Widget _quickFilterRow() {
    return SizedBox(
      height: 36,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: _quickFilters.length,
        separatorBuilder: (_, __) => const SizedBox(width: AppSpacing.sm),
        itemBuilder: (context, i) {
          final f = _quickFilters[i];
          return ChoiceChip(
            label: Text(f.label),
            selected: f.active,
            onSelected: (_) => f.apply(),
            visualDensity: VisualDensity.compact,
          );
        },
      ),
    );
  }

  /// A compact strip of the server's own counts.
  ///
  /// Grouped over the same filters as the rows, so these describe the whole
  /// filtered set — counting the loaded pages would describe what has been
  /// scrolled so far and label it the total.
  Widget _summaryStrip(VisitSummary s) {
    final scheme = Theme.of(context).colorScheme;
    Widget cell(String label, int value, Color color) => Expanded(
          child: Column(
            children: [
              Text('$value',
                  style: AppTextStyles.headingSm.copyWith(color: color)),
              Text(label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        );
    return Row(
      children: [
        cell('Total', s.total, scheme.onSurface),
        cell('Planned', s.planned, visitStatusColor('planned')),
        cell('Active', s.inProgress, visitStatusColor('in_progress')),
        cell('Done', s.completed, visitStatusColor('completed')),
        cell('Missed', s.missed, visitStatusColor('missed')),
      ],
    );
  }

  Widget _filterBar(VisitPage? pageData, int shown) {
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _searchField(),
          const SizedBox(height: AppSpacing.sm),
          _quickFilterRow(),
          if (pageData?.summary != null) ...[
            const Divider(height: AppSpacing.lg),
            _summaryStrip(pageData!.summary!),
          ],
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () => _openFilters(pageData?.items ?? const []),
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(_activeFilterCount == 0
                      ? 'Filters'
                      : 'Filters · $_activeFilterCount'),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              PrBadge('${pageData?.total ?? 0} visit${(pageData?.total ?? 0) == 1 ? '' : 's'}',
                  tone: PrBadgeTone.neutral),
            ],
          ),
          if (_hasFilter) ...[
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                // Removing a chip restarts paging too: it changes the result
                // set exactly as applying it did.
                if (_visitType.isNotEmpty)
                  _chip(visitEntityLabel(_visitType),
                      () => setState(() { _visitType = ''; _resetPaging(); })),
                if (_city.isNotEmpty)
                  _chip(_city, () => setState(() { _city = ''; _resetPaging(); })),
                if (_status.isNotEmpty)
                  _chip(visitStatusLabel(_status),
                      () => setState(() { _status = ''; _resetPaging(); })),
                if (_from != null || _to != null)
                  _chip(_rangeLabel(), () => setState(() {
                        _from = null;
                        _to = null;
                        _resetPaging();
                      })),
                TextButton.icon(
                  onPressed: _clearFilters,
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    foregroundColor: AppColors.danger,
                  ),
                  icon: const Icon(Icons.close, size: 14),
                  label: const Text('Clear all'),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  String _rangeLabel() {
    final f = _from == null ? null : DateFormat('d MMM').format(_from!);
    final t = _to == null ? null : DateFormat('d MMM').format(_to!);
    if (f != null && t != null) return '$f – $t';
    return f != null ? 'From $f' : 'Until $t';
  }

  Widget _chip(String label, VoidCallback onClear) => InputChip(
        label: Text(label, style: AppTextStyles.labelSm),
        onDeleted: onClear,
        deleteIcon: const Icon(Icons.close, size: 14),
        visualDensity: VisualDensity.compact,
      );

}

class _VisitCard extends StatelessWidget {
  const _VisitCard({required this.visit});
  final Visit visit;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final accent = visitStatusColor(visit.status);

    return PrCard(
      accentColor: accent,
      onTap: () => context.push('/visits/${visit.id}'),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: accent.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Icon(visitStatusIcon(visit.status), color: accent, size: 20),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(visit.doctorName,
                    style: AppTextStyles.headingSm,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  DateFormat('EEE, d MMM · h:mm a').format(visit.scheduledAt),
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                ),
                // Entity type, code, then the location. Every card used to lead
                // with a specialty — a doctor-only field — so a chemist, farm or
                // stockist call was indistinguishable from a doctor's.
                Text(
                  [
                    visitEntityLabel(visit.visitType),
                    visit.targetCode,
                    visit.specialty,
                    visit.city,
                  ].whereType<String>().where((t) => t.isNotEmpty).join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                ),
                if ((visit.repName ?? '').isNotEmpty)
                  Text(visit.repName!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              PrBadge(visitStatusLabel(visit.status), tone: visitStatusTone(visit.status)),
              const SizedBox(height: 4),
              PrBadge(visitEntityLabel(visit.visitType),
                  tone: visitEntityTone(visit.visitType)),
            ],
          ),
        ],
      ),
    );
  }
}
