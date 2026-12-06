// Three defects reported against Daily Plan on 2026-08-15, from one screenshot.
//
// 1. Stops the plan already knew were completed still offered Start and Skip.
// 2. The Visits list was in no order at all: 9:04, 9:26, 11:36, 10:58, 11:38.
// 3. Times were UTC. A visit logged at 5:15 pm IST read as 11:45 am.
//
// (2) and (3) share a cause worth naming: a timestamp that is parsed but never
// converted is wrong *and* sorts wrong, and the display hides which it is.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart';

DayVisit visit(String name, String? completedAt, {String? scheduledAt}) =>
    DayVisit.fromJson({
      'id': name,
      'name': name,
      'status': 'completed',
      if (completedAt != null) 'completedAt': completedAt,
      if (scheduledAt != null) 'scheduledAt': scheduledAt,
    });

void main() {
  group('timestamps are shown in the device timezone', () {
    test('a UTC instant is converted, not printed as UTC', () {
      // The reported value: logged 5:15 pm IST, displayed 11:45 am.
      final v = visit('Tc', '2026-08-15T11:45:00.000Z');
      expect(v.completedAt!.isUtc, isFalse);
      expect(
        v.completedAt!.millisecondsSinceEpoch,
        DateTime.utc(2026, 8, 15, 11, 45).millisecondsSinceEpoch,
        reason: 'the instant must not move — only the zone it is read in',
      );
    });

    test('scheduledAt is converted too', () {
      final v = visit('X', null, scheduledAt: '2026-08-15T11:45:00.000Z');
      expect(v.scheduledAt!.isUtc, isFalse);
    });

    test('a stop completion time is converted as well', () {
      final s = PlannedStop.fromJson({
        'id': 'd1',
        'name': 'Dr A',
        'completedAt': '2026-08-15T11:45:00.000Z',
      });
      expect(s.completedAt!.isUtc, isFalse);
    });

    test('a missing timestamp stays null rather than becoming the epoch', () {
      expect(visit('X', null).completedAt, isNull);
    });
  });

  group('visits read as a timeline', () {
    // The exact out-of-order sequence from the report.
    final plan = DailyPlan.fromJson({
      'date': '2026-08-15',
      'repId': 'r1',
      'completedVisits': [
        {'id': '1', 'name': 'Tc', 'status': 'completed', 'completedAt': '2026-08-15T09:04:00Z'},
        {'id': '2', 'name': 'Velachery Pharma', 'status': 'completed', 'completedAt': '2026-08-15T11:36:00Z'},
        {'id': '3', 'name': 'Velachery Pharma', 'status': 'completed', 'completedAt': '2026-08-15T10:58:00Z'},
        {'id': '4', 'name': 'Dr. Mohan Shetty', 'status': 'completed', 'completedAt': '2026-08-15T11:38:00Z'},
        {'id': '5', 'name': 'Dr. Rekha Krishnan', 'status': 'completed', 'completedAt': '2026-08-15T09:26:00Z'},
      ],
    });

    test('they come back in the order they happened', () {
      expect(plan.completedVisits.map((v) => v.id).toList(),
          ['1', '5', '3', '2', '4']);
    });

    test('nothing is dropped by sorting', () {
      expect(plan.completedVisits, hasLength(5));
    });

    test('an undated visit sinks instead of claiming the top', () {
      final p = DailyPlan.fromJson({
        'date': '2026-08-15',
        'repId': 'r1',
        'completedVisits': [
          {'id': 'no-time', 'name': 'A', 'status': 'completed'},
          {'id': 'timed', 'name': 'B', 'status': 'completed', 'completedAt': '2026-08-15T09:04:00Z'},
        ],
      });
      expect(p.completedVisits.first.id, 'timed');
      expect(p.completedVisits.last.id, 'no-time');
    });

    test('additional visits are ordered the same way', () {
      final p = DailyPlan.fromJson({
        'date': '2026-08-15',
        'repId': 'r1',
        'additionalVisits': [
          {'id': 'late', 'name': 'A', 'status': 'completed', 'completedAt': '2026-08-15T14:00:00Z'},
          {'id': 'early', 'name': 'B', 'status': 'completed', 'completedAt': '2026-08-15T08:00:00Z'},
        ],
      });
      expect(p.additionalVisits.map((v) => v.id).toList(), ['early', 'late']);
    });

    test('it falls back to the scheduled time when nothing was recorded', () {
      // The row displays this same fallback, so the sort must use it too.
      final p = DailyPlan.fromJson({
        'date': '2026-08-15',
        'repId': 'r1',
        'completedVisits': [
          {'id': 'b', 'name': 'B', 'status': 'planned', 'scheduledAt': '2026-08-15T12:00:00Z'},
          {'id': 'a', 'name': 'A', 'status': 'planned', 'scheduledAt': '2026-08-15T10:00:00Z'},
        ],
      });
      expect(p.completedVisits.map((v) => v.id).toList(), ['a', 'b']);
    });
  });

  group('a completed stop is not offered again', () {
    final screen = File('lib/features/planner/day_planner_screen.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('the tile reads the done status it is already given', () {
      // `_fromPlannedStop` has always mapped the server status onto all four
      // values; the tile only ever looked at `skipped`.
      expect(screen, contains('slot.status == PlannedSlotStatus.done'));
    });

    test('a completed stop shows completion instead of Start', () {
      expect(screen,
          contains("if (done)\n                            const PrBadge('Completed'"));
    });

    test('a stop under way is not offered Skip', () {
      // Writing off a visit already in progress is not a state to offer.
      expect(screen, contains('slot.status == PlannedSlotStatus.enRoute'));
      expect(screen, contains("child: const Text('Resume')"));
    });

    test('a pending stop still gets both actions', () {
      // The fix must not disarm the normal case.
      expect(screen, contains("label: const Text('Start')"));
      expect(screen, contains("child: const Text('Skip')"));
    });
  });
}
