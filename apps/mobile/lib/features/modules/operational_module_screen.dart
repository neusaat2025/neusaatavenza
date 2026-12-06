import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/dio_client.dart';
import '../../shared/widgets/skeleton.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/api_response.dart';
import '../../core/api/mobile_api_contracts.dart';
import '../../core/db/entity_cache.dart';
import '../../core/navigation/app_module.dart';
import '../../core/navigation/module_form_spec.dart';
import '../../core/navigation/module_presentation.dart';
import '../../core/rbac/permissions.dart';
import 'module_form_sheet.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/premium_surface.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/ai_explain_sheet.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/client_location_map.dart';
import '../../shared/widgets/client_placement_filter.dart';
import '../ai/explain/explain_request.dart';
import '../auth/auth_notifier.dart';

class OperationalModuleScreen extends ConsumerStatefulWidget {
  const OperationalModuleScreen({required this.module, super.key});

  final AppModule module;

  @override
  ConsumerState<OperationalModuleScreen> createState() => _OperationalModuleScreenState();
}

class _OperationalModuleScreenState extends ConsumerState<OperationalModuleScreen> {
  final _search = TextEditingController();
  String? _filterValue;
  ModuleDateRange _dateRange = ModuleDateRange.all;
  List<Map<String, dynamic>> _items = const [];
  DateTime? _lastUpdated;
  bool _loading = true;
  bool _offline = false;
  ApiFailure? _error;
  Future<void>? _loadOperation;
  Timer? _recovery;
  ClientPlacementFilterValue _placementFilter = const ClientPlacementFilterValue();

  ModulePresentationSpec get _spec => ModulePresentationSpec.forModule(widget.module);

  @override
  void initState() {
    super.initState();
    _load();
    _recovery = Timer.periodic(const Duration(seconds: 30), (_) {
      if (_error != null && WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) {
        unawaited(_load());
      }
    });
  }

  @override
  void dispose() {
    _search.dispose();
    _recovery?.cancel();
    super.dispose();
  }

  /// Cache first, network second.
  ///
  /// The previous version awaited the network behind a full-screen spinner and
  /// only read the cache from inside `catch`, so a rep with a fully warm cache
  /// still watched a spinner on every entry — and every module route is keyed
  /// `ValueKey(path)`, so re-entering rebuilt this state and paid the round
  /// trip again.
  ///
  /// Every exit path must clear `_loading`. Three did not: a null tenant
  /// returned early, and the `entityCacheProvider` / `readModule` awaits sat
  /// outside the guard, so a sqflite failure escaped an un-awaited `initState`
  /// call and left the screen spinning with no way to retry.
  Future<void> _load({bool refresh = true}) async {
    return _loadOperation ??= _loadCurrent(refresh: refresh).whenComplete(() => _loadOperation = null);
  }

  Future<void> _loadCurrent({required bool refresh}) async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final storage = ref.read(tokenStorageProvider);
      final generation = await storage.generation();
      final tenantId = ref.read(authNotifierProvider).valueOrNull?.user?.tenantId;
      if (tenantId == null) {
        if (!mounted || generation != await storage.generation()) return;
        setState(() => _error = const ApiFailure(
              ApiFailureKind.authentication,
              'Your session is still loading. Try again in a moment.',
            ));
        return;
      }

      // Stage 1 — paint whatever is on disk, immediately.
      EntityCache? cache;
      try {
        final opened = await ref.read(entityCacheProvider.future);
        cache = opened;
        final page = await opened.readModule(
          tenantId: tenantId,
          module: widget.module.id,
          query: _search.text,
        );
        if (!mounted) return;
        if (page.items.isNotEmpty) {
          setState(() {
            _items = page.items;
            _lastUpdated = page.lastUpdated;
            _offline = true;
            _loading = false;
          });
        }
      } catch (_) {
        // No local copy available — fall through to the network. This is a
        // degraded start, not a failure.
      }

      // Stage 2 — refresh behind whatever is already on screen.
      final contract = MobileApiContracts.forRoute(widget.module.path);
      if (!refresh || contract == null) return;

      try {
        final response = await ref.read(apiClientProvider).get<dynamic>(
              contract.endpoint,
              queryParameters: contract.queryParameters,
            );
        final fresh = ApiResponseDecoder.list(
          response.data,
          keys: contract.itemKeys,
          objectAsItem: contract.responseShape == MobileResponseShape.object,
          label: widget.module.label,
        );
        if (!mounted || generation != await storage.generation()) return;
        if (cache != null) {
          await cache.replaceModule(
            tenantId: tenantId,
            module: widget.module.id,
            entityType: widget.module.path,
            items: fresh,
          );
        }
        if (!mounted) return;
        setState(() {
          _items = fresh;
          _lastUpdated = DateTime.now();
          _offline = false;
        });
      } catch (error) {
        if (!mounted) return;
        final failure = ApiFailure.from(error);
        if (failure.kind == ApiFailureKind.authentication || failure.kind == ApiFailureKind.permission) {
          setState(() => _items = const []);
        }
        // Keep the cached rows on screen; record why they are stale. The
        // error only takes over the screen when there is nothing to show.
        setState(() => _error = ApiFailure.from(error));
      }
    } finally {
      if (mounted && _loading) setState(() => _loading = false);
    }
  }

  /// Distinct values of the module's filter key, in the loaded rows.
  List<String> get _filterOptions {
    final key = _spec.filterKey;
    if (key == null) return const [];
    final values = _items
        .map((item) => item[key]?.toString().trim())
        .whereType<String>()
        .where((value) => value.isNotEmpty)
        .toSet()
        .toList()
      ..sort();
    return values;
  }

  List<Map<String, dynamic>> get _filtered {
    final query = _search.text.trim().toLowerCase();
    final key = _spec.filterKey;
    final selected = _filterValue;

    final dateKey = _spec.dateFilterKey;

    return _items.where((item) {
      if ((widget.module.id == 'stockists' || widget.module.id == 'farms') &&
          !_placementFilter.matches(ClientPlacementRecord.fromJson(item))) {
        return false;
      }
      if (selected != null && key != null && item[key]?.toString() != selected) return false;
      if (dateKey != null && !_dateRange.includes(item[dateKey])) return false;
      if (query.isEmpty) return true;
      return item.values.any((value) => value?.toString().toLowerCase().contains(query) ?? false);
    }).toList();
  }

  /// Opens the generic create/edit form. Returns true when something saved.
  Future<void> _openForm({Map<String, dynamic>? record}) async {
    final spec = ModuleForms.forModule(widget.module.id);
    if (spec == null) return;
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => ModuleFormSheet(spec: spec, initial: record),
    );
    if (saved == true) await _load();
  }

  ModuleFormSpec? get _formSpec => ModuleForms.forModule(widget.module.id);

  /// A module's own create sheet, when the generic form cannot express it.
  ({String label, WidgetBuilder builder})? _bespokeCreateFor(String moduleId) =>
      switch (moduleId) {
        // Reports is no longer served by this screen: it has its own catalogue
        // at `ReportsScreen`, because a searchable list of sixty reports is not
        // something the generic one-endpoint module screen can express.
        _ => null,
      };

  Future<void> _openBespokeCreate(({String label, WidgetBuilder builder}) create) async {
    final saved = await showAdaptiveSheet<bool>(
      context: context,
      builder: create.builder,
    );
    if (saved == true) await _load();
  }

  /// The RBAC matrix is enforced server-side now, so hiding the affordance
  /// keeps users from discovering their permissions via a 403.
  bool get _canWrite {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can(widget.module.id, AccessLevel.write);
  }

  bool get _canEdit => _formSpec != null && _canWrite;

  /// Delete needs `full`, not `write` — it is destructive and the API guards
  /// it more tightly than create/update (stockists: admin and super_admin
  /// only). Matching that here keeps users from finding out via a 403.
  bool get _canDelete {
    if (_formSpec?.canDelete != true) return false;
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can(widget.module.id, AccessLevel.full);
  }

  Future<void> _confirmDelete(Map<String, dynamic> record) async {
    final spec = _formSpec;
    final id = record['id']?.toString();
    if (spec == null || id == null) return;
    final name = _spec.title(record);

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Delete ${spec.singular}'),
        content: Text(
          'Permanently delete "$name"?'
          '${spec.deleteWarning == null ? '' : '\n\n${spec.deleteWarning}'}',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text('Delete ${spec.singular}'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    try {
      await ref.read(apiClientProvider).delete<dynamic>('${spec.endpoint}/$id');
      if (!mounted) return;
      showAppSnack(context, '${_humanize(spec.singular)} deleted');
      await _load();
    } catch (error) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
    }
  }

  /// Tapping a row offers what you can do with it, rather than swapping a
  /// detail pane that only exists at some widths.
  void _openActions(Map<String, dynamic> record) {
    RecordActionSheet.show(
      context,
      title: _spec.title(record),
      subtitle: _spec.subtitle(record),
      badge: _spec.status(record) == null ? null : _RecordStatus(_spec.status(record)!),
      actions: [
        RecordAction(
          icon: Icons.description_outlined,
          label: 'View details',
          // A bottom sheet, not `showAdaptiveSheet`. That helper turns into a
          // centred Dialog at 600dp and up, so on a tablet this record opened
          // as a full-height box with no grabber and no way to pull it down —
          // while the chemist sheet, which calls `showModalBottomSheet`
          // directly, stayed a proper sheet on the same device. A dialog is
          // right for a form you commit or cancel; a record you glance at and
          // dismiss is a sheet at every width.
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.92),
            builder: (_) => _RecordDetails(
              record: record,
              spec: _spec,
              icon: widget.module.icon,
              endpoint: MobileApiContracts.forRoute(widget.module.path)?.endpoint,
            ),
          ),
        ),
        if (_canEdit)
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit ${_formSpec!.singular}',
            onTap: () => _openForm(record: record),
          ),
        if (_canDelete)
          RecordAction(
            icon: Icons.delete_outline_rounded,
            label: 'Delete ${_formSpec!.singular}',
            destructive: true,
            onTap: () => _confirmDelete(record),
          ),
      ],
    );
  }

  /// The explanation request for the rows on screen, or null when the module
  /// did not opt in or has no figures worth narrating yet.
  ///
  /// `asOf` is the module's own `_lastUpdated`, which is the cache write time
  /// offline and the fetch time online. The sheet states that age plainly
  /// instead of letting the answer imply it is live.
  ExplainRequest? _explainRequest(List<Map<String, dynamic>> rows) {
    final spec = _spec.explain;
    if (spec == null) return null;
    final facts = spec.facts(rows);
    if (facts.values.every((v) => v == null)) return null;
    return ExplainRequest(
      kind: spec.kind,
      facts: facts,
      basis: spec.basis,
      asOf: _lastUpdated,
    );
  }

  @override
  Widget build(BuildContext context) {
    final items = _filtered;
    final formSpec = _formSpec;
    final canWrite = _canWrite;
    final aiAllowed = ref.watch(permissionsProvider).valueOrNull?.canAi() == true;
    final explainRequest = aiAllowed ? _explainRequest(items) : null;

    // Some modules cannot be created from the generic form because their record
    // is not a flat set of fields — a secondary order has product lines, a
    // chemist, and a scheme. `modulesNeedingBespokeForms` records that
    // decision; this is where such a module supplies its own sheet.
    final bespokeCreate = _bespokeCreateFor(widget.module.id);

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      floatingActionButton: switch ((bespokeCreate, formSpec)) {
        (final create?, _) when canWrite => FloatingActionButton.extended(
            onPressed: () => _openBespokeCreate(create),
            icon: const Icon(Icons.add_rounded),
            label: Text(create.label),
          ),
        (null, final spec?) when canWrite => FloatingActionButton.extended(
            onPressed: () => _openForm(),
            icon: const Icon(Icons.add_rounded),
            label: Text('Add ${spec.singular}'),
          ),
        _ => null,
      },
      body: Column(
        children: [
          // No PageHeader here. The shell's PrAppBar already renders exactly
          // this module's label and group, so a header repeated the title
          // verbatim and pushed the first real control below the fold.
          // "Explain these figures", for the modules that opt in. Built from
          // `items` — the rows actually on screen — so the explanation always
          // describes what the user is looking at rather than a wider set they
          // filtered away. Hidden entirely when there is nothing to explain,
          // which keeps it from becoming a button that returns an apology.
          if (explainRequest case final request?)
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              child: Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: () => AiExplainSheet.show(
                    context,
                    request: request,
                    title: _spec.explain!.title,
                  ),
                  icon: const Icon(Icons.auto_awesome_outlined, size: 18),
                  label: Text('Explain ${_spec.explain!.title.toLowerCase()}'),
                ),
              ),
            ),
          // Quick status, when the module declares any. Computed from the rows
          // already loaded, so it costs nothing and stays consistent with the
          // list beneath it — including while that list is filtered.
          if (_spec.quickStats.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              child: Row(
                children: [
                  for (final stat in _spec.quickStats) ...[
                    if (stat != _spec.quickStats.first) const SizedBox(width: AppSpacing.sm),
                    Builder(builder: (context) {
                      final value = stat.compute(items);
                      return Expanded(
                        child: PrKpiCard(
                          label: stat.label,
                          value: value.display,
                          icon: stat.icon,
                          color: value.warn
                              ? AppColors.warning
                              : (stat.tone ?? _spec.accent),
                        ),
                      );
                    }),
                  ],
                ],
              ),
            ),
          // Date presets, when the module names a timestamp key. Counts are
          // omitted here deliberately: they would have to re-scan the list per
          // chip on every rebuild, and the ranges overlap so the numbers would
          // not sum to the total anyway.
          if (_spec.dateFilterKey != null)
            Padding(
              padding: const EdgeInsets.only(left: AppSpacing.lg, top: AppSpacing.sm),
              child: PrFilterChips<ModuleDateRange>(
                selected: _dateRange == ModuleDateRange.all ? null : _dateRange,
                tone: _spec.accent,
                onSelected: (value) =>
                    setState(() => _dateRange = value ?? ModuleDateRange.all),
                options: [
                  for (final range in ModuleDateRange.values)
                    PrFilterOption(
                      value: range == ModuleDateRange.all ? null : range,
                      label: range.label,
                    ),
                ],
              ),
            ),
          // A chip row for the module's declared filter key. Options come from
          // the rows on screen, so a value with no records never appears.
          if (_filterOptions.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: AppSpacing.lg, top: AppSpacing.sm),
              child: PrFilterChips<String>(
                selected: _filterValue,
                tone: _spec.accent,
                onSelected: (value) => setState(() => _filterValue = value),
                options: [
                  PrFilterOption(value: null, label: 'All', count: _items.length),
                  for (final option in _filterOptions)
                    PrFilterOption(
                      value: option,
                      label: option,
                      count: _items.where((item) => item[_spec.filterKey!]?.toString() == option).length,
                    ),
                ],
              ),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: CommandBar(
              search: PrSearchField(
                hintText: 'Search ${widget.module.label.toLowerCase()}',
                recentKey: 'module_${widget.module.id}',
                initialValue: _search.text,
                onChanged: (value) => setState(() => _search.text = value),
              ),
              filters: [
                StatusBadge('${items.length} records'),
                // Showing cached rows must not hide *why* they are stale —
                // otherwise a rate limit or an outage is indistinguishable
                // from being offline, and neither gets reported.
                if (_offline)
                  Tooltip(
                    message: [
                      if (_error != null) _error!.userMessage,
                      _lastUpdated == null
                          ? 'No synchronization timestamp'
                          : 'Last synchronized ${DateFormat.MMMd().add_jm().format(_lastUpdated!)}',
                    ].join('\n'),
                    child: StatusBadge(
                      switch (_error?.kind) {
                        null => 'Cached',
                        ApiFailureKind.rateLimited => 'Rate limited',
                        ApiFailureKind.permission => 'Access limited',
                        ApiFailureKind.offline || ApiFailureKind.timeout => 'Offline',
                        _ => 'Stale',
                      },
                      tone: _error?.kind == ApiFailureKind.rateLimited
                          ? StatusTone.danger
                          : StatusTone.warning,
                    ),
                  ),
              ],
              actions: [
                if (widget.module.id == 'stockists' || widget.module.id == 'farms')
                  ClientPlacementFilterButton(
                    records: _items.map(ClientPlacementRecord.fromJson).toList(),
                    value: _placementFilter,
                    onChanged: (value) => setState(() => _placementFilter = value),
                  ),
                IconButton.filledTonal(
                  tooltip: 'Refresh ${widget.module.label}',
                  onPressed: _loading ? null : _load,
                  icon: const Icon(Icons.refresh_rounded),
                ),
              ],
            ),
          ),
          Expanded(child: _content(items)),
        ],
      ),
    );
  }

  Widget _content(List<Map<String, dynamic>> items) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (items.isEmpty && _error != null) {
      return PrErrorView(
        title: _error!.kind == ApiFailureKind.permission
            ? 'Access unavailable'
            : 'Unable to load ${widget.module.label.toLowerCase()}',
        message: _error!.userMessage,
        onRetry: _load,
      );
    }
    if (items.isEmpty) {
      return EmptyStateView(
        icon: widget.module.icon,
        title: 'No ${widget.module.label.toLowerCase()} available',
        description: 'Records will appear here when they are available.',
        action: OutlinedButton.icon(
          onPressed: _load,
          icon: const Icon(Icons.refresh_rounded),
          label: const Text('Retry'),
        ),
      );
    }

    // One column at every width. The MasterDetail split showed a detail pane
    // above 720px, so the same screen behaved differently depending on how the
    // device was held — and it crashed outright between 720 and 783.
    return _ModuleList(
      module: widget.module,
      spec: _spec,
      items: items,
      onRefresh: _load,
      onSelected: (index) => _openActions(items[index]),
    );
  }
}

class _ModuleList extends StatelessWidget {
  const _ModuleList({
    required this.module,
    required this.spec,
    required this.items,
    required this.onRefresh,
    required this.onSelected,
  });

  final AppModule module;
  final ModulePresentationSpec spec;
  final List<Map<String, dynamic>> items;
  final Future<void> Function() onRefresh;
  final ValueChanged<int> onSelected;

  @override
  Widget build(BuildContext context) {
    return PrRefreshIndicator(
      onRefresh: onRefresh,
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.xl),
        itemCount: items.length,
        separatorBuilder: (_, __) => const Divider(height: 1),
        itemBuilder: (context, index) {
          final item = items[index];
          final status = spec.status(item);
          return EntityRow(
            leading: Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                color: spec.accent.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(AppRadius.md),
              ),
              child: Icon(module.icon, color: spec.accent, size: 20),
            ),
            title: spec.title(item),
            subtitle: spec.subtitle(item).isEmpty ? null : spec.subtitle(item),
            trailing: status == null ? const Icon(Icons.chevron_right_rounded) : _RecordStatus(status),
            onTap: () => onSelected(index),
          );
        },
      ),
    );
  }
}

/// Fetches `GET {endpoint}/{id}` and merges it over the row it was opened with.
///
/// `spec.collections()` has always been able to render nested lists, but it was
/// handed the **list row**, and list endpoints do not carry the nested data —
/// `recentOrders` and stock held come only from the detail endpoint. So the
/// mechanism worked and had nothing to work on, which is why the tester saw no
/// "Recent orders" or "Stock held" on a stockist (TC15) even though the API was
/// returning them.
///
/// Fixing it here rather than per-module means every screen driven by this
/// generic layer gains its detail sections at once.
class _RecordDetails extends ConsumerStatefulWidget {
  const _RecordDetails({
    required this.record,
    required this.spec,
    required this.icon,
    required this.endpoint,
  });

  // Edit is offered by the action sheet that opens this view, so the panel
  // itself no longer carries an edit affordance.

  final Map<String, dynamic> record;
  final ModulePresentationSpec spec;
  final IconData icon;

  /// List endpoint for the module; the detail is `<endpoint>/<id>`.
  final String? endpoint;

  @override
  ConsumerState<_RecordDetails> createState() => _RecordDetailsState();
}

class _RecordDetailsState extends ConsumerState<_RecordDetails> {
  late Map<String, dynamic> _record = widget.record;
  bool _loadingDetail = false;
  bool _detailFailed = false;

  @override
  void initState() {
    super.initState();
    _fetchDetail();
  }

  /// Best-effort enrichment. The row already on screen stays visible whatever
  /// happens, so a failed or unsupported detail fetch costs the extra sections
  /// and nothing else.
  Future<void> _fetchDetail() async {
    final id = widget.record['id']?.toString();
    final endpoint = widget.endpoint;
    if (id == null || id.isEmpty || endpoint == null || endpoint.isEmpty) return;

    setState(() => _loadingDetail = true);
    try {
      final response = await ref.read(apiClientProvider).get<dynamic>('$endpoint/$id');
      final data = response.data;
      if (data is Map && mounted) {
        setState(() {
          // Merge, not replace: the detail response is authoritative for the
          // keys it carries, and the row keeps any the endpoint omits.
          _record = {...widget.record, ...Map<String, dynamic>.from(data)};
        });
      }
    } catch (_) {
      if (mounted) setState(() => _detailFailed = true);
    } finally {
      if (mounted) setState(() => _loadingDetail = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final record = _record;
    final spec = widget.spec;
    final icon = widget.icon;
    final collections = spec.collections(record);
    final status = spec.status(record);
    final showsCredit = CreditStandingPanel.appliesTo(record);
    final titleKey = spec.titleKeyFor(record);

    final entries = spec.details(record).where((entry) {
      // Shown formatted in the credit panel just above. Left in the grid they
      // appeared a second time as raw doubles — "Credit Limit 604163" beside
      // "₹6,04,163" — which is worse than the single unformatted row that was
      // there before the panel existed.
      if (showsCredit && CreditStandingPanel.ownsKey(entry.key)) return false;
      // The header already says it, in larger type.
      if (entry.key == titleKey) return false;
      return true;
    }).toList();

    return SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // The grabber. A sheet with no handle does not look draggable, and
          // this one is dismissed by dragging far more often than by any
          // button — the chemist sheet has had one all along.
          Container(
            width: 40,
            height: 4,
            margin: const EdgeInsets.only(top: AppSpacing.sm, bottom: AppSpacing.xs),
            decoration: BoxDecoration(
              color: Theme.of(context).dividerColor,
              borderRadius: BorderRadius.circular(AppRadius.full),
            ),
          ),
          // Flexible, not Expanded: a short record should make a short sheet
          // rather than a full-height one with empty space under it.
          Flexible(
            child: AdaptivePage(
              scrollable: true,
              maxWidth: 980,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
            PageHeader(
              title: spec.title(record),
              subtitle: spec.subtitle(record).isEmpty ? null : spec.subtitle(record),
              leading: Container(
                width: 46,
                height: 46,
                decoration: BoxDecoration(
                  color: spec.accent.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Icon(icon, color: spec.accent),
              ),
              actions: [
                if (status != null) _RecordStatus(status),
                // Whether this record is still in play, read before anything
                // else. It used to be a grid cell saying "Is Active: No",
                // several rows down among licence numbers.
                if (record['isActive'] == false)
                  const PrBadge('Inactive', tone: PrBadgeTone.warning),
              ],
            ),
            const SizedBox(height: AppSpacing.xl),

            // Credit standing, where the module has it. Above the field grid on
            // purpose: for a stockist it is the first thing a rep needs, since
            // it decides whether today's order can be taken at all.
            if (CreditStandingPanel.appliesTo(record)) ...[
              CreditStandingPanel(record: record),
              const SizedBox(height: AppSpacing.lg),
            ],

            PremiumPanel(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Record details', style: AppTextStyles.headingMd),
                  const SizedBox(height: AppSpacing.md),
                  ResponsiveGrid(
                    minItemWidth: 220,
                    maxColumns: 2,
                    children: [
                      for (final entry in entries)
                        _DetailField(
                          label: spec.labelFor(entry.key),
                          value: _formatValue(entry.value, isMoney: spec.currencyKeys.contains(entry.key)),
                        ),
                      if (_location(record) case final where?)
                        _DetailField(label: 'Location', value: where),
                    ],
                  ),
                ],
              ),
            ),
            if (widget.endpoint == '/stockists' || widget.endpoint == '/farms') ...[
              const SizedBox(height: AppSpacing.lg),
              PremiumPanel(
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  const Text('Map location', style: AppTextStyles.headingMd),
                  const SizedBox(height: AppSpacing.md),
                  ClientLocationMap(
                    latitude: record['latitude'],
                    longitude: record['longitude'],
                    addLocationPath: record['id'] == null ? null : '${widget.endpoint}/${record['id']}',
                  ),
                ]),
              ),
            ],
            // Nested collections used to be discarded, so an order showed its
            // header but never its line items. One section per collection.
            for (final collection in collections) ...[
              const SizedBox(height: AppSpacing.lg),
              RecordCollectionPanel(collection: collection),
            ],

            // The related sections arrive with the detail fetch, so say that
            // rather than letting the sheet look finished while it is still
            // filling in.
            if (_loadingDetail) ...[
              const SizedBox(height: AppSpacing.lg),
              const SkeletonCard(height: 56),
            ],
            if (_detailFailed) ...[
              const SizedBox(height: AppSpacing.lg),
              Text(
                "Couldn't load the full record. The details above are from the list.",
                style: AppTextStyles.bodySm.copyWith(color: AppColors.danger),
              ),
            ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// One nested collection, rendered as a section of key/value rows per entry.
///
/// Deliberately generic: it is driven by whatever keys the row actually has,
/// so it works for order lines, territory members and course modules without
/// a per-module spec. A single nested object arrives as a one-row list.
class RecordCollectionPanel extends StatelessWidget {
  const RecordCollectionPanel({required this.collection, super.key});

  final ModuleCollection collection;

  /// Sections the API returns in a known shape, and what to call them.
  ///
  /// `/stockists/:id` and `/chemists/:id` deliberately return `recentOrders`
  /// and `inventory` with identical keys — the API says so in as many words —
  /// so one compact renderer serves both, and a stockist reads the way the
  /// chemist sheet already does.
  static const _titles = {
    'recentOrders': 'Recent orders',
    'inventory': 'Stock held',
  };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final single = collection.rows.length == 1;
    final title = _titles[collection.key] ?? ModulePresentationSpec.humanizeKey(collection.key);

    // An order as a grid of "Order Date / Status / Total Value / Rep Name /
    // Item Count" cells is five cells to read per order, and ten orders of that
    // is a wall. These are the two shapes worth laying out properly; anything
    // else keeps the generic key/value grid, which is what makes this layer
    // work for collections nobody has thought about yet.
    final compact = switch (collection.key) {
      'recentOrders' => collection.rows.map(_orderRow).toList(),
      'inventory' => collection.rows.map(_stockRow).toList(),
      _ => null,
    };

    return PremiumPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: AppTextStyles.headingMd)),
              if (!single) StatusBadge('${collection.rows.length}'),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          if (compact != null)
            for (final row in compact)
              Padding(padding: const EdgeInsets.only(bottom: AppSpacing.sm), child: row)
          else
            for (var i = 0; i < collection.rows.length; i++) ...[
              if (i > 0) Divider(height: AppSpacing.xl, color: theme.dividerColor),
              _CollectionRow(row: collection.rows[i]),
            ],
        ],
      ),
    );
  }

  /// Date over "status · rep · items", with the value right-aligned — the same
  /// shape the chemist sheet uses for an order.
  static Widget _orderRow(Map<String, dynamic> row) {
    return Builder(builder: (context) {
      final muted = Theme.of(context).colorScheme.onSurfaceVariant;
      final date = DateTime.tryParse(row['orderDate']?.toString() ?? '');
      final itemCount = row['itemCount'];
      final meta = [
        row['status']?.toString(),
        row['repName']?.toString(),
        if (itemCount is num && itemCount > 0) '${itemCount.toInt()} items',
      ].where((part) => part != null && part.trim().isNotEmpty).join(' · ');

      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  date == null ? 'Undated order' : DateFormat.yMMMd().format(date.toLocal()),
                  style: AppTextStyles.bodyMd,
                ),
                if (meta.isNotEmpty)
                  Text(meta, style: AppTextStyles.labelSm.copyWith(color: muted)),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Text(
            ModulePresentationSpec.formatInr(
              row['totalValue'] is num ? row['totalValue'] as num : 0,
            ),
            style: AppTextStyles.headingSm,
          ),
        ],
      );
    });
  }

  /// Product against quantity, with nothing-in-stock called out rather than
  /// rendered as a bare zero.
  static Widget _stockRow(Map<String, dynamic> row) {
    return Builder(builder: (context) {
      final quantity = row['quantity'];
      final isStockout = quantity is num && quantity <= 0;
      return Row(
        children: [
          Expanded(
            child: Text(
              row['productName']?.toString() ?? 'Unnamed product',
              style: AppTextStyles.bodyMd,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          if (isStockout)
            const PrBadge('Stockout', tone: PrBadgeTone.danger)
          else
            Text(
              '${quantity is num ? quantity.toInt() : quantity}',
              style: AppTextStyles.headingSm.copyWith(color: AppColors.sales500),
            ),
        ],
      );
    });
  }
}

class _CollectionRow extends StatelessWidget {
  const _CollectionRow({required this.row});

  final Map<String, dynamic> row;

  @override
  Widget build(BuildContext context) {
    // Skip ids and anything nested a second level down — a row is a summary,
    // not another record sheet.
    final fields = row.entries
        .where((e) => e.value != null && e.value.toString().trim().isNotEmpty)
        .where((e) => e.value is! List && e.value is! Map)
        .where((e) => e.key != 'id' && !e.key.endsWith('Id'))
        .toList();
    if (fields.isEmpty) return const SizedBox.shrink();

    return ResponsiveGrid(
      minItemWidth: 220,
      maxColumns: 2,
      children: [
        for (final field in fields)
          _DetailField(label: _humanize(field.key), value: _formatValue(field.value)),
      ],
    );
  }
}

class _DetailField extends StatelessWidget {
  const _DetailField({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minHeight: 68),
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: Theme.of(context).dividerColor))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: AppSpacing.xs),
          SelectableText(value, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
        ],
      ),
    );
  }
}

class _RecordStatus extends StatelessWidget {
  const _RecordStatus(this.value);

  final String value;

  @override
  Widget build(BuildContext context) {
    final normalized = value.toLowerCase().replaceAll(' ', '_');
    final tone = switch (normalized) {
      'active' || 'approved' || 'completed' || 'delivered' || 'resolved' || 'paid' || 'in_stock' => StatusTone.success,
      'pending' || 'draft' || 'submitted' || 'at_risk' || 'delayed' || 'expiring' => StatusTone.warning,
      'rejected' || 'failed' || 'blocked' || 'inactive' || 'overdue' || 'expired' => StatusTone.danger,
      _ => StatusTone.info,
    };
    return StatusBadge(_humanize(value), tone: tone);
  }
}

String _humanize(String value) {
  return value
      .replaceAll('_', ' ')
      .replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (match) => '${match[1]} ${match[2]}')
      .trim()
      .split(' ')
      .map((word) => word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
      .join(' ');
}

/// One coordinate pair as a single readable row, or null when the record has
/// no usable pin. Latitude and longitude on separate lines are two numbers
/// nobody reads; together they are somewhere you can check.
String? _location(Map<String, dynamic> record) {
  final lat = record['latitude'];
  final lng = record['longitude'];
  if (lat is! num || lng is! num) return null;
  return '${lat.toStringAsFixed(6)}, ${lng.toStringAsFixed(6)}';
}

String _formatValue(dynamic value, {bool isMoney = false}) {
  if (value is bool) return value ? 'Yes' : 'No';
  if (value is num) {
    // `toString()` on a Decimal-backed amount prints "50000.0" — the trailing
    // `.0` of a double, and no currency at all.
    if (isMoney) return ModulePresentationSpec.formatInr(value);
    return value is int || value == value.roundToDouble()
        ? value.toInt().toString()
        : value.toString();
  }
  if (value is String) {
    final date = DateTime.tryParse(value);
    if (date != null && value.contains('-')) return DateFormat.yMMMd().add_jm().format(date.toLocal());
    return value;
  }
  return value.toString();
}

/// Credit limit, what is owed, and what is left between them.
///
/// The three numbers only mean something together. The field grid showed
/// "Credit Limit" and "Outstanding Balance" as two unrelated cells, several
/// rows apart, formatted as raw doubles — so the question a rep actually opens
/// a stockist to answer, *can I book another order here*, took mental
/// arithmetic on the spot.
///
/// The 80% threshold is not invented for this panel: it is the same one
/// `_stockistNearLimit` already uses for the "Near limit" figure above the
/// list, so the list and the record cannot disagree about who is in trouble.
class CreditStandingPanel extends StatelessWidget {
  const CreditStandingPanel({required this.record, super.key});

  final Map<String, dynamic> record;

  /// Only for records that actually run on credit. A limit of zero or absent
  /// means the module does not work this way, and an empty panel would be
  /// worse than none.
  static bool appliesTo(Map<String, dynamic> record) => _limitOf(record) > 0;

  /// Fields this panel presents, so the field grid does not repeat them.
  static bool ownsKey(String key) =>
      key == 'creditLimit' || key == 'outstandingBalance';

  static num _limitOf(Map<String, dynamic> record) => _numOf(record['creditLimit']);
  static num _numOf(Object? value) =>
      value is num ? value : num.tryParse(value?.toString() ?? '') ?? 0;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final limit = _limitOf(record);
    final outstanding = _numOf(record['outstandingBalance']);
    final headroom = limit - outstanding;
    final usedFraction = (outstanding / limit).clamp(0.0, 1.0).toDouble();
    final nearLimit = usedFraction >= 0.8;
    final overLimit = headroom < 0;

    final tone = overLimit
        ? AppColors.danger
        : nearLimit
            ? AppColors.warning
            : AppColors.success;

    return PremiumPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Expanded(child: Text('Credit standing', style: AppTextStyles.headingMd)),
              if (overLimit)
                const PrBadge('Over limit', tone: PrBadgeTone.danger)
              else if (nearLimit)
                const PrBadge('Near limit', tone: PrBadgeTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: LinearProgressIndicator(
              value: usedFraction,
              minHeight: 8,
              backgroundColor: theme.colorScheme.surfaceContainerHighest,
              valueColor: AlwaysStoppedAnimation<Color>(tone),
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          ResponsiveGrid(
            minItemWidth: 150,
            maxColumns: 3,
            children: [
              _DetailField(label: 'Credit limit', value: ModulePresentationSpec.formatInr(limit)),
              _DetailField(label: 'Outstanding', value: ModulePresentationSpec.formatInr(outstanding)),
              _DetailField(
                // Named for what it is worth to the rep, not for the
                // subtraction that produced it.
                label: overLimit ? 'Over by' : 'Available',
                value: ModulePresentationSpec.formatInr(headroom.abs()),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            overLimit
                ? 'This stockist is past its credit limit. A new order needs approval.'
                : nearLimit
                    ? '${(usedFraction * 100).round()}% of the limit is used. Little room for a large order.'
                    : '${(usedFraction * 100).round()}% of the limit is used.',
            style: AppTextStyles.bodySm.copyWith(
              color: overLimit || nearLimit ? tone : theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}
