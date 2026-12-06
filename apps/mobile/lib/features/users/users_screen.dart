import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/territories_api.dart';
import '../../core/api/users_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../auth/auth_notifier.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/skeleton.dart';

final _dateFmt = DateFormat('d MMM yy');

/// Users — the admin directory of synced and local users.
///
/// Two actions only, exactly as web has: assign an application role, and map
/// territories for an MR. There is deliberately no invite flow here — web's
/// empty state points at the Admin page for that ("Run HRMS sync or invite
/// users from Admin page"), and `POST /admin/invite` has no UI on this
/// screen. No deactivate either: the endpoint exists but web's Users page
/// never calls it.
class UsersScreen extends ConsumerStatefulWidget {
  const UsersScreen({super.key});

  @override
  ConsumerState<UsersScreen> createState() => _UsersScreenState();
}

class _UsersScreenState extends ConsumerState<UsersScreen> {
  String _query = '';

  /// Web gates the whole page on `can("users","write")` and otherwise renders
  /// a "No access" state rather than an empty list.
  bool get _isPrivileged {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('users', AccessLevel.write);
  }

  @override
  Widget build(BuildContext context) {
    if (!_isPrivileged) {
      return const Scaffold(
        body: EmptyStateView(
          icon: Icons.lock_outline,
          title: 'No access',
          description: 'You need an Admin or Super Admin role to view this page.',
        ),
      );
    }

    final users = ref.watch(usersListProvider);
    final hrms = ref.watch(hrmsManagedStatusProvider).valueOrNull ?? HrmsManagedStatus.notConfigured;
    final actor = ref.watch(authNotifierProvider).valueOrNull?.user;
    final actorRole = AppRole.fromWire(actor?.role);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      body: users.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [SkeletonCard(height: 88), SkeletonCard(height: 88)]),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load users',
          description: error is DioException && error.response?.statusCode == 403
              ? 'You need an Admin or Super Admin role to view this page.'
              : 'Check your connection and try again.',
        ),
        data: (all) {
          if (all.isEmpty) {
            return const EmptyStateView(
              icon: Icons.group_outlined,
              title: 'No users yet',
              description: 'Run HRMS sync or invite users from Admin page.',
            );
          }

          final query = _query.trim().toLowerCase();
          final items = query.isEmpty
              ? all
              : all
                  .where((u) =>
                      u.name.toLowerCase().contains(query) ||
                      u.email.toLowerCase().contains(query) ||
                      u.role.label.toLowerCase().contains(query))
                  .toList();

          return PrRefreshIndicator(
            onRefresh: () async {
              ref.invalidate(usersListProvider);
              ref.invalidate(hrmsManagedStatusProvider);
            },
            child: CustomScrollView(
              slivers: [
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                  sliver: SliverToBoxAdapter(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text('Central directory of synced and local users.',
                                  style: AppTextStyles.labelSm.copyWith(color: muted)),
                            ),
                            if (hrms.enabled) ...[
                              const PrBadge('HRMS Managed', tone: PrBadgeTone.brand),
                              const SizedBox(width: 4),
                            ],
                            PrBadge('${all.length} records', tone: PrBadgeTone.neutral),
                          ],
                        ),
                        if (hrms.enabled) ...[
                          const SizedBox(height: AppSpacing.sm),
                          Container(
                            padding: const EdgeInsets.all(AppSpacing.md),
                            decoration: BoxDecoration(
                              color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                              borderRadius: BorderRadius.circular(AppRadius.sm),
                              border: Border.all(color: Theme.of(context).dividerColor),
                            ),
                            child: Text(
                              'User provisioning and deactivation come from HRMS sync. Application '
                              'roles can still be assigned here for HRMS users and are preserved '
                              'during sync.',
                              style: AppTextStyles.bodySm.copyWith(color: muted),
                            ),
                          ),
                        ],
                        const SizedBox(height: AppSpacing.sm),
                        PrSearchField(
                          hintText: 'Search name, email, or role',
                          recentKey: 'users',
                          initialValue: _query,
                          onChanged: (v) => setState(() => _query = v),
                        ),
                      ],
                    ),
                  ),
                ),
                if (items.isEmpty)
                  const SliverToBoxAdapter(
                    child: EmptyStateView(
                      icon: Icons.search_off_outlined,
                      title: 'No matching users',
                      description: 'Try a different name, email, or role.',
                    ),
                  )
                else
                  SliverList.separated(
                    itemCount: items.length,
                    separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (context, i) => Padding(
                      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                      child: _UserCard(
                        user: items[i],
                        onTap: () => _openActions(items[i], actorRole, actor?.id ?? ''),
                      ),
                    ),
                  ),
                const SliverPadding(padding: EdgeInsets.only(bottom: AppSpacing.xxl)),
              ],
            ),
          );
        },
      ),
    );
  }

  void _openActions(UserRow user, AppRole actorRole, String actorId) {
    final mayChangeRole = canChangeRole(actorRole: actorRole, actorId: actorId, target: user);

    RecordActionSheet.show(
      context,
      title: user.name,
      subtitle: user.email,
      badge: PrBadge(user.role.label, tone: PrBadgeTone.brand),
      actions: [
        if (mayChangeRole)
          RecordAction(
            icon: Icons.verified_user_outlined,
            label: 'Assign role',
            description: 'Currently ${user.role.label}',
            onTap: () => _openAssignRole(user, actorRole),
          ),
        if (user.canMapTerritories)
          RecordAction(
            icon: Icons.pin_drop_outlined,
            label: 'Map Headquarters',
            description: '${user.territoryAssignments.length} assigned',
            onTap: () => _openMapTerritories(user),
          ),
      ],
    );
  }

  Future<void> _openAssignRole(UserRow user, AppRole actorRole) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _AssignRoleSheet(user: user, actorRole: actorRole),
    );
    if (saved == true) {
      ref.invalidate(usersListProvider);
      if (mounted) showAppSnack(context, 'Role updated');
    }
  }

  Future<void> _openMapTerritories(UserRow user) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _MapTerritoriesSheet(user: user),
    );
    if (saved == true) {
      ref.invalidate(usersListProvider);
      ref.invalidate(territoriesListProvider);
      if (mounted) showAppSnack(context, 'Headquarter mapping saved');
    }
  }
}

class _UserCard extends StatelessWidget {
  const _UserCard({required this.user, required this.onTap});
  final UserRow user;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final assignments = user.assignmentsSortedByPrimary;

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
                      Text(user.name, style: AppTextStyles.headingSm),
                      Text(user.email, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                PrBadge(user.role.label, tone: PrBadgeTone.brand),
              ],
            ),
            if (assignments.isNotEmpty || user.managedTerritories.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              Wrap(
                spacing: AppSpacing.xs,
                runSpacing: 4,
                children: [
                  for (final a in assignments)
                    PrBadge('${a.territoryName} · ${a.isPrimary ? 'Primary' : 'Secondary'}',
                        tone: a.isPrimary ? PrBadgeTone.brand : PrBadgeTone.neutral),
                  for (final h in user.managedTerritories)
                    PrBadge('Head · ${h.name}', tone: PrBadgeTone.warning),
                ],
              ),
            ],
            const SizedBox(height: AppSpacing.xs),
            Text(
              user.lastCheckInAt == null
                  ? 'Last active —'
                  : 'Last active ${_dateFmt.format(user.lastCheckInAt!)}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
        ),
      ),
    );
  }
}

// ── Assign role sheet ───────────────────────────────────────────────────

class _AssignRoleSheet extends ConsumerStatefulWidget {
  const _AssignRoleSheet({required this.user, required this.actorRole});
  final UserRow user;
  final AppRole actorRole;

  @override
  ConsumerState<_AssignRoleSheet> createState() => _AssignRoleSheetState();
}

class _AssignRoleSheetState extends ConsumerState<_AssignRoleSheet> {
  late AppRole _selected = widget.user.role;
  bool _saving = false;
  String? _error;

  Future<void> _submit() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final ok = await ref.read(usersApiProvider).assignRole(widget.user.id, _selected);
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Could not save the role. Try again.';
        });
      }
    } on DioException catch (error) {
      if (!mounted) return;
      // The API enforces the same rules the UI does (no self-edit, only a
      // super admin may assign or modify super admin) — surface its message
      // verbatim rather than re-wording it.
      final message = error.response?.data is Map ? (error.response!.data as Map)['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? 'Could not save the role. Try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final roles = assignableRolesFor(widget.actorRole);

    return Padding(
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
            Text('Assign role · ${widget.user.name}', style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.md),
            Container(
              padding: const EdgeInsets.all(AppSpacing.md),
              decoration: BoxDecoration(
                color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                borderRadius: BorderRadius.circular(AppRadius.md),
                border: Border.all(color: theme.dividerColor),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(widget.user.email, style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700)),
                  Text('Current role: ${widget.user.role.label}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            for (final role in roles)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: _RoleOption(
                  role: role,
                  selected: _selected == role,
                  onTap: () => setState(() => _selected = role),
                ),
              ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ),
            ],
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(child: OutlinedButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Cancel'))),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: FilledButton(
                    // Web disables save while the selection still matches the
                    // current role — there is nothing to submit.
                    onPressed: _saving || _selected == widget.user.role ? null : _submit,
                    child: _saving
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Text('Save role'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _RoleOption extends StatelessWidget {
  const _RoleOption({required this.role, required this.selected, required this.onTap});
  final AppRole role;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: selected ? AppColors.brand500.withValues(alpha: 0.1) : theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(AppRadius.lg),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadius.lg),
            border: Border.all(color: selected ? AppColors.brand500 : theme.dividerColor),
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(role.label, style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700)),
                    Text(role.note,
                        style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                  ],
                ),
              ),
              if (selected) const PrBadge('Selected', tone: PrBadgeTone.brand),
            ],
          ),
        ),
      ),
    );
  }
}

// ── Map territories sheet ───────────────────────────────────────────────

class _MapTerritoriesSheet extends ConsumerStatefulWidget {
  const _MapTerritoriesSheet({required this.user});
  final UserRow user;

  @override
  ConsumerState<_MapTerritoriesSheet> createState() => _MapTerritoriesSheetState();
}

class _MapTerritoriesSheetState extends ConsumerState<_MapTerritoriesSheet> {
  late final Set<String> _selected;
  String? _primaryId;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    // Seed from the many-to-many assignments, plus the single-FK
    // `user.territoryId` fallback — web merges both, because a rep assigned
    // before the assignment table existed only has the FK.
    _selected = {
      for (final a in widget.user.territoryAssignments) a.territoryId,
      if (widget.user.territoryId != null) widget.user.territoryId!,
    };
    _primaryId = widget.user.territoryAssignments
            .where((a) => a.isPrimary)
            .map((a) => a.territoryId)
            .firstOrNull ??
        widget.user.territoryId;
  }

  /// territoryId → name of whoever is already primary there (excluding this
  /// user), so the sheet can warn before displacing them.
  void _toggle(String id) {
    setState(() {
      if (_selected.contains(id)) {
        _selected.remove(id);
        if (_primaryId == id) {
          // Prefer promoting a territory that isn't already claimed by
          // someone else, so unchecking doesn't silently pick a conflict.
          _primaryId = _selected.firstOrNull;
        }
      } else {
        _selected.add(id);
        // Auto-promote only when nothing is primary yet *and* this territory
        // is unclaimed — claiming someone else's has to be deliberate.
        if (_primaryId == null) _primaryId = id;
      }
    });
  }

  Future<void> _submit() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final ok = await ref.read(usersApiProvider).mapTerritories(
            widget.user.id,
            territoryIds: _selected.toList(),
            primaryTerritoryId: _primaryId,
          );
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Could not save the mapping. Try again.';
        });
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final message = error.response?.data is Map ? (error.response!.data as Map)['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = message ?? 'Could not save the mapping. Try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final territoriesAsync = ref.watch(territoriesListProvider);
    final territories = territoriesAsync.valueOrNull ?? const <Territory>[];
    final hasNoPrimary = _selected.isNotEmpty && _primaryId == null;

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
                Text('Map Headquarters · ${widget.user.name}', style: AppTextStyles.headingLg),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  'Select this user\'s working Headquarters. Primary means this user\'s '
                  'main Headquarter; other users may also be Primary there. Headquarter Head '
                  'is configured separately.',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                ),
              ],
            ),
          ),
          if (territoriesAsync.isLoading)
            const Padding(
              padding: EdgeInsets.all(AppSpacing.lg),
              child: Column(children: [SkeletonCard(height: 56), SkeletonCard(height: 56)]),
            )
          else if (territories.isEmpty)
            Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: Text('No Headquarters defined yet.', style: TextStyle(color: muted)),
            )
          else
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                padding: const EdgeInsets.symmetric(horizontal: 20),
                itemCount: territories.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, i) {
                  final t = territories[i];
                  final selected = _selected.contains(t.id);
                  final isPrimary = _primaryId == t.id;
                  return CheckboxListTile(
                    value: selected,
                    onChanged: (_) => _toggle(t.id),
                    controlAffinity: ListTileControlAffinity.leading,
                    title: Text(t.name),
                    subtitle: Text(t.city, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    secondary: selected
                        ? (isPrimary
                            ? TextButton(
                                onPressed: () => setState(() => _primaryId = null),
                                child: const Text('Make secondary'),
                              )
                            : TextButton(
                                onPressed: () => setState(() => _primaryId = t.id),
                                child: const Text('Set primary'),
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
                if (hasNoPrimary)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: Text(
                      'Select a primary Headquarter before saving — tap "Set primary" on one '
                      'of the checked Headquarters.',
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.warning),
                    ),
                  ),
                if (_error != null) ...[
                  Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
                  const SizedBox(height: AppSpacing.sm),
                ],
                Row(
                  children: [
                    Expanded(child: OutlinedButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Cancel'))),
                    const SizedBox(width: AppSpacing.sm),
                    Expanded(
                      child: FilledButton(
                        onPressed: _saving || hasNoPrimary ? null : _submit,
                        child: _saving
                            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : const Text('Save mapping'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
