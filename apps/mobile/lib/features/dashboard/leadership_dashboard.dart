import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'employee_dashboard.dart';

const _teal = Color(0xFF007E82), _violet = Color(0xFF7256B4);

class DashboardViewSwitcher extends StatelessWidget {
  const DashboardViewSwitcher(
      {super.key,
      required this.views,
      required this.selected,
      required this.onChanged});
  final List<dynamic> views;
  final String selected;
  final void Function(String) onChanged;
  @override
  Widget build(BuildContext context) => Wrap(spacing: 8, children: [
        for (final view in views)
          ChoiceChip(
              label: Text(const {
                    'self': 'My work',
                    'team': 'Team',
                    'organisation': 'Organisation'
                  }[view] ??
                  '$view'),
              selected: view == selected,
              labelStyle: TextStyle(
                  color: employeeTone(
                      context,
                      view == selected
                          ? _teal
                          : Theme.of(context).colorScheme.onSurface)),
              checkmarkColor: employeeTone(context, _teal),
              selectedColor: _teal.withValues(alpha: .12),
              onSelected: (_) => onChanged('$view')),
      ]);
}

String leadershipTitle(EmployeeData overview) =>
    overview['scope'] == 'organisation'
        ? 'Organisation overview'
        : employeeMap(overview['hierarchy'])['presentation'] == 'branches'
            ? 'Reporting teams'
            : 'Your team';

String leadershipWorkState(EmployeeData row) {
  if (row['state'] == 'Update unavailable') return 'Update unavailable';
  final type = switch (row['workType']) {
    'field' => 'Field work',
    'office' => 'Admin Activity',
    'meeting' => 'Meeting',
    'training' => 'Training',
    'travel' => 'Travel',
    'leave' => 'Leave',
    'holiday' => 'Holiday',
    _ => null,
  };
  final state = switch (row['state']) {
    'active' => 'On duty',
    'paused' => 'Paused',
    'completed' || 'checked_out' => 'Checked out',
    _ => 'Not started',
  };
  return type == null ? state : '$type · $state';
}

/// Today's scope is independent of historical performance filters.
class LeadershipToday extends StatelessWidget {
  const LeadershipToday(
      {super.key,
      required this.overview,
      required this.open,
      this.showSummary = true});
  final EmployeeData overview;
  final void Function(String) open;
  final bool showSummary;
  @override
  Widget build(BuildContext context) {
    final today = employeeMap(overview['today']);
    final people = employeeRows(today['workforce']);
    final queues =
        employeeRows(overview['queues']).where((q) => q['kind'] == 'review');
    final decisions =
        queues.fold<num>(0, (sum, q) => sum + (q['count'] as num? ?? 0));
    final states = employeeRows(today['workforceStates']);
    final grouped = <String, num>{};
    for (final row in states) {
      final label = leadershipWorkState(row);
      grouped[label] = (grouped[label] ?? 0) + (row['count'] as num? ?? 0);
    }
    Widget stat(String label, dynamic value) =>
        Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(employeeNumber(value),
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                  color: employeeTone(context, _teal))),
          Text(label, style: Theme.of(context).textTheme.bodySmall),
        ]);
    return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (showSummary)
            Wrap(spacing: 26, runSpacing: 12, children: [
              stat('Active people', today['activeEmployees']),
              if (employeeSection(overview, 'attendance') != 'not_permitted')
                stat('On duty', today['onDuty']),
              if (employeeSection(overview, 'calls') != 'not_permitted')
                stat('Calls today', today['completed']),
              if (employeeSection(overview, 'plans') != 'not_permitted')
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(
                      today['planned'] == null
                          ? '—'
                          : today['planned'] == 0
                              ? 'No stops'
                              : '${employeeNumber(today['plannedCompleted'])} / ${employeeNumber(today['planned'])}',
                      style: Theme.of(context)
                          .textTheme
                          .titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800)),
                  const Text('Approved stops', style: TextStyle(fontSize: 12)),
                ]),
            ]),
          if (decisions > 0)
            Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text('$decisions decisions need your attention',
                    style: TextStyle(
                        color: employeeTone(context, const Color(0xFFAA650B)),
                        fontWeight: FontWeight.w600))),
          if (!showSummary) ...[
            Text("Today's field activity",
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800)),
            for (final row in people.take(5))
              ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: CircleAvatar(
                      radius: 16,
                      backgroundColor: _teal.withValues(alpha: .1),
                      child: Text(
                          '${row['name']}'
                              .trim()
                              .split(RegExp(r'\s+'))
                              .take(2)
                              .map((s) => s.isEmpty ? '' : s[0])
                              .join(),
                          style: const TextStyle(fontSize: 11))),
                  title: Text('${row['name']}',
                      style: const TextStyle(
                          fontSize: 13, fontWeight: FontWeight.w600)),
                  subtitle: Text(leadershipWorkState(row),
                      style: const TextStyle(fontSize: 11)),
                  trailing:
                      employeeSection(overview, 'calls') == 'not_permitted'
                          ? null
                          : Text('${employeeNumber(row['completed'])} calls',
                              style: const TextStyle(fontSize: 12))),
          ],
          ExpansionTile(
              // Expansion booleans must not share the parent scroll offset's slot.
              key: PageStorageKey('dashboard-workforce:${overview['scope']}'),
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              title: Text(
                  'Today across ${overview['scope'] == 'organisation' ? 'the organisation' : 'your team'}',
                  style: Theme.of(context).textTheme.bodyMedium),
              children: [
                if (grouped.isNotEmpty)
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final entry in grouped.entries)
                      Chip(label: Text('${entry.key} · ${entry.value}')),
                  ]),
                if (people.isEmpty)
                  const Padding(
                      padding: EdgeInsets.all(12),
                      child:
                          Text('No active employees in this reporting scope.')),
                for (final row in people)
                  ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text('${row['name']}'),
                      subtitle: Text(leadershipWorkState(row)),
                      trailing: employeeSection(overview, 'calls') ==
                              'not_permitted'
                          ? null
                          : Text('${employeeNumber(row['completed'])} calls')),
                if ((today['total'] as num? ?? 0) > people.length)
                  const Text(
                      'First 50 people shown. Explore the team comparison for everyone.'),
                if (employeeRows(overview['actions'])
                    .any((a) => a['path'] == '/live'))
                  TextButton.icon(
                      onPressed: () => open('/live'),
                      icon: const Icon(Icons.location_on_outlined),
                      label: const Text('Open Live Tracking')),
              ]),
        ]));
  }
}

/// One paginated response powers both the compact comparison and its details.
class LeadershipComparison extends StatefulWidget {
  const LeadershipComparison(
      {super.key,
      required this.data,
      required this.group,
      required this.page,
      required this.search,
      required this.onGroup,
      required this.onSearch,
      required this.onPage,
      required this.onDrill,
      this.loading = false,
      this.failed = false,
      this.callsPermitted = true,
      this.coveragePermitted = true,
      this.salesPermitted = true,
      this.reportsPermitted = true});
  final EmployeeData? data;
  final String group, search;
  final int page;
  final bool loading, failed, callsPermitted, salesPermitted, reportsPermitted;
  final bool coveragePermitted;
  final void Function(String) onGroup, onSearch;
  final void Function(int) onPage;
  final void Function(EmployeeData) onDrill;
  @override
  State<LeadershipComparison> createState() => _LeadershipComparisonState();
}

class _LeadershipComparisonState extends State<LeadershipComparison> {
  bool details = false;
  @override
  Widget build(BuildContext context) {
    final rows = employeeRows(widget.data?['items']);
    final total = widget.data?['total'] as num?;
    final maxCalls = rows.fold<num>(
        1,
        (value, r) => math.max(value,
            math.max(r['calls'] as num? ?? 0, r['plannedCalls'] as num? ?? 0)));
    final branches = widget.group == 'branches';
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(branches ? 'Reporting-branch comparison' : 'Employee comparison',
          style: Theme.of(context)
              .textTheme
              .titleMedium
              ?.copyWith(fontWeight: FontWeight.w800)),
      const SizedBox(height: 6),
      Text(
          widget.callsPermitted
              ? 'Completed / planned calls · alphabetical order'
              : 'People in your authorised scope',
          style: Theme.of(context).textTheme.bodySmall),
      Wrap(spacing: 8, children: [
        for (final group in ['branches', 'employees'])
          ChoiceChip(
              labelStyle: TextStyle(
                  color: employeeTone(
                      context,
                      widget.group == group
                          ? _teal
                          : Theme.of(context).colorScheme.onSurface)),
              checkmarkColor: employeeTone(context, _teal),
              selectedColor: _teal.withValues(alpha: .12),
              label: Text(group == 'branches' ? 'Branches' : 'Employees'),
              selected: widget.group == group,
              onSelected: (_) => widget.onGroup(group)),
      ]),
      if (widget.loading && widget.data == null)
        const LinearProgressIndicator(),
      if (widget.failed)
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Text('Team comparison is temporarily unavailable.')),
      if (!widget.loading && !widget.failed && rows.isEmpty)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: 20),
            child: Text(widget.search.isEmpty
                ? 'No employees in this scope.'
                : 'No matching employees.')),
      for (final row in rows.take(6))
        InkWell(
            onTap: () => widget.onDrill(row),
            borderRadius: BorderRadius.circular(10),
            child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(children: [
                        Expanded(
                            child: Text('${row['name']}',
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    fontWeight: FontWeight.w600))),
                        const SizedBox(width: 8),
                        Text(widget.callsPermitted
                            ? '${employeeNumber(row['calls'])} / ${employeeNumber(row['plannedCalls'])}'
                            : '${employeeNumber(row['headcount'])} people'),
                        const Icon(Icons.chevron_right, size: 18),
                      ]),
                      if (widget.callsPermitted && row['calls'] != null) ...[
                        const SizedBox(height: 7),
                        LinearProgressIndicator(
                            value: ((row['calls'] as num) / maxCalls)
                                .clamp(0, 1)
                                .toDouble(),
                            color: _teal,
                            backgroundColor: _teal.withValues(alpha: .08),
                            minHeight: 7,
                            borderRadius: BorderRadius.circular(8)),
                        if (row['plannedCalls'] is num) ...[
                          const SizedBox(height: 3),
                          LinearProgressIndicator(
                              value: ((row['plannedCalls'] as num) / maxCalls)
                                  .clamp(0, 1)
                                  .toDouble(),
                              color: const Color(0xFFB9CDE5),
                              backgroundColor: Colors.transparent,
                              minHeight: 5,
                              borderRadius: BorderRadius.circular(8))
                        ],
                      ],
                    ]))),
      if (rows.length > 6 || (total ?? 0) > rows.length)
        Text(
            'Showing ${math.min(rows.length, 6)} of ${employeeNumber(total)} results',
            style: Theme.of(context).textTheme.bodySmall),
      TextButton.icon(
          onPressed: () => setState(() => details = !details),
          icon: Icon(details ? Icons.expand_less : Icons.people_outline),
          label: Text(details ? 'Hide team details' : 'Explore team details')),
      if (details) ...[
        TextField(
            key: ValueKey('leadership-search:${widget.search}'),
            controller: null,
            decoration: InputDecoration(
                labelText: 'Search employees or branch heads',
                hintText: widget.search,
                prefixIcon: const Icon(Icons.search),
                suffixIcon: widget.search.isEmpty
                    ? null
                    : IconButton(
                        tooltip: 'Clear search',
                        onPressed: () => widget.onSearch(''),
                        icon: const Icon(Icons.close))),
            textInputAction: TextInputAction.search,
            onSubmitted: widget.onSearch),
        for (final row in rows)
          ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(
                  '${row['name']}${row['active'] == false ? ' · Inactive' : ''}'),
              subtitle: Text([
                if ('${row['designation'] ?? ''}'.trim().isNotEmpty)
                  '${row['designation']}',
                if (branches)
                  '${employeeNumber(row['headcount'])} active people',
                if (widget.callsPermitted)
                  '${employeeNumber(row['calls'])} calls · ${employeeNumber(row['reach'])} clients reached',
                if (widget.coveragePermitted &&
                    employeeMap(row['coverage'])['percent'] != null)
                  '${employeeNumber(employeeMap(row['coverage'])['covered'])} / ${employeeNumber(employeeMap(row['coverage'])['assigned'])} clients covered',
                if (widget.salesPermitted)
                  row['target'] == null
                      ? 'No sales target assigned'
                      : 'Secondary sales ₹${employeeNumber(row['achieved'])} / ₹${employeeNumber(row['target'])}\n${row['targetPeriod'] ?? ''}',
                if (widget.reportsPermitted)
                  '${employeeNumber(row['awaitingDcrReview'])} DCRs awaiting review',
              ].join('\n')),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => widget.onDrill(row)),
        Row(children: [
          IconButton(
              tooltip: 'Previous page',
              onPressed:
                  widget.page > 1 ? () => widget.onPage(widget.page - 1) : null,
              icon: const Icon(Icons.chevron_left)),
          Expanded(
              child: Text(
                  'Page ${widget.page} · ${employeeNumber(total)} results',
                  textAlign: TextAlign.center)),
          IconButton(
              tooltip: 'Next page',
              onPressed: widget.page * 50 < (total ?? 0)
                  ? () => widget.onPage(widget.page + 1)
                  : null,
              icon: const Icon(Icons.chevron_right)),
        ]),
      ],
    ]));
  }
}

class LeadershipAdministration extends StatelessWidget {
  const LeadershipAdministration(
      {super.key,
      required this.exceptions,
      required this.open,
      required this.permitted});
  final EmployeeData exceptions;
  final void Function(String) open;
  final bool Function(String) permitted;
  @override
  Widget build(BuildContext context) {
    final rows = [
      if (permitted('territories'))
        (
          'headquartersAwaitingSetup',
          'Headquarters need setup',
          '/territories'
        ),
      if (permitted('coverage'))
        ('clientsAwaitingLocation', 'Clients need a location', '/coverage'),
      if (permitted('targets'))
        ('missingCallTargets', 'Employees without call targets', '/targets'),
      if (permitted('sales_targets'))
        ('missingSalesTargets', 'Reps without sales targets', '/sales-targets'),
    ]
        .where((r) => exceptions[r.$1] is num && (exceptions[r.$1] as num) > 0)
        .toList();
    if (rows.isEmpty) return const SizedBox.shrink();
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Administration follow-ups',
          style: Theme.of(context)
              .textTheme
              .titleMedium
              ?.copyWith(fontWeight: FontWeight.w800)),
      for (final row in rows)
        ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.build_circle_outlined, color: _violet),
            title: Text(row.$2),
            trailing: Text(employeeNumber(exceptions[row.$1])),
            onTap: () => open(row.$3)),
    ]));
  }
}

class LeadershipSalesSummary extends StatelessWidget {
  const LeadershipSalesSummary(
      {super.key,
      required this.performance,
      required this.primary,
      required this.secondary,
      required this.open});
  final EmployeeData performance;
  final bool primary, secondary;
  final void Function(String) open;
  @override
  Widget build(BuildContext context) => EmployeeSurface(
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Order values',
            style: Theme.of(context)
                .textTheme
                .titleMedium
                ?.copyWith(fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        for (final key in [
          if (primary) 'primaryOrders',
          if (secondary) 'secondaryOrders'
        ])
          ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                  key == 'primaryOrders'
                      ? Icons.local_shipping_outlined
                      : Icons.storefront_outlined,
                  color: employeeTone(context, _violet)),
              title: Text(key == 'primaryOrders'
                  ? 'Primary orders'
                  : 'Secondary sales'),
              subtitle: Text(
                  employeeMap(performance[key]).isEmpty
                      ? 'Temporarily unavailable'
                      : '₹${employeeNumber(employeeMap(performance[key])[key == 'primaryOrders' ? 'value' : 'current'])}',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w700)),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => open(
                  key == 'primaryOrders' ? '/orders' : '/secondary-orders')),
        Text(
            'Primary and secondary values are separate. Sales targets use eligible secondary sales.',
            style: Theme.of(context).textTheme.bodySmall),
      ]));
}
