import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/field_day_api.dart';
import '../../core/api/chemists_api.dart';
import '../../core/api/client_changes.dart';
import '../../core/api/dio_client.dart';
import '../../core/api/stockists_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/format_validators.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/launch_phone.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/location_picker.dart';
import '../../shared/widgets/editable_address_option_field.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/client_location_map.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/territory_picker.dart';
import '../../shared/widgets/client_placement_fields.dart';
import '../../shared/widgets/client_placement_filter.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

/// Local to this screen rather than imported from another feature's file.
final _orderDateFmt = DateFormat('d MMM yy');

class ChemistsScreen extends ConsumerStatefulWidget {
  const ChemistsScreen({super.key});

  @override
  ConsumerState<ChemistsScreen> createState() => _ChemistsScreenState();
}

class _ChemistsScreenState extends ConsumerState<ChemistsScreen> {
  String _search = '';
  String? _tierFilter;
  ChemistFilter _filter = const ChemistFilter();
  ClientPlacementFilterValue _placementFilter = const ClientPlacementFilterValue();
  Timer? _searchDebounce;

  @override
  void dispose() {
    _searchDebounce?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final chemists = ref.watch(chemistsFilteredProvider(_filter));
    // Counts drive the chip badges, so read whatever data is loaded without
    // waiting on the AsyncValue branch below.
    final loaded = chemists.valueOrNull ?? const <Chemist>[];
    int tierCount(String? tier) => tier == null
        ? loaded.length
        : loaded.where((c) => c.tier == tier).length;

    // City options come from the unfiltered list, so choosing a city does not
    // remove every other city from the picker.
    final allChemists =
        ref.watch(chemistsListProvider).valueOrNull ?? const <Chemist>[];
    final cities = allChemists
        .map((c) => c.city)
        .whereType<String>()
        .where((c) => c.trim().isNotEmpty)
        .toSet()
        .toList()
      ..sort();
    final stockists = ref.watch(stockistOptionsProvider).valueOrNull ??
        const <StockistOption>[];
    final placementRecords = allChemists
        .map((chemist) => ClientPlacementRecord(
              headquarterId: chemist.territoryId,
              headquarterName: chemist.territory,
              routeId: chemist.orgPlacement?['route'] is Map
                  ? (chemist.orgPlacement!['route'] as Map)['id']?.toString()
                  : null,
              routeName: chemist.orgPlacement?['route'] is Map
                  ? (chemist.orgPlacement!['route'] as Map)['name']?.toString()
                  : null,
              areaId: chemist.orgPlacement?['area'] is Map
                  ? (chemist.orgPlacement!['area'] as Map)['id']?.toString()
                  : null,
              areaName: chemist.orgPlacement?['area'] is Map
                  ? (chemist.orgPlacement!['area'] as Map)['name']?.toString()
                  : null,
            ))
        .toList();

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _showAddSheet(context),
        icon: const Icon(Icons.add),
        label: const Text('Add Chemist'),
        // Chemists are a sales-side feature — use the violet sales accent.
        backgroundColor: AppColors.sales500,
        foregroundColor: Colors.white,
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: Row(
              children: [
                Expanded(
                  child: PrSearchField(
                    hintText: 'Search chemists…',
                    recentKey: 'chemists',
                    initialValue: _search,
                    onChanged: _onSearchChanged,
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                // A sheet rather than inline dropdowns: city and stockist are
                // both open-ended lists, and a menu of eighty cities is not
                // something to pick from on a phone.
                Badge(
                  isLabelVisible: _filter.isNarrowed,
                  label: Text('${_activeFilterCount()}'),
                  child: IconButton.filledTonal(
                    tooltip: 'Filters',
                    icon: const Icon(Icons.tune),
                    onPressed: () => _openFilterSheet(cities, stockists),
                  ),
                ),
                const SizedBox(width: AppSpacing.xs),
                ClientPlacementFilterButton(
                  records: placementRecords,
                  value: _placementFilter,
                  onChanged: (value) => setState(() => _placementFilter = value),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(
                left: AppSpacing.lg, bottom: AppSpacing.sm),
            child: PrFilterChips<String>(
              selected: _tierFilter,
              tone: AppColors.sales500,
              onSelected: (v) => setState(() => _tierFilter = v),
              options: [
                PrFilterOption(
                    value: null, label: 'All', count: tierCount(null)),
                PrFilterOption(
                    value: 'A', label: 'Category A', count: tierCount('A')),
                PrFilterOption(
                    value: 'B', label: 'Category B', count: tierCount('B')),
                PrFilterOption(
                    value: 'C', label: 'Category C', count: tierCount('C')),
              ],
            ),
          ),
          Expanded(
            child: PrRefreshIndicator(
              onRefresh: () async {
                ref.invalidate(chemistsFilteredProvider);
                ref.invalidate(chemistsListProvider);
              },
              child: chemists.when(
                loading: () => const Column(children: [
                  SkeletonCard(height: 72),
                  SkeletonCard(height: 72),
                  SkeletonCard(height: 72)
                ]),
                error: (e, _) => EmptyStateView(
                    icon: Icons.cloud_off_outlined,
                    title: 'Failed to load',
                    description: e.toString()),
                data: (items) {
                  // Only tier is applied here. Search, city, stockist and
                  // active state are already narrowed by the server, so
                  // re-applying them would be wrong as well as redundant.
                  final filtered = items.where((chemist) {
                    if (_tierFilter != null && chemist.tier != _tierFilter) return false;
                    return _placementFilter.matches(ClientPlacementRecord(
                      headquarterId: chemist.territoryId,
                      headquarterName: chemist.territory,
                      routeId: chemist.orgPlacement?['route'] is Map
                          ? (chemist.orgPlacement!['route'] as Map)['id']?.toString()
                          : null,
                      routeName: chemist.orgPlacement?['route'] is Map
                          ? (chemist.orgPlacement!['route'] as Map)['name']?.toString()
                          : null,
                      areaId: chemist.orgPlacement?['area'] is Map
                          ? (chemist.orgPlacement!['area'] as Map)['id']?.toString()
                          : null,
                      areaName: chemist.orgPlacement?['area'] is Map
                          ? (chemist.orgPlacement!['area'] as Map)['name']?.toString()
                          : null,
                    ));
                  }).toList();

                  if (filtered.isEmpty) {
                    return const EmptyStateView(
                      icon: Icons.storefront_outlined,
                      title: 'No chemists',
                      description:
                          'Add chemists to your Headquarter to start tracking orders.',
                    );
                  }
                  return ListView.separated(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    itemCount: filtered.length,
                    separatorBuilder: (_, __) =>
                        const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (_, i) => _ChemistCard(
                      chemist: filtered[i],
                      onTap: () => _openActions(filtered[i]),
                    )
                        .animate(delay: (40 * i).ms)
                        .fadeIn(duration: 240.ms)
                        .slideY(begin: 0.04),
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// Search goes to the server, debounced.
  ///
  /// It used to filter the fetched page in Dart and match `name` only, so a
  /// chemist past the fetch limit — or one found by owner, city or licence
  /// number, all of which `GET /chemists?q=` searches — simply never appeared.
  void _onSearchChanged(String value) {
    setState(() => _search = value);
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) {
        setState(() => _filter = _filter.copyWith(query: value.trim()));
      }
    });
  }

  int _activeFilterCount() =>
      (_filter.city != null ? 1 : 0) +
      (_filter.stockistId != null ? 1 : 0) +
      (!_filter.isActive ? 1 : 0);

  Future<void> _openFilterSheet(
      List<String> cities, List<StockistOption> stockists) async {
    final applied = await showAdaptiveSheet<ChemistFilter>(
      context: context,
      builder: (_) => _ChemistFilterSheet(
        initial: _filter,
        cities: cities,
        stockists: stockists,
      ),
    );
    if (applied != null && mounted) setState(() => _filter = applied);
  }

  void _showAddSheet(BuildContext context, {Chemist? initial}) {
    showModalBottomSheet(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => AddChemistSheet(
        initial: initial,
        onSaved: () {
          ref.invalidate(chemistsFilteredProvider);
          ref.invalidate(chemistsListProvider);
        },
      ),
    );
  }

  bool _can(AccessLevel level) {
    final permissions =
        ref.read(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('chemists', level);
  }

  /// Tapping a chemist used to run `onTap: () {}` — nothing at all. There was
  /// no view, no edit and no delete anywhere in the mobile chemist module.
  void _openActions(Chemist chemist) {
    RecordActionSheet.show(
      context,
      title: chemist.name,
      subtitle: [chemist.city, chemist.stockistName, chemist.ownerName]
          .whereType<String>()
          .take(2)
          .join(' · '),
      badge: PrBadge('Category ${chemist.tier}', tone: PrBadgeTone.sales),
      actions: [
        RecordAction(
          icon: Icons.description_outlined,
          label: 'View details',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => _ChemistDetailSheet(chemist: chemist),
          ),
        ),
        if (_can(AccessLevel.write))
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit details',
            onTap: () => _showAddSheet(context, initial: chemist),
          ),
        if ((chemist.phone ?? '').isNotEmpty)
          RecordAction(
            icon: Icons.phone_outlined,
            label: 'Call',
            description: chemist.phone,
            onTap: () => launchPhone(context, chemist.phone!),
          ),
        // DELETE /chemists/:id is admin-only and soft — it flips isActive so
        // order history survives. `full` is the matrix level that matches.
        if (_can(AccessLevel.full) && chemist.isActive)
          RecordAction(
            icon: Icons.remove_circle_outline,
            label: 'Deactivate',
            description: 'Hides the chemist; order history is kept',
            destructive: true,
            onTap: () => _confirmDeactivate(chemist),
          ),
        if (_can(AccessLevel.full) && !chemist.isActive)
          RecordAction(
            icon: Icons.check_circle_outline,
            label: 'Reactivate',
            onTap: () => _setActive(chemist, true),
          ),
      ],
    );
  }

  Future<void> _confirmDeactivate(Chemist chemist) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Deactivate chemist'),
        content: Text(
          'Hide ${chemist.name} from the directory?\n\n'
          'Existing orders and history are kept, and it can be reactivated later.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Deactivate'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await _setActive(chemist, false);
  }

  Future<void> _setActive(Chemist chemist, bool active) async {
    try {
      final api = ref.read(chemistsApiProvider);
      active
          ? await api.setActive(chemist.id, true)
          : await api.deactivate(chemist.id);
      if (!mounted) return;
      ref.invalidate(chemistsListProvider);
      showAppSnack(
          context,
          active
              ? '${chemist.name} reactivated'
              : '${chemist.name} deactivated');
    } catch (error) {
      if (!mounted) return;
      // Reported from the field as a flat "Could not update the chemist" with
      // no way to tell what went wrong. That sentence was this screen's own
      // fallback for every status except 403 — the server's actual reason was
      // fetched and then thrown away.
      //
      // `ApiFailure` is what the rest of the app uses, and it keeps the
      // server's explanation: this route is gated on the tenant's RBAC matrix
      // rather than on the role, so it answers with the module, the level
      // required and the level granted. An admin whose matrix was edited down
      // to `write` on chemists is refused here while every other chemist
      // action still works, and none of that was visible.
      final failure = ApiFailure.from(error);
      showAppSnack(
        context,
        failure.kind == ApiFailureKind.permission
            ? 'You need full access to Chemists to deactivate one. An admin can '
                'grant it under Settings → Roles.'
            : failure.userMessage,
        error: true,
      );
    }
  }
}

/// Read-only view of every field on a chemist.
///
/// Mobile had no view at all — the list showed name, city and tier, and there
/// was no way to see the licence numbers, credit terms or contact details that
/// web's detail drawer shows.
/// Full chemist record, including the two sections the tester found missing.
///
/// It renders the list row immediately and then folds in `GET /chemists/:id`,
/// which is the only place `recentOrders` and stock on hand come from. The
/// list endpoint carries neither, so a sheet built purely from the row it was
/// opened with could never show them however the model was written.
class _ChemistDetailSheet extends ConsumerWidget {
  const _ChemistDetailSheet({required this.chemist});
  final Chemist chemist;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final detail = ref.watch(chemistDetailProvider(chemist.id));
    // Prefer the fetched record; fall back to the row so the sheet is never
    // blank while the request is in flight.
    final full = detail.valueOrNull ?? chemist;
    final rows = <(String, String?)>[
      ('Owner', chemist.ownerName),
      ('Contact person', chemist.contactPerson),
      ('Contact', chemist.contactName),
      ('Phone', chemist.phone),
      ('Alternate phone', chemist.phone2),
      ('Email', chemist.email),
      ('Address', chemist.address),
      ('City', chemist.city),
      ('District', chemist.district),
      ('State', chemist.state),
      ('Pincode', chemist.pincode),
      ('Placement', chemist.placementPath),
      ('Primary stockist', chemist.stockistName),
      ('Drug Licence No.', chemist.dlNo),
      ('GST No.', chemist.gstNo),
      ('Food Licence No.', chemist.foodLicenseNo),
      (
        'Credit limit',
        chemist.creditLimit == null
            ? null
            : '₹${chemist.creditLimit!.toStringAsFixed(0)}'
      ),
      ('Credit days', chemist.creditDays?.toString()),
      (
        'Location',
        chemist.latitude == null || chemist.longitude == null
            ? null
            : '${chemist.latitude!.toStringAsFixed(6)}, ${chemist.longitude!.toStringAsFixed(6)}',
      ),
    ].where((row) => (row.$2 ?? '').isNotEmpty).toList();

    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg,
          sheetBottomInset(context) + AppSpacing.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Center(
            child: Container(
              width: 40,
              height: 4,
              margin: const EdgeInsets.only(bottom: AppSpacing.md),
              decoration: BoxDecoration(
                color: theme.dividerColor,
                borderRadius: BorderRadius.circular(AppRadius.full),
              ),
            ),
          ),
          Row(
            children: [
              Expanded(
                  child: Text(chemist.name, style: AppTextStyles.headingLg)),
              PrBadge('Category ${chemist.tier}', tone: PrBadgeTone.sales),
            ],
          ),
          if (!chemist.isActive) ...[
            const SizedBox(height: AppSpacing.sm),
            const PrBadge('Inactive', tone: PrBadgeTone.warning),
          ],
          const SizedBox(height: AppSpacing.lg),
          for (final (label, value) in rows)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.md),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    width: 130,
                    child: Text(
                      label,
                      style: AppTextStyles.labelMd
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ),
                  Expanded(child: Text(value!, style: AppTextStyles.bodyMd)),
                ],
              ),
            ),
          const SizedBox(height: AppSpacing.lg),
          const Text('Map location', style: AppTextStyles.headingMd),
          const SizedBox(height: AppSpacing.sm),
          ClientLocationMap(
              latitude: full.latitude,
              longitude: full.longitude,
              addLocationPath: '/chemists/${full.id}'),
          if (rows.isEmpty)
            Text(
              'No further details recorded for this chemist.',
              style: AppTextStyles.bodyMd
                  .copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),

          // Both sections are absent while the detail request is in flight, and
          // say so plainly when the chemist genuinely has no history — rather
          // than rendering an empty box the rep cannot interpret.
          if (detail.isLoading) ...[
            const SizedBox(height: AppSpacing.lg),
            const SkeletonCard(height: 64),
          ],
          if (detail.hasError) ...[
            const SizedBox(height: AppSpacing.lg),
            Text(
              "Couldn't load orders and stock for this chemist. Pull to refresh.",
              style: AppTextStyles.bodySm.copyWith(color: AppColors.danger),
            ),
          ],

          if (detail.hasValue) ...[
            _DetailSection(
              title: 'Stock on hand',
              emptyMessage: 'No stock recorded at this chemist yet.',
              isEmpty: full.stockOnHand.isEmpty,
              children: [
                for (final item in full.stockOnHand)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(item.productName,
                              style: AppTextStyles.bodyMd,
                              overflow: TextOverflow.ellipsis),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        if (item.isStockout)
                          const PrBadge('Stockout', tone: PrBadgeTone.danger)
                        else
                          Text('${item.quantity}',
                              style: AppTextStyles.headingSm
                                  .copyWith(color: AppColors.sales500)),
                      ],
                    ),
                  ),
              ],
            ),
            _DetailSection(
              title: 'Recent orders',
              emptyMessage: 'No orders placed with this chemist yet.',
              isEmpty: full.recentOrders.isEmpty,
              children: [
                for (final order in full.recentOrders)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                order.orderDate == null
                                    ? 'Undated order'
                                    : _orderDateFmt.format(order.orderDate!),
                                style: AppTextStyles.bodyMd,
                              ),
                              Text(
                                [order.status, order.repName]
                                    .whereType<String>()
                                    .join(' · '),
                                style: AppTextStyles.labelSm.copyWith(
                                    color: theme.colorScheme.onSurfaceVariant),
                              ),
                            ],
                          ),
                        ),
                        Text('₹${order.totalValue.toStringAsFixed(0)}',
                            style: AppTextStyles.headingSm),
                      ],
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _ChemistCard extends StatelessWidget {
  const _ChemistCard({required this.chemist, this.onTap});
  final Chemist chemist;
  final VoidCallback? onTap;

  Color _tierColor(String tier) => switch (tier) {
        'A' => AppColors.brand500,
        'B' => AppColors.info,
        _ => AppColors.textSecondaryLight,
      };

  PrBadgeTone _tierTone(String tier) => switch (tier) {
        'A' => PrBadgeTone.brand,
        'B' => PrBadgeTone.info,
        _ => PrBadgeTone.neutral,
      };

  @override
  Widget build(BuildContext context) {
    return PrCard(
      accentColor: _tierColor(chemist.tier),
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: _tierColor(chemist.tier).withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Center(
              child: Text(
                chemist.tier,
                style: AppTextStyles.headingMd
                    .copyWith(color: _tierColor(chemist.tier)),
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(chemist.name, style: AppTextStyles.headingSm),
                if (chemist.city != null || chemist.stockistName != null)
                  Text(
                    [chemist.city, chemist.stockistName]
                        .whereType<String>()
                        .join(' · '),
                    style: AppTextStyles.bodySm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant),
                  ),
                Text(
                  chemist.placementPath,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          PrBadge('Category ${chemist.tier}', tone: _tierTone(chemist.tier)),
        ],
      ),
    );
  }
}

// ── Add Chemist sheet ─────────────────────────────────────────────────────────

/// Searchable list of stockists, for the chemist's primary supplier.
///
/// `stockistId` is in the API's create/update schema and on web's form, but the
/// mobile sheet had no way to set it.
class _StockistPicker extends ConsumerStatefulWidget {
  const _StockistPicker();

  @override
  ConsumerState<_StockistPicker> createState() => _StockistPickerState();
}

class _StockistPickerState extends ConsumerState<_StockistPicker> {
  List<({String id, String name, String? city})> _rows = const [];
  bool _loading = true;
  String _query = '';
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final response = await ref
          .read(apiClientProvider)
          .get<dynamic>('/stockists', queryParameters: {'limit': 200});
      final raw = response.data is Map
          ? (response.data['items'] ??
              response.data['rows'] ??
              response.data['data'])
          : response.data;
      if (!mounted) return;
      setState(() {
        _rows = raw is! List
            ? const []
            : raw
                .whereType<Map>()
                .map((row) {
                  return (
                    id: row['id']?.toString() ?? '',
                    name: row['name']?.toString() ?? 'Unnamed',
                    city: row['city']?.toString(),
                  );
                })
                .where((row) => row.id.isNotEmpty)
                .toList();
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = 'Could not load stockists.';
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final needle = _query.trim().toLowerCase();
    final matches = needle.isEmpty
        ? _rows
        : _rows
            .where((row) => row.name.toLowerCase().contains(needle))
            .toList();

    return Padding(
      padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
          sheetBottomInset(context)),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Primary stockist', style: AppTextStyles.headingLg),
          const SizedBox(height: AppSpacing.md),
          TextField(
            autofocus: true,
            decoration: const InputDecoration(
              labelText: 'Search stockists',
              prefixIcon: Icon(Icons.search),
            ),
            onChanged: (value) => setState(() => _query = value),
          ),
          const SizedBox(height: AppSpacing.sm),
          if (_loading)
            const Padding(
              padding: EdgeInsets.all(AppSpacing.xl),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (_error != null)
            Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: Text(_error!))
          else
            Flexible(
              child: matches.isEmpty
                  ? const Padding(
                      padding: EdgeInsets.all(AppSpacing.lg),
                      child: Text('No stockists match that name.'),
                    )
                  : ListView.separated(
                      shrinkWrap: true,
                      itemCount: matches.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (_, i) {
                        final row = matches[i];
                        return ListTile(
                          title: Text(row.name),
                          subtitle: row.city == null ? null : Text(row.city!),
                          onTap: () => Navigator.of(context)
                              .pop((id: row.id, name: row.name)),
                        );
                      },
                    ),
            ),
        ],
      ),
    );
  }
}

/// Drug Licence format, as validated on web: `MH/R/2024/001234`.
///
/// The regexes moved to [drugLicenceError] / [gstinError] once the Stockist
/// form needed the same two checks; these stay as the chemist-facing names.
String? chemistDlError(String raw) => drugLicenceError(raw);

/// 15-character GSTIN, as validated on web.
String? chemistGstError(String raw) => gstinError(raw);

class AddChemistSheet extends ConsumerStatefulWidget {
  const AddChemistSheet({this.initial, this.onSaved, super.key});

  /// Existing record to edit. Null creates.
  ///
  /// The sheet was create-only, and the list's `onTap` was an empty callback —
  /// so a chemist could be added on mobile and then never corrected there.
  final Chemist? initial;
  final VoidCallback? onSaved;

  @override
  ConsumerState<AddChemistSheet> createState() => _AddChemistSheetState();
}

class _AddChemistSheetState extends ConsumerState<AddChemistSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras =
      FormExtras(() => [_tier, _territoryId, _stockistId, _locationAddress, _orgPlacement.toString()]);

  // Mirrors `CreateChemist` in apps/api/src/routes/chemists.ts. The form
  // carried 5 of the API's 17 fields, so a chemist created on mobile had no
  // owner, no statutory licence numbers (GST/FSSAI) and no credit terms.
  final _controllers = <String, TextEditingController>{};
  String _tier = 'B';
  bool _saving = false;
  String? _error;

  /// Per-field errors, keyed the way the payload is.
  final _fieldErrors = <String, String>{};
  String? _territoryId;
  Map<String, dynamic>? _orgPlacement;

  /// Which of address and city the map filled in, rather than a person.
  ///
  /// The map is asked for first now, so on a create it fills both before anyone
  /// types. A map-written value is replaced by the next pin; a hand-typed one
  /// never is — otherwise moving the marker leaves the first pin's address
  /// sitting under the second pin's coordinates.
  final _fromMap = <String>{};

  /// Field keys already empty on the chemist being edited.
  ///
  /// These rules are new; the chemists in the database are not. One created
  /// before GST was required has none, and demanding one before the address can
  /// be corrected means the address stays wrong. So: you cannot remove a value
  /// that is there, and you cannot be made to invent one that is not — which is
  /// what `UpdateChemist` being `.partial()` says on the API side.
  final _grandfathered = <String>{};

  bool _enforced(String key) => !_grandfathered.contains(key);

  String? _stockistId;
  String? _stockistName;
  double? _lat, _lng;
  int _locationRadius = 100;
  String? _locationAddress;

  bool get _isEdit => widget.initial != null;

  TextEditingController _c(String key) =>
      _controllers.putIfAbsent(key, TextEditingController.new);

  @override
  void initState() {
    super.initState();
    final c = widget.initial;
    if (c == null) return;
    _c('name').text = c.name;
    _c('ownerName').text = c.ownerName ?? '';
    // `contactName`, not `contactPerson`. Both columns exist; `contactName` is
    // the one web's list column and detail drawer read. This sheet wrote the
    // other, so a contact entered on mobile was invisible on web — the same
    // defect already fixed on the stockist form.
    _c('contactName').text = c.contactName ?? '';
    _c('phone').text = c.phone ?? '';
    _c('phone2').text = c.phone2 ?? '';
    _c('email').text = c.email ?? '';
    _c('address').text = c.address ?? '';
    _c('city').text = c.city ?? '';
    _c('district').text = c.district ?? '';
    _c('state').text = c.state ?? '';
    _c('pincode').text = c.pincode ?? '';
    _c('territory').text = c.territory ?? '';
    _territoryId = (c.territoryId?.isEmpty ?? true) ? null : c.territoryId;
    _orgPlacement = c.orgPlacement == null
        ? null
        : Map<String, dynamic>.from(c.orgPlacement!);
    _c('dlNo').text = c.dlNo ?? '';
    _c('gstNo').text = c.gstNo ?? '';
    _c('foodLicenseNo').text = c.foodLicenseNo ?? '';
    _c('creditLimit').text = c.creditLimit?.toStringAsFixed(0) ?? '';
    _c('creditDays').text = c.creditDays?.toString() ?? '';
    _tier = c.tier;
    _stockistId = c.stockistId;
    _stockistName = c.stockistName;
    _lat = c.latitude;
    _lng = c.longitude;
    _locationRadius = c.geofenceRadiusMeters ?? 300;
    // Taken once, from the record as loaded, so it cannot shift as they type.
    for (final entry in _controllers.entries) {
      if (entry.value.text.trim().isEmpty) _grandfathered.add(entry.key);
    }
    if (_territoryId == null) _grandfathered.add('territory');
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _openLocationPicker() async {
    final rules = ref.read(fieldDayConfigProvider).valueOrNull?.clientLocation ?? const ClientLocationRules();
    final picked = await LocationPickerScreen.show(
      context,
      minRadius: 25,
      maxRadius: 5000,
      defaultRadius: rules.defaultFor('chemist'),
      radiusEditable: rules.radiusEditable,
      initial: _lat == null || _lng == null
          ? null
          : PickedLocation(
              latitude: _lat!,
              longitude: _lng!,
              address: _locationAddress,
              radiusMeters: _locationRadius,
              city: _c('city').text,
              district: _c('district').text,
              state: _c('state').text,
              pincode: _c('pincode').text),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _lat = picked.latitude;
      _lng = picked.longitude;
      _locationAddress = picked.address;
      _locationRadius = picked.radiusMeters;
      _fieldErrors.remove('location');
      _applyResolved('address', picked.address);
      _applyResolved('city', picked.city);
      _applyResolved('district', picked.district);
      _applyResolved('state', picked.state);
      _applyResolved('pincode', picked.pincode);
    });
  }

  /// Fill a field from the map when it is blank, or when the map filled it
  /// last time. Never when a person typed it. See [_fromMap].
  void _applyResolved(String key, String? value) {
    if (value == null || value.isEmpty) return;
    final controller = _c(key);
    if (controller.text.trim().isNotEmpty && !_fromMap.contains(key)) return;
    controller.text = value;
    _fromMap.add(key);
  }

  Future<void> _pickStockist() async {
    final picked = await showModalBottomSheet<({String id, String name})>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => const _StockistPicker(),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _stockistId = picked.id;
      _stockistName = picked.name;
    });
  }

  /// Required-ness and format, mirroring `CreateChemist`.
  ///
  /// Almost every field on that schema was optional, so a chemist could be
  /// created with a name and an address and nothing else: no number to call, no
  /// GST number to raise an invoice against, no drug licence proving they may
  /// dispense, and no pin, so they never appeared in `/tour-plan/nearby`.
  static const _requiredFields = <String, ({String label, int minLength})>{
    'name': (label: 'Shop / pharmacy name', minLength: 1),
  };

  static final _formats = <String, String? Function(String)>{
    'phone': phoneError,
    'phone2': phoneError,
    'email': emailError,
    'gstNo': gstinError,
    'dlNo': drugLicenceError,
    'foodLicenseNo': foodLicenceError,
  };

  Future<void> _save() async {
    final missing = <String>[];
    final errors = <String, String>{};

    for (final entry in _requiredFields.entries) {
      if (!_enforced(entry.key)) continue;
      if (_c(entry.key).text.trim().length < entry.value.minLength) {
        missing.add(entry.value.label);
      }
    }
    if (_territoryId == null || _territoryId!.isEmpty) {
      if (_enforced('territory')) {
        missing.add('Headquarter');
        errors['territory'] = 'Pick a Headquarter from the list.';
      }
    }
    // Create only. A chemist recorded before the pin was mandatory stays
    // editable without someone being made to guess where it is.
    if (!_isEdit && (_lat == null || _lng == null)) {
      missing.add('Pin location on map');
      errors['location'] = 'Pin the chemist on the map before saving.';
    }
    for (final entry in _formats.entries) {
      final message = entry.value(_c(entry.key).text);
      if (message != null) errors[entry.key] = message;
    }

    setState(() {
      _fieldErrors
        ..clear()
        ..addAll(errors);
      _error = missing.isEmpty ? null : 'Required: ${missing.join(', ')}';
    });
    if (missing.isNotEmpty || errors.isNotEmpty) return;

    final name = _c('name').text.trim();
    final address = _c('address').text.trim();
    final city = _c('city').text.trim();

    setState(() {
      _saving = true;
      _error = null;
    });

    String? text(String key) {
      final value = _c(key).text.trim();
      return value.isEmpty ? null : value;
    }

    double? number(String key) => double.tryParse(_c(key).text.trim());

    final payload = <String, dynamic>{
      'name': name,
      'address': address,
      'city': city,
      if (_isEdit || text('district') != null) 'district': text('district'),
      if (_isEdit || text('state') != null) 'state': text('state'),
      if (_isEdit || text('pincode') != null) 'pincode': text('pincode'),
      'tier': _tier,
      for (final key in const ['ownerName', 'contactName'])
        if (text(key) != null) key: text(key),
      if (_isEdit || text('email') != null) 'email': text('email'),
      // Reduced to the ten digits the column stores, as the API does. Sending
      // the raw string means the value that comes back is not the one typed.
      if (text('phone') != null) 'phone': normalisePhone(text('phone')!),
      if (_isEdit || text('phone2') != null)
        'phone2':
            text('phone2') == null ? null : normalisePhone(text('phone2')!),
      // Upper-cased for the same reason the GSTIN is: two rows differing only
      // in case are two rows.
      if (text('dlNo') != null) 'dlNo': text('dlNo')!.toUpperCase(),
      if (text('foodLicenseNo') != null)
        'foodLicenseNo':
            text('foodLicenseNo')!.replaceAll(RegExp(r'[\s-]'), ''),
      // `territoryId`, not `territory`: the API resolves it against the master
      // and writes the master's own spelling into the legacy column.
      'territoryId': _territoryId,
      'orgPlacement': _orgPlacement,
      // Web normalises the GSTIN to upper case before sending; without this the
      // same licence saved from the two clients would not match.
      if (text('gstNo') != null) 'gstNo': text('gstNo')!.toUpperCase(),
      if (_isEdit || _stockistId != null) 'stockistId': _stockistId,
      if (_isEdit || number('creditLimit') != null)
        'creditLimit': number('creditLimit'),
      if (number('creditDays') != null)
        'creditDays': number('creditDays')!.toInt(),
      if (_lat != null) 'latitude': _lat,
      if (_lng != null) 'longitude': _lng,
      if (_lat != null && _lng != null) 'geofenceRadiusMeters': _locationRadius,
      // Vestigial for chemists — `contactName` is the column both clients read
      // and write — but carried through so an existing value survives an edit.
      if (widget.initial?.contactPerson != null)
        'contactPerson': widget.initial!.contactPerson,
    };

    bool ok;
    try {
      final result = await submitClientWrite(ref, 'chemists', payload,
          id: widget.initial?.id);
      if (!mounted) return;
      if (showClientWriteReceipt(context, result)) {
        Navigator.of(context).pop();
        return;
      }
      ok = true;
    } on DioException catch (error) {
      ok = false;
      final status = error.response?.statusCode;
      if (mounted) {
        setState(() => _error = status == 403
            ? 'You do not have permission to save chemists.'
            : 'Could not save chemist${status == null ? '' : ' ($status)'}.');
      }
    }

    if (!mounted) return;
    setState(() => _saving = false);
    if (ok) {
      widget.onSaved?.call();
      Navigator.of(context).pop();
    } else if (_error == null) {
      setState(() =>
          _error = 'Could not save chemist. Check the details and try again.');
    }
  }

  /// The map row, drawn first. Required on a create; see [_save].
  Widget _locationTile() {
    final error = _fieldErrors['location'];
    final pinned = _lat != null && _lng != null;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Icon(
        pinned ? Icons.place : Icons.add_location_alt_outlined,
        color: pinned
            ? AppColors.sales500
            : (error == null ? null : AppColors.danger),
      ),
      title: Text(
        _isEdit ? 'Location' : 'Location *',
        style: AppTextStyles.labelMd
            .copyWith(color: error == null ? null : AppColors.danger),
      ),
      subtitle: Text(
        error ??
            (pinned
                ? 'Lat ${_lat!.toStringAsFixed(6)}, Lng ${_lng!.toStringAsFixed(6)} — the address and city below fill in from here'
                : 'Search or tap the map. The address and city below fill in from the pin.'),
        style: error == null
            ? null
            : AppTextStyles.bodySm.copyWith(color: AppColors.danger),
      ),
      trailing: const Icon(Icons.chevron_right),
      onTap: _openLocationPicker,
    );
  }

  Widget _field(
    String key,
    String label, {
    TextInputType? keyboard,
    bool caps = true,
    int maxLines = 1,
    List<TextInputFormatter>? formatters,
  }) {
    // The asterisk follows what is actually enforced: a field left empty on a
    // record that predates the rule is not marked, because saving will not
    // insist on it. See [_grandfathered].
    final marked = _requiredFields.containsKey(key) && _enforced(key);
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: TextField(
        controller: _c(key),
        decoration: InputDecoration(
          labelText: marked ? '$label *' : label,
          errorText: _fieldErrors[key],
        ),
        keyboardType: keyboard,
        maxLines: maxLines,
        inputFormatters: formatters,
        textCapitalization:
            caps ? TextCapitalization.words : TextCapitalization.none,
        // Clear a stale error as the value changes, and take the field out of
        // [_fromMap] — once a person has edited it, the next pin must not
        // overwrite what they wrote.
        onChanged: (_) {
          final wasMapWritten = _fromMap.remove(key);
          if (_fieldErrors.containsKey(key)) {
            setState(() => _fieldErrors.remove(key));
          } else if (wasMapWritten) {
            setState(() {});
          }
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = sheetBottomInset(context);
    return UnsavedChangesGuard(
      controllers: _controllers.values,
      alsoDirty: () => _extras.isDirty,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + bottomInset),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(
                    color: Theme.of(context).dividerColor,
                    borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            Text(_isEdit ? 'Edit chemist' : 'Add chemist',
                style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.lg),
            // Location first. It used to sit near the bottom, where it was
            // routinely scrolled past — and a chemist with no coordinates never
            // appears in `/tour-plan/nearby`, which needs both. First also
            // means the pin can fill in the address and city below it.
            _locationTile(),
            _field('address', 'Address', maxLines: 2),
            _field('city', 'City'),
            Row(children: [
              Expanded(
                  child: EditableAddressOptionField(
                      controller: _c('district'),
                      field: 'district',
                      label: 'District',
                      stateController: _c('state'),
                      onChanged: (_) => _fromMap.remove('district'))),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                  child: EditableAddressOptionField(
                      controller: _c('state'),
                      field: 'state',
                      label: 'State',
                      onChanged: (_) => _fromMap.remove('state'))),
            ]),
            _field('pincode', 'Pincode',
                keyboard: TextInputType.number, caps: false),
            TerritoryPicker(
              value: _territoryId,
              legacyName: _c('territory').text.trim().isEmpty
                  ? null
                  : _c('territory').text.trim(),
              errorText: _fieldErrors['territory'],
              onChanged: (id) => setState(() {
                _territoryId = id;
                _orgPlacement = null;
                _fieldErrors.remove('territory');
              }),
            ),
            const SizedBox(height: AppSpacing.md),
            ClientPlacementFields(
              territoryId: _territoryId,
              value: _orgPlacement,
              deferred: !(ref.watch(permissionsProvider).valueOrNull ?? const PermissionState())
                  .can('chemists', AccessLevel.full),
              onChanged: (value) => setState(() => _orgPlacement = value),
            ),
            const SizedBox(height: AppSpacing.md),
            _field('name', 'Shop / pharmacy name'),
            _field('ownerName', 'Owner name'),
            _field('contactName', 'Contact person'),
            Row(children: [
              // Digits only: `TextInputType.phone` is a hint to the keyboard,
              // not a constraint on what can reach the field.
              Expanded(
                  child: _field('phone', 'Phone',
                      keyboard: TextInputType.phone,
                      caps: false,
                      formatters: const [PhoneInputFormatter()])),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                  child: _field('phone2', 'Alternate phone',
                      keyboard: TextInputType.phone,
                      caps: false,
                      formatters: const [PhoneInputFormatter()])),
            ]),
            _field('email', 'Email',
                keyboard: TextInputType.emailAddress, caps: false),

            ExpansionTile(
              // Open by default: all three are required, and "Required: GST No."
              // pointing at a collapsed heading is a dead end.
              initiallyExpanded: true,
              title: const Text('Licences', style: AppTextStyles.headingSm),
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              children: [
                _field('dlNo', 'Drug Licence No.', caps: false),
                _field('gstNo', 'GST No.', caps: false),
                _field('foodLicenseNo', 'Food Licence No. (FSSAI)',
                    caps: false),
              ],
            ),
            ExpansionTile(
              title: const Text('Credit terms', style: AppTextStyles.headingSm),
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              children: [
                Row(children: [
                  Expanded(
                      child: _field('creditLimit', 'Credit limit (₹)',
                          keyboard: TextInputType.number, caps: false)),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                      child: _field('creditDays', 'Credit days',
                          keyboard: TextInputType.number, caps: false)),
                ]),
              ],
            ),

            // Primary stockist — in the API schema and on web's form, but the
            // mobile sheet had no control for it.
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.store_outlined),
              title:
                  const Text('Primary stockist', style: AppTextStyles.labelMd),
              subtitle: Text(_stockistName ?? 'Not linked'),
              trailing: _stockistId == null
                  ? const Icon(Icons.chevron_right)
                  : IconButton(
                      tooltip: 'Unlink',
                      icon: const Icon(Icons.close),
                      onPressed: () => setState(() {
                        _stockistId = null;
                        _stockistName = null;
                      }),
                    ),
              onTap: _pickStockist,
            ),

            const SizedBox(height: AppSpacing.md),
            const Text('Category', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'A', label: Text('A — Premium')),
                ButtonSegment(value: 'B', label: Text('B — Regular')),
                ButtonSegment(value: 'C', label: Text('C — Occasional')),
              ],
              selected: {_tier},
              onSelectionChanged: (s) => setState(() => _tier = s.first),
            ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.md),
              Text(_error!,
                  style:
                      AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
            ],
            const SizedBox(height: AppSpacing.xl),
            PrButton(clientSaveLabel(ref, 'chemists'),
                loading: _saving, fullWidth: true, onPressed: _save),
          ],
        ),
      ),
    );
  }
}

/// Status, city and stockist, in a sheet.
///
/// The chemist list offered tier chips and nothing else, so a rep could not
/// narrow by the three dimensions they actually work in — which city they are
/// covering, which stockist supplies the shop, and whether a closed shop should
/// still be listed. `GET /chemists` has accepted all three the whole time.
///
/// Returns the edited filter on Apply, or null when dismissed, so the caller
/// keeps its current filter if the rep backs out.
class _ChemistFilterSheet extends StatefulWidget {
  const _ChemistFilterSheet({
    required this.initial,
    required this.cities,
    required this.stockists,
  });

  final ChemistFilter initial;
  final List<String> cities;
  final List<StockistOption> stockists;

  @override
  State<_ChemistFilterSheet> createState() => _ChemistFilterSheetState();
}

class _ChemistFilterSheetState extends State<_ChemistFilterSheet> {
  late ChemistFilter _draft = widget.initial;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Expanded(
                    child: Text('Filter chemists',
                        style: AppTextStyles.headingLg)),
                if (_draft.isNarrowed)
                  TextButton(
                    onPressed: () =>
                        setState(() => _draft = const ChemistFilter()),
                    child: const Text('Clear all'),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.lg),
            Text('STATUS',
                style: AppTextStyles.labelSm.copyWith(
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1,
                    color: scheme.onSurfaceVariant)),
            const SizedBox(height: AppSpacing.sm),
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: true, label: Text('Active')),
                ButtonSegment(value: false, label: Text('Inactive')),
              ],
              selected: {_draft.isActive},
              onSelectionChanged: (s) =>
                  setState(() => _draft = _draft.copyWith(isActive: s.first)),
            ),
            const SizedBox(height: AppSpacing.lg),
            _picker(
              label: 'CITY',
              value: _draft.city,
              placeholder: 'All cities',
              options: widget.cities.map((c) => (c, c)).toList(),
              onChanged: (v) => setState(() => _draft = v == null
                  ? _draft.copyWith(clearCity: true)
                  : _draft.copyWith(city: v)),
            ),
            const SizedBox(height: AppSpacing.lg),
            _picker(
              label: 'STOCKIST',
              value: _draft.stockistId,
              placeholder: 'All stockists',
              options: widget.stockists.map((s) => (s.id, s.name)).toList(),
              onChanged: (v) => setState(() => _draft = v == null
                  ? _draft.copyWith(clearStockist: true)
                  : _draft.copyWith(stockistId: v)),
            ),
            const SizedBox(height: AppSpacing.xl),
            PrButton(
              'Apply',
              fullWidth: true,
              onPressed: () => Navigator.of(context).pop(_draft),
            ),
          ],
        ),
      ),
    );
  }

  /// A labelled dropdown whose empty entry means "no filter" rather than a
  /// value of its own.
  Widget _picker({
    required String label,
    required String? value,
    required String placeholder,
    required List<(String, String)> options,
    required ValueChanged<String?> onChanged,
  }) {
    final scheme = Theme.of(context).colorScheme;
    // A stale selection — a city that vanished from the data — would make
    // DropdownButton assert, so fall back to "no filter".
    final safeValue = options.any((o) => o.$1 == value) ? value : null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(label,
            style: AppTextStyles.labelSm.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 1,
                color: scheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.sm),
        DropdownButtonFormField<String?>(
          initialValue: safeValue,
          isExpanded: true,
          decoration: const InputDecoration(isDense: true),
          hint: Text(placeholder),
          items: [
            DropdownMenuItem<String?>(value: null, child: Text(placeholder)),
            ...options.map((o) => DropdownMenuItem<String?>(
                  value: o.$1,
                  child: Text(o.$2, overflow: TextOverflow.ellipsis),
                )),
          ],
          onChanged: onChanged,
        ),
      ],
    );
  }
}

/// A titled block in the chemist detail sheet, with an honest empty state.
class _DetailSection extends StatelessWidget {
  const _DetailSection({
    required this.title,
    required this.emptyMessage,
    required this.isEmpty,
    required this.children,
  });

  final String title;
  final String emptyMessage;
  final bool isEmpty;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: AppSpacing.lg),
        Text(
          title.toUpperCase(),
          style: AppTextStyles.labelSm.copyWith(
            fontWeight: FontWeight.w800,
            letterSpacing: 1,
            color: scheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        if (isEmpty)
          Text(emptyMessage,
              style:
                  AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          ...children,
      ],
    );
  }
}
