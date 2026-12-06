// My Day / Daily Plan progress has to be measured against the approved plan.
//
// `completedCount` counts every visit logged today, including unplanned ones,
// so it cannot drive "2 of 8": a rep who made three walk-in calls and none of
// their planned stops showed as three-eighths done. These getters read each
// stop's own server-derived status instead.
//
// The status itself is matched on the target id, not the name — two chemists in
// a town can share a name, and ticking off the wrong one sends the rep to a
// client they have already seen.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart';

void main() {
  DailyPlan planWith(List<Map<String, dynamic>> stops, {List<Map<String, dynamic>> visits = const []}) =>
      DailyPlan.fromJson({
        'date': '2026-08-13',
        'repId': 'rep-1',
        'plannedStops': stops,
        'completedVisits': visits,
        'completedCount': visits.length,
        'samplesGiven': const [],
        'sampleAllocations': const [],
        'expenses': const [],
        'totalExpense': 0,
      });

  Map<String, dynamic> stop(
    String id, {
    String type = 'doctor',
    String status = 'planned',
    double? lat,
    double? lng,
  }) =>
      {
        'type': type,
        'id': id,
        'name': 'Stop $id',
        'status': status,
        if (lat != null) 'lat': lat,
        if (lng != null) 'lng': lng,
      };

  group('parsing', () {
    test('carries coordinates, status and the visit it produced', () {
      final p = planWith([
        {
          'type': 'chemist',
          'id': 'c1',
          'name': 'MedPlus',
          'status': 'completed',
          'lat': 12.95,
          'lng': 77.6,
          'visitId': 'v1',
          'completedAt': '2026-08-13T10:30:00.000Z',
        },
      ]);
      final s = p.plannedStops.single;
      expect(s.type, 'chemist');
      expect(s.lat, 12.95);
      expect(s.isDone, isTrue);
      expect(s.visitId, 'v1');
      expect(s.completedAt, isNotNull);
    });

    test('defaults to planned when the server sends no status', () {
      expect(planWith([{'type': 'doctor', 'id': 'd1', 'name': 'Dr A'}])
          .plannedStops.single.status, 'planned');
    });

    test('a stop with no coordinates still parses and still counts', () {
      final p = planWith([stop('d1')]);
      expect(p.plannedStops.single.hasLocation, isFalse);
      expect(p.plannedCount, 1);
    });
  });

  group('progress against the plan', () {
    final p = planWith([
      stop('d1', status: 'completed'),
      stop('c1', type: 'chemist', status: 'missed'),
      stop('s1', type: 'stockist'),
      stop('f1', type: 'farm'),
    ]);

    test('counts completed, missed and remaining from the stops', () {
      expect(p.plannedCompletedCount, 1);
      expect(p.missedCount, 1);
      expect(p.remainingCount, 2);
      expect(p.plannedCount, 4);
    });

    test('unplanned visits do not inflate plan progress', () {
      // Three walk-in calls, no planned stop touched: still 0 of 2.
      final walkIns = planWith(
        [stop('d1'), stop('c1', type: 'chemist')],
        visits: [
          {'id': 'v1', 'name': 'Walk-in A', 'status': 'completed'},
          {'id': 'v2', 'name': 'Walk-in B', 'status': 'completed'},
          {'id': 'v3', 'name': 'Walk-in C', 'status': 'completed'},
        ],
      );
      expect(walkIns.completedCount, 3);
      expect(walkIns.plannedCompletedCount, 0);
      expect(walkIns.remainingCount, 2);
    });

    test('a missed stop is not still remaining', () {
      // Otherwise the day never finishes: the rep skips a closed clinic and the
      // counter sticks at "1 remaining" forever.
      expect(p.remainingCount, isNot(contains(p.missedCount)));
      expect(p.plannedCompletedCount + p.missedCount + p.remainingCount, p.plannedCount);
    });
  });

  group('the next stop', () {
    test('is the first pending one, in plan order', () {
      final p = planWith([
        stop('d1', status: 'completed'),
        stop('c1', type: 'chemist', status: 'missed'),
        stop('s1', type: 'stockist'),
        stop('f1', type: 'farm'),
      ]);
      expect(p.nextStop?.id, 's1');
    });

    test('skips missed stops rather than sending the rep back', () {
      final p = planWith([
        stop('c1', type: 'chemist', status: 'missed'),
        stop('d1'),
      ]);
      expect(p.nextStop?.id, 'd1');
    });

    test('is null once every stop is closed out', () {
      final p = planWith([
        stop('d1', status: 'completed'),
        stop('c1', type: 'chemist', status: 'missed'),
      ]);
      expect(p.nextStop, isNull);
    });
  });

  group('additional visits', () {
    test('are parsed and identifiable by id', () {
      final p = DailyPlan.fromJson({
        'date': '2026-08-13',
        'repId': 'rep-1',
        'plannedStops': const [],
        'completedVisits': const [
          {'id': 'v1', 'name': 'Dr Planned', 'status': 'completed'},
          {'id': 'v2', 'name': 'Dr Walk-in', 'status': 'completed'},
        ],
        'additionalVisits': const [
          {'id': 'v2', 'name': 'Dr Walk-in', 'status': 'completed'},
        ],
        'completedCount': 2,
        'samplesGiven': const [],
        'sampleAllocations': const [],
        'expenses': const [],
        'totalExpense': 0,
      });
      expect(p.additionalVisits, hasLength(1));
      expect(p.additionalVisitIds, contains('v2'));
      expect(p.additionalVisitIds, isNot(contains('v1')));
    });

    test('default to empty when the server sends none', () {
      final p = planWith([stop('d1')]);
      expect(p.additionalVisits, isEmpty);
      expect(p.additionalVisitIds, isEmpty);
    });
  });

  group('mapping', () {
    test('only plots stops that have coordinates', () {
      final p = planWith([
        stop('d1', lat: 12.9, lng: 77.5),
        stop('c1', type: 'chemist'),
      ]);
      expect(p.mappableStops, hasLength(1));
      expect(p.plannedCount, 2, reason: 'the unplottable stop stays in the day');
    });
  });
}
