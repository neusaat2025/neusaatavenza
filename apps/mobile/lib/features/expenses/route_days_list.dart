import 'package:flutter/material.dart';

String _words(dynamic value) => '${value ?? ''}'.replaceAll('_', ' ');
List<Map<String, dynamic>> _maps(dynamic value) => (value as List? ?? const [])
    .map((v) => Map<String, dynamic>.from(v as Map))
    .toList();

/// Read-only: the server decides each day's Route from its verified calls.
class RouteDaysList extends StatelessWidget {
  const RouteDaysList({super.key, required this.days, this.lines = const []});
  final List<Map<String, dynamic>> days;

  /// Priced quotation lines, when a quotation has been requested.
  final List<Map<String, dynamic>> lines;

  static const _kmReasons = {
    'no_verified_calls': 'No verified calls',
    'client_without_route': 'Clients have no Route',
    'route_without_fare': 'No fare set for this Route',
  };

  String _status(Map<String, dynamic> day) {
    final work = day['workType'];
    if (work == 'leave' || work == 'holiday') {
      return work == 'leave' ? 'Leave' : 'Holiday';
    }
    return switch (day['status']) {
      'review_required' => 'Waiting for attendance review',
      'outside_enrollment' => 'Outside enrollment',
      _ => 'No workday evidence',
    };
  }

  String _amount(Map<String, dynamic> day) {
    if (day['fare'] != null) return 'INR ${day['fare']['amount']}';
    if (day['paidBy'] != 'km') return '—';
    for (final line in lines) {
      if (line['id'] == 'day:${day['date']}') return 'INR ${line['amount']}';
    }
    return ((day['verifiedMetres'] as num?) ?? 0) > 0 ? 'km × rate' : 'INR 0.00';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Travel by day', style: theme.textTheme.titleMedium),
        const SizedBox(height: 4),
        const Text(
            'Routes come from each day\'s verified calls. When several Routes were visited, only the highest fare is paid.'),
        const SizedBox(height: 8),
        for (final day in days) _card(theme, day),
      ],
    );
  }

  Widget _card(ThemeData theme, Map<String, dynamic> day) {
    final paidBy = day['paidBy'];
    final calls = Map<String, dynamic>.from(day['calls'] as Map? ?? const {});
    final total = (calls['total'] as num?)?.toInt() ?? 0;
    final metres = day['verifiedMetres'] as num?;
    final unplaced = (day['clientsWithoutRoute'] as List? ?? const []);
    final missed = (day['plannedRoutesWithoutCalls'] as List? ?? const []);
    final other = _maps(day['otherTravelExpenses']);
    final notes = [
      if (unplaced.isNotEmpty) 'No Route on record: ${unplaced.join(', ')}',
      for (final call in _maps(day['excludedCalls']))
        'Call not counted: ${call['client']} (${_words(call['reason'])})',
      if (missed.isNotEmpty) 'Planned but no verified call: ${missed.join(', ')}',
      if (other.isNotEmpty && paidBy == 'route')
        'Check for a double claim: ${other.map((e) => '${_words(e['category'])} INR ${e['amount']}').join(', ')} on the same date',
    ];
    return Card(
      key: ValueKey('route-day:${day['date']}'),
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(
                  child: Text('${day['date']}',
                      style: theme.textTheme.titleSmall)),
              Text(_amount(day), style: theme.textTheme.titleSmall),
            ]),
            Text(switch (paidBy) {
              'route' => 'Route fare',
              'km' => [
                  'Paid by kilometres',
                  if (_kmReasons[day['reason']] != null) _kmReasons[day['reason']]!,
                ].join(' · '),
              _ => _status(day),
            }),
            for (final route in _maps(day['routes']))
              Text(
                '${route['name']} · ${(double.tryParse('${route['amount']}') ?? 0) > 0 ? 'INR ${route['amount']}' : 'no fare'}',
                style: day['fare']?['routeId'] == route['routeId']
                    ? const TextStyle(fontWeight: FontWeight.w600)
                    : null,
              ),
            if (total > 0 || metres != null)
              Text([
                if (total > 0)
                  '$total ${total == 1 ? 'call' : 'calls'}${calls['planned'] == null ? '' : ' (${calls['planned']} planned, ${calls['additional']} additional)'}',
                if (metres != null) '${(metres / 1000).toStringAsFixed(2)} km recorded',
              ].join(' · ')),
            for (final note in notes)
              Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(note, style: theme.textTheme.bodySmall)),
          ],
        ),
      ),
    );
  }
}
