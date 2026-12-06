import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/hrms_api.dart';
import '../../core/db/entity_cache.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../tracking/rep_day_screen.dart';
import '../../features/auth/auth_notifier.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/premium_surface.dart';
import '../../shared/widgets/skeleton.dart';

enum _TeamView { orgChart, directory }

class TeamScreen extends ConsumerStatefulWidget {
  const TeamScreen({super.key});

  @override
  ConsumerState<TeamScreen> createState() => _TeamScreenState();
}

class _TeamScreenState extends ConsumerState<TeamScreen> {
  HrmsEmployeesResponse? _data;
  HrmsEmployeesResponse? _orgData;
  ApiFailure? _error;
  bool _loading = true;
  bool _refreshing = false;
  bool _notConfigured = false;
  bool _usingCache = false;
  _TeamView _view = _TeamView.orgChart;
  String _query = '';
  String _role = 'all';
  int _searchVersion = 0;
  final Set<String> _collapsedNodes = <String>{};

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _refreshing = _data != null;
      _loading = _data == null;
      _error = null;
      _notConfigured = false;
    });

    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) {
      if (mounted) {
        setState(() {
          _loading = false;
          _refreshing = false;
          _error = const ApiFailure(
              ApiFailureKind.authentication, 'Sign in to view the team');
        });
      }
      return;
    }

    if (_data == null) {
      try {
        final cached =
            await (await ref.read(entityCacheProvider.future)).readModule(
          tenantId: user.tenantId,
          module: 'team',
        );
        if ((cached.items.isNotEmpty || cached.lastUpdated != null) &&
            mounted) {
          setState(() {
            final first = cached.items.firstOrNull;
            _data = first != null && first['employees'] is List
                ? HrmsEmployeesResponse.fromJson(first)
                : HrmsEmployeesResponse(
                    employees: cached.items.map(HrmsEmployee.fromJson).toList(),
                    provider: 'Cached reporting hierarchy',
                    lastSyncAt: cached.lastUpdated,
                    stale: true,
                  );
            _usingCache = true;
            _loading = false;
          });
        }
      } catch (_) {
        // A cache failure must not prevent a live refresh.
      }
    }

    try {
      final response = await ref.read(hrmsApiProvider).fetchEmployees();
      HrmsEmployeesResponse? companyOrg;
      try {
        companyOrg = await ref.read(hrmsApiProvider).fetchCompanyOrg();
      } catch (_) {
        // The scoped directory remains a safe fallback during a rolling API deploy.
      }
      await (await ref.read(entityCacheProvider.future)).replaceModule(
        tenantId: user.tenantId,
        module: 'team',
        entityType: 'team_directory_snapshot',
        items: [response.toJson()],
      );
      if (!mounted) return;
      setState(() {
        _data = response;
        _orgData = companyOrg;
        _usingCache = false;
        _loading = false;
        _refreshing = false;
        _error = null;
      });
    } on HrmsNotConfiguredException {
      if (!mounted) return;
      setState(() {
        _data = null;
        _notConfigured = true;
        _usingCache = false;
        _loading = false;
        _refreshing = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = ApiFailure.from(error);
        _usingCache = _data != null;
        _loading = false;
        _refreshing = false;
      });
    }
  }

  List<HrmsEmployee> get _employees => _data?.employees ?? const [];
  List<HrmsEmployee> get _orgEmployees => _orgData?.employees ?? _employees;

  List<String> get _roles {
    final roles = _employees
        .expand((employee) => employee.roles)
        .toSet()
        .toList()
      ..sort();
    return ['all', ...roles];
  }

  List<HrmsEmployee> get _filtered {
    final needle = _query.trim().toLowerCase();
    final result = _employees.where((employee) {
      final roleMatches = _role == 'all' || employee.roles.contains(_role);
      if (!roleMatches) return false;
      if (needle.isEmpty) return true;
      return employee.name.toLowerCase().contains(needle) ||
          employee.email.toLowerCase().contains(needle) ||
          (employee.designation ?? '').toLowerCase().contains(needle) ||
          (employee.reportingManagerName ?? '').toLowerCase().contains(needle);
    }).toList();
    result.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    return result;
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const _TeamSkeleton();
    if (_notConfigured) {
      return _NotConfigured(onSettings: _showWebSettingsNotice);
    }
    if (_data == null && _error != null) {
      return PrErrorView(
        title: 'Could not load employees',
        message: _error!.userMessage,
        onRetry: _load,
      );
    }

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      body: PrRefreshIndicator(
        onRefresh: _load,
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            SliverToBoxAdapter(child: _summary()),
            if (_view == _TeamView.orgChart)
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                sliver: _orgSliver(),
              )
            else
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                sliver: _directorySliver(),
              ),
          ],
        ),
      ),
    );
  }

  Widget _summary() {
    final data = _data!;
    final active = _employees.where((employee) => employee.isActive).length;
    final managers = _employees
        .where(
          (employee) => employee.roles
              .any((role) => role.toLowerCase().contains('manager')),
        )
        .length;
    final hierarchyProblems = _employees
        .where((employee) =>
            employee.relationshipStatus == 'missing_manager' ||
            employee.relationshipStatus == 'cycle')
        .length;
    final syncText = data.lastSyncAt == null
        ? 'Synchronization time unavailable'
        : 'Last synced ${DateFormat('d MMM, h:mm a').format(data.lastSyncAt!)}';

    return AdaptivePage(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PremiumPanel(
            child: Row(
              children: [
                Container(
                  width: 42,
                  height: 42,
                  decoration: BoxDecoration(
                    color: AppColors.brand500.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: const Icon(Icons.account_tree_outlined,
                      color: AppColors.brand600),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${data.provider} organisation chart',
                          style: AppTextStyles.headingMd),
                      const SizedBox(height: 2),
                      Text(syncText,
                          style: AppTextStyles.labelSm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant)),
                    ],
                  ),
                ),
                if (_usingCache)
                  const Padding(
                    padding: EdgeInsets.only(right: AppSpacing.sm),
                    child: StatusBadge('Cached', tone: StatusTone.warning),
                  ),
                IconButton.filledTonal(
                  tooltip: 'Refresh team',
                  onPressed: _refreshing ? null : _load,
                  icon: _refreshing
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.refresh_rounded),
                ),
                IconButton(
                  tooltip: 'HRMS settings',
                  onPressed: _showWebSettingsNotice,
                  icon: const Icon(Icons.settings_outlined),
                ),
              ],
            ),
          ),
          if (data.stale) ...[
            const SizedBox(height: AppSpacing.sm),
            const _StaleNotice(
              message:
                  'The reporting hierarchy is older than 48 hours. Run an HRMS employee sync before relying on recent reporting changes.',
            ),
          ],
          if (data.syncRequired) ...[
            const SizedBox(height: AppSpacing.sm),
            const _StaleNotice(
              message:
                  'HRMS is connected but the employee hierarchy has not been synchronized. Run Sync employees now in web Integration settings.',
            ),
          ],
          if (hierarchyProblems > 0) ...[
            const SizedBox(height: AppSpacing.sm),
            _StaleNotice(
              message:
                  '$hierarchyProblems reporting ${hierarchyProblems == 1 ? 'relationship needs' : 'relationships need'} administrator correction.',
            ),
          ],
          for (final warning in data.hierarchyWarnings) ...[
            const SizedBox(height: AppSpacing.sm),
            _StaleNotice(message: warning),
          ],
          if (_error != null && _data != null) ...[
            const SizedBox(height: AppSpacing.sm),
            _StaleNotice(message: _error!.userMessage),
          ],
          const SizedBox(height: AppSpacing.md),
          ResponsiveGrid(
            minItemWidth: 150,
            maxColumns: 4,
            children: [
              MetricTile(
                  label: 'Total employees',
                  value: '${_employees.length}',
                  icon: Icons.groups_outlined),
              MetricTile(
                  label: 'Active',
                  value: '$active',
                  icon: Icons.check_circle_outline,
                  tone: AppColors.success),
              MetricTile(
                  label: 'Managers',
                  value: '$managers',
                  icon: Icons.supervisor_account_outlined,
                  tone: AppColors.warning),
              MetricTile(
                  label: 'Roles',
                  value: '${_roles.length - 1}',
                  icon: Icons.layers_outlined,
                  tone: AppColors.sales500),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          SegmentedButton<_TeamView>(
            segments: const [
              ButtonSegment(
                  value: _TeamView.orgChart,
                  icon: Icon(Icons.account_tree_outlined),
                  label: Text('Org Chart')),
              ButtonSegment(
                  value: _TeamView.directory,
                  icon: Icon(Icons.grid_view_outlined),
                  label: Text('Directory')),
            ],
            selected: {_view},
            onSelectionChanged: (selection) =>
                setState(() => _view = selection.first),
          ),
          if (_view == _TeamView.directory) ...[
            const SizedBox(height: AppSpacing.md),
            PrSearchField(
              key: ValueKey(_searchVersion),
              hintText: 'Search name, email, designation or manager',
              recentKey: 'team_directory',
              onChanged: (value) => setState(() => _query = value),
            ),
            const SizedBox(height: AppSpacing.sm),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final role in _roles) ...[
                    FilterChip(
                      label:
                          Text(role == 'all' ? 'All roles' : _titleCase(role)),
                      selected: _role == role,
                      onSelected: (_) => setState(() => _role = role),
                    ),
                    const SizedBox(width: AppSpacing.sm),
                  ],
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text(
                '${_filtered.length} of ${_employees.length} employees',
                style: AppTextStyles.labelSm.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
            ),
          ],
          const SizedBox(height: AppSpacing.md),
        ],
      ),
    );
  }

  Widget _orgSliver() {
    if (_orgEmployees.isEmpty) {
      return SliverToBoxAdapter(
        child: EmptyStateView(
          icon: Icons.groups_outlined,
          title: 'No reports assigned',
          description:
              'Assign local reporting managers or run an HRMS employee synchronization, then refresh.',
          action: OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh),
              label: const Text('Refresh')),
        ),
      );
    }
    final allRows =
        _flattenHierarchy(_orgEmployees, _orgData?.hierarchyRows ?? const []);
    final byId = {for (final row in allRows) row.employee.id: row};
    final children = <String?, List<_HierarchyRow>>{};
    for (final row in allRows) {
      // The API deliberately emits depth-zero fallback rows for cyclic or
      // disconnected relationships. Keep those visible as independent roots.
      final parentId = row.depth > 0 &&
              row.parentUserId != null &&
              byId.containsKey(row.parentUserId)
          ? row.parentUserId
          : null;
      children.putIfAbsent(parentId, () => <_HierarchyRow>[]).add(row);
    }
    for (final rows in children.values) {
      rows.sort((a, b) => a.employee.name
          .toLowerCase()
          .compareTo(b.employee.name.toLowerCase()));
    }
    final roots = children[null] ?? const <_HierarchyRow>[];
    final managerIds = allRows
        .where((row) => (children[row.employee.id]?.isNotEmpty ?? false))
        .map((row) => row.employee.id)
        .toSet();

    late Widget Function(_HierarchyRow row) buildBranch;
    buildBranch = (_HierarchyRow row) {
      final reports = children[row.employee.id] ?? const <_HierarchyRow>[];
      final expanded =
          reports.isNotEmpty && !_collapsedNodes.contains(row.employee.id);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _OrgEmployeeRow(
            employee: row.employee,
            directReportCount: reports.length,
            expanded: expanded,
            onToggle: reports.isEmpty
                ? null
                : () => setState(() {
                      if (!_collapsedNodes.add(row.employee.id)) {
                        _collapsedNodes.remove(row.employee.id);
                      }
                    }),
            onTap: () => _showEmployee(row.employee),
          ),
          if (expanded)
            Container(
              margin: const EdgeInsets.only(left: AppSpacing.lg),
              padding:
                  const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, 0, 0),
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(
                    color: Theme.of(context)
                        .colorScheme
                        .outlineVariant
                        .withValues(alpha: 0.9),
                    width: 1.5,
                  ),
                ),
              ),
              child: Column(
                children: [
                  for (var index = 0; index < reports.length; index++) ...[
                    Stack(
                      clipBehavior: Clip.none,
                      children: [
                        Positioned(
                          left: -AppSpacing.md,
                          top: 34,
                          width: AppSpacing.md,
                          child: Divider(
                            height: 1,
                            thickness: 1.5,
                            color: Theme.of(context).colorScheme.outlineVariant,
                          ),
                        ),
                        buildBranch(reports[index]),
                      ],
                    ),
                    if (index < reports.length - 1)
                      const SizedBox(height: AppSpacing.sm),
                  ],
                ],
              ),
            ),
        ],
      );
    };

    return SliverToBoxAdapter(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              color: Theme.of(context).colorScheme.surfaceContainerLowest,
              borderRadius: BorderRadius.circular(AppRadius.lg),
              border: Border.all(
                  color: Theme.of(context).colorScheme.outlineVariant),
            ),
            child: Row(
              children: [
                const Icon(Icons.account_tree_outlined,
                    size: 20, color: AppColors.brand600),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Reporting hierarchy',
                          style: AppTextStyles.headingSm),
                      Text('Tap an employee for details',
                          style: AppTextStyles.labelSm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant)),
                    ],
                  ),
                ),
                PopupMenuButton<String>(
                  tooltip: 'Hierarchy display options',
                  onSelected: (value) => setState(() {
                    if (value == 'expand') {
                      _collapsedNodes.clear();
                    } else {
                      _collapsedNodes
                        ..clear()
                        ..addAll(managerIds);
                    }
                  }),
                  itemBuilder: (context) => [
                    const PopupMenuItem(
                        value: 'expand', child: Text('Expand all')),
                    const PopupMenuItem(
                        value: 'collapse', child: Text('Collapse all')),
                  ],
                  icon: const Icon(Icons.more_horiz_rounded),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          for (var index = 0; index < roots.length; index++) ...[
            buildBranch(roots[index]),
            if (index < roots.length - 1)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                child: Divider(),
              ),
          ],
          if (roots.isEmpty)
            EmptyStateView(
              icon: Icons.account_tree_outlined,
              title: 'Hierarchy needs attention',
              description:
                  'Refresh after correcting disconnected reporting relationships.',
              action: OutlinedButton.icon(
                  onPressed: _load,
                  icon: const Icon(Icons.refresh),
                  label: const Text('Refresh')),
            ),
        ],
      ),
    );
  }

  Widget _directorySliver() {
    final employees = _filtered;
    if (employees.isEmpty) {
      return SliverToBoxAdapter(
        child: EmptyStateView(
          icon: Icons.person_search_outlined,
          title: 'No employees match your search',
          description:
              'Try another name, email, designation, manager, or role.',
          action: OutlinedButton(
            onPressed: () => setState(() {
              _query = '';
              _role = 'all';
              _searchVersion++;
            }),
            child: const Text('Clear filters'),
          ),
        ),
      );
    }
    return SliverLayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.crossAxisExtent;
        final columns = width >= 1100
            ? 4
            : width >= 760
                ? 3
                : width >= 520
                    ? 2
                    : 1;
        return SliverGrid.builder(
          itemCount: employees.length,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: columns,
            mainAxisSpacing: AppSpacing.md,
            crossAxisSpacing: AppSpacing.md,
            mainAxisExtent: 246,
          ),
          itemBuilder: (context, index) => _EmployeeCard(
            employee: employees[index],
            onTap: () => _showEmployee(employees[index]),
          ),
        );
      },
    );
  }

  void _showEmployee(HrmsEmployee employee) {
    final directReports = (_view == _TeamView.orgChart ? _orgEmployees : _employees)
        .where((candidate) => candidate.reportingManagerId == employee.id)
        .toList()
      ..sort((a, b) => a.name.compareTo(b.name));
    showAdaptiveSheet<void>(
      context: context,
      maxWidth: 760,
      builder: (_) =>
          _EmployeeDetails(employee: employee, directReports: directReports),
    );
  }

  void _showWebSettingsNotice() {
    showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        icon: const Icon(Icons.admin_panel_settings_outlined),
        title: const Text('HRMS settings are web-only'),
        content: const Text(
          'Connection, field mapping, and synchronization settings are managed in the web application. '
          'The mobile Team screen uses the same live employee data.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Close'))
        ],
      ),
    );
  }
}

class _HierarchyRow {
  const _HierarchyRow(
      this.employee, this.depth, this.directReportCount, this.parentUserId);
  final HrmsEmployee employee;
  final int depth;
  final int directReportCount;
  final String? parentUserId;
}

List<_HierarchyRow> _flattenHierarchy(
  List<HrmsEmployee> employees,
  List<HrmsHierarchyRow> normalized,
) {
  final byId = {for (final employee in employees) employee.id: employee};
  if (normalized.isNotEmpty) {
    final rows = <_HierarchyRow>[];
    for (final row in normalized) {
      final employee = byId[row.userId];
      if (employee == null) continue;
      rows.add(_HierarchyRow(employee, row.depth.clamp(0, 64),
          row.directReportCount, row.parentUserId));
    }
    if (rows.isNotEmpty) return rows;
  }
  final children = <String, List<HrmsEmployee>>{};
  for (final employee in employees) {
    final managerId = employee.reportingManagerId;
    if (managerId != null && byId.containsKey(managerId)) {
      children.putIfAbsent(managerId, () => []).add(employee);
    }
  }
  for (final values in children.values) {
    values.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
  }
  final roots = employees
      .where((employee) =>
          employee.reportingManagerId == null ||
          !byId.containsKey(employee.reportingManagerId))
      .toList()
    ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
  final result = <_HierarchyRow>[];
  final visited = <String>{};

  void visit(HrmsEmployee employee, int depth) {
    if (!visited.add(employee.id)) return;
    final reports = children[employee.id] ?? const <HrmsEmployee>[];
    result.add(_HierarchyRow(
        employee, depth, reports.length, employee.reportingManagerId));
    for (final report in reports) {
      visit(report, depth + 1);
    }
  }

  for (final root in roots) {
    visit(root, 0);
  }
  for (final employee in employees) {
    if (!visited.contains(employee.id)) visit(employee, 0);
  }
  return result;
}

class _OrgEmployeeRow extends StatelessWidget {
  const _OrgEmployeeRow({
    required this.employee,
    required this.directReportCount,
    required this.expanded,
    required this.onToggle,
    required this.onTap,
  });

  final HrmsEmployee employee;
  final int directReportCount;
  final bool expanded;
  final VoidCallback? onToggle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return PrCard(
      onTap: onTap,
      accentColor: employee.isActive ? AppColors.brand500 : AppColors.borderMed,
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Row(
        children: [
          _Avatar(employee: employee, size: 40),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                        child: Text(employee.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.headingSm)),
                    const SizedBox(width: AppSpacing.sm),
                    _Status(employee.status),
                  ],
                ),
                Text(employee.designation ?? 'Team member',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.labelSm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant)),
                if (employee.roles.isNotEmpty)
                  Text(employee.roles.map(_titleCase).join(', '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelSm
                          .copyWith(color: AppColors.brand600)),
                if (directReportCount > 0)
                  Text(
                      '$directReportCount direct ${directReportCount == 1 ? 'report' : 'reports'}',
                      style: AppTextStyles.labelSm.copyWith(
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant)),
              ],
            ),
          ),
          if (onToggle != null)
            IconButton(
              tooltip: expanded ? 'Collapse reports' : 'Expand reports',
              onPressed: onToggle,
              icon: Icon(expanded
                  ? Icons.keyboard_arrow_up_rounded
                  : Icons.keyboard_arrow_down_rounded),
            )
          else
            const Icon(Icons.chevron_right_rounded),
        ],
      ),
    );
  }
}

class _EmployeeCard extends StatelessWidget {
  const _EmployeeCard({required this.employee, required this.onTap});
  final HrmsEmployee employee;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return PrCard(
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              _Avatar(employee: employee, size: 42),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(employee.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.headingSm),
                    if (employee.designation != null)
                      Text(employee.designation!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.labelSm.copyWith(color: muted)),
                  ],
                ),
              ),
              _Status(employee.status),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          _ContactLine(icon: Icons.mail_outline, value: employee.email),
          if (employee.phone != null) ...[
            const SizedBox(height: AppSpacing.xs),
            _ContactLine(icon: Icons.phone_outlined, value: employee.phone!),
          ],
          if (employee.reportingManagerName != null) ...[
            const SizedBox(height: AppSpacing.xs),
            _ContactLine(
                icon: Icons.arrow_upward_rounded,
                value: 'Reports to ${employee.reportingManagerName}'),
          ],
          const Spacer(),
          if (employee.roles.isNotEmpty)
            Wrap(
              spacing: AppSpacing.xs,
              runSpacing: AppSpacing.xs,
              children: employee.roles
                  .map((role) =>
                      StatusBadge(_titleCase(role), tone: StatusTone.info))
                  .toList(),
            ),
          if (employee.privileges.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Divider(height: 1, color: Theme.of(context).dividerColor),
            const SizedBox(height: AppSpacing.sm),
            Text(
              '${employee.privileges.length} modules'
              '${employee.fullAccessCount > 0 ? ' - ${employee.fullAccessCount} full' : ''}'
              '${employee.editAccessCount > 0 ? ' - ${employee.editAccessCount} edit' : ''}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
        ],
      ),
    );
  }
}

class _EmployeeDetails extends StatelessWidget {
  const _EmployeeDetails({required this.employee, required this.directReports});
  final HrmsEmployee employee;
  final List<HrmsEmployee> directReports;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _Avatar(employee: employee, size: 52),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(employee.name, style: AppTextStyles.headingLg),
                      if (employee.designation != null)
                        Text(employee.designation!,
                            style: AppTextStyles.bodyMd.copyWith(
                                color: Theme.of(context)
                                    .colorScheme
                                    .onSurfaceVariant)),
                    ],
                  ),
                ),
                _Status(employee.status),
                IconButton(
                    tooltip: 'Close',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: const Icon(Icons.close)),
              ],
            ),
            // A manager could list the team but never open anyone's day —
            // the only route into a rep's route history was the live map,
            // which is useless for a rep who is not currently transmitting.
            if (employee.isLinked) ...[
              const SizedBox(height: AppSpacing.lg),
              Consumer(
                builder: (context, ref, _) {
                  final permissions =
                      ref.watch(permissionsProvider).valueOrNull ??
                          const PermissionState();
                  // Gated on the manager's team map permission, so a rep
                  // browsing the roster does not get a drill-in.
                  if (!permissions.can('live')) return const SizedBox.shrink();
                  return OutlinedButton.icon(
                    onPressed: () {
                      final navigator = Navigator.of(context);
                      navigator.pop();
                      navigator.push<void>(
                        MaterialPageRoute(
                          builder: (_) => RepDayScreen(
                            repId: employee.userId!,
                            repName: employee.name,
                          ),
                        ),
                      );
                    },
                    icon: const Icon(Icons.route_outlined, size: 18),
                    label: const Text('View day'),
                  );
                },
              ),
            ],
            const SizedBox(height: AppSpacing.xl),
            PremiumPanel(
              child: ResponsiveGrid(
                minItemWidth: 220,
                maxColumns: 2,
                children: [
                  _Detail(label: 'Email', value: employee.email),
                  _Detail(
                      label: 'Phone', value: employee.phone ?? 'Not provided'),
                  _Detail(
                      label: 'Designation',
                      value: employee.designation ?? 'Not provided'),
                  _Detail(label: 'Status', value: _titleCase(employee.status)),
                  _Detail(
                      label: 'Reports to',
                      value: employee.reportingManagerName ??
                          'No reporting manager'),
                  _Detail(
                      label: 'Manager email',
                      value: employee.reportingManagerEmail ?? 'Not provided'),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            const Text('Roles', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.sm),
            employee.roles.isEmpty
                ? Text('No roles assigned',
                    style: AppTextStyles.bodyMd.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant))
                : Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: employee.roles
                        .map((role) => StatusBadge(_titleCase(role),
                            tone: StatusTone.info))
                        .toList()),
            const SizedBox(height: AppSpacing.lg),
            const Text('Privileges', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.sm),
            if (employee.privileges.isEmpty)
              Text('No module privileges reported by HRMS',
                  style: AppTextStyles.bodyMd.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant))
            else
              PremiumPanel(
                padding: EdgeInsets.zero,
                child: Column(
                  children: [
                    for (var index = 0;
                        index < employee.privileges.length;
                        index++) ...[
                      if (index > 0)
                        Divider(
                            height: 1, color: Theme.of(context).dividerColor),
                      ListTile(
                        leading: const Icon(Icons.shield_outlined),
                        title:
                            Text(_titleCase(employee.privileges[index].module)),
                        trailing: StatusBadge(
                            _titleCase(employee.privileges[index].access),
                            tone:
                                _accessTone(employee.privileges[index].access)),
                      ),
                    ],
                  ],
                ),
              ),
            const SizedBox(height: AppSpacing.lg),
            const Text('Direct reports', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.sm),
            if (directReports.isEmpty)
              Text('No direct reports',
                  style: AppTextStyles.bodyMd.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant))
            else
              PremiumPanel(
                padding: EdgeInsets.zero,
                child: Column(
                  children: [
                    for (var index = 0;
                        index < directReports.length;
                        index++) ...[
                      if (index > 0)
                        Divider(
                            height: 1, color: Theme.of(context).dividerColor),
                      ListTile(
                        leading:
                            _Avatar(employee: directReports[index], size: 34),
                        title: Text(directReports[index].name),
                        subtitle: directReports[index].designation == null
                            ? null
                            : Text(directReports[index].designation!),
                      ),
                    ],
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _Detail extends StatelessWidget {
  const _Detail({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label,
                style: AppTextStyles.labelSm.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: AppSpacing.xs),
            SelectableText(value,
                style:
                    AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
          ],
        ),
      );
}

class _Avatar extends StatelessWidget {
  const _Avatar({required this.employee, required this.size});
  final HrmsEmployee employee;
  final double size;

  @override
  Widget build(BuildContext context) {
    final initials = employee.name
        .trim()
        .split(RegExp(r'\s+'))
        .where((part) => part.isNotEmpty)
        .take(2)
        .map((part) => part[0].toUpperCase())
        .join();
    final colors = <Color>[
      AppColors.info,
      AppColors.danger,
      AppColors.success,
      AppColors.warning,
      AppColors.sales500,
      AppColors.brand600,
    ];
    final seed = employee.name.isEmpty ? 0 : employee.name.codeUnitAt(0);
    return Semantics(
      label: '${employee.name} avatar',
      child: CircleAvatar(
        radius: size / 2,
        backgroundColor: colors[seed % colors.length],
        child: Text(initials.isEmpty ? '?' : initials,
            style: TextStyle(
                color: Colors.white,
                fontWeight: FontWeight.w700,
                fontSize: size * 0.34)),
      ),
    );
  }
}

class _Status extends StatelessWidget {
  const _Status(this.status);
  final String status;

  @override
  Widget build(BuildContext context) => StatusBadge(
        _titleCase(status),
        tone: status.toLowerCase() == 'active'
            ? StatusTone.success
            : StatusTone.danger,
      );
}

class _ContactLine extends StatelessWidget {
  const _ContactLine({required this.icon, required this.value});
  final IconData icon;
  final String value;

  @override
  Widget build(BuildContext context) => Row(
        children: [
          Icon(icon,
              size: 15, color: Theme.of(context).colorScheme.onSurfaceVariant),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
              child: Text(value,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant))),
        ],
      );
}

class _StaleNotice extends StatelessWidget {
  const _StaleNotice({required this.message});
  final String message;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          color: AppColors.warning.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Row(
          children: [
            const Icon(Icons.cloud_off_outlined, color: AppColors.warning),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
                child: Text('$message Showing the last synchronized team.',
                    style: AppTextStyles.labelSm)),
          ],
        ),
      );
}

class _NotConfigured extends StatelessWidget {
  const _NotConfigured({required this.onSettings});
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) => EmptyStateView(
        icon: Icons.domain_disabled_outlined,
        title: 'HRMS not connected',
        description:
            'Connect the tenant HR system on the web to view the organisation chart and employee directory.',
        action: OutlinedButton.icon(
            onPressed: onSettings,
            icon: const Icon(Icons.settings_outlined),
            label: const Text('HRMS settings')),
      );
}

class _TeamSkeleton extends StatelessWidget {
  const _TeamSkeleton();

  @override
  Widget build(BuildContext context) => ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.only(top: AppSpacing.md),
        children: const [
          SkeletonCard(height: 74),
          SkeletonCard(height: 112),
          SkeletonCard(height: 64),
          SkeletonCard(height: 84),
          SkeletonCard(height: 84),
          SkeletonCard(height: 84),
        ],
      );
}

StatusTone _accessTone(String access) => switch (access.toLowerCase()) {
      'full' => StatusTone.success,
      'edit' || 'write' => StatusTone.info,
      'read' || 'view' => StatusTone.neutral,
      _ => StatusTone.danger,
    };

String _titleCase(String value) => value
    .replaceAll('_', ' ')
    .replaceAll('-', ' ')
    .trim()
    .split(RegExp(r'\s+'))
    .where((part) => part.isNotEmpty)
    .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
    .join(' ');
