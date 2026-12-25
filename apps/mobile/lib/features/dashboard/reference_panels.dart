import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'employee_dashboard.dart';

/// Bundled vector decoration; no network, animation, or geographic claims.
class DashboardIllustration extends StatelessWidget {
  const DashboardIllustration({super.key, this.business = false});
  final bool business;
  @override
  Widget build(BuildContext context) => ExcludeSemantics(
      child: SizedBox(
          width: 120,
          height: 100,
          child: CustomPaint(painter: _IllustrationPainter(business))));
}

class _IllustrationPainter extends CustomPainter {
  _IllustrationPainter(this.business);
  final bool business;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint();
    void rect(double x, double y, double w, double h, Color c) {
      canvas.drawRRect(
          RRect.fromRectAndRadius(
              Rect.fromLTWH(x, y, w, h), const Radius.circular(5)),
          paint..color = c);
    }

    for (var i = 0; i < 5; i++) {
      rect(i * 25.0, 80 - i * 9.0, 20, 30 + i * 9.0,
          Colors.white.withValues(alpha: .08));
    }
    if (business) {
      rect(24, 32, 30, 64, const Color(0xFF8DD5DF));
      rect(60, 14, 32, 82, const Color(0xFFB4E5E6));
      for (var i = 0; i < 3; i++) {
        for (var j = 0; j < 4; j++) {
          rect(29 + i * 6.0, 40 + j * 11.0, 3, 5, const Color(0xFF278B9E));
          rect(66 + i * 7.0, 24 + j * 15.0, 4, 7, const Color(0xFF278B9E));
        }
      }
    } else {
      for (var i = 0; i < 3; i++) {
        final x = 22 + i * 35.0, y = i == 1 ? 20.0 : 34.0;
        canvas.drawCircle(
            Offset(x, y), 10, paint..color = const Color(0xFFF1C2A2));
        canvas.drawArc(
            Rect.fromCircle(center: Offset(x, y - 2), radius: 10),
            math.pi,
            math.pi,
            false,
            paint
              ..color = const Color(0xFF193E50)
              ..strokeWidth = 5
              ..style = PaintingStyle.stroke);
        paint.style = PaintingStyle.fill;
        rect(x - 13, y + 13, 26, 38,
            i == 1 ? const Color(0xFFD6EEEE) : const Color(0xFF63B8C3));
      }
      rect(5, 86, 108, 8, const Color(0xFF94D1D7));
    }
  }

  @override
  bool shouldRepaint(_IllustrationPainter old) => old.business != business;
}

class DashboardStops extends StatelessWidget {
  const DashboardStops({super.key, required this.overview, required this.open});
  final EmployeeData overview;
  final void Function(String) open;
  @override
  Widget build(BuildContext context) {
    if (employeeMap(overview['sectionStates'])['plans'] == 'not_permitted') {
      return const SizedBox.shrink();
    }
    final raw = employeeMap(employeeMap(overview['today'])['stops']);
    final rows = employeeRows(raw['items']);
    final total = raw['total'];
    final today = employeeMap(overview['today']);
    final path = raw['path'] as String? ?? '/daily-plan';
    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Expanded(
            child: Text("Today's plan",
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800))),
        TextButton(
            onPressed: () => open(path), child: const Text('View full plan'))
      ]),
      if (rows.isEmpty)
        Text(
            today['planned'] == null
                ? 'Plan temporarily unavailable'
                : today['planned'] == 0
                    ? 'No planned stops today · Unplanned visits are welcome.'
                    : '${employeeNumber(today['plannedCompleted'])} of ${employeeNumber(today['planned'])} stops complete · Open your plan for details.',
            style: Theme.of(context).textTheme.bodySmall)
      else ...[
        Text(
            '${employeeNumber(today['plannedCompleted'])} of ${employeeNumber(total)} stops complete',
            style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: 10),
        SizedBox(
            height: 110 *
                (MediaQuery.textScalerOf(context).scale(14) / 14).clamp(1, 2),
            child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: rows.length,
                separatorBuilder: (_, __) => const SizedBox(width: 10),
                itemBuilder: (context, i) {
                  final r = rows[i], done = r['status'] == 'completed';
                  return SizedBox(
                      width: 174 *
                          (MediaQuery.textScalerOf(context).scale(14) / 14)
                              .clamp(1, 1.4),
                      child: Material(
                          color: (done ? Colors.green : Colors.teal)
                              .withValues(alpha: .06),
                          borderRadius: BorderRadius.circular(12),
                          child: InkWell(
                              borderRadius: BorderRadius.circular(12),
                              onTap: () => open(path),
                              child: Padding(
                                  padding: const EdgeInsets.all(12),
                                  child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Row(children: [
                                          Icon(
                                              done
                                                  ? Icons.check_circle_outline
                                                  : Icons.location_on_outlined,
                                              size: 19,
                                              color: done
                                                  ? Colors.green
                                                  : Colors.teal),
                                          const SizedBox(width: 6),
                                          Text(
                                              r['appointmentTime'] as String? ??
                                                  'Stop ${r['sequence']}')
                                        ]),
                                        const SizedBox(height: 7),
                                        Text(
                                            r['name'] as String? ??
                                                'Planned ${r['targetType']}',
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(
                                                fontWeight: FontWeight.w600)),
                                        const Spacer(),
                                        Text(
                                            done
                                                ? 'Completed'
                                                : r['status'] == 'unknown'
                                                    ? 'Update unavailable'
                                                    : const {
                                                          'arrived': 'Arrived',
                                                          'checked_in':
                                                              'Checked in',
                                                          'skipped': 'Skipped',
                                                          'unsuccessful':
                                                              'Unsuccessful'
                                                        }[r['status']] ??
                                                        'Planned',
                                            style: Theme.of(context)
                                                .textTheme
                                                .labelSmall)
                                      ])))));
                }))
      ]
    ]));
  }
}

class DashboardCoverageRing extends StatelessWidget {
  const DashboardCoverageRing(
      {super.key, required this.covered, required this.assigned});
  final num covered, assigned;
  @override
  Widget build(BuildContext context) {
    final ratio =
        assigned > 0 ? (covered / assigned).clamp(0, 1).toDouble() : null;
    return Semantics(
        label: ratio == null
            ? 'Coverage denominator unavailable'
            : '${(ratio * 100).round()} percent, $covered of $assigned clients reached',
        child: SizedBox(
            width: 124,
            height: 124,
            child: Stack(alignment: Alignment.center, children: [
              SizedBox.expand(
                  child: CircularProgressIndicator(
                      value: ratio ?? 0,
                      strokeWidth: 12,
                      color: const Color(0xFF008B8F),
                      backgroundColor: Theme.of(context)
                          .colorScheme
                          .outlineVariant
                          .withValues(alpha: .35))),
              Column(mainAxisSize: MainAxisSize.min, children: [
                Text(ratio == null ? '—' : '${(ratio * 100).round()}%',
                    style: Theme.of(context)
                        .textTheme
                        .headlineSmall
                        ?.copyWith(fontWeight: FontWeight.w800)),
                Text('${employeeNumber(covered)} / ${employeeNumber(assigned)}',
                    style: Theme.of(context).textTheme.labelSmall)
              ])
            ])));
  }
}

/// Daily/weekly/monthly aggregation is shared with the call chart, including partial buckets.
class DashboardPairedChart extends StatelessWidget {
  const DashboardPairedChart(
      {super.key,
      required this.title,
      required this.first,
      required this.second,
      this.firstLabel = 'Completed',
      this.secondLabel = 'Planned',
      this.money = false,
      this.available = true});
  final String title, firstLabel, secondLabel;
  final List<EmployeeData> first, second;
  final bool money, available;
  @override
  Widget build(BuildContext context) {
    // Calls are integers; monetary series aggregate in paise to retain decimals.
    List<CallBucket> buckets(List<EmployeeData> rows) =>
        employeeCallBuckets(rows
            .map((r) => {
                  ...r,
                  'value': money
                      ? ((r['value'] as num? ?? 0) * 100).round()
                      : r['value']
                })
            .toList());
    final a = buckets(first),
        b = buckets(second),
        other = {for (final v in b) v.from.toIso8601String(): v};
    final maxValue = [...a, ...b].fold<num>(0, (m, r) => math.max(m, r.value));
    final maximum = maxValue <= 1
        ? 1
        : math.pow(10, (math.log(maxValue) / math.ln10).floor()).toDouble();
    final ceiling = maxValue <= 1
        ? 1
        : money
            ? (maxValue / maximum).ceil() * maximum
            : (maxValue / 2).ceil() * 2;
    String value(num n) => money
        ? '₹${NumberFormat('#,##0.##').format(n / 100)}'
        : employeeNumber(n);
    String axis(num n) => money
        ? '₹${NumberFormat.compact(locale: 'en_IN').format(n / 100)}'
        : employeeNumber(n);
    void details(CallBucket row) {
      final paired = other[row.from.toIso8601String()];
      showModalBottomSheet<void>(
          context: context,
          useRootNavigator: true,
          builder: (context) => SafeArea(
              child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(row.detail,
                            style: Theme.of(context).textTheme.titleMedium),
                        const SizedBox(height: 12),
                        Text('$firstLabel: ${value(row.value)}'),
                        if (secondLabel.isNotEmpty)
                          Text(
                              '$secondLabel: ${paired == null ? 'Unavailable' : value(paired.value)}')
                      ]))));
    }

    return EmployeeSurface(
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(title,
          style: Theme.of(context)
              .textTheme
              .titleMedium
              ?.copyWith(fontWeight: FontWeight.w800)),
      const SizedBox(height: 8),
      Wrap(spacing: 14, children: [
        Text('● $firstLabel',
            style: TextStyle(
                fontSize: 12,
                color: employeeTone(context, const Color(0xFF008B8F)))),
        if (secondLabel.isNotEmpty)
          Text('● $secondLabel',
              style: TextStyle(
                  fontSize: 12,
                  color: employeeTone(context, const Color(0xFF8874C4))))
      ]),
      if (!available)
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 32),
            child: Text('Temporarily unavailable'))
      else if (a.isEmpty || maxValue == 0)
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 32),
            child: Text('No activity in this period.'))
      else
        LayoutBuilder(builder: (context, box) {
          final labelCount = box.maxWidth < 500 ? 4 : 6;
          final count = math.min(labelCount, a.length);
          final indexes = List.generate(count,
                  (i) => ((a.length - 1) * i / math.max(1, count - 1)).round())
              .toSet();
          Widget bar(num? amount, Color color) => Flexible(
                  child: Container(
                margin: const EdgeInsets.symmetric(horizontal: 1),
                width: 18,
                height: amount == null
                    ? 0
                    : math.max(1, amount / ceiling * 146).toDouble(),
                decoration: BoxDecoration(
                    color: color,
                    borderRadius:
                        const BorderRadius.vertical(top: Radius.circular(3))),
              ));
          Widget group(CallBucket row) {
            final paired = other[row.from.toIso8601String()];
            return Expanded(
                child: Tooltip(
              message:
                  '${row.detail}\n$firstLabel: ${value(row.value)}\n$secondLabel: ${paired == null ? 'Unavailable' : value(paired.value)}',
              triggerMode: TooltipTriggerMode.longPress,
              child: InkWell(
                  onTap: () => details(row),
                  child: SizedBox(
                    height: 156,
                    child: Row(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          bar(row.value, const Color(0xFF008B8F)),
                          if (secondLabel.isNotEmpty)
                            bar(paired?.value, const Color(0xFFB9CDE5))
                        ]),
                  )),
            ));
          }

          return Column(children: [
            const SizedBox(height: 16),
            SizedBox(
                height: 156,
                child: Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      SizedBox(
                          width: 42,
                          child: Column(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(axis(ceiling),
                                    style:
                                        Theme.of(context).textTheme.labelSmall),
                                if (ceiling > 1)
                                  Text(axis((ceiling / 2).floor()),
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall),
                                Text('0',
                                    style:
                                        Theme.of(context).textTheme.labelSmall),
                              ])),
                      Expanded(
                          child: Row(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: a.map(group).toList())),
                    ])),
            const SizedBox(height: 8),
            Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: indexes
                    .map((i) => Expanded(
                        child: Text(a[i].label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            textAlign: i == indexes.first
                                ? TextAlign.left
                                : i == indexes.last
                                    ? TextAlign.right
                                    : TextAlign.center,
                            style: Theme.of(context).textTheme.labelSmall)))
                    .toList()),
            if (a.any((b) => b.partial))
              const Text('Includes partial periods',
                  style: TextStyle(fontSize: 11)),
          ]);
        }),
      if (available && a.isNotEmpty)
        ExpansionTile(
            key: PageStorageKey('dashboard-chart:$title'),
            maintainState: true,
            tilePadding: EdgeInsets.zero,
            title: const Text('Chart details', style: TextStyle(fontSize: 12)),
            children: [
              SizedBox(
                  height: 160,
                  child: ListView(children: [
                    for (final row in a)
                      ListTile(
                          dense: true,
                          title: Text(row.detail),
                          subtitle: Text(
                              '$firstLabel: ${value(row.value)} · $secondLabel: ${other[row.from.toIso8601String()] == null ? 'Unavailable' : value(other[row.from.toIso8601String()]!.value)}'))
                  ]))
            ])
    ]));
  }
}
