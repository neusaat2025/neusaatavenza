import 'dart:convert';
import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:intl/intl.dart';
import '../../core/rbac/permissions.dart';
import '../companion/employee_hero.dart';
import 'employee_dashboard.dart';
import 'leadership_dashboard.dart';
import 'reference_panels.dart';
import 'sales_dashboard.dart';
import '../../core/api/cached_screen_read.dart';
import '../../core/api/dashboard_api.dart';
import '../../core/db/sync_notifier.dart';
import '../auth/auth_notifier.dart';
import '../companion/avi_dashboard_header.dart';
import '../field_day/field_day_status_card.dart';
import 'dashboard_screen.dart';

typedef DashboardJson = Map<String, dynamic>;
final _dashboardRefreshTick = StateProvider<int>((ref) => 0);
DashboardJson dashboardMap(dynamic value) =>
    value is Map ? Map<String, dynamic>.from(value) : {};
List<DashboardJson> dashboardRows(dynamic value) => value is List
    ? value.whereType<Map>().map((v) => Map<String, dynamic>.from(v)).toList()
    : [];
String dashboardNumber(dynamic value, {bool money = false}) => value is num
    ? '${money ? '₹' : ''}${value == value.roundToDouble() ? value.toInt() : value.toStringAsFixed(1)}'
    : 'Unavailable';
String dashboardChange(dynamic raw) {
  final value = dashboardMap(raw);
  if (value.isEmpty) return 'Comparison unavailable';
  final change = value['change'] as num? ?? 0;
  final percent = value['percent'];
  return percent == null
      ? '${change >= 0 ? '+' : ''}$change · No previous baseline'
      : '${(percent as num) >= 0 ? '+' : ''}$percent% vs comparable period';
}

final roleDashboardProvider = FutureProvider.autoDispose
    .family<DashboardJson, ({String kind, String query})>((ref, args) async {
  if (kDebugMode) debugPrint('[Dashboard] load ${args.kind}');
  ref.onDispose(() {
    if (kDebugMode) debugPrint('[Dashboard] dispose ${args.kind}');
  });
  final user = ref.read(authNotifierProvider).valueOrNull?.user;
  final owner =
      '${user?.tenantId}.${user?.id}.${user?.accessScopeRevision}.${args.query}';
  return cachedScreenRead(ref,
      path: '/dashboard/v2/${args.kind}',
      query: dashboardMap(jsonDecode(args.query))..remove('_owner'),
      module: 'dashboard',
      stablePermissions: true,
      sharedRequestKey: args.query,
      preferNetwork: ref.state.hasValue,
      decode: (raw) => preserveEmployeeSections(
          dashboardMap(raw), ref.state.valueOrNull ?? {}, owner),
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s));
});

class RoleDashboardScreen extends ConsumerStatefulWidget {
  const RoleDashboardScreen({super.key, required this.fallback});
  final Widget fallback;
  @override
  ConsumerState<RoleDashboardScreen> createState() =>
      _RoleDashboardScreenState();
}

class _RoleDashboardScreenState extends ConsumerState<RoleDashboardScreen>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  Timer? _refreshTimer;
  final _refreshReasons = <String>{};
  final _activeQueries = <({String kind, String query})>{};
  void _refresh(String reason) {
    if (!mounted || ModalRoute.of(context)?.isCurrent == false) {
      return;
    }
    _refreshReasons.add(reason);
    if (_refreshTimer != null) return;
    _refreshTimer = Timer(const Duration(milliseconds: 250), () {
      _refreshTimer = null;
      final reasons = _refreshReasons.toList()..sort();
      _refreshReasons.clear();
      if (!mounted || ModalRoute.of(context)?.isCurrent == false) return;
      if (kDebugMode) {
        debugPrint(
            '[Dashboard] refresh reasons=${reasons.join(',')} active=${_activeQueries.length}');
      }
      for (final args in _activeQueries) {
        if (!ref.read(roleDashboardProvider(args)).isLoading) {
          ref.invalidate(roleDashboardProvider(args));
        }
      }
      ref.read(_dashboardRefreshTick.notifier).state++;
      ref.invalidate(_personalAttendanceProvider);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh('resume');
  }

  Map<String, String> _filters = {};
  String? _identity;
  String _group = '', _search = '';
  int _page = 1;
  bool _ready = false;
  String get _view => _filters['view'] ?? 'self';
  Map<String, String> get _requestFilters => Map<String, String>.of(_filters)
    ..removeWhere((key, _) => const {
          'workspace',
          'panel',
          'salesType',
          'sort',
          'group',
          'search',
          'page'
        }.contains(key));
  String _query(Map<String, dynamic> values) {
    final access = ref.read(permissionsProvider).valueOrNull;
    final entries = access?.permissions.entries.toList() ?? [];
    entries.sort((a, b) => a.key.compareTo(b.key));
    return jsonEncode({
      ...values,
      '_owner':
          '$_identity:${access?.workspace}:${entries.map((e) => '${e.key}:${e.value.name}').join(',')}'
    });
  }

  String _key(String identity) => 'dashboard.v2.filters.$identity';
  Future<void> _restore(String identity, String defaultView) async {
    final prefs = await SharedPreferences.getInstance();
    if (!mounted || _identity != identity) return;
    Map<String, String> values = {};
    try {
      final raw = prefs.getString(_key(identity));
      if (raw != null) values = Map<String, String>.from(jsonDecode(raw));
    } catch (_) {/* Old preferences are optional. */}
    setState(() {
      _filters = {
        'view': defaultView,
        'period': 'month',
        'section': 'operations',
        ...values
      };
      _ready = true;
    });
  }

  void _update(Map<String, String> values, {bool reset = false}) {
    setState(() {
      _filters = reset ? values : {..._filters, ...values};
      _filters.removeWhere((k, v) => v.isEmpty);
      _page = 1;
      if (reset) {
        _group = '';
        _search = '';
      }
    });
    final identity = _identity, saved = jsonEncode(_filters);
    if (identity != null) {
      SharedPreferences.getInstance()
          .then((p) => p.setString(_key(identity), saved));
    }
  }

  void _open(String path) {
    context.push(path).then((_) => _refresh('route-return'));
  }

  Widget _panel(String title, List<Widget> children) => Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
          padding: const EdgeInsets.all(16),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(title, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            ...children
          ])));
  Widget _select(String label, String key, List<DashboardJson> options,
      {Map<String, String> clear = const {}, VoidCallback? changed}) {
    final value = _filters[key];
    return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: DropdownButtonFormField<String>(
            key: ValueKey(
                '$key:$value:${options.map((o) => o['id']).join(',')}'),
            initialValue: options.any((o) => o['id'] == value) ? value : '',
            isExpanded: true,
            decoration: InputDecoration(labelText: label),
            items: [
              const DropdownMenuItem(value: '', child: Text('All')),
              ...options.map((o) => DropdownMenuItem(
                  value: o['id'].toString(),
                  child: Text(o['name'].toString(),
                      overflow: TextOverflow.ellipsis)))
            ],
            onChanged: (v) {
              _update({key: v ?? '', ...clear});
              changed?.call();
            }));
  }

  Future<void> _dates() async {
    final now = DateTime.now();
    final picked = await showDateRangePicker(
        context: context,
        firstDate: DateTime(now.year - 5),
        lastDate: now,
        helpText: 'Choose up to 12 months');
    if (picked == null || !mounted) return;
    if (picked.end.difference(picked.start).inDays > 365) {
      ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Choose a range of up to 12 months.')));
      return;
    }
    _update({
      'period': 'custom',
      'from': picked.start.toIso8601String().substring(0, 10),
      'to': picked.end.toIso8601String().substring(0, 10)
    });
  }

  @override
  Widget build(BuildContext context) {
    _activeQueries.clear();
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    if (user == null || !user.roleDashboardEnabled) return widget.fallback;
    ref.listen(syncNotifierProvider.select((s) => s.lastSync),
        (previous, next) {
      if (previous != next && next != null) _refresh('sync');
    });
    final pending = ref.watch(syncNotifierProvider.select((s) => s.pending));
    final identity = '${user.tenantId}.${user.id}.${user.accessScopeRevision}';
    final defaultView = user.isAdmin
        ? 'organisation'
        : user.role == 'manager'
            ? 'team'
            : 'self';
    if (_identity != identity) {
      _identity = identity;
      _ready = false;
      _group = '';
      _search = '';
      _page = 1;
      _filters = {
        'view': defaultView,
        'period': 'month',
        'section': 'operations'
      };
      Future.microtask(() => _restore(identity, defaultView));
    }
    if (!_ready) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    final overviewArgs = (kind: 'overview', query: _query({'view': _view}));
    _activeQueries.add(overviewArgs);
    final overview = ref.watch(roleDashboardProvider(overviewArgs));
    return overview.when(
      skipLoadingOnRefresh: true,
      skipLoadingOnReload: true,
      loading: () =>
          const Scaffold(body: Center(child: CircularProgressIndicator())),
      error: (error, stack) => Scaffold(
          body: SafeArea(
              child: _panel('Dashboard unavailable', const [
        Text(
            'Your connection or access may have changed. Loading resumes automatically when available.')
      ]))),
      data: (o) {
        if (o['enabled'] != true) return widget.fallback;
        final performanceArgs = (
          kind: 'performance',
          query: _query({..._requestFilters, 'section': 'operations'})
        );
        final performance = ref.watch(roleDashboardProvider(performanceArgs));
        _activeQueries.add(performanceArgs);
        final p = performance.valueOrNull, today = dashboardMap(o['today']);
        final accessForSales = ref.watch(permissionsProvider).valueOrNull;
        final salesVisible = (accessForSales?.can('orders') == true ||
                accessForSales?.can('secondary_orders') == true) &&
            (_view == 'organisation'
                ? (_filters['workspace'] ?? 'business') == 'business'
                : _filters['panel'] == 'sales');
        final salesContent = salesVisible ? _salesView(o) : null;
        final person = dashboardMap(o['identity']),
            workforce = dashboardRows(today['workforce']);
        final hour = DateTime.now().hour;
        final greeting =
            'Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}';
        final displayName = (person['name'] ?? user.name).toString();
        final firstName = displayName.trim().split(RegExp(r'\s+')).first;
        final subtitle = [
          [person['designation'], user.designation]
                  .where((v) => v != null && v.toString().trim().isNotEmpty)
                  .firstOrNull ??
              const {
                'mr': 'Medical Representative',
                'manager': 'Manager',
                'admin': 'Administrator',
                'super_admin': 'Super Administrator'
              }[user.role] ??
              user.role,
          person['departmentName'] ?? user.departmentName
        ]
            .where(
                (value) => value != null && value.toString().trim().isNotEmpty)
            .join(' · ');
        if (_view == 'self') {
          final access = ref.watch(permissionsProvider).valueOrNull;
          bool? can(String module) =>
              access?.loaded == true ? access!.can(module) : null;
          final date = DateTime.tryParse('${today['date']}') ?? DateTime.now();
          final footer =
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (const {'office', 'meeting', 'training', 'travel'}
                .contains(workforce.firstOrNull?['workType']))
              const _ExistingNonFieldAction()
            else if (can('my_day') != false)
              const FieldDayStatusCard(compact: true),
            EmployeeToday(overview: o, open: _open, pending: pending),
            if ((user.role != 'mr' ||
                    GoRouterState.of(context).uri.path != '/dashboard') &&
                dashboardRows(o['actions'])
                    .any((a) => a['path'] == '/visits/new'))
              Align(
                  alignment: Alignment.centerLeft,
                  child: FilledButton.icon(
                      onPressed: () => _open('/visits/new'),
                      icon: const Icon(Icons.add_location_alt_outlined),
                      label: const Text('Log visit'))),
          ]);
          final dateLabel = DateFormat('EEEE, d MMMM').format(date);
          return Scaffold(
              body: SafeArea(
                  child: EmployeeDashboard(
            key: ValueKey(identity),
            overview: o,
            performance: p,
            filters: _filters,
            loading: performance.isLoading,
            failed: performance.hasError,
            permissions: {
              'primaryOrders': can('orders'),
              'secondaryOrders': can('secondary_orders'),
              'calls': can('visits'),
              'reach': can('visits'),
              'coverage': access?.loaded == true
                  ? access!.can('coverage') && access.can('visits')
                  : null,
              'dcr': can('dcr'),
              'callTarget': access?.loaded == true
                  ? access!.can('targets') && access.can('visits')
                  : null,
              'salesTarget': access?.loaded == true
                  ? access!.can('sales_targets') &&
                      access.can('secondary_orders')
                  : null,
              'sales': access?.loaded == true
                  ? access!.can('orders') || access.can('secondary_orders')
                  : null,
              'engagement': access?.loaded == true
                  ? access!.can('detailing') || access.can('rcpa')
                  : null,
            },
            salesContent: salesContent,
            onPanel: (panel) => _update({'panel': panel}),
            onSales: (type) => _update({
              'panel': 'sales',
              'salesType': type,
              'sort': 'name',
              'page': '1'
            }),
            hero: AviDashboardHeader(
                rich: true,
                identity: subtitle,
                date: dateLabel,
                fallback: EmployeeHero(
                    greeting: '$greeting, $firstName',
                    identity: subtitle,
                    date: dateLabel,
                    footer: footer),
                companionFooter: footer),
            switcher: (o['views'] as List? ?? []).length > 1
                ? _viewSwitcher(o)
                : null,
            open: _open,
            onPeriod: (value) =>
                value == 'custom' ? _dates() : _update({'period': value}),
            onFilters: _employeeCoverageFilters,
            secondary: (section) => _EmployeeSecondary(filters: {
              ..._requestFilters,
              '_owner': _query({}),
              'section': section
            }),
          )));
        }
        return _leadership(o, p, performance, identity, greeting, firstName,
            subtitle, salesContent);
      },
    );
  }

  void _employeeCoverageFilters() {
    showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        builder: (sheetContext) => StatefulBuilder(
            builder: (context, updateSheet) =>
                Consumer(builder: (context, sheetRef, _) {
                  final args = (
                    kind: 'performance',
                    query: _query({..._requestFilters, 'section': 'operations'})
                  );
                  final options = dashboardMap(sheetRef
                      .watch(roleDashboardProvider(args))
                      .valueOrNull?['options']);
                  return SafeArea(
                      child: Padding(
                          padding: const EdgeInsets.all(20),
                          child: SingleChildScrollView(
                              child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                ListTile(
                                    contentPadding: EdgeInsets.zero,
                                    title:
                                        const Text('Client coverage filters'),
                                    subtitle: const Text(
                                        'Only coverage changes. Calls, targets and reports keep their selected period.'),
                                    trailing: IconButton(
                                        tooltip: 'Close',
                                        icon: const Icon(Icons.close),
                                        onPressed: () =>
                                            Navigator.pop(sheetContext))),
                                _select('Headquarter', 'territoryId',
                                    dashboardRows(options['headquarters']),
                                    clear: const {'routeId': '', 'areaId': ''},
                                    changed: () => updateSheet(() {})),
                                _select('Route', 'routeId',
                                    dashboardRows(options['routes']),
                                    clear: const {'areaId': ''},
                                    changed: () => updateSheet(() {})),
                                _select('Area', 'areaId',
                                    dashboardRows(options['areas']),
                                    changed: () => updateSheet(() {})),
                                _select(
                                    'Client type',
                                    'clientType',
                                    [
                                      for (final type in [
                                        'doctor',
                                        'chemist',
                                        'stockist',
                                        'farm'
                                      ])
                                        if (sheetRef
                                                .watch(permissionsProvider)
                                                .valueOrNull
                                                ?.can('${type}s') ==
                                            true)
                                          {'id': type, 'name': type}
                                    ],
                                    clear: const {'category': ''},
                                    changed: () => updateSheet(() {})),
                                if ((_filters['clientType'] == null ||
                                        _filters['clientType'] == 'doctor') &&
                                    sheetRef
                                            .watch(permissionsProvider)
                                            .valueOrNull
                                            ?.can('doctors') ==
                                        true)
                                  _select(
                                      'Doctor Category',
                                      'category',
                                      [
                                        for (final category in ['A', 'B', 'C'])
                                          {'id': category, 'name': category}
                                      ],
                                      changed: () => updateSheet(() {})),
                                TextButton(
                                    onPressed: () {
                                      _update({
                                        'territoryId': '',
                                        'routeId': '',
                                        'areaId': '',
                                        'clientType': '',
                                        'category': ''
                                      });
                                      Navigator.pop(sheetContext);
                                    },
                                    child:
                                        const Text('Clear coverage filters')),
                              ]))));
                })));
  }

  Widget _viewSwitcher(DashboardJson overview) => DashboardViewSwitcher(
      views: overview['views'] as List? ?? [],
      selected: _view,
      onChanged: (view) => _update({
            'view': view,
            'period': 'month',
            'section': 'operations',
            'workspace': _filters['workspace'] ?? 'business'
          }, reset: true));

  Widget _salesView(DashboardJson overview) {
    final access = ref.watch(permissionsProvider).valueOrNull;
    final type = access?.can('secondary_orders') == true
        ? _filters['salesType'] ?? 'secondary'
        : 'primary';
    final group = _filters['group'] ??
        (dashboardMap(overview['hierarchy'])['presentation'] == 'team'
            ? 'employees'
            : 'branches');
    final salesFilters = {
      ..._requestFilters,
      'section': 'sales',
      'salesType': type,
      'group': group,
      'sort': _filters['sort'] ?? 'name',
      'page': _filters['page'] ?? '1',
      'search': _filters['search'] ?? ''
    };
    final args = (kind: 'performance', query: _query(salesFilters));
    _activeQueries.add(args);
    final result = ref.watch(roleDashboardProvider(args));
    return SalesDashboard(
        key: ValueKey('sales:$_identity:$_view'),
        data: result.valueOrNull == null
            ? null
            : dashboardMap(dashboardMap(result.valueOrNull!['extras'])['sales'])
                    .isEmpty
                ? null
                : dashboardMap(
                    dashboardMap(result.valueOrNull!['extras'])['sales']),
        period:
            dashboardMap(result.valueOrNull?['period'] ?? overview['period']),
        filters: salesFilters,
        permissions: {
          'primary': access?.can('orders') == true,
          'secondary': access?.can('secondary_orders') == true,
          'target': access?.can('sales_targets') == true &&
              access?.can('secondary_orders') == true
        },
        change: (values) => _update(values),
        open: _open,
        team: _view != 'self',
        organisation: _view == 'organisation',
        loading: result.isLoading,
        failed: result.hasError);
  }

  Widget _leadership(
      DashboardJson o,
      DashboardJson? p,
      AsyncValue<DashboardJson> performance,
      String identity,
      String greeting,
      String firstName,
      String subtitle,
      Widget? salesContent) {
    final access = ref.watch(permissionsProvider).valueOrNull;
    bool can(String module) => access?.loaded == true && access!.can(module);
    final options = dashboardMap(p?['options'] ?? o['options']);
    final group = _group.isEmpty
        ? (dashboardMap(o['hierarchy'])['presentation'] == 'team' ||
                (o['hierarchy'] == null &&
                    dashboardRows(options['teams']).isEmpty)
            ? 'employees'
            : 'branches')
        : _group;
    final args = (
      kind: 'breakdown',
      query: _query({
        ..._requestFilters,
        'section': 'operations',
        'group': group,
        'search': _search,
        'page': _page
      })
    );
    final breakdown = p == null || salesContent != null
        ? null
        : ref.watch(roleDashboardProvider(args));
    if (p != null && salesContent == null) _activeQueries.add(args);
    final scopeNames = <String>[];
    for (final pair in [
      ('teamId', 'teams'),
      ('employeeId', 'employees'),
      ('teamHeadquarterId', 'teamHeadquarters')
    ]) {
      final id = _filters[pair.$1];
      if (id != null) {
        scopeNames.add(dashboardRows(options[pair.$2])
                .where((r) => r['id'] == id)
                .firstOrNull?['name']
                ?.toString() ??
            'Selected scope');
      }
    }
    final date = DateTime.tryParse('${dashboardMap(o['today'])['date']}') ??
        DateTime.now();
    final today = LeadershipToday(overview: o, open: _open, showSummary: false);
    final dateLabel =
        '${DateFormat('EEEE, d MMMM').format(date)} · ${leadershipTitle(o)}';
    return Scaffold(
        body: SafeArea(
            child: EmployeeDashboard(
      key: ValueKey('$identity:$_view'),
      leadership: true,
      organisation: _view == 'organisation',
      organisationMode: _filters['workspace'] ?? 'business',
      onOrganisationMode: (mode) => _update({'workspace': mode}),
      overview: o,
      performance: p,
      filters: _filters,
      salesContent: salesContent,
      onPanel: (panel) => _update({'panel': panel}),
      onSales: (type) => _update(
          {'panel': 'sales', 'salesType': type, 'sort': 'name', 'page': '1'}),
      loading: performance.isLoading,
      failed: performance.hasError,
      permissions: {
        'calls': can('visits'),
        'reach': can('visits'),
        'coverage': can('coverage') && can('visits'),
        'dcr': can('dcr'),
        'callTarget': can('targets') && can('visits'),
        'salesTarget': can('sales_targets') && can('secondary_orders'),
        'sales': can('orders') || can('secondary_orders'),
        'primaryOrders': can('orders'),
        'secondaryOrders': can('secondary_orders'),
        'engagement': can('detailing') || can('rcpa'),
      },
      switcher: _viewSwitcher(o),
      hero: EmployeeHero(
          greeting: '$greeting, $firstName',
          identity: subtitle,
          date: dateLabel,
          character: DashboardIllustration(business: _view == 'organisation')),
      activityPanel: today,
      scopeControl: TextButton.icon(
          onPressed: _leadershipFilters,
          icon: Icon(scopeNames.isEmpty ? Icons.tune : Icons.filter_alt),
          label: Text(
              scopeNames.isEmpty ? 'Team filters' : scopeNames.join(' · '))),
      afterMetrics: _view == 'organisation' &&
              p != null &&
              (can('orders') || can('secondary_orders'))
          ? LeadershipSalesSummary(
              performance: p,
              primary: can('orders'),
              secondary: can('secondary_orders'),
              open: _open)
          : null,
      comparisonChart: p == null
          ? null
          : LeadershipComparison(
              key: ValueKey('$identity:$_view:comparison'),
              data: breakdown?.valueOrNull,
              loading: breakdown?.isLoading ?? false,
              failed: breakdown?.hasError ?? false,
              group: group,
              page: _page,
              search: _search,
              callsPermitted: can('visits'),
              coveragePermitted: can('coverage') && can('visits'),
              salesPermitted: can('sales_targets') && can('secondary_orders'),
              reportsPermitted: can('dcr'),
              onGroup: (value) => setState(() {
                    _group = value;
                    _page = 1;
                  }),
              onSearch: (value) => setState(() {
                    _search = value.trim();
                    _page = 1;
                  }),
              onPage: (value) => setState(() => _page = value),
              onDrill: (row) {
                _update(group == 'branches' && row['hasReportees'] != false
                    ? {'teamId': '${row['id']}', 'employeeId': ''}
                    : {'employeeId': '${row['id']}'});
                setState(() {
                  _group = 'employees';
                  _search = '';
                });
              }),
      administration: _view == 'organisation' && p != null
          ? LeadershipAdministration(
              exceptions: dashboardMap(p['exceptions']),
              open: _open,
              permitted: can)
          : null,
      inventory: _view == 'organisation' &&
          (can('samples') || can('inventory') || can('stock_requests')),
      open: _open,
      onPeriod: (value) =>
          value == 'custom' ? _dates() : _update({'period': value}),
      onFilters: _employeeCoverageFilters,
      secondary: (section) => _EmployeeSecondary(filters: {
        ..._requestFilters,
        '_owner': _query({}),
        'section': section
      }),
    )));
  }

  void _leadershipFilters() {
    showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        builder: (sheetContext) => StatefulBuilder(
            builder: (context, updateSheet) =>
                Consumer(builder: (context, sheetRef, _) {
                  final args = (
                    kind: 'performance',
                    query: _query({..._requestFilters, 'section': 'operations'})
                  );
                  final options = dashboardMap(sheetRef
                      .watch(roleDashboardProvider(args))
                      .valueOrNull?['options']);
                  return SafeArea(
                      child: SingleChildScrollView(
                          padding: const EdgeInsets.all(20),
                          child: Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                ListTile(
                                    contentPadding: EdgeInsets.zero,
                                    title: const Text('Performance scope'),
                                    subtitle: const Text(
                                        'Today’s team and approval inbox stay current. Client placement filters are inside Client coverage.'),
                                    trailing: IconButton(
                                        tooltip: 'Close',
                                        onPressed: () =>
                                            Navigator.pop(sheetContext),
                                        icon: const Icon(Icons.close))),
                                _select('Reporting team', 'teamId',
                                    dashboardRows(options['teams']),
                                    clear: const {'employeeId': ''},
                                    changed: () => updateSheet(() {})),
                                _select('Employee', 'employeeId',
                                    dashboardRows(options['employees']),
                                    changed: () => updateSheet(() {})),
                                _select('Team Headquarter', 'teamHeadquarterId',
                                    dashboardRows(options['teamHeadquarters']),
                                    changed: () => updateSheet(() {})),
                                TextButton(
                                    onPressed: () {
                                      _update({
                                        'teamId': '',
                                        'employeeId': '',
                                        'teamHeadquarterId': ''
                                      });
                                      Navigator.pop(sheetContext);
                                    },
                                    child: const Text('Clear team filters')),
                              ])));
                })));
  }
}

class _EmployeeSecondary extends ConsumerWidget {
  const _EmployeeSecondary({required this.filters});
  final Map<String, String> filters;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final args = (kind: 'performance', query: jsonEncode(filters));
    ref.listen(_dashboardRefreshTick,
        (_, __) => ref.invalidate(roleDashboardProvider(args)));
    final result = ref.watch(roleDashboardProvider(args));
    return result.when(
        skipLoadingOnRefresh: true,
        skipLoadingOnReload: true,
        loading: () => const LinearProgressIndicator(),
        error: (_, __) => const Text('Temporarily unavailable.'),
        data: (p) {
          final extras = dashboardMap(p['extras']);
          final access = ref.watch(permissionsProvider).valueOrNull;
          return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (filters['section'] == 'inventory') ...[
                  if (extras.isEmpty)
                    const Text(
                        'Inventory information is temporarily unavailable.'),
                  ...dashboardRows(extras['stock']).map((r) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text('${dashboardMap(r['product'])['name']}'),
                      subtitle: Text('${r['quantityLabel']} available'))),
                  ...dashboardRows(extras['samples']).map((r) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text('${r['name']}'),
                      subtitle: Text(
                          'Reserved ${r['reservedLabel']} · Issued ${r['issuedLabel']} · Approved ${r['approvedLabel']}'))),
                  ...dashboardRows(extras['expiring']).map((r) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(
                          '${dashboardMap(r['product'])['name']} · ${r['batchNo']}'),
                      subtitle: Text(
                          '${r['quantityLabel']} · expires ${r['expiryDate'].toString().split('T').first}'))),
                  ...dashboardRows(extras['pending']).map((r) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text('Stock movements · ${r['state']}'),
                      trailing: Text(
                          employeeNumber(dashboardMap(r['_count'])['_all'])))),
                  if (extras['basis'] != null)
                    Text('${extras['basis']}',
                        style: Theme.of(context).textTheme.bodySmall),
                ] else if (filters['section'] == 'sales') ...[
                  if (access?.can('orders') == true)
                    ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Primary orders'),
                        trailing: Text(dashboardNumber(
                            dashboardMap(p['primaryOrders'])['value'],
                            money: true))),
                  if (access?.can('secondary_orders') == true)
                    ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Secondary sales'),
                        trailing: Text(dashboardNumber(
                            dashboardMap(p['secondaryOrders'])['current'],
                            money: true))),
                ] else ...[
                  if (access?.can('detailing') == true) ...[
                    ...dashboardRows(extras['sessions']).map((r) => ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text('${r['source']} · ${r['status']}'),
                        trailing: Text(employeeNumber(
                            dashboardMap(r['_count'])['_all'])))),
                    ...dashboardMap(extras['detailing']).entries.map((r) =>
                        ListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text(r.key.replaceAll('_', ' ')),
                            trailing: Text(employeeNumber(r.value)))),
                  ],
                  if (access?.can('rcpa') == true)
                    ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('RCPA entries'),
                        trailing: Text(employeeNumber(extras['rcpa']))),
                  if (extras.isEmpty)
                    const Text(
                        'Engagement information is temporarily unavailable.'),
                ],
              ]);
        });
  }
}

class _ExistingNonFieldAction extends ConsumerWidget {
  const _ExistingNonFieldAction();
  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      ref.watch(_personalAttendanceProvider).maybeWhen(
          data: (s) => s.attendance == null
              ? const SizedBox.shrink()
              : NonFieldWorkRecordCard(
                  attendance: s.attendance!,
                  onUpdated: () {
                    ref.invalidate(_personalAttendanceProvider);
                    ref.invalidate(roleDashboardProvider);
                  }),
          orElse: () => const SizedBox.shrink());
}

final _personalAttendanceProvider =
    FutureProvider.autoDispose<DashboardSummary>((ref) => cachedScreenRead(ref,
        path: '/dashboard/summary',
        query: const {'view': 'self'},
        module: 'dashboard',
        decode: (raw) => DashboardSummary.fromJson(dashboardMap(raw)),
        publish: (value) => ref.state = AsyncData(value),
        reject: (e, s) => ref.state = AsyncError(e, s)));
