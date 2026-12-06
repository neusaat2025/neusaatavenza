import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:fl_chart/fl_chart.dart';
import 'package:intl/intl.dart';
import 'employee_dashboard.dart';
import 'reference_panels.dart';

String salesMoney(dynamic value) =>
    value is num ? '₹${NumberFormat('#,##0.##', 'en_IN').format(value)}' : '—';

class SalesDashboard extends StatelessWidget {
  const SalesDashboard(
      {super.key,
      required this.data,
      required this.period,
      required this.filters,
      required this.permissions,
      required this.change,
      required this.open,
      this.team = false,
      this.organisation = false,
      this.loading = false,
      this.failed = false});
  final EmployeeData? data;
  final EmployeeData period;
  final Map<String, String> filters;
  final Map<String, bool> permissions;
  final void Function(Map<String, String>) change;
  final void Function(String) open;
  final bool team, loading, failed, organisation;

  @override
  Widget build(BuildContext context) {
    final primary = permissions['primary'] == true,
        secondary = permissions['secondary'] == true;
    final type = primary && (!secondary || filters['salesType'] == 'primary')
        ? 'primary'
        : 'secondary';
    final s = employeeMap(data?[type]), target = employeeMap(data?['target']);
    final savedAt = DateTime.tryParse('${data?['_savedAt']}');
    final targetAllowed = permissions['target'] == true;
    final targetAvailable = targetAllowed && target['state'] == 'available';
    final summary = <(String, String, String)>[
      (
        type == 'primary' ? 'Primary order value' : 'Secondary sales',
        salesMoney(s['current']),
        'Eligible orders'
      ),
      (
        'Comparable change',
        s.isEmpty
            ? '—'
            : s['percent'] == null
                ? salesMoney(s['change'])
                : '${s['percent']}%',
        s.isEmpty
            ? 'Comparison unavailable'
            : s['percent'] == null
                ? 'No previous baseline'
                : 'Same elapsed period'
      ),
      ('Orders', employeeNumber(s['count']), 'Submitted eligible orders'),
      if (type == 'primary')
        (
          'Average order value',
          salesMoney(s['averageOrderValue']),
          'Per eligible order'
        )
      else if (targetAllowed)
        (
          'Target achieved',
          targetAvailable ? '${target['percent']}%' : '—',
          '${employeeMap(target['period'])['label'] ?? 'Configured period'}'
        ),
    ];
    final series = employeeMap(s['series']);
    final current = employeeRows(series['current']);
    final previous = employeeRows(series['alignedPrevious'])
        .where((r) => r['value'] is num)
        .toList();
    final comparison = employeeMap(data?['comparison']);
    final remainder = employeeRows(series['previousRemainder']);
    final rows = employeeRows(comparison['items']);
    final valueMaximum = (comparison['valueMaximum'] as num?) ??
        rows.fold<num>(
            1, (maximum, row) => math.max(maximum, row['value'] as num? ?? 0));
    Widget surface(String title, List<Widget> children) => EmployeeSurface(
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
              Text(title,
                  style: Theme.of(context)
                      .textTheme
                      .titleMedium
                      ?.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              ...children
            ]));
    Widget select(String label, String selected, Map<String, String> values,
            void Function(String) apply) =>
        SizedBox(
            width: 240,
            child: DropdownButton<String>(
                value:
                    values.containsKey(selected) ? selected : values.keys.first,
                isExpanded: true,
                underline: const SizedBox.shrink(),
                items: values.entries
                    .map((e) => DropdownMenuItem(
                        value: e.key,
                        child: Text(e.value,
                            maxLines: 1, overflow: TextOverflow.ellipsis)))
                    .toList(),
                onChanged: (v) {
                  if (v != null) apply(v);
                },
                hint: Text(label)));
    final mix = employeeRows(data?['customerMix']);
    final mixMax =
        mix.fold<num>(1, (m, r) => math.max(m, r['value'] as num? ?? 0));
    return LayoutBuilder(builder: (context, constraints) {
      final wide = constraints.maxWidth >= 640;
      final panels = <Widget>[
        DashboardPairedChart(
            title:
                '${team ? 'Team ' : ''}sales trend${remainder.isEmpty ? '' : ' (aligned days)'}',
            first: current,
            second: previous,
            firstLabel: 'Current',
            secondLabel: 'Previous',
            money: true,
            available: s.isNotEmpty),
        if (remainder.isNotEmpty)
          surface('Additional previous-period days', [
            Text(
                'The previous complete period has additional days outside the aligned chart. These remain included in its total of ${salesMoney(s['previous'])}.'),
            ...remainder.map((r) => ListTile(
                title: Text('${r['date']}'),
                trailing: Text(salesMoney(r['value']))))
          ]),
        if (type == 'secondary' && targetAllowed)
          surface('Configured target progress', [
            if (targetAvailable) ...[
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                SizedBox(
                    width: 94,
                    height: 94,
                    child: Stack(alignment: Alignment.center, children: [
                      SizedBox.expand(
                          child: CircularProgressIndicator(
                              value: ((target['percent'] as num) / 100)
                                  .clamp(0, 1)
                                  .toDouble(),
                              strokeWidth: 10,
                              color: const Color(0xFF8563C3),
                              backgroundColor: Theme.of(context)
                                  .colorScheme
                                  .surfaceContainerHighest)),
                      Text('${target['percent']}%',
                          style: Theme.of(context).textTheme.titleMedium)
                    ])),
                const SizedBox(width: 18),
                Expanded(
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                      Text(
                          '${salesMoney(target['actual'])} / ${salesMoney(target['amount'])}',
                          style: Theme.of(context).textTheme.titleMedium),
                      Text('${salesMoney(target['remaining'])} remaining'),
                      Text(
                          '${target['configured']} of ${target['eligible']} eligible employees targeted')
                    ]))
              ]),
              const SizedBox(height: 14),
              Text(
                  '${employeeMap(target['period'])['label']} · ${employeeMap(target['period'])['from']} – ${employeeMap(target['period'])['to']}',
                  style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 12),
              SalesCumulativeChart(
                  rows: employeeRows(target['cumulativeSeries']),
                  target: target['amount'] as num),
              Text(
                  'Untargeted sales in selected range: ${salesMoney(target['untargetedValue'])}',
                  style: Theme.of(context).textTheme.bodySmall),
            ] else
              Text(target['state'] == 'not_configured'
                  ? 'No targets assigned for this period.'
                  : target['state'] == 'not_applicable'
                      ? '${target['reason']}'
                      : 'Target information is temporarily unavailable.'),
          ]),
        if (type == 'secondary')
          surface('Sales by recorded client type', [
            if (data?['customerMix'] == null)
              const Text('Temporarily unavailable.')
            else if (mix.isEmpty)
              const Text('No eligible sales in this period.')
            else
              for (final row in mix)
                Padding(
                    padding: const EdgeInsets.only(bottom: 14),
                    child: Column(children: [
                      Row(children: [
                        Expanded(
                            child: Text(const {
                                  'doctor': 'Doctors',
                                  'chemist': 'Chemists',
                                  'stockist': 'Stockists',
                                  'farm': 'Farms'
                                }[row['type']] ??
                                'Unknown / unavailable type')),
                        Text(salesMoney(row['value']))
                      ]),
                      const SizedBox(height: 6),
                      LinearProgressIndicator(
                          value: ((row['value'] as num) / mixMax).toDouble(),
                          color: const Color(0xFF8563C3),
                          minHeight: 7),
                      const SizedBox(height: 4),
                      Align(
                          alignment: Alignment.centerLeft,
                          child: Text('${row['count']} orders',
                              style: Theme.of(context).textTheme.bodySmall))
                    ])),
          ]),
        if (team)
          surface(
              filters['group'] == 'branches'
                  ? 'Reporting-branch sales'
                  : 'Employee sales',
              [
                Wrap(spacing: 16, children: [
                  select(
                      'Group',
                      filters['group'] ?? 'employees',
                      {
                        'employees': 'Employees',
                        'branches': 'Reporting branches'
                      },
                      (v) => change({'group': v, 'page': '1'})),
                  select(
                      'Sort',
                      filters['sort'] ?? 'name',
                      {
                        'name': 'Alphabetical',
                        'value': 'Sales value',
                        if (type == 'secondary' && targetAllowed)
                          'achievement': 'Target achievement'
                      },
                      (v) => change({'sort': v, 'page': '1'}))
                ]),
                TextFormField(
                    key: ValueKey('sales-search:${filters['search']}'),
                    initialValue: filters['search'] ?? '',
                    decoration: const InputDecoration(
                        labelText: 'Search employees or branches',
                        prefixIcon: Icon(Icons.search)),
                    onFieldSubmitted: (v) =>
                        change({'search': v.trim(), 'page': '1'})),
                if (data == null)
                  Text(loading
                      ? 'Loading comparison…'
                      : 'Comparison temporarily unavailable.')
                else if (rows.isEmpty)
                  const Padding(
                      padding: EdgeInsets.all(16),
                      child: Text('No matching employees.')),
                const Text(
                    'Order values use the selected range. Achievement uses the configured target period.',
                    style: TextStyle(fontSize: 12)),
                for (final row in rows)
                  Column(children: [
                    ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text('${row['name']}'),
                        subtitle: Text(
                            '${row['orderCount'] ?? '—'} orders${row['target'] == null ? type == 'secondary' && targetAllowed ? target['state'] == 'temporarily_unavailable' ? ' · Target unavailable' : target['state'] == 'not_applicable' ? ' · Target not applicable' : ' · Target not configured' : '' : ' · ${salesMoney(row['achieved'])} / ${salesMoney(row['target'])} (${row['percent']}%)'}'),
                        trailing: Text(salesMoney(row['value'])),
                        onTap: () => change({
                              filters['group'] == 'branches' &&
                                      row['hasReportees'] == true
                                  ? 'teamId'
                                  : 'employeeId': '${row['id']}',
                              'group': 'employees',
                              'page': '1',
                              'search': ''
                            })),
                    if (row['value'] is num)
                      LinearProgressIndicator(
                          value: valueMaximum > 0
                              ? ((row['value'] as num) / valueMaximum)
                                  .clamp(0, 1)
                                  .toDouble()
                              : 0,
                          minHeight: 7,
                          color: const Color(0xFF8563C3),
                          semanticsLabel:
                              '${row['name']} eligible order value'),
                    if (targetAllowed &&
                        type == 'secondary' &&
                        row['percent'] is num) ...[
                      const SizedBox(height: 5),
                      LinearProgressIndicator(
                          value: ((row['percent'] as num) / 100)
                              .clamp(0, 1)
                              .toDouble(),
                          minHeight: 5,
                          color: const Color(0xFF17916C),
                          semanticsLabel:
                              '${row['name']} configured target achievement')
                    ],
                    const SizedBox(height: 12),
                  ]),
                Wrap(
                    spacing: 16,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      TextButton(
                          onPressed: (comparison['page'] as num? ?? 1) > 1
                              ? () => change({
                                    'page': '${(comparison['page'] as num) - 1}'
                                  })
                              : null,
                          child: const Text('Previous')),
                      Text(
                          'Page ${comparison['page'] ?? 1} · ${comparison['total'] ?? '—'} results'),
                      TextButton(
                          onPressed: (comparison['page'] as num? ?? 1) * 50 <
                                  (comparison['total'] as num? ?? 0)
                              ? () => change({
                                    'page': '${(comparison['page'] as num) + 1}'
                                  })
                              : null,
                          child: const Text('Next'))
                    ]),
              ]),
      ];
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Wrap(
            spacing: 12,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                  organisation
                      ? 'Organisation sales performance'
                      : team
                          ? 'Sales performance across your team'
                          : 'My sales performance',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800)),
              if (primary && secondary)
                select(
                    'Sales type',
                    type,
                    {
                      'secondary': 'Secondary sales',
                      'primary': 'Primary orders'
                    },
                    (v) =>
                        change({'salesType': v, 'sort': 'name', 'page': '1'}))
            ]),
        const SizedBox(height: 10),
        Text(
            '${employeeMap(period['current'])['from']} – ${employeeMap(period['current'])['to']} · compared with ${employeeMap(period['previous'])['from']} – ${employeeMap(period['previous'])['to']}',
            style: Theme.of(context).textTheme.bodySmall),
        if (loading) const LinearProgressIndicator(minHeight: 2),
        if (failed || data == null && !loading)
          const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Text(
                  'Detailed sales are temporarily unavailable. Saved figures, when available, remain visible.')),
        if ((data?['_savedSections'] as List? ?? []).isNotEmpty)
          Text(
              'Showing saved sales data${data?['_savedAt'] == null ? '' : ' · ${savedAt == null ? 'previous update' : DateFormat('d MMM, h:mm a').format(savedAt.toLocal())}'}. Some sections could not refresh.'),
        const SizedBox(height: 14),
        Wrap(
            spacing: 12,
            runSpacing: 12,
            children: summary
                .map((m) => SizedBox(
                    width: wide
                        ? (constraints.maxWidth - 36) / 4
                        : (constraints.maxWidth - 12) / 2,
                    child: EmployeeSurface(
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                          Text(m.$1,
                              style: Theme.of(context).textTheme.labelLarge),
                          const SizedBox(height: 10),
                          Text(m.$2,
                              style: Theme.of(context)
                                  .textTheme
                                  .titleLarge
                                  ?.copyWith(
                                      fontWeight: FontWeight.w800,
                                      color: const Color(0xFF8563C3))),
                          const SizedBox(height: 6),
                          Text(m.$3,
                              style: Theme.of(context).textTheme.bodySmall)
                        ]))))
                .toList()),
        const SizedBox(height: 14),
        Wrap(
            spacing: 14,
            runSpacing: 14,
            children: panels
                .map((panel) => SizedBox(
                    width: wide
                        ? (constraints.maxWidth - 14) / 2
                        : constraints.maxWidth,
                    child: panel))
                .toList()),
        if (employeeRows(data?['observations']).isNotEmpty) ...[
          const SizedBox(height: 14),
          surface(
              'Sales observations',
              employeeRows(data?['observations'])
                  .where((r) => r['path'] != '/sales-targets' || targetAllowed)
                  .take(3)
                  .map((r) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading:
                          const Icon(Icons.insights, color: Color(0xFF8563C3)),
                      title: Text('${r['text']}'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => open('${r['path']}')))
                  .toList())
        ],
      ]);
    });
  }
}

class SalesCumulativeChart extends StatelessWidget {
  const SalesCumulativeChart(
      {super.key, required this.rows, required this.target});
  final List<EmployeeData> rows;
  final num target;
  @override
  Widget build(BuildContext context) {
    if (rows.isEmpty) return const Text('No observed target-period activity.');
    final maximum =
        math.max(target.toDouble(), (rows.last['value'] as num).toDouble());
    return Column(children: [
      SizedBox(
          height: 170,
          child: LineChart(
              LineChartData(
                  minX: 0,
                  maxX: math.max(1, rows.length - 1).toDouble(),
                  minY: 0,
                  maxY: maximum > 0 ? maximum * 1.1 : 1,
                  gridData: const FlGridData(show: false),
                  borderData: FlBorderData(show: false),
                  titlesData: const FlTitlesData(show: false),
                  extraLinesData: ExtraLinesData(horizontalLines: [
                    HorizontalLine(
                        y: target.toDouble(),
                        color: const Color(0xFFB49CD8),
                        strokeWidth: 1,
                        dashArray: [5, 4])
                  ]),
                  lineTouchData: LineTouchData(
                      touchTooltipData: LineTouchTooltipData(
                          getTooltipItems: (spots) => spots
                              .map((s) => LineTooltipItem(
                                  '${rows[s.x.round()]['date']}\n${salesMoney(s.y)}',
                                  const TextStyle(color: Colors.white)))
                              .toList())),
                  lineBarsData: [
                    LineChartBarData(
                        spots: List.generate(
                            rows.length,
                            (i) => FlSpot(i.toDouble(),
                                (rows[i]['value'] as num).toDouble())),
                        color: const Color(0xFF8563C3),
                        barWidth: 3,
                        isCurved: false,
                        dotData: const FlDotData(show: false),
                        belowBarData: BarAreaData(
                            show: true,
                            color:
                                const Color(0xFF8563C3).withValues(alpha: .1)))
                  ]),
              duration: Duration.zero)),
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Flexible(
            child: Text(DateFormat('d MMM')
                .format(DateTime.parse('${rows.first['date']}')))),
        Flexible(
            child: Text(DateFormat('d MMM')
                .format(DateTime.parse('${rows.last['date']}'))))
      ]),
      const Text('Cumulative sales · Dashed line: full-period target',
          style: TextStyle(fontSize: 12)),
      ExpansionTile(
          key: const PageStorageKey('cumulative-sales-details'),
          maintainState: true,
          title: const Text('Cumulative chart details'),
          children: [
            Text('Full-period target: ${salesMoney(target)}'),
            SizedBox(
                height: 200,
                child: ListView(
                    children: rows
                        .map((r) => ListTile(
                            title: Text('${r['date']}'),
                            trailing: Text(salesMoney(r['value']))))
                        .toList()))
          ]),
    ]);
  }
}
