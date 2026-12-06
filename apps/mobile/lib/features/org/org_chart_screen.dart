import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/org_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/skeleton.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
final _inrFmt = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

/// Org Chart — Headquarter → Route → Area, with per-unit KPI rollups.
///
/// Web splits the screen into a tree list plus a persistent right-hand
/// inspector panel; that doesn't fit a phone, so tapping a unit opens an
/// action sheet (View rollup / Edit / Delete) instead of a side panel — same
/// substitution this app already makes everywhere else a desktop two-pane
/// layout doesn't translate (Doctors, generic modules).
///
/// There is deliberately no "assign user to unit" action here: web's org
/// page has no such UI either — `POST /org/assign` exists on the API but is
/// unused by any web screen, so building one here would be inventing a
/// feature web doesn't have, not matching it.
class OrgChartScreen extends ConsumerStatefulWidget {
  const OrgChartScreen({super.key});

  @override
  ConsumerState<OrgChartScreen> createState() => _OrgChartScreenState();
}

class _OrgChartScreenState extends ConsumerState<OrgChartScreen> {
  bool get _canManage {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('org', AccessLevel.full);
  }

  @override
  Widget build(BuildContext context) {
    final units = ref.watch(orgTreeProvider);
    final canManage = _canManage;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: canManage
          ? FloatingActionButton.extended(
              onPressed: () => _openAdd(),
              icon: const Icon(Icons.add),
              label: const Text('Add unit'),
            )
          : null,
      body: units.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [SkeletonCard(height: 72), SkeletonCard(height: 72)]),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load the org chart',
          description: error is DioException && error.response?.statusCode == 403
              ? 'Your role does not have access to the org chart.'
              : 'Check your connection and try again.',
        ),
        data: (orgTree) {
          final all = orgTree.units;
          if (all.isEmpty && orgTree.unmappedCount == 0) {
            return EmptyStateView(
              icon: Icons.hub_outlined,
              title: 'No org units yet',
              description: 'Add an HQ to start building your hierarchy.',
              action: canManage
                  ? FilledButton.icon(onPressed: _openAdd, icon: const Icon(Icons.add), label: const Text('Add unit'))
                  : null,
            );
          }
          final tree = flattenOrgTree(all);
          final typeCounts = <OrgUnitType, int>{
            for (final t in orgUnitTypeOrder) t: all.where((u) => u.type == t).length,
          };

          return PrRefreshIndicator(
            onRefresh: () async => _refresh(),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xxl),
              children: [
                ResponsiveGrid(
                  minItemWidth: 130,
                  children: [
                    for (final type in orgUnitTypeOrder)
                      KpiMetricCard(
                        title: type.label,
                        value: '${typeCounts[type] ?? 0}',
                        icon: type.icon,
                        accentColor: AppColors.brand500,
                      ),
                  ],
                ),
                if (orgTree.integrityWarnings.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.md),
                  Container(
                    padding: const EdgeInsets.all(AppSpacing.md),
                    decoration: BoxDecoration(
                      color: AppColors.warning.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(AppRadius.md),
                      border: Border.all(
                        color: AppColors.warning.withValues(alpha: 0.35),
                      ),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.account_tree_outlined,
                          color: AppColors.warning,
                        ),
                        const SizedBox(width: AppSpacing.md),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                'Hierarchy needs administrator attention',
                                style: AppTextStyles.bodyLg,
                              ),
                              const SizedBox(height: AppSpacing.xs),
                              for (final warning in orgTree.integrityWarnings)
                                Text(warning, style: AppTextStyles.bodySm),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: AppSpacing.md),
                Text('Units · ${tree.length}', style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                  letterSpacing: 1,
                )),
                const SizedBox(height: AppSpacing.sm),
                for (final node in tree) ...[
                  _OrgUnitRow(
                    node: node,
                    // The tree used to stop at `area`, so an area's coverage --
                    // and an area covering nothing -- was invisible on the one
                    // screen that should show it.
                    territoryCount: orgTree.subtreeTerritories(node.unit.id),
                    barren: node.unit.type == OrgUnitType.area &&
                        (orgTree.territoriesByUnit[node.unit.id] ?? const []).isEmpty,
                    canManage: canManage,
                    onTap: () => _openActions(node.unit, canManage),
                  ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }

  void _refresh() {
    ref.invalidate(orgTreeProvider);
    // The flat list feeds the parent pickers and the territories screen, so it
    // has to move with the tree or a freshly mapped territory shows twice.
    ref.invalidate(orgUnitsProvider);
  }

  /// Map territories onto an area, or lift them off one with a null [orgUnitId].
  // ignore: unused_element -- retained for the one-release legacy API window.
  Future<void> _mapTerritories(List<String> territoryIds, String? orgUnitId) async {
    try {
      final updated = await ref
          .read(orgApiProvider)
          .assignTerritories(territoryIds: territoryIds, orgUnitId: orgUnitId);
      if (!mounted) return;
      _refresh();
      showAppSnack(
        context,
        orgUnitId == null
            ? 'Removed from the area.'
            : updated == 1
                ? 'Headquarter mapped.'
                : '$updated Headquarters mapped.',
      );
    } catch (error) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
    }
  }

  void _openActions(OrgUnit unit, bool canManage) {
    RecordActionSheet.show(
      context,
      title: unit.name,
      subtitle: [
        unit.type.label,
        '${unit.memberCount} member${unit.memberCount == 1 ? '' : 's'}',
        if (unit.headName != null) unit.headName!,
      ].join(' · '),
      badge: PrBadge(unit.type.label, tone: PrBadgeTone.brand),
      actions: [
        RecordAction(
          icon: Icons.query_stats_outlined,
          label: 'View KPI rollup',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => _RollupSheet(unit: unit),
          ),
        ),
        if (canManage && unit.type != OrgUnitType.hq) ...[
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit unit',
            onTap: () => _openEdit(unit),
          ),
          RecordAction(
            icon: Icons.delete_outline_rounded,
            label: 'Delete unit',
            destructive: true,
            onTap: () => _confirmDelete(unit),
          ),
        ],
      ],
    );
  }

  Future<void> _openAdd() async {
    // showAdaptiveSheet, not a hand-rolled showModalBottomSheet. The helper
    // adds the 92%-height constraint this call was missing, and switches to a
    // centred dialog at >=600px — without it a form sheet stretched edge to
    // edge across a tablet, which is what "not displayed properly" meant.
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const _UnitFormSheet(),
    );
    if (saved == true) _refresh();
  }

  Future<void> _openEdit(OrgUnit unit) async {
    final result = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => _UnitFormSheet(existing: unit),
    );
    if (result == true) _refresh();
  }

  Future<void> _confirmDelete(OrgUnit unit) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Delete "${unit.name}"?'),
        content: Container(
          padding: const EdgeInsets.all(AppSpacing.sm),
          decoration: BoxDecoration(
            color: AppColors.danger.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(AppRadius.sm),
          ),
          child: Text(
            'Deleting ${unit.name} will permanently remove all its sub-units '
            'its child Areas and their member assignments. This cannot be undone.',
            style: const TextStyle(fontSize: 12),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    try {
      await ref.read(orgApiProvider).delete(unit.id);
      if (!mounted) return;
      showAppSnack(context, 'Unit deleted');
      _refresh();
    } on DioException catch (error) {
      if (!mounted) return;
      // The API's 409 message (unit has children/members) is surfaced
      // verbatim, matching web's toast passthrough rather than a bespoke
      // client-side rewording.
      final message = error.response?.data is Map ? (error.response!.data as Map)['message']?.toString() : null;
      showAppSnack(context, message ?? 'Delete failed. Please try again.', error: true);
    }
  }
}

class _OrgUnitRow extends StatelessWidget {
  const _OrgUnitRow({
    required this.node,
    required this.territoryCount,
    required this.barren,
    required this.canManage,
    required this.onTap,
  });
  final OrgUnitNode node;

  /// Territories on this unit and everything under it.
  final int territoryCount;

  /// An area covering no territory: the other half of an unfinished map, where
  /// nothing is orphaned but nothing is covered either.
  final bool barren;
  final bool canManage;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final unit = node.unit;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: EdgeInsets.only(left: node.depth * 16.0, bottom: AppSpacing.xs),
      child: Material(
        color: Theme.of(context).colorScheme.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadius.md),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
            child: Row(
              children: [
                Icon(unit.type.icon, size: 16, color: muted),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          PrBadge(unit.type.label, tone: PrBadgeTone.brand),
                          const SizedBox(width: AppSpacing.xs),
                          Expanded(
                            child: Text(unit.name, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis),
                          ),
                          if (barren) ...[
                            const SizedBox(width: AppSpacing.xs),
                            const PrBadge('No Headquarter', tone: PrBadgeTone.warning),
                          ],
                        ],
                      ),
                      if (unit.headName != null)
                        Text(unit.headName!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (territoryCount > 0) ...[
                      Icon(Icons.signpost_outlined, size: 13, color: muted),
                      const SizedBox(width: 2),
                      Text('$territoryCount', style: AppTextStyles.labelSm.copyWith(color: muted)),
                      const SizedBox(width: AppSpacing.sm),
                    ],
                    Icon(Icons.groups_2_outlined, size: 13, color: muted),
                    const SizedBox(width: 2),
                    Text('${unit.memberCount}', style: AppTextStyles.labelSm.copyWith(color: muted)),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A territory hanging off an area.
///
/// Deliberately quieter than a unit row: a territory is what the structure exists
/// to carry, not another level of it, so an area's coverage reads at a glance
/// without the levels losing their shape.
// ignore: unused_element -- retained for the one-release legacy API window.
class _TerritoryRow extends StatelessWidget {
  const _TerritoryRow({
    required this.territory,
    required this.depth,
    required this.canManage,
    required this.onRemove,
  });

  final OrgTreeTerritory territory;
  final int depth;
  final bool canManage;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    return Padding(
      padding: EdgeInsets.only(left: depth * 16.0, bottom: AppSpacing.xs),
      child: Container(
        padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.md, vertical: AppSpacing.sm),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: theme.dividerColor),
        ),
        child: Row(
          children: [
            Icon(Icons.signpost_outlined, size: 15, color: muted),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Text.rich(
                TextSpan(
                  text: territory.name,
                  style: AppTextStyles.bodySm,
                  children: [
                    TextSpan(
                      text: '   ${territory.city}',
                      style: AppTextStyles.labelSm.copyWith(color: muted),
                    ),
                  ],
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ),
            Icon(Icons.groups_2_outlined, size: 13, color: muted),
            const SizedBox(width: 2),
            Text('${territory.repCount}',
                style: AppTextStyles.labelSm.copyWith(color: muted)),
            if (canManage)
              IconButton(
                visualDensity: VisualDensity.compact,
                iconSize: 16,
                tooltip: 'Remove from this area',
                onPressed: onRemove,
                icon: const Icon(Icons.close),
              ),
          ],
        ),
      ),
    );
  }
}

/// How much of the field the structure actually reaches.
///
/// A count of units says how much hierarchy exists and nothing about whether it
/// touches the ground. This is the number that matters and it appeared nowhere:
/// an unmapped territory shows on no screen, and quietly returns zero rows for
/// any legacy report scoped to an organisation unit.
// ignore: unused_element -- retained for the one-release legacy API window.
class _CoverageCard extends StatelessWidget {
  const _CoverageCard({required this.tree});
  final OrgTree tree;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final incomplete = tree.unmappedCount > 0;
    final tone = incomplete ? AppColors.warning : AppColors.success;
    final n = tree.unmappedCount;
    final empty = tree.emptyAreas;

    final message = incomplete
        ? '$n ${n == 1 ? 'Headquarter is' : 'Headquarters are'} linked to no Area, so '
            'they are invisible to legacy organisation rollups.'
        : empty > 0
            ? 'Every Headquarter is mapped. $empty ${empty == 1 ? 'Area covers' : 'Areas cover'} '
                'none yet.'
            : 'Every Headquarter is mapped, and every Area covers at least one.';

    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: tone.withValues(alpha: 0.35)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            incomplete ? Icons.warning_amber_rounded : Icons.signpost_outlined,
            size: 20,
            color: tone,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Headquarters mapped ${tree.mapped} / ${tree.total}',
                    style: AppTextStyles.bodyLg),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  message,
                  style: AppTextStyles.bodySm
                      .copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The territories the hierarchy cannot see, and the shortest honest way to fix it.
///
/// Each row carries the server's proposal and the reason for it, so confirming is
/// a decision rather than a click: a wrong mapping files a territory's reps,
/// samples and reports under the wrong route, which is far more expensive to
/// discover later than to read now. "Map all suggested" only ever applies rows
/// that *have* a proposal — the ambiguous ones stay visible, because a bulk
/// action that guessed at the leftovers is how a plausible mismapping gets
/// accepted with nobody looking at it.
class _UnmappedCard extends StatefulWidget {
  const _UnmappedCard({
    required this.tree,
    required this.canManage,
    required this.onMap,
  });

  final OrgTree tree;
  final bool canManage;
  final Future<void> Function(List<String> territoryIds, String? orgUnitId) onMap;

  @override
  State<_UnmappedCard> createState() => _UnmappedCardState();
}

class _UnmappedCardState extends State<_UnmappedCard> {
  final _choice = <String, String>{};
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _seed();
  }

  @override
  void didUpdateWidget(_UnmappedCard old) {
    super.didUpdateWidget(old);
    if (old.tree != widget.tree) _seed();
  }

  /// Pre-fill from the suggestions, so the common case is one tap and every
  /// pre-filled value is on screen with its reason beside it.
  void _seed() {
    _choice.clear();
    for (final t in widget.tree.unmapped) {
      final suggested = widget.tree.suggestions[t.id]?.areaId;
      if (suggested != null) _choice[t.id] = suggested;
    }
  }

  Future<void> _run(List<String> ids, String? areaId) async {
    setState(() => _busy = true);
    try {
      await widget.onMap(ids, areaId);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _applyAllSuggested() async {
    // Grouped by area for the retired compatibility mapping tool.
    // two areas, so this is a couple of calls rather than one per row.
    final byArea = <String, List<String>>{};
    for (final t in widget.tree.unmapped) {
      final areaId = widget.tree.suggestions[t.id]?.areaId;
      if (areaId != null) (byArea[areaId] ??= []).add(t.id);
    }
    for (final entry in byArea.entries) {
      await _run(entry.value, entry.key);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tree = widget.tree;
    final suggestedCount =
        tree.unmapped.where((t) => tree.suggestions.containsKey(t.id)).length;

    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text('Not on the tree · ${tree.unmappedCount}',
                    style: AppTextStyles.headingSm),
              ),
              if (widget.canManage && suggestedCount > 0)
                TextButton.icon(
                  onPressed: _busy ? null : _applyAllSuggested,
                  icon: const Icon(Icons.auto_fix_high, size: 16),
                  label: Text('Map $suggestedCount'),
                ),
            ],
          ),
          Text(
            'These Headquarters are linked to no Area. Their visits and reps still '
            'work, but they roll up to nothing.',
            style: AppTextStyles.bodySm
                .copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.md),
          if (tree.areas.isEmpty)
            Text(
              'There are no Area units yet. Add an Area under a Route first — '
              'Headquarters can only be mapped to Areas.',
              style: AppTextStyles.bodySm.copyWith(color: AppColors.warning),
            )
          else
            for (final t in tree.unmapped) ...[
              _unmappedRow(theme, t),
              const SizedBox(height: AppSpacing.md),
            ],
        ],
      ),
    );
  }

  Widget _unmappedRow(ThemeData theme, OrgTreeTerritory t) {
    final suggestion = widget.tree.suggestions[t.id];
    final selected = _choice[t.id];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Icon(Icons.signpost_outlined,
                size: 15, color: theme.colorScheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Text(t.name,
                  style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600),
                  overflow: TextOverflow.ellipsis),
            ),
            Text('${t.city} · ${t.repCount} rep${t.repCount == 1 ? '' : 's'}',
                style: AppTextStyles.labelSm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant)),
          ],
        ),
        const SizedBox(height: AppSpacing.xs),
        if (suggestion != null)
          Row(
            children: [
              PrBadge(suggestion.label, tone: PrBadgeTone.info),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(suggestion.reason,
                    style: AppTextStyles.labelSm
                        .copyWith(color: theme.colorScheme.onSurfaceVariant)),
              ),
            ],
          )
        else
          Text('No obvious match — choose the area.',
              style: AppTextStyles.labelSm
                  .copyWith(color: theme.colorScheme.onSurfaceVariant)),
        if (widget.canManage) ...[
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  initialValue: selected,
                  isExpanded: true,
                  decoration:
                      const InputDecoration(labelText: 'Area', isDense: true),
                  items: [
                    for (final a in widget.tree.areas)
                      DropdownMenuItem(
                        value: a.id,
                        child: Text(a.name, overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: _busy ? null : (v) => setState(() => _choice[t.id] = v ?? ''),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              FilledButton(
                onPressed: _busy || selected == null || selected.isEmpty
                    ? null
                    : () => _run([t.id], selected),
                child: const Text('Map'),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _RollupSheet extends ConsumerWidget {
  const _RollupSheet({required this.unit});
  final OrgUnit unit;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rollup = ref.watch(orgRollupProvider(unit.id));
    final theme = Theme.of(context);

    Widget cell(String label, String value, {bool money = false}) => Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            border: Border.all(color: theme.dividerColor),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label.toUpperCase(), style: AppTextStyles.labelSm.copyWith(
                color: theme.colorScheme.onSurfaceVariant, letterSpacing: 1, fontSize: 10,
              )),
              const SizedBox(height: 4),
              Row(
                children: [
                  if (money) const Icon(Icons.trending_up, size: 14, color: AppColors.success),
                  if (money) const SizedBox(width: 4),
                  Text(value, style: AppTextStyles.headingMd),
                ],
              ),
            ],
          ),
        );

    return Padding(
      padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40, height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            Row(
              children: [
                PrBadge(unit.type.label, tone: PrBadgeTone.brand),
                const SizedBox(width: AppSpacing.sm),
                Expanded(child: Text(unit.name, style: AppTextStyles.headingLg, overflow: TextOverflow.ellipsis)),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            rollup.when(
              loading: () => const SkeletonCard(height: 160),
              error: (_, __) => const Padding(
                padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                child: Text('Could not load the KPI rollup.'),
              ),
              data: (r) => GridView.count(
                crossAxisCount: 2,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: AppSpacing.sm,
                crossAxisSpacing: AppSpacing.sm,
                childAspectRatio: 1.8,
                children: [
                  cell('Reps', '${r.reps}'),
                  cell('Headquarters', '${r.territories}'),
                  cell('Visits (MTD)', '${r.visits}'),
                  cell('DCRs (MTD)', '${r.dcrs}'),
                  cell('Primary ₹', _inrFmt.format(r.primarySales.round()), money: true),
                  cell('Secondary ₹', _inrFmt.format(r.secondarySales.round()), money: true),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ── Add/Edit unit sheet ─────────────────────────────────────────────────

class _UnitFormSheet extends ConsumerStatefulWidget {
  const _UnitFormSheet({this.existing});
  final OrgUnit? existing;

  @override
  ConsumerState<_UnitFormSheet> createState() => _UnitFormSheetState();
}

class _UnitFormSheetState extends ConsumerState<_UnitFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_type, _parentId]);


  late final _name = TextEditingController(text: widget.existing?.name ?? '');
  late OrgUnitType _type = widget.existing?.type ?? OrgUnitType.zone;
  String? _parentId;
  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.existing != null;

  @override
  void initState() {
    super.initState();
    _parentId = widget.existing?.parentId;
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  bool get _isDirty {
    if (!_isEdit) return true;
    final u = widget.existing!;
    return _name.text.trim() != u.name || _type != u.type || (_parentId) != u.parentId;
  }

  void _onTypeChanged(OrgUnitType type) {
    setState(() {
      _type = type;
      // Web clears the parent when the type changes, since the eligible
      // parent set is type-dependent and a stale selection could become
      // invalid.
      _parentId = null;
    });
  }

  Future<void> _pickParent(List<OrgUnit> allUnits) async {
    final eligible = allUnits.where((u) => _type.parentTypeWires.contains(u.type.wire) && u.id != widget.existing?.id).toList();
    // The sheet pops '' for an explicit "None" choice and a real (non-empty)
    // cuid for a picked unit; a bare dismiss (swipe-away) resolves the future
    // with plain `null` from showModalBottomSheet, which must mean "no
    // change" rather than "clear the parent" — those are different actions.
    final picked = await showModalBottomSheet<String>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _ParentPickerSheet(
        parentTypeLabel: _type.parentTypes.map((t) => t.label).join(' / '),
        eligible: eligible,
      ),
    );
    if (picked == null) return;
    setState(() => _parentId = picked.isEmpty ? null : picked);
  }

  Future<void> _submit() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(orgApiProvider);
      final result = _isEdit
          ? await api.update(widget.existing!.id, name: _name.text.trim(), type: _type, parentId: () => _parentId)
          : await api.create(name: _name.text.trim(), type: _type, parentId: _parentId);
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = _isEdit ? 'Could not save.' : 'Could not create unit.');
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final message = error.response?.data is Map ? (error.response!.data as Map)['message']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? (_isEdit ? 'Could not save.' : 'Could not create unit.');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final allUnits = ref.watch(orgUnitsProvider).valueOrNull ?? const <OrgUnit>[];
    final parentName = _parentId == null ? null : allUnits.where((u) => u.id == _parentId).firstOrNull?.name;
    final hasParentType = _type.parentTypeWires.isNotEmpty;

    return UnsavedChangesGuard(
        controllers: [_name],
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
              Text(_isEdit ? 'Edit unit' : 'Add org unit', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              if (!_isEdit) ...[
                Text('Type', style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                const SizedBox(height: AppSpacing.xs),
                GridView.count(
                  crossAxisCount: 2,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  mainAxisSpacing: AppSpacing.sm,
                  crossAxisSpacing: AppSpacing.sm,
                  childAspectRatio: 2.4,
                  children: [
                    for (final type in orgUnitTypeOrder.where((type) => type != OrgUnitType.hq))
                      _TypeChip(type: type, selected: _type == type, onTap: () => _onTypeChanged(type)),
                  ],
                ),
                const SizedBox(height: AppSpacing.md),
              ] else
                DropdownButtonFormField<OrgUnitType>(
                  initialValue: _type,
                  decoration: const InputDecoration(labelText: 'Type'),
                  items: [DropdownMenuItem(value: _type, child: Text(_type.label))],
                  onChanged: (v) => v == null ? null : _onTypeChanged(v),
                ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _name,
                autofocus: !_isEdit,
                textCapitalization: TextCapitalization.words,
                decoration: InputDecoration(labelText: 'Name *', hintText: _type.namePlaceholder),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              if (!hasParentType)
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(
                    color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Text('HQ is always root — no parent needed',
                      style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                )
              else
                InkWell(
                  onTap: () => _pickParent(allUnits),
                  child: InputDecorator(
                    decoration: InputDecoration(labelText: 'Parent (${_type.parentTypes.map((t) => t.label).join(' / ')})'),
                    child: Text(parentName ?? '— None (unassigned) —',
                        style: AppTextStyles.bodyMd.copyWith(
                          color: parentName == null ? theme.colorScheme.onSurfaceVariant : null,
                        )),
                  ),
                ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              FilledButton(
                onPressed: _saving || _name.text.trim().isEmpty || (_isEdit && !_isDirty) ? null : _submit,
                child: _saving
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : Text(_isEdit ? (_isDirty ? 'Save changes' : 'No changes') : 'Create unit'),
              ),
            ],
          ),
        ),
      ),
      );
  }
}

class _TypeChip extends StatelessWidget {
  const _TypeChip({required this.type, required this.selected, required this.onTap});
  final OrgUnitType type;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: selected ? AppColors.brand500.withValues(alpha: 0.1) : theme.colorScheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.md),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadius.md),
            border: Border.all(color: selected ? AppColors.brand500 : theme.dividerColor),
          ),
          child: Row(
            children: [
              Icon(type.icon, size: 16, color: selected ? AppColors.brand500 : theme.colorScheme.onSurfaceVariant),
              const SizedBox(width: AppSpacing.xs),
              Expanded(
                child: Text(type.label,
                    style: AppTextStyles.labelMd.copyWith(
                      color: selected ? AppColors.brand500 : null,
                      fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                    )),
              ),
              if (type.parentTypeWires.isNotEmpty)
                Text('under ${type.parentTypes.first.label}',
                    style: AppTextStyles.labelSm.copyWith(fontSize: 9, color: theme.colorScheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}

class _ParentPickerSheet extends StatefulWidget {
  const _ParentPickerSheet({required this.parentTypeLabel, required this.eligible});
  final String parentTypeLabel;
  final List<OrgUnit> eligible;

  @override
  State<_ParentPickerSheet> createState() => _ParentPickerSheetState();
}

class _ParentPickerSheetState extends State<_ParentPickerSheet> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final query = _query.trim().toLowerCase();
    final filtered = query.isEmpty
        ? widget.eligible
        : widget.eligible.where((u) => u.name.toLowerCase().contains(query)).toList();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.9,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Search ${widget.parentTypeLabel}…', style: AppTextStyles.headingLg),
                  const SizedBox(height: AppSpacing.md),
                  TextField(
                    decoration: const InputDecoration(hintText: 'Search', prefixIcon: Icon(Icons.search)),
                    onChanged: (v) => setState(() => _query = v),
                  ),
                ],
              ),
            ),
            if (widget.eligible.isEmpty)
              Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: Text('No ${widget.parentTypeLabel} units exist yet — add one first.',
                    style: const TextStyle(color: AppColors.danger)),
              )
            else
              Expanded(
                child: ListView(
                  controller: controller,
                  padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
                  children: [
                    ListTile(
                      title: const Text('— None (unassigned) —', style: TextStyle(color: AppColors.textMutedLight)),
                      onTap: () => Navigator.of(context).pop(''),
                    ),
                    if (filtered.isEmpty && query.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.all(AppSpacing.md),
                        child: Text('No matches', style: TextStyle(color: muted)),
                      )
                    else
                      for (final unit in filtered)
                        ListTile(
                          leading: Icon(unit.type.icon, size: 16, color: muted),
                          title: Text(unit.name),
                          trailing: Text('(${unit.type.label})', style: AppTextStyles.labelSm.copyWith(color: muted)),
                          onTap: () => Navigator.of(context).pop(unit.id),
                        ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
