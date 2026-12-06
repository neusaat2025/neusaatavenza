import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart' as ll;
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/assignable_users_api.dart';
import '../../core/api/org_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/territories_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/location_picker.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/skeleton.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
final _shortDate = DateFormat('d MMM yy');

/// Territories — geographic coverage, rep assignments, geofences.
///
/// Delete is admin-only and guarded: `DELETE /territories/:id` refuses while
/// reps or tour plan days still reference the row, and returns the counts so
/// the confirmation can name what would be detached. See [_confirmDelete].
class TerritoriesScreen extends ConsumerStatefulWidget {
  const TerritoriesScreen({super.key});

  @override
  ConsumerState<TerritoriesScreen> createState() => _TerritoriesScreenState();
}

enum _View { list, map }

class _TerritoriesScreenState extends ConsumerState<TerritoriesScreen> {
  _View _view = _View.list;
  String? _selectedId;

  bool get _canAdd {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('territories', AccessLevel.write);
  }

  @override
  Widget build(BuildContext context) {
    final territories = ref.watch(territoriesListProvider);
    final canAdd = _canAdd;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: canAdd
          ? FloatingActionButton.extended(
              onPressed: () => _openAdd(),
              icon: const Icon(Icons.add),
              label: const Text('Add Headquarter'),
            )
          : null,
      body: territories.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [SkeletonCard(height: 96), SkeletonCard(height: 96)]),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load Headquarters',
          description: error is DioException && error.response?.statusCode == 403
              ? 'Your role does not have access to Headquarters.'
              : 'Check your connection and try again.',
        ),
        data: (all) {
          final visible = all;
          if (all.isEmpty) {
            return EmptyStateView(
              icon: Icons.location_city_outlined,
              title: 'No Headquarters yet',
              description: 'Sync from HRMS, or define a local Headquarter when HRMS is not connected.',
              action: canAdd
                  ? FilledButton.icon(onPressed: _openAdd, icon: const Icon(Icons.add), label: const Text('Add Headquarter'))
                  : null,
            );
          }

          return Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Manage coverage boundaries, rep allocation, and visit density.',
                        style: AppTextStyles.labelSm.copyWith(color: muted),
                      ),
                    ),
                    const SizedBox(width: AppSpacing.sm),
                    PrBadge('${all.length} Headquarters', tone: PrBadgeTone.neutral),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
                child: SegmentedButton<_View>(
                  segments: const [
                    ButtonSegment(value: _View.list, label: Text('List'), icon: Icon(Icons.view_list_outlined, size: 16)),
                    ButtonSegment(value: _View.map, label: Text('Map'), icon: Icon(Icons.map_outlined, size: 16)),
                  ],
                  selected: {_view},
                  onSelectionChanged: (s) => setState(() => _view = s.first),
                ),
              ),
              Expanded(
                child: _view == _View.list
                    ? PrRefreshIndicator(
                        onRefresh: () async => _refresh(),
                        child: ListView.separated(
                          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                          itemCount: visible.length,
                          separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                          itemBuilder: (context, i) => _TerritoryCard(
                            territory: visible[i],
                            onTap: () => _openActions(visible[i], canAdd),
                          ),
                        ),
                      )
                    : _TerritoriesMap(
                        territories: all,
                        selectedId: _selectedId,
                        onSelect: (t) {
                          setState(() => _selectedId = t.id);
                          _openActions(t, canAdd);
                        },
                      ),
              ),
            ],
          );
        },
      ),
    );
  }

  void _refresh() {
    ref.invalidate(territoriesListProvider);
    // The org tree shows the same link from the other side.
    ref.invalidate(orgTreeProvider);
    ref.invalidate(orgUnitsProvider);
  }

  void _openActions(Territory t, bool canAdd) {
    RecordActionSheet.show(
      context,
      title: t.name,
      subtitle: [t.city, if (t.orgUnit != null) t.orgUnit!.name].join(' · '),
      badge: PrBadge('${t.reps.length} rep${t.reps.length == 1 ? '' : 's'}', tone: PrBadgeTone.neutral),
      actions: [
        RecordAction(
          icon: Icons.info_outline,
          label: 'View details',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => _TerritoryDetailSheet(territory: t),
          ),
        ),
        if (canAdd) ...[
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit Headquarter',
            onTap: () => _openEdit(t),
          ),
          if (t.source != 'hrms') RecordAction(
            icon: Icons.people_outline,
            label: 'Manage reps',
            description: '${t.reps.length} currently assigned',
            onTap: () => _openManageReps(t),
          ),
          RecordAction(
            icon: Icons.delete_outline,
            label: 'Delete Headquarter',
            destructive: true,
            onTap: () => _confirmDelete(t),
          ),
        ],
      ],
    );
  }

  Future<void> _openAdd() async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const _TerritoryFormSheet(),
    );
    if (saved == true) _refresh();
  }

  Future<void> _openEdit(Territory t) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => _TerritoryFormSheet(existing: t),
    );
    if (saved == true) _refresh();
  }

  /// Delete a territory, in two steps when something still points at it.
  ///
  /// The first attempt is unforced, so the API answers with what is attached
  /// rather than quietly detaching it: rep assignments cascade and tour plan
  /// days have their territory nulled, neither of which is visible afterwards.
  /// The second dialog is the only one that can actually destroy anything, and
  /// it can only be reached once those counts are on screen.
  Future<void> _confirmDelete(Territory t) async {
    final firstYes = await _askDelete(
      title: 'Delete Headquarter',
      body: 'Permanently delete "${t.name}"? This cannot be undone.',
      confirmLabel: 'Delete',
    );
    if (firstYes != true || !mounted) return;

    TerritoryUsage? blocked;
    try {
      blocked = await ref.read(territoriesApiProvider).delete(t.id);
    } catch (error) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
      return;
    }
    if (!mounted) return;

    // Nothing was attached; it is already gone.
    if (blocked == null) {
      showAppSnack(context, '${t.name} deleted');
      _refresh();
      return;
    }

    final secondYes = await _askDelete(
      title: '${t.name} is still in use',
      body: blocked.message ?? _describeUsage(blocked),
      confirmLabel: 'Delete anyway',
    );
    if (secondYes != true || !mounted) return;

    try {
      await ref.read(territoriesApiProvider).delete(t.id, force: true);
      if (!mounted) return;
      showAppSnack(context, '${t.name} deleted');
      _refresh();
    } catch (error) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
    }
  }

  Future<bool?> _askDelete({
    required String title,
    required String body,
    required String confirmLabel,
  }) {
    return showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(confirmLabel),
          ),
        ],
      ),
    );
  }

  /// Fallback wording, used only if the server sends counts with no sentence.
  static String _describeUsage(TerritoryUsage usage) {
    final parts = <String>[
      if (usage.reps > 0) '${usage.reps} rep${usage.reps == 1 ? '' : 's'} assigned to it',
      if (usage.tourPlanDays > 0)
        '${usage.tourPlanDays} tour plan day${usage.tourPlanDays == 1 ? '' : 's'} using it',
    ];
    return 'This Headquarter has ${parts.join(' and ')}. Deleting it will detach them.';
  }

  Future<void> _openManageReps(Territory t) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _ManageRepsSheet(territory: t),
    );
    if (saved == true) _refresh();
  }
}

class _TerritoryCard extends StatelessWidget {
  const _TerritoryCard({required this.territory, required this.onTap});
  final Territory territory;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return PrCard(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(territory.name, style: AppTextStyles.headingSm),
                      const SizedBox(height: 3),
                      Wrap(
                        spacing: 4,
                        runSpacing: 4,
                        children: [
                          PrBadge(territory.source == 'hrms' ? 'HRMS' : 'Local', tone: territory.source == 'hrms' ? PrBadgeTone.brand : PrBadgeTone.neutral),
                          if (!territory.isActive)
                            const PrBadge('Inactive', tone: PrBadgeTone.danger)
                          else if (territory.readiness == 'setup_required')
                            const PrBadge('Setup needed', tone: PrBadgeTone.warning)
                          else if (territory.readiness == 'reconciliation_required')
                            const PrBadge('Reconciliation required', tone: PrBadgeTone.warning),
                        ],
                      ),
                      Row(
                        children: [
                          Icon(Icons.place_outlined, size: 11, color: muted),
                          const SizedBox(width: 2),
                          Text(territory.city, style: AppTextStyles.labelSm.copyWith(color: muted)),
                        ],
                      ),
                      if (territory.orgUnit != null)
                        Row(
                          children: [
                            const Icon(Icons.apartment_outlined, size: 10, color: AppColors.brand500),
                            const SizedBox(width: 2),
                            Text(territory.orgUnit!.name, style: AppTextStyles.labelSm.copyWith(color: AppColors.brand500)),
                          ],
                        ),
                    ],
                  ),
                ),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    if (territory.manager != null)
                      PrBadge('Head: ${territory.manager!.name}', tone: PrBadgeTone.neutral)
                    else
                      const PrBadge('No head', tone: PrBadgeTone.warning),
                    if (territory.orgUnit == null) ...[
                      const SizedBox(height: 2),
                      const PrBadge('Org root pending', tone: PrBadgeTone.warning),
                    ],
                  ],
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                _stat(context, Icons.people_outline, 'Reps', '${territory.reps.length}'),
                const SizedBox(width: AppSpacing.lg),
                _stat(context, Icons.show_chart, 'Visits/mo', '${territory.monthVisits}'),
                const SizedBox(width: AppSpacing.lg),
                _stat(context, Icons.apartment, 'Active Drs', '${territory.activeDoctors}'),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _stat(BuildContext context, IconData icon, String label, String value) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(icon, size: 11, color: muted),
            const SizedBox(width: 2),
            Text(label.toUpperCase(), style: AppTextStyles.labelSm.copyWith(color: muted, fontSize: 9)),
          ],
        ),
        Text(value, style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700)),
      ],
    );
  }
}

class _TerritoriesMap extends StatelessWidget {
  const _TerritoriesMap({required this.territories, required this.selectedId, required this.onSelect});
  final List<Territory> territories;
  final String? selectedId;
  final ValueChanged<Territory> onSelect;

  @override
  Widget build(BuildContext context) {
    final located = territories.where((t) => t.hasLocation).toList();
    if (located.isEmpty) {
      return const EmptyStateView(
        icon: Icons.map_outlined,
        title: 'No data on map',
        description: 'Add Headquarters with map locations to see them here.',
      );
    }
    final selected = located.where((t) => t.id == selectedId).firstOrNull;
    final centre = selected != null
        ? ll.LatLng(selected.latitude!, selected.longitude!)
        : ll.LatLng(located.first.latitude!, located.first.longitude!);

    return Column(
      children: [
        Expanded(
          child: FlutterMap(
            options: MapOptions(initialCenter: centre, initialZoom: selected != null ? 11 : 5),
            children: [
              TileLayer(
                urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                userAgentPackageName: 'com.neusaat.avenza',
              ),
              MarkerLayer(
                markers: [
                  for (final t in located)
                    Marker(
                      point: ll.LatLng(t.latitude!, t.longitude!),
                      width: 40,
                      height: 40,
                      alignment: Alignment.topCenter,
                      child: GestureDetector(
                        onTap: () => onSelect(t),
                        child: Icon(
                          Icons.location_on,
                          size: t.id == selectedId ? 40 : 32,
                          color: t.id == selectedId
                              ? AppColors.brand500
                              : (t.manager == null ? AppColors.warning : AppColors.success),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.all(AppSpacing.sm),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              _legendDot(AppColors.success, 'Has head'),
              const SizedBox(width: AppSpacing.md),
              _legendDot(AppColors.warning, 'No head'),
              const SizedBox(width: AppSpacing.md),
              _legendDot(AppColors.brand500, 'Selected'),
            ],
          ),
        ),
      ],
    );
  }

  Widget _legendDot(Color color, String label) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.circle, size: 8, color: color),
          const SizedBox(width: 4),
          Text(label, style: AppTextStyles.labelSm),
        ],
      );
}

class _TerritoryDetailSheet extends StatelessWidget {
  const _TerritoryDetailSheet({required this.territory});
  final Territory territory;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final reps = territory.repsSortedByPrimary;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: controller,
          padding: EdgeInsets.fromLTRB(20, 12, 20, 20 + sheetBottomInset(context)),
          children: [
            Center(
              child: Container(
                width: 40, height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(color: Theme.of(context).dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            Text(territory.name, style: AppTextStyles.headingLg),
            Text(territory.city, style: AppTextStyles.bodyMd.copyWith(color: muted)),
            const SizedBox(height: AppSpacing.xs),
            Wrap(
              spacing: AppSpacing.xs,
              runSpacing: AppSpacing.xs,
              children: [
                PrBadge(territory.source == 'hrms' ? 'HRMS managed' : 'Local', tone: territory.source == 'hrms' ? PrBadgeTone.brand : PrBadgeTone.neutral),
                if (!territory.isActive)
                  const PrBadge('Inactive', tone: PrBadgeTone.danger)
                else if (territory.readiness != 'ready')
                  PrBadge(territory.readiness == 'setup_required' ? 'Setup needed' : 'Reconciliation required', tone: PrBadgeTone.warning),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(child: _statBox(context, 'Reps', '${territory.reps.length}')),
                const SizedBox(width: AppSpacing.sm),
                Expanded(child: _statBox(context, 'Visits/mo', '${territory.monthVisits}')),
                const SizedBox(width: AppSpacing.sm),
                Expanded(child: _statBox(context, 'Active Drs', '${territory.activeDoctors}')),
              ],
            ),
            const SizedBox(height: AppSpacing.lg),
            Text('RESPONSIBLE PERSON', style: AppTextStyles.labelSm.copyWith(color: muted, letterSpacing: 1)),
            const SizedBox(height: AppSpacing.xs),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(AppSpacing.md),
              decoration: BoxDecoration(
                border: Border.all(color: Theme.of(context).dividerColor),
                borderRadius: BorderRadius.circular(AppRadius.md),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(territory.manager?.name ?? 'No Headquarter head assigned', style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700)),
                  Text('Owner for Headquarter coverage, escalation, and rep coordination.',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                  if (territory.headResolution != null && territory.headResolution!.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(territory.headResolution!, style: AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
                    ),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            Text('ASSIGNED REPS (${reps.length})', style: AppTextStyles.labelSm.copyWith(color: muted, letterSpacing: 1)),
            const SizedBox(height: AppSpacing.xs),
            if (reps.isEmpty)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  border: Border.all(color: Theme.of(context).dividerColor),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Center(child: Text('No reps assigned yet', style: TextStyle(color: muted))),
              )
            else
              for (final rep in reps)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(rep.name, style: AppTextStyles.bodyMd),
                            Text(
                              rep.lastCheckInAt == null ? 'No check-in' : 'Last check-in ${_shortDate.format(rep.lastCheckInAt!)}',
                              style: AppTextStyles.labelSm.copyWith(color: muted),
                            ),
                          ],
                        ),
                      ),
                      PrBadge(rep.isPrimary ? 'Primary' : 'Secondary', tone: rep.isPrimary ? PrBadgeTone.brand : PrBadgeTone.neutral),
                    ],
                  ),
                ),
            if (territory.hasLocation) ...[
              const SizedBox(height: AppSpacing.lg),
              OutlinedButton.icon(
                onPressed: () => _openInMaps(context),
                icon: const Icon(Icons.map_outlined, size: 16),
                label: Text(
                  '${territory.latitude!.toStringAsFixed(5)}, ${territory.longitude!.toStringAsFixed(5)}'
                  '${territory.geofenceRadiusMeters != null ? ' · ${territory.geofenceRadiusMeters}m radius' : ''}',
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _openInMaps(BuildContext context) async {
    final url = Uri.parse('https://maps.google.com/?q=${territory.latitude},${territory.longitude}');
    final ok = await launchUrl(url, mode: LaunchMode.externalApplication);
    if (!ok && context.mounted) {
      showAppSnack(context, "Couldn't open maps app", error: true);
    }
  }

  Widget _statBox(BuildContext context, String label, String value) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      decoration: BoxDecoration(
        border: Border.all(color: Theme.of(context).dividerColor),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        children: [
          Text(value, style: AppTextStyles.headingMd),
          Text(label, style: AppTextStyles.labelSm.copyWith(color: muted)),
        ],
      ),
    );
  }
}

// ── Add/Edit territory sheet ────────────────────────────────────────────

class _TerritoryFormSheet extends ConsumerStatefulWidget {
  const _TerritoryFormSheet({this.existing});
  final Territory? existing;

  @override
  ConsumerState<_TerritoryFormSheet> createState() => _TerritoryFormSheetState();
}

class _TerritoryFormSheetState extends ConsumerState<_TerritoryFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_managerId, _location]);


  late final _name = TextEditingController(text: widget.existing?.name ?? '');
  late final _city = TextEditingController(text: widget.existing?.city ?? '');
  String? _managerId;
  PickedLocation? _location;
  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.existing != null;

  @override
  void initState() {
    super.initState();
    final t = widget.existing;
    _managerId = t?.manager?.id;
    if (t != null && t.hasLocation) {
      _location = PickedLocation(
        latitude: t.latitude!,
        longitude: t.longitude!,
        address: t.addressOrFallback,
        radiusMeters: t.geofenceRadiusMeters ?? PickedLocation.defaultRadius,
      );
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _city.dispose();
    super.dispose();
  }

  bool get _valid => _name.text.trim().isNotEmpty && _city.text.trim().isNotEmpty && _location != null && (_location!.address?.isNotEmpty ?? false);

  bool get _isDirty {
    if (!_isEdit) return true;
    final t = widget.existing!;
    final locationChanged = _location == null
        ? false
        : (_location!.latitude != t.latitude ||
            _location!.longitude != t.longitude ||
            _location!.radiusMeters != (t.geofenceRadiusMeters ?? PickedLocation.defaultRadius) ||
            _location!.address != t.addressOrFallback);
    return _name.text.trim() != t.name ||
        _city.text.trim() != t.city ||
        _managerId != t.manager?.id ||
        locationChanged;
  }

  Future<void> _pickLocation() async {
    final picked = await LocationPickerScreen.show(context, initial: _location);
    if (picked == null || !mounted) return;
    setState(() => _location = picked);
  }

  Future<void> _submit() async {
    if (!_valid) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(territoriesApiProvider);
      final result = _isEdit
          ? await api.update(
              widget.existing!.id,
              name: _name.text.trim(),
              city: _city.text.trim(),
              latitude: _location!.latitude,
              longitude: _location!.longitude,
              geofenceRadiusMeters: _location!.radiusMeters,
              address: _location!.address!,
              managerId: _managerId,
            )
          : await api.create(
              name: _name.text.trim(),
              city: _city.text.trim(),
              latitude: _location!.latitude,
              longitude: _location!.longitude,
              geofenceRadiusMeters: _location!.radiusMeters,
              address: _location!.address!,
              managerId: _managerId,
            );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = _isEdit ? 'Could not save.' : 'Could not create Headquarter.');
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final message = error.response?.data is Map ? (error.response!.data as Map)['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? (_isEdit ? 'Could not save.' : 'Could not create Headquarter.');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final hrmsManaged = widget.existing?.source == 'hrms';
    final users = ref.watch(assignableUsersProvider).valueOrNull ?? const <AssignableUser>[];
    final groupedUsers = <String, List<AssignableUser>>{
      for (final role in assignableRoleOrder) role: users.where((u) => u.role == role).toList(),
    };

    return UnsavedChangesGuard(
        controllers: [_name, _city],
        alsoDirty: () => _extras.isDirty,
        child: Padding(
        padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40, height: 4,
                  margin: const EdgeInsets.only(bottom: AppSpacing.md),
                  decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
                ),
              ),
              Text(_isEdit ? 'Edit Headquarter' : 'Add Headquarter', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.sm),
              Text('Choose the approved Headquarter location using map click, marker drag, search, or current location.',
                  style: AppTextStyles.bodySm.copyWith(color: muted)),
              if (hrmsManaged) ...[
                const SizedBox(height: AppSpacing.sm),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(color: AppColors.brand50, borderRadius: BorderRadius.circular(AppRadius.md)),
                  child: const Text('Name, district and state come from HRMS. Complete the operational map point and geofence here.'),
                ),
              ],
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _name,
                readOnly: hrmsManaged,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(labelText: 'Name'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _city,
                readOnly: hrmsManaged,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(labelText: 'City'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: _managerId,
                decoration: const InputDecoration(labelText: 'Headquarter head'),
                items: [
                  const DropdownMenuItem(value: null, child: Text('— No head assigned —')),
                  for (final role in assignableRoleOrder)
                    if ((groupedUsers[role] ?? const []).isNotEmpty) ...[
                      DropdownMenuItem(
                        enabled: false,
                        value: '__group_$role',
                        child: Text(AssignableUser(id: '', name: '', email: '', role: role).roleLabel,
                            style: AppTextStyles.labelSm.copyWith(color: muted, fontWeight: FontWeight.w700)),
                      ),
                      for (final u in groupedUsers[role]!)
                        DropdownMenuItem(value: u.id, child: Padding(padding: const EdgeInsets.only(left: AppSpacing.sm), child: Text(u.name))),
                    ],
                ],
                onChanged: (v) => (v?.startsWith('__group_') ?? false) ? null : setState(() => _managerId = v),
              ),
              const SizedBox(height: AppSpacing.md),
              Text('Location geofence', style: AppTextStyles.labelSm.copyWith(color: muted)),
              const SizedBox(height: AppSpacing.xs),
              OutlinedButton.icon(
                onPressed: _pickLocation,
                icon: const Icon(Icons.map_outlined, size: 16),
                label: Text(_location == null
                    ? 'Pin location on map'
                    : '${_location!.address} · ${_location!.radiusMeters}m'),
              ),
              if (_location == null)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    _isEdit ? 'Location is required before saving.' : 'Location is required before creating a Headquarter.',
                    style: const TextStyle(color: AppColors.danger, fontSize: 12),
                  ),
                ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              FilledButton.icon(
                onPressed: _saving || !_valid || (_isEdit && !_isDirty) ? null : _submit,
                icon: _saving
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : Icon(_isEdit ? Icons.edit_outlined : Icons.add, size: 16),
                label: Text(_saving
                    ? (_isEdit ? 'Saving…' : 'Creating…')
                    : (_isEdit ? (_isDirty ? 'Save updates' : 'No changes') : 'Create Headquarter')),
              ),
            ],
          ),
        ),
      ),
      );
  }
}

// ── Manage reps sheet ───────────────────────────────────────────────────

class _ManageRepsSheet extends ConsumerStatefulWidget {
  const _ManageRepsSheet({required this.territory});
  final Territory territory;

  @override
  ConsumerState<_ManageRepsSheet> createState() => _ManageRepsSheetState();
}

class _ManageRepsSheetState extends ConsumerState<_ManageRepsSheet> {
  final _assignments = <String, bool>{}; // userId -> isPrimary
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final rep in widget.territory.reps) {
      _assignments[rep.id] = rep.isPrimary;
    }
  }

  void _toggle(String userId, bool checked) {
    setState(() {
      if (checked) {
        _assignments[userId] = false;
      } else {
        _assignments.remove(userId);
      }
    });
  }

  void _setPrimary(String userId) {
    setState(() => _assignments[userId] = true);
  }

  void _makeSecondary(String userId) {
    setState(() => _assignments[userId] = false);
  }

  Future<void> _submit() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final list = [
        for (final entry in _assignments.entries) (repId: entry.key, isPrimary: entry.value),
      ];
      final ok = await ref.read(territoriesApiProvider).setAssignments(widget.territory.id, list);
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Save failed.';
        });
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final message = error.response?.data is Map ? (error.response!.data as Map)['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? 'Save failed.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final users = (ref.watch(assignableUsersProvider).valueOrNull ?? const <AssignableUser>[])
        .where((user) => user.role == 'mr' || user.role == 'manager')
        .toList();
    final selectedCount = _assignments.length;
    final primaryCount = _assignments.values.where((v) => v).length;

    return Padding(
      padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 40, height: 4,
                    margin: const EdgeInsets.only(bottom: AppSpacing.md),
                    decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
                  ),
                ),
                Text('Manage reps · ${widget.territory.name}', style: AppTextStyles.headingLg),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  'Select field users for this Headquarter. Primary means this is that user\'s '
                  'main Headquarter; several users may be Primary here. Headquarter Head is '
                  'configured separately.',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                ),
              ],
            ),
          ),
          if (users.isEmpty)
            Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: Text('No users found in this tenant', style: TextStyle(color: muted)),
            )
          else
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                padding: const EdgeInsets.symmetric(horizontal: 20),
                itemCount: users.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, i) {
                  final user = users[i];
                  final checked = _assignments.containsKey(user.id);
                  final isPrimary = _assignments[user.id] == true;
                  return CheckboxListTile(
                    value: checked,
                    onChanged: (_) => _toggle(user.id, checked),
                    controlAffinity: ListTileControlAffinity.leading,
                    title: Text(user.name),
                    subtitle: Text(user.email, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    secondary: checked
                        ? (isPrimary
                            ? TextButton(
                                onPressed: () => _makeSecondary(user.id),
                                child: const Text('Make secondary'),
                              )
                            : TextButton(
                                onPressed: () => _setPrimary(user.id),
                                child: const Text('Set as primary'),
                              ))
                        : null,
                  );
                },
              ),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, AppSpacing.sm, 20, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  '$selectedCount user${selectedCount == 1 ? '' : 's'} selected'
                  '${primaryCount > 0 ? ' · $primaryCount primary for themselves' : ''}',
                  style: AppTextStyles.labelSm.copyWith(
                    color: primaryCount == 0 && selectedCount > 0 ? AppColors.warning : muted,
                  ),
                ),
                if (_error != null) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
                ],
                const SizedBox(height: AppSpacing.sm),
                FilledButton(
                  onPressed: _saving ? null : _submit,
                  child: Text(_saving ? 'Saving…' : 'Save assignments'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
