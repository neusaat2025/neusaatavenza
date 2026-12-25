import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'reference_panels.dart';

typedef EmployeeData = Map<String, dynamic>;

/// Retain only stateful header/opened panels; their work is still visibility/lifecycle gated.
class DashboardRetained extends StatefulWidget {
  const DashboardRetained({super.key, required this.child});
  final Widget child;
  @override
  State<DashboardRetained> createState() => _DashboardRetainedState();
}

class _DashboardRetainedState extends State<DashboardRetained>
    with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;
  @override
  Widget build(BuildContext context) {
    super.build(context);
    return widget.child;
  }
}

EmployeeData employeeMap(dynamic v) =>
    v is Map ? Map<String, dynamic>.from(v) : {};
List<EmployeeData> employeeRows(dynamic v) =>
    v is List ? v.whereType<Map>().map(employeeMap).toList() : [];
String employeeNumber(dynamic v) =>
    v is num ? NumberFormat('#,##0.#').format(v) : '—';

class DashboardSalesOverview extends StatelessWidget {
  const DashboardSalesOverview(
      {super.key,
      required this.performance,
      required this.permissions,
      required this.onOpen});
  final EmployeeData performance;
  final Map<String, bool?> permissions;
  final void Function(String) onOpen;

  @override
  Widget build(BuildContext context) {
    String state(String key) =>
        employeeSection(performance, key, permitted: permissions[key]);
    if (state('sales') == 'not_permitted') return const SizedBox.shrink();
    final types = ['primary', 'secondary']
        .where((type) =>
            state(type == 'primary' ? 'primaryOrders' : 'secondaryOrders') !=
            'not_permitted')
        .toList();
    return LayoutBuilder(builder: (context, constraints) {
      final wide = constraints.maxWidth >= 640;
      return Wrap(
          spacing: 14,
          runSpacing: 14,
          children: types.map((type) {
            final primary = type == 'primary';
            final key = primary ? 'primaryOrders' : 'secondaryOrders';
            final data = employeeMap(performance[key]);
            final value = data[primary ? 'value' : 'current'];
            final ready = state(key) == 'available' && value is num;
            final comparison = employeeMap(
                performance[primary ? 'primaryComparison' : 'secondaryOrders']);
            final detail = !ready
                ? 'Temporarily unavailable'
                : comparison.isEmpty
                    ? 'Comparison unavailable'
                    : comparison['percent'] == null
                        ? 'No previous baseline'
                        : '${comparison['percent']}% vs comparable period';
            final target = employeeMap(performance['salesTarget']);
            return SizedBox(
                width: wide && types.length > 1
                    ? (constraints.maxWidth - 14) / 2
                    : constraints.maxWidth,
                child: EmployeeSurface(
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                      Row(children: [
                        Icon(
                            primary
                                ? Icons.shopping_bag_outlined
                                : Icons.storefront_outlined,
                            color: const Color(0xFF8563C3),
                            size: 22),
                        const SizedBox(width: 10),
                        Expanded(
                            child: Text(
                                primary ? 'Primary orders' : 'Secondary sales',
                                style: Theme.of(context).textTheme.labelLarge)),
                      ]),
                      const SizedBox(height: 8),
                      Text(
                          ready
                              ? '₹${NumberFormat('#,##,##0.##', 'en_IN').format(value)}'
                              : '—',
                          style: Theme.of(context)
                              .textTheme
                              .titleLarge
                              ?.copyWith(
                                  fontWeight: FontWeight.w800,
                                  color: const Color(0xFF8563C3))),
                      Text(detail),
                      if (primary && ready && data['count'] is num)
                        Text(
                            '${employeeNumber(data['count'])} eligible orders'),
                      if (!primary &&
                          ready &&
                          state('salesTarget') == 'available' &&
                          target['percent'] != null)
                        Text('${target['percent']}% of configured target'),
                      TextButton(
                          onPressed: () => onOpen(type),
                          child: Text(primary
                              ? 'View primary orders'
                              : 'View secondary sales')),
                    ])));
          }).toList());
    });
  }
}

EmployeeData preserveEmployeeSections(
    EmployeeData next, EmployeeData previous, String owner) {
  final result = <String, dynamic>{...next, '_cacheOwner': owner};
  if (previous['_cacheOwner'] != owner) return result;
  final saved = <String>[];
  for (final section in employeeMap(next['sectionStates']).entries) {
    if (section.value != 'temporarily_unavailable' ||
        employeeSection(previous, section.key) != 'available') {
      continue;
    }
    final keys = switch (section.key) {
      'calls' => ['calls', 'series'],
      'sales' => ['primaryOrders', 'secondaryOrders', 'salesSeries'],
      'plannedCompletion' => ['plannedCompletion', 'plannedSeries'],
      'queues' => ['queues'],
      _ => [section.key],
    };
    if (!keys.any((k) => previous[k] != null)) continue;
    for (final key in keys) {
      result[key] = previous[key];
    }
    saved.add(section.key);
  }
  if (saved.isNotEmpty) {
    result['_savedSections'] = saved;
    result['_savedAt'] = previous['_savedAt'] ?? previous['generatedAt'];
  }
  final sales = employeeMap(employeeMap(next['extras'])['sales']);
  final oldSales = employeeMap(employeeMap(previous['extras'])['sales']);
  if (sales.isNotEmpty && oldSales.isNotEmpty) {
    final kept = <String>[];
    final merged = {...sales};
    for (final key in ['primary', 'secondary', 'target']) {
      if (employeeMap(sales['sectionStates'])[key] ==
              'temporarily_unavailable' &&
          employeeMap(oldSales['sectionStates'])[key] == 'available') {
        merged[key] = oldSales[key];
        if (key == 'secondary') merged['customerMix'] = oldSales['customerMix'];
        if (employeeMap(sales['comparison'])['type'] == key) {
          merged['comparison'] = oldSales['comparison'];
        }
        kept.add(key);
      }
    }
    if (kept.isNotEmpty) {
      merged['_savedSections'] = kept;
      merged['_savedAt'] = oldSales['_savedAt'] ??
          oldSales['generatedAt'] ??
          previous['generatedAt'];
      result['extras'] = {...employeeMap(next['extras']), 'sales': merged};
      result['_savedAt'] = previous['_savedAt'] ?? previous['generatedAt'];
    }
  }
  return result;
}

/// Conservative fallback for API versions predating sectionStates.
String employeeSection(EmployeeData data, String key, {bool? permitted}) {
  if (permitted == false) return 'not_permitted';
  final explicit = employeeMap(data['sectionStates'])[key];
  if (explicit == 'temporarily_unavailable' &&
      (data['_savedSections'] as List? ?? []).contains(key)) {
    return 'available';
  }
  if (explicit is String) return explicit;
  final failures = data['unavailable'] as List? ?? [];
  final dependencies = switch (key) {
    'coverage' => ['coverage', 'calls'],
    'reach' => ['calls'],
    'callTarget' => ['callTargets', 'calls'],
    'salesTarget' => ['salesTargets', 'salesAchievement', 'secondaryOrders'],
    _ => [key],
  };
  if (dependencies.any(failures.contains)) return 'temporarily_unavailable';
  if (key == 'queues') {
    return failures.isEmpty ? 'available' : 'temporarily_unavailable';
  }
  final value = data[key];
  if (value == null) return 'temporarily_unavailable';
  if (key.endsWith('Target')) {
    final target = employeeMap(value);
    if (target['configured'] == null) return 'temporarily_unavailable';
    if (target['configured'] == 0) return 'not_configured';
    if (target['target'] == null) return 'not_applicable';
  }
  if (key == 'coverage' && employeeMap(value)['assigned'] == 0) {
    return 'not_configured';
  }
  return 'available';
}

class CallBucket {
  const CallBucket(this.from, this.to, this.value, this.partial);
  final DateTime from, to;
  final int value;
  final bool partial;
  String get label => DateFormat('d MMM').format(from);
  String get detail =>
      '${DateFormat('d MMM y').format(from)}${to == from ? '' : ' – ${DateFormat('d MMM y').format(to)}'}${partial ? ' (partial)' : ''}';
}

/// Group already-authorised daily totals; never extrapolate missing activity.
List<CallBucket> employeeCallBuckets(List<EmployeeData> series) {
  final rows = series
      .where((r) => DateTime.tryParse('${r['date']}') != null)
      .toList()
    ..sort((a, b) => '${a['date']}'.compareTo('${b['date']}'));
  if (rows.isEmpty) return [];
  final first = DateTime.parse('${rows.first['date']}');
  final last = DateTime.parse('${rows.last['date']}');
  final days = last.difference(first).inDays + 1;
  final groups = <String, List<EmployeeData>>{};
  for (final row in rows) {
    final date = DateTime.parse('${row['date']}');
    final key = days <= 31
        ? '${row['date']}'
        : days <= 120
            ? '${date.difference(first).inDays ~/ 7}'
            : '${date.year}-${date.month}';
    groups.putIfAbsent(key, () => []).add(row);
  }
  return groups.values.map((group) {
    final start = DateTime.parse('${group.first['date']}'),
        end = DateTime.parse('${group.last['date']}');
    final partial = days <= 31
        ? false
        : days <= 120
            ? end.difference(start).inDays < 6
            : start.day != 1 ||
                end.day != DateTime(end.year, end.month + 1, 0).day;
    return CallBucket(
        start,
        end,
        group.fold<int>(
            0, (sum, r) => sum + ((r['value'] as num?)?.toInt() ?? 0)),
        partial);
  }).toList();
}

const _teal = Color(0xFF007E82),
    _green = Color(0xFF218462),
    _amber = Color(0xFFAA650B),
    _violet = Color(0xFF7256B4);

Color employeeTone(BuildContext context, Color color) =>
    Theme.of(context).brightness == Brightness.dark
        ? Color.lerp(color, Colors.white, .42)!
        : color;

class EmployeeSurface extends StatelessWidget {
  const EmployeeSurface({super.key, required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Material(
      color: Theme.of(context).colorScheme.surface,
      elevation: 1,
      shadowColor: const Color(0xFF007E82).withValues(alpha: .13),
      shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: BorderSide(
              color: Theme.of(context)
                  .colorScheme
                  .outlineVariant
                  .withValues(alpha: .35))),
      child: Padding(padding: const EdgeInsets.all(16), child: child));
}

class DashboardTargetRing extends StatelessWidget {
  const DashboardTargetRing({super.key, required this.percent});
  final num percent;
  @override
  Widget build(BuildContext context) => Semantics(
      label: 'Call target achievement: ${employeeNumber(percent)}%',
      child: SizedBox(
          width: 112,
          height: 112,
          child: Stack(alignment: Alignment.center, children: [
            SizedBox.expand(
                child: CircularProgressIndicator(
                    value: (percent / 100).clamp(0, 1).toDouble(),
                    strokeWidth: 10,
                    backgroundColor:
                        Theme.of(context).colorScheme.surfaceContainerHighest,
                    color: const Color(0xFF008B8F))),
            Column(mainAxisSize: MainAxisSize.min, children: [
              Text('${employeeNumber(percent)}%',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800)),
              Text('Achieved', style: Theme.of(context).textTheme.labelSmall),
            ]),
          ])));
}

class EmployeeToday extends StatelessWidget {
  const EmployeeToday(
      {super.key,
      required this.overview,
      required this.open,
      this.pending = 0});
  final EmployeeData overview;
  final void Function(String) open;
  final int pending;
  @override
  Widget build(BuildContext context) {
    final today = employeeMap(overview['today']);
    final person = employeeRows(today['workforce']).firstOrNull ?? {};
    final planned = today['planned'] as num?;
    final actions = employeeRows(overview['actions']);
    final myDay = actions.any((a) => a['path'] == '/my-day');
    return Padding(
        padding: const EdgeInsets.fromLTRB(10, 8, 10, 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 24, runSpacing: 8, children: [
            if (employeeMap(overview['sectionStates'])['calls'] !=
                'not_permitted')
              Text.rich(TextSpan(children: [
                TextSpan(
                    text: employeeNumber(today['completed']),
                    style: TextStyle(
                        fontSize: 23,
                        fontWeight: FontWeight.w800,
                        color: employeeTone(context, _teal))),
                const TextSpan(text: ' calls today')
              ])),
            if (employeeMap(overview['sectionStates'])['plans'] !=
                'not_permitted')
              Text(planned == null
                  ? 'Plan temporarily unavailable'
                  : planned == 0
                      ? 'No planned stops today'
                      : '${employeeNumber(today['plannedCompleted'])} of $planned planned stops complete'),
          ]),
          if (myDay)
            TextButton.icon(
                onPressed: () => open('/my-day'),
                icon: const Icon(Icons.route_outlined, size: 18),
                label: Text(person['next'] == null
                    ? 'Open My Day'
                    : 'Next · ${person['next']}')),
          if (pending > 0)
            Text('$pending saved locally · Syncing automatically',
                style: Theme.of(context).textTheme.bodySmall),
        ]));
  }
}

class EmployeeDashboard extends StatefulWidget {
  const EmployeeDashboard(
      {super.key,
      required this.hero,
      required this.overview,
      required this.performance,
      required this.filters,
      required this.onPeriod,
      required this.onFilters,
      required this.open,
      required this.secondary,
      this.switcher,
      this.leadership = false,
      this.organisation = false,
      this.scopeControl,
      this.comparisonChart,
      this.administration,
      this.afterMetrics,
      this.activityPanel,
      this.inventory = false,
      this.organisationMode = 'business',
      this.onOrganisationMode,
      this.loading = false,
      this.failed = false,
      this.salesContent,
      this.onPanel,
      this.onSales,
      this.permissions = const {}});
  final Widget hero;
  final Widget? switcher;
  final bool leadership, organisation, inventory;
  final String organisationMode;
  final void Function(String)? onOrganisationMode;
  final Widget? scopeControl,
      comparisonChart,
      administration,
      afterMetrics,
      activityPanel;
  final EmployeeData overview;
  final EmployeeData? performance;
  final Map<String, String> filters;
  final Map<String, bool?> permissions;
  final void Function(String) onPeriod, open;
  final VoidCallback onFilters;
  final Widget Function(String) secondary;
  final bool loading, failed;
  final Widget? salesContent;
  final void Function(String)? onPanel;
  final void Function(String)? onSales;
  @override
  State<EmployeeDashboard> createState() => _EmployeeDashboardState();
}

class _EmployeeDashboardState extends State<EmployeeDashboard> {
  final _scroll = ScrollController();
  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  bool allActions = false;
  final expanded = <String>{};
  String state(String key) => employeeSection(widget.performance ?? {}, key,
      permitted: widget.permissions[key]);
  bool allowed(String key) => state(key) != 'not_permitted';
  List<EmployeeData> observations(EmployeeData p) =>
      employeeRows(p['coaching']).where((row) {
        final section = const {
          '/visits': 'calls',
          '/coverage': 'coverage',
          '/dcr': 'dcr',
          '/sales-targets': 'salesTarget'
        }['${row['path']}'.split('?').first];
        return section != null && allowed(section);
      }).toList();
  Widget heading(String title, {Widget? trailing}) => Row(children: [
        Expanded(
            child: Text(title,
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800))),
        if (trailing != null) trailing
      ]);
  String age(dynamic raw) {
    final at = DateTime.tryParse('$raw');
    if (at == null) return '';
    final days = DateTime.now().difference(at).inDays;
    return days <= 0
        ? 'Since today'
        : days == 1
            ? 'Since yesterday'
            : 'Waiting $days days';
  }

  Widget queueRow(EmployeeData row) => ListTile(
      contentPadding: EdgeInsets.zero,
      minVerticalPadding: 6,
      leading: Container(
          width: 38,
          height: 38,
          alignment: Alignment.center,
          decoration: BoxDecoration(
              color: _amber.withValues(alpha: .12),
              borderRadius: BorderRadius.circular(12)),
          child: Text(employeeNumber(row['count']),
              style:
                  const TextStyle(color: _amber, fontWeight: FontWeight.w800))),
      title: Text('${row['label']}',
          style: Theme.of(context).textTheme.bodyMedium),
      subtitle: row['oldestAt'] == null
          ? null
          : Text(age(row['oldestAt']),
              style: Theme.of(context).textTheme.bodySmall),
      trailing: const Icon(Icons.chevron_right, size: 20),
      onTap: () => widget.open('${row['path']}'));
  Widget? inbox() {
    final rows = employeeRows(widget.overview['queues'])
        .where((q) => (q['count'] as num? ?? 0) > 0)
        .toList();
    final actions = rows.where((q) => q['kind'] != 'waiting').toList();
    if (widget.leadership) {
      actions.sort((a, b) => (a['kind'] == 'review' ? 0 : 1)
          .compareTo(b['kind'] == 'review' ? 0 : 1));
    }
    final waiting = rows.where((q) => q['kind'] == 'waiting').toList();
    final unavailable =
        employeeSection(widget.overview, 'queues') == 'temporarily_unavailable';
    if (rows.isEmpty && !unavailable) return null;
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      heading(
          widget.leadership ? 'Decisions & follow-ups' : 'Your action inbox',
          trailing: const Icon(Icons.inbox_outlined, color: _amber, size: 21)),
      ...actions.take(allActions ? actions.length : 3).map(queueRow),
      if (actions.length > 3)
        TextButton(
            onPressed: () => setState(() => allActions = !allActions),
            child: Text(allActions
                ? 'Show less'
                : 'View all ${actions.length} actions')),
      if (waiting.isNotEmpty)
        ExpansionTile(
            // Keep the expansion boolean separate from the list's scroll offset.
            key:
                PageStorageKey('dashboard-waiting:${widget.overview['scope']}'),
            tilePadding: EdgeInsets.zero,
            childrenPadding: EdgeInsets.zero,
            title: Text(
                'Waiting for approval · ${waiting.fold<num>(0, (n, r) => n + (r['count'] as num))}',
                style: Theme.of(context).textTheme.bodyMedium),
            children: waiting.map(queueRow).toList()),
      if (unavailable)
        const Text('Some actions are temporarily unavailable.',
            style: TextStyle(fontSize: 12)),
    ]));
  }

  Widget metric(String title, dynamic value, IconData icon, Color color,
          {String? detail, String? path}) =>
      Material(
          color: Theme.of(context).colorScheme.surface,
          shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(18),
              side: BorderSide(color: color.withValues(alpha: .18))),
          child: InkWell(
              borderRadius: BorderRadius.circular(16),
              onTap: path == null ? null : () => widget.open(path),
              child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Icon(icon,
                              color: employeeTone(context, color), size: 19),
                          const SizedBox(width: 7),
                          Expanded(
                              child: Text(title,
                                  style:
                                      Theme.of(context).textTheme.labelMedium))
                        ]),
                        const SizedBox(height: 5),
                        Text('$value',
                            style: Theme.of(context)
                                .textTheme
                                .headlineSmall
                                ?.copyWith(fontWeight: FontWeight.w800)),
                        if (detail != null) ...[
                          const SizedBox(height: 3),
                          Text(detail,
                              style: Theme.of(context).textTheme.bodySmall)
                        ],
                      ]))));
  String explanation(String key) => switch (state(key)) {
        'not_configured' => 'Not configured',
        'not_applicable' => 'Not applicable for this period',
        'temporarily_unavailable' => 'Temporarily unavailable',
        _ => '',
      };
  Widget metrics(EmployeeData p, double width) {
    final calls = employeeMap(p['calls']),
        coverage = employeeMap(p['coverage']),
        dcr = employeeMap(p['dcr']);
    final statuses = employeeMap(dcr['statuses']);
    final actionCount = statuses.isEmpty
        ? null
        : (statuses['draft'] as num? ?? 0) +
            (statuses['rejected'] as num? ?? 0) +
            (statuses['returned'] as num? ?? 0);
    final change = calls['change'] as num?;
    final today = employeeMap(widget.overview['today']);
    final operations =
        widget.organisation && widget.organisationMode == 'operations';
    final exceptions = employeeMap(p['exceptions'])
        .values
        .whereType<num>()
        .fold<num>(0, (s, v) => s + v);
    final reviews = employeeRows(widget.overview['queues'])
        .where((r) => r['kind'] == 'review')
        .fold<num>(0, (s, r) => s + (r['count'] as num? ?? 0));
    final children = [
      if (widget.leadership && !widget.organisation) ...[
        metric(
            employeeMap(widget.overview['hierarchy'])['presentation'] ==
                    'branches'
                ? 'Reporting branches'
                : 'Total team',
            employeeNumber(
                employeeMap(widget.overview['hierarchy'])['presentation'] ==
                        'branches'
                    ? employeeMap(widget.overview['hierarchy'])['branchCount']
                    : today['activeEmployees']),
            Icons.groups_outlined,
            _teal,
            detail: 'Active reporting scope'),
        if (employeeSection(widget.overview, 'attendance') != 'not_permitted')
          metric('On duty', employeeNumber(today['onDuty']),
              Icons.badge_outlined, _green,
              detail: 'Today'),
        if (allowed('calls'))
          metric('Calls today', employeeNumber(today['completed']),
              Icons.call_outlined, _violet,
              detail: 'Accepted completed visits'),
      ],
      if (operations) ...[
        metric('Active people', employeeNumber(today['activeEmployees']),
            Icons.groups_outlined, _teal,
            detail: 'Today'),
        if (employeeSection(widget.overview, 'attendance') != 'not_permitted')
          metric('On duty', employeeNumber(today['onDuty']),
              Icons.badge_outlined, _green),
        metric(
            'Pending decisions',
            employeeSection(widget.overview, 'queues') ==
                    'temporarily_unavailable'
                ? '—'
                : employeeNumber(reviews),
            Icons.fact_check_outlined,
            _amber,
            detail: 'Actionable now'),
        metric(
            'Setup exceptions',
            employeeMap(p['exceptions']).values.whereType<num>().isEmpty
                ? '—'
                : employeeNumber(exceptions),
            Icons.settings_outlined,
            _violet,
            detail: 'Permitted setup checks'),
      ],
      if (widget.organisation && !operations) ...[
        if (employeeMap(p['sectionStates'])['primaryOrders'] !=
                'not_permitted' &&
            widget.permissions['primaryOrders'] != false)
          metric(
              'Primary orders',
              '₹${employeeNumber(employeeMap(p['primaryOrders'])['value'])}',
              Icons.shopping_bag_outlined,
              _teal,
              path: '/orders'),
        if (employeeMap(p['sectionStates'])['secondaryOrders'] !=
                'not_permitted' &&
            widget.permissions['secondaryOrders'] != false)
          metric(
              'Secondary orders',
              '₹${employeeNumber(employeeMap(p['secondaryOrders'])['current'])}',
              Icons.storefront_outlined,
              _violet,
              path: '/secondary-orders'),
      ],
      if (allowed('calls') &&
          (!widget.leadership || widget.organisation && !operations))
        metric('Completed calls', employeeNumber(calls['current']),
            Icons.call_outlined, _teal,
            detail: state('calls') != 'available'
                ? explanation('calls')
                : change == null
                    ? null
                    : '${change >= 0 ? '+' : ''}${employeeNumber(change)} · ${calls['percent'] == null ? 'No previous baseline' : 'vs previous period'}',
            path: '/visits'),
      if (allowed('reach') &&
          (!widget.leadership || widget.organisation && !operations))
        metric('Clients reached', employeeNumber(p['reach']),
            Icons.people_outline, _violet,
            detail: state('reach') != 'available'
                ? explanation('reach')
                : 'Distinct clients'),
      if (allowed('coverage') && !operations)
        metric(
            'Coverage',
            coverage['percent'] == null
                ? '—'
                : '${employeeNumber(coverage['percent'])}%',
            Icons.donut_large,
            _green,
            detail: state('coverage') != 'available'
                ? explanation('coverage')
                : '${employeeNumber(coverage['covered'])} of ${employeeNumber(coverage['assigned'])} clients'),
      if (allowed('dcr') && !widget.leadership)
        metric(
            widget.leadership ? 'DCRs in review' : 'DCRs needing action',
            employeeNumber(
                widget.leadership ? statuses['submitted'] : actionCount),
            Icons.assignment_outlined,
            _amber,
            detail: state('dcr') != 'available'
                ? explanation('dcr')
                : widget.leadership
                    ? 'Selected period · submitted reports'
                    : '${employeeNumber(dcr['overdue'])} overdue',
            path: widget.leadership
                ? '/dcr?scope=team&status=submitted'
                : '/dcr?scope=mine'),
    ];
    final cols = width >= 640 && MediaQuery.textScalerOf(context).scale(14) < 24
        ? (widget.organisation && !operations ? 5 : 4)
        : width < 280
            ? 1
            : 2;
    return Column(children: [
      for (var start = 0; start < children.length; start += cols)
        Padding(
            padding: EdgeInsets.only(top: start == 0 ? 0 : 10),
            child: IntrinsicHeight(
                child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var i = 0; i < cols; i++) ...[
                  if (i > 0) const SizedBox(width: 10),
                  Expanded(
                      child: start + i < children.length
                          ? children[start + i]
                          : const SizedBox.shrink()),
                ]
              ],
            ))),
    ]);
  }

  Widget? targets(EmployeeData p) {
    final keys = ['callTarget', 'salesTarget'].where(allowed).toList();
    if (keys.isEmpty) return null;
    final configured = keys
        .where((k) =>
            state(k) == 'available' && employeeMap(p[k])['target'] != null)
        .toList();
    if (configured.isEmpty) {
      final message = keys.every((k) => state(k) == 'not_configured')
          ? 'No targets assigned for this period.'
          : keys.any((k) => state(k) == 'temporarily_unavailable')
              ? 'Target information is temporarily unavailable.'
              : 'Targets are not applicable to this period.';
      return Padding(
          padding: const EdgeInsets.symmetric(vertical: 2),
          child: Text(message, style: Theme.of(context).textTheme.bodySmall));
    }
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      heading(widget.organisation
          ? 'Configured targets'
          : widget.leadership
              ? 'Configured team targets'
              : 'Your targets'),
      for (final key in configured) ...[
        const SizedBox(height: 14),
        Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
          if (key == 'callTarget' &&
              employeeMap(p[key])['actual'] is num &&
              employeeMap(p[key])['percent'] is num &&
              (employeeMap(p[key])['target'] as num) > 0) ...[
            DashboardTargetRing(percent: employeeMap(p[key])['percent'] as num),
            const SizedBox(width: 18),
          ],
          Expanded(
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                Text(
                    '${key == 'callTarget' ? 'Calls' : 'Secondary sales'} · ${key == 'salesTarget' ? '₹' : ''}${employeeNumber(employeeMap(p[key])['actual'])} of ${employeeNumber(employeeMap(p[key])['target'])}',
                    style: Theme.of(context)
                        .textTheme
                        .bodyMedium
                        ?.copyWith(fontWeight: FontWeight.w600)),
                if (key != 'callTarget' &&
                    employeeMap(p[key])['actual'] is num &&
                    employeeMap(p[key])['percent'] is num) ...[
                  const SizedBox(height: 8),
                  LinearProgressIndicator(
                      value: ((employeeMap(p[key])['percent'] as num) / 100)
                          .clamp(0, 1)
                          .toDouble(),
                      color: _violet,
                      minHeight: 6,
                      borderRadius: BorderRadius.circular(6)),
                ],
                if (widget.leadership)
                  Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Text(
                          '${employeeNumber(employeeMap(p[key])['configured'])} employee${employeeMap(p[key])['configured'] == 1 ? '' : 's'} with targets',
                          style: Theme.of(context).textTheme.bodySmall)),
              ])),
        ]),
      ]
    ]));
  }

  Widget dcrPanel(EmployeeData p, {bool distribution = false}) {
    final statuses = employeeMap(employeeMap(p['dcr'])['statuses']);
    const labels = {
      'draft': 'Draft',
      'rejected': 'Returned',
      'submitted': 'In review',
      'approved': 'Approved'
    };
    final total = labels.keys
        .fold<num>(0, (sum, key) => sum + (statuses[key] as num? ?? 0));
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      heading(
          widget.organisation
              ? 'Organisation reports'
              : widget.leadership
                  ? 'Team reports'
                  : 'My reports',
          trailing:
              const Icon(Icons.assignment_outlined, size: 20, color: _amber)),
      const SizedBox(height: 8),
      if (statuses.isEmpty)
        Text(explanation('dcr'))
      else if (distribution) ...[
        if (total == 0)
          const Padding(
              padding: EdgeInsets.symmetric(vertical: 16),
              child: Text('No reports in this period.'))
        else
          for (final item in labels.entries)
            InkWell(
              onTap: () => widget.open(
                  '/dcr?scope=${widget.leadership ? 'team' : 'mine'}&status=${item.key}'),
              child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 9),
                  child: Column(children: [
                    Row(children: [
                      Expanded(child: Text(item.value)),
                      Text(employeeNumber(statuses[item.key] ?? 0))
                    ]),
                    const SizedBox(height: 7),
                    LinearProgressIndicator(
                        value: ((statuses[item.key] as num? ?? 0) / total)
                            .toDouble(),
                        minHeight: 6,
                        borderRadius: BorderRadius.circular(6),
                        color: item.key == 'approved'
                            ? _green
                            : item.key == 'submitted'
                                ? _teal
                                : _amber),
                  ])),
            ),
      ] else
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final item in const {
            'draft': 'Draft',
            'rejected': 'Returned',
            'submitted': 'In review',
            'approved': 'Approved'
          }.entries)
            TextButton(
                onPressed: () => widget.open(
                    '/dcr?scope=${widget.leadership ? 'team' : 'mine'}&status=${item.key}'),
                child: Text(
                    '${item.value}  ${employeeNumber(statuses[item.key] ?? 0)}')),
        ]),
    ]));
  }

  Widget coverageChart(EmployeeData p) {
    final coverage = employeeMap(p['coverage']),
        rows = employeeRows(employeeMap(p['coverage'])['byType']);
    final active = [
      'territoryId',
      'routeId',
      'areaId',
      'clientType',
      'category'
    ].any((k) => widget.filters[k]?.isNotEmpty == true);
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      heading('Client coverage',
          trailing: IconButton(
              tooltip: active
                  ? 'Coverage filters applied'
                  : 'Filter client coverage',
              onPressed: widget.onFilters,
              icon:
                  Icon(active ? Icons.filter_alt : Icons.tune, color: _teal))),
      if (active)
        const Text('Filtered client placement',
            style: TextStyle(fontSize: 12, color: _teal)),
      if (state('coverage') != 'available')
        Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(state('coverage') == 'not_configured'
                ? 'No assigned client base for this period.'
                : explanation('coverage')))
      else ...[
        Align(
            alignment: Alignment.center,
            child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: DashboardCoverageRing(
                    covered: coverage['covered'] as num? ?? 0,
                    assigned: coverage['assigned'] as num? ?? 0))),
        const SizedBox(height: 16),
        for (final row in rows) ...[
          Row(children: [
            Expanded(
                child: Text(switch (row['type']) {
              'doctor' => 'Doctors',
              'chemist' => 'Chemists',
              'stockist' => 'Stockists',
              'farm' => 'Farms',
              _ => '${row['type']}'
            })),
            Text(
                '${employeeNumber(row['covered'])} / ${employeeNumber(row['assigned'])}',
                style: const TextStyle(fontWeight: FontWeight.w700))
          ]),
          const SizedBox(height: 7),
          LinearProgressIndicator(
              value: (row['assigned'] as num? ?? 0) > 0
                  ? ((row['covered'] as num? ?? 0) / (row['assigned'] as num))
                      .clamp(0, 1)
                      .toDouble()
                  : 0,
              color: _green,
              minHeight: 7,
              borderRadius: BorderRadius.circular(6)),
          const SizedBox(height: 16),
        ],
      ],
    ]));
  }

  String periodCaption(EmployeeData p) {
    final periods = employeeMap(p['period']);
    String range(dynamic raw) {
      final value = employeeMap(raw),
          from = DateTime.tryParse('${employeeMap(raw)['from']}'),
          to = DateTime.tryParse('${employeeMap(raw)['to']}');
      if (value.isEmpty || from == null || to == null) return '';
      return '${DateFormat('d MMM').format(from)}–${DateFormat('d MMM y').format(to)}';
    }

    final current = range(periods['current']),
        previous = range(periods['previous']);
    return current.isEmpty
        ? ''
        : '$current${previous.isEmpty ? '' : ' · compared with $previous'}';
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final width = box.maxWidth - 32,
            p = widget.performance,
            actionInbox = inbox();
        final wide =
            width >= 640 && MediaQuery.textScalerOf(context).scale(14) < 24;
        final coverageAllowed = allowed('coverage'),
            dcrAllowed = allowed('dcr');
        final dates = [
          p?['_savedAt'] ?? p?['generatedAt'],
          widget.overview['_savedAt'] ?? widget.overview['generatedAt']
        ].map((v) => DateTime.tryParse('$v')).whereType<DateTime>().toList()
          ..sort();
        final date = dates.firstOrNull;
        final saved = (p != null && widget.failed) ||
            (p?['_savedSections'] as List? ?? []).isNotEmpty ||
            (date != null && DateTime.now().difference(date).inMinutes > 5);
        final charts = p == null
            ? <Widget>[]
            : [
                if (widget.comparisonChart != null)
                  widget.comparisonChart!
                else if (allowed('calls'))
                  DashboardPairedChart(
                      title: 'Calls over time',
                      first: employeeRows(p['series']),
                      second: employeeRows(p['plannedSeries']),
                      available: state('calls') == 'available'),
                if (coverageAllowed)
                  coverageChart(p)
                else if (dcrAllowed)
                  dcrPanel(p, distribution: true),
              ];
        final target = p == null ? null : targets(p);
        return TextButtonTheme(
            data: TextButtonThemeData(
                style: TextButton.styleFrom(
                    foregroundColor: employeeTone(context, _teal))),
            child: ListView(
                key: PageStorageKey('dashboard:${widget.overview['scope']}'),
                controller: _scroll,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 112),
                children: [
                  DashboardRetained(
                      key: const ValueKey('dashboard-hero'),
                      child: widget.hero),
                  if (widget.switcher != null) ...[
                    const SizedBox(height: 8),
                    widget.switcher!,
                  ],
                  if (!widget.organisation &&
                      allowed('sales') &&
                      widget.onPanel != null)
                    Wrap(spacing: 8, children: [
                      for (final mode in ['overview', 'sales'])
                        ChoiceChip(
                            label:
                                Text(mode == 'overview' ? 'Overview' : 'Sales'),
                            selected:
                                (widget.filters['panel'] ?? 'overview') == mode,
                            onSelected: (_) => widget.onPanel!(mode))
                    ]),
                  if (widget.organisation)
                    Wrap(spacing: 8, children: [
                      for (final mode in ['business', 'operations'])
                        ChoiceChip(
                            label: Text(
                                mode == 'business' ? 'Business' : 'Operations'),
                            selected: widget.organisationMode == mode,
                            onSelected: (_) =>
                                widget.onOrganisationMode?.call(mode))
                    ]),
                  const SizedBox(height: 10),
                  Wrap(
                      alignment: WrapAlignment.spaceBetween,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 12,
                      children: [
                        Text(
                            widget.organisation
                                ? 'Organisation performance'
                                : widget.leadership
                                    ? 'Team performance'
                                    : 'My performance',
                            style: Theme.of(context)
                                .textTheme
                                .titleLarge
                                ?.copyWith(fontWeight: FontWeight.w800)),
                        DropdownButton<String>(
                            value: widget.filters['period'] ?? 'month',
                            underline: const SizedBox.shrink(),
                            items: const {
                              'today': 'Today',
                              'week': 'This week',
                              'month': 'This month',
                              'last_month': 'Last month',
                              'custom': 'Custom dates'
                            }
                                .entries
                                .map((e) => DropdownMenuItem(
                                    value: e.key, child: Text(e.value)))
                                .toList(),
                            onChanged: (value) {
                              if (value != null) widget.onPeriod(value);
                            }),
                        if (widget.scopeControl != null) widget.scopeControl!,
                      ]),
                  if (p != null && periodCaption(p).isNotEmpty)
                    Padding(
                        padding: const EdgeInsets.only(bottom: 14),
                        child: Text(periodCaption(p),
                            style: Theme.of(context).textTheme.bodySmall)),
                  if (widget.loading) const LinearProgressIndicator(),
                  if (widget.failed && p == null)
                    const EmployeeSurface(
                        child: Text(
                            'Performance is temporarily unavailable. Your daily actions are still here.')),
                  if (widget.salesContent != null) ...[
                    if (widget.organisation && p != null) ...[
                      metrics(p, width),
                      const SizedBox(height: 14)
                    ],
                    if (actionInbox != null) ...[
                      actionInbox,
                      const SizedBox(height: 14)
                    ],
                    widget.salesContent!,
                    const SizedBox(height: 14),
                  ],
                  if (p == null && widget.activityPanel != null) ...[
                    EmployeeSurface(child: widget.activityPanel!),
                    const SizedBox(height: 14)
                  ],
                  if (p == null && actionInbox != null) ...[
                    actionInbox,
                    const SizedBox(height: 14)
                  ],
                  if (p != null && widget.salesContent == null) ...[
                    metrics(p, width),
                    const SizedBox(height: 14),
                    if (allowed('sales') &&
                        widget.onPanel != null &&
                        !widget.organisation) ...[
                      DashboardSalesOverview(
                          performance: p,
                          permissions: widget.permissions,
                          onOpen: widget.onSales ??
                              (_) => widget.onPanel!('sales')),
                      const SizedBox(height: 14),
                    ],
                    if (!widget.leadership) ...[
                      DashboardStops(
                          overview: widget.overview, open: widget.open),
                      const SizedBox(height: 14)
                    ],
                    if (actionInbox != null) ...[
                      actionInbox,
                      const SizedBox(height: 14)
                    ],
                    if (widget.administration != null &&
                        widget.organisationMode == 'operations') ...[
                      widget.administration!,
                      const SizedBox(height: 14),
                    ],
                    if (target != null) ...[
                      target,
                      const SizedBox(height: 14),
                    ],
                    if (wide && charts.length == 2)
                      Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(child: charts[0]),
                            const SizedBox(width: 14),
                            Expanded(child: charts[1])
                          ])
                    else
                      ...charts.expand((c) => [c, const SizedBox(height: 14)]),
                    if (wide) const SizedBox(height: 14),
                    Wrap(
                        spacing: 14,
                        runSpacing: 14,
                        children: <Widget>[
                          if (widget.activityPanel != null) ...[
                            EmployeeSurface(child: widget.activityPanel!),
                          ],
                          if (widget.organisation &&
                              widget.organisationMode == 'business' &&
                              allowed('sales')) ...[
                            DashboardPairedChart(
                                title: 'Order value trend',
                                first: employeeRows(p['salesSeries'])
                                    .where((r) =>
                                        r[widget.permissions['primaryOrders'] == false ? 'secondary' : 'primary'] !=
                                        null)
                                    .map((r) => {
                                          'date': r['date'],
                                          'value': r[widget.permissions[
                                                      'primaryOrders'] ==
                                                  false
                                              ? 'secondary'
                                              : 'primary']
                                        })
                                    .toList(),
                                second: widget.permissions['primaryOrders'] ==
                                            false ||
                                        widget.permissions['secondaryOrders'] ==
                                            false
                                    ? []
                                    : employeeRows(p['salesSeries'])
                                        .where((r) => r['secondary'] != null)
                                        .map((r) => {
                                              'date': r['date'],
                                              'value': r['secondary']
                                            })
                                        .toList(),
                                firstLabel:
                                    widget.permissions['primaryOrders'] == false
                                        ? 'Secondary'
                                        : 'Primary',
                                secondLabel:
                                    widget.permissions['primaryOrders'] == false ||
                                            widget.permissions['secondaryOrders'] ==
                                                false
                                        ? ''
                                        : 'Secondary',
                                money: true,
                                available: p['salesSeries'] is List &&
                                    state('sales') == 'available'),
                          ],
                          if (widget.leadership && allowed('calls')) ...[
                            DashboardPairedChart(
                                title: 'Calls over time',
                                first: employeeRows(p['series']),
                                second: employeeRows(p['plannedSeries']),
                                available: state('calls') == 'available'),
                          ],
                          if (dcrAllowed && coverageAllowed) ...[
                            dcrPanel(p),
                          ],
                        ]
                            .map((panel) => SizedBox(
                                width: wide
                                    ? (width - 14 * (width >= 1200 ? 2 : 1)) /
                                        (width >= 1200 ? 3 : 2)
                                    : width,
                                child: panel))
                            .toList()),
                    const SizedBox(height: 14),
                    for (final section in [
                      if (widget.onPanel == null && !widget.organisation)
                        'sales',
                      'engagement',
                      if (widget.inventory) 'inventory'
                    ])
                      if (section == 'inventory' || allowed(section)) ...[
                        DashboardRetained(
                            key: ValueKey('extra:$section'),
                            child: EmployeeSurface(
                                child: ExpansionTile(
                                    key: PageStorageKey(
                                        'dashboard-extra:$section'),
                                    maintainState: true,
                                    tilePadding: EdgeInsets.zero,
                                    childrenPadding:
                                        const EdgeInsets.only(top: 8),
                                    leading: Icon(
                                        section == 'sales'
                                            ? Icons.trending_up
                                            : section == 'inventory'
                                                ? Icons.inventory_2_outlined
                                                : Icons.auto_stories_outlined,
                                        color: _violet),
                                    title: Text(section == 'sales'
                                        ? 'Sales'
                                        : section == 'inventory'
                                            ? 'Inventory & samples'
                                            : 'Engagement'),
                                    onExpansionChanged: (value) => setState(() {
                                          if (value) {
                                            expanded.add(section);
                                          } else {
                                            expanded.remove(section);
                                          }
                                        }),
                                    children: [
                                  if (expanded.contains(section))
                                    widget.secondary(section)
                                ]))),
                        const SizedBox(height: 14),
                      ],
                    if (observations(p).isNotEmpty)
                      EmployeeSurface(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                            heading('Next best actions'),
                            const SizedBox(height: 8),
                            ...observations(p).take(3).map((r) => ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: Icon(
                                    r['positive'] == true
                                        ? Icons.check_circle_outline
                                        : Icons.lightbulb_outline,
                                    color: r['positive'] == true
                                        ? _green
                                        : _amber),
                                title: Text('${r['text']}',
                                    style:
                                        Theme.of(context).textTheme.bodyMedium),
                                trailing:
                                    const Icon(Icons.chevron_right, size: 18),
                                onTap: r['path'] is String
                                    ? () => widget.open(r['path'])
                                    : null)),
                          ])),
                  ],
                  const SizedBox(height: 8),
                  Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                          icon: Icon(
                              saved
                                  ? Icons.history
                                  : Icons.check_circle_outline,
                              size: 16),
                          label: Text(saved
                              ? 'Showing saved data'
                              : 'Updated recently'),
                          onPressed: () => showDialog<void>(
                              context: context,
                              builder: (context) => AlertDialog(
                                      title: const Text('About these figures'),
                                      content: Text(
                                          'Server-confirmed work for the selected period. Locally saved work appears after acknowledgement.${widget.leadership ? '\nTeam figures use your current authorised reporting hierarchy. Headquarter access does not expose unrelated employees. Today’s actions are independent of performance filters.' : ''}${date == null ? '' : '\nLast updated ${DateFormat('d MMM, h:mm a').format(date.toLocal())}.'}'),
                                      actions: [
                                        TextButton(
                                            onPressed: () =>
                                                Navigator.pop(context),
                                            child: const Text('Close'))
                                      ])))),
                ]));
      });
}

class EmployeeCallsChart extends StatelessWidget {
  const EmployeeCallsChart(
      {super.key, required this.series, this.state = 'available'});
  final List<EmployeeData> series;
  final String state;
  @override
  Widget build(BuildContext context) {
    final buckets = employeeCallBuckets(series),
        total = buckets.fold<int>(0, (n, b) => n + b.value);
    final maxValue = buckets.fold<int>(0, (n, b) => math.max(n, b.value));
    final ceiling = maxValue <= 1 ? 1 : ((maxValue + 1) ~/ 2) * 2;
    void details([CallBucket? bucket]) => showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        builder: (context) => SafeArea(
            child: SizedBox(
                height: math.min(MediaQuery.sizeOf(context).height * .7, 540),
                child: Column(children: [
                  ListTile(
                      title: const Text('Calls over time'),
                      trailing: IconButton(
                          tooltip: 'Close',
                          onPressed: () => Navigator.pop(context),
                          icon: const Icon(Icons.close))),
                  Expanded(
                      child: ListView(children: [
                    for (final b in bucket == null ? buckets : [bucket])
                      ListTile(
                          title: Text(b.detail),
                          trailing: Text('${b.value} calls'))
                  ])),
                ]))));
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Expanded(
            child: Text('Calls over time',
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800))),
        IconButton(
            tooltip: 'View chart data',
            onPressed: () => details(),
            icon: const Icon(Icons.more_horiz))
      ]),
      if (state != 'available')
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 24),
            child: Text('Call history is temporarily unavailable.'))
      else if (total == 0)
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 22),
            child: Column(children: [
              Icon(Icons.bar_chart_rounded, size: 36, color: _teal),
              SizedBox(height: 10),
              Text('No completed calls in this period.'),
            ]))
      else
        LayoutBuilder(builder: (context, box) {
          final labels = box.maxWidth >= 480 ? 6 : 4;
          final indexes = <int>{
            for (var i = 0; i < math.min(labels, buckets.length); i++)
              (i *
                      (buckets.length - 1) /
                      math.max(1, math.min(labels, buckets.length) - 1))
                  .round()
          };
          return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('$total completed calls',
                    style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 16),
                SizedBox(
                    height: 146,
                    child: Row(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SizedBox(
                              width: 28,
                              child: Column(
                                  mainAxisAlignment:
                                      MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text('$ceiling'),
                                    if (ceiling > 1) Text('${ceiling ~/ 2}'),
                                    const Text('0')
                                  ])),
                          Expanded(
                              child: Row(
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                for (final b in buckets)
                                  Expanded(
                                      child: Semantics(
                                          label:
                                              '${b.detail}, ${b.value} calls',
                                          button: true,
                                          child: Tooltip(
                                              message:
                                                  '${b.detail}: ${b.value} calls',
                                              child: InkWell(
                                                  onTap: () => details(b),
                                                  child: SizedBox(
                                                      height: 146,
                                                      child: Align(
                                                          alignment: Alignment
                                                              .bottomCenter,
                                                          child: Container(
                                                              width: math
                                                                  .min(
                                                                      24,
                                                                      (box.maxWidth - 28) / buckets.length -
                                                                          2)
                                                                  .clamp(2, 24)
                                                                  .toDouble(),
                                                              height: math.max(
                                                                  2.0,
                                                                  b.value /
                                                                      ceiling *
                                                                      138),
                                                              decoration:
                                                                  BoxDecoration(color: b.value == 0 ? _teal.withValues(alpha: .14) : _teal, borderRadius: const BorderRadius.vertical(top: Radius.circular(4))))))))))
                              ])),
                        ])),
                const SizedBox(height: 8),
                Padding(
                    padding: const EdgeInsets.only(left: 28),
                    child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: indexes
                            .map((i) => Text(buckets[i].label,
                                style: Theme.of(context).textTheme.labelSmall))
                            .toList())),
                if (buckets.any((b) => b.partial))
                  Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                          'Partial periods included · Tap for exact dates',
                          style: Theme.of(context).textTheme.labelSmall)),
              ]);
        }),
    ]));
  }
}
