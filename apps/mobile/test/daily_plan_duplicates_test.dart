// Why one four-stop day recorded nine visits.
//
// From the 2026-08-15 screenshot: "4 planned · 9 completed · 100% 9/4", with
// Velachery Pharma logged three times and Dr. Mohan Shetty twice.
//
// Three causes, none of them the rep's:
//   1. A completed stop still offered Start, so it could be logged again.
//   2. Start sent `doctorId=` for every stop type, so a chemist or farm arrived
//      at the form as a doctor id matching no doctor — leaving the rep to
//      search by hand and pick, sometimes twice.
//   3. Progress divided *every* visit by the number planned, so the duplicates
//      it produced were then reported as 100% adherence.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart';

DailyPlan plan({required int planned, required int done, required int visits}) =>
    DailyPlan.fromJson({
      'date': '2026-08-15',
      'repId': 'r1',
      'plannedStops': [
        for (var i = 0; i < planned; i++)
          {'id': 's$i', 'name': 'Stop $i', 'status': i < done ? 'completed' : 'planned'},
      ],
      'completedVisits': [
        for (var i = 0; i < visits; i++)
          {'id': 'v$i', 'name': 'Visit $i', 'status': 'completed'},
      ],
      'completedCount': visits,
    });

void main() {
  group('progress is measured against the plan', () {
    test('the reported day no longer exceeds its own plan', () {
      // 4 planned, all 4 closed, 9 visits logged.
      final p = plan(planned: 4, done: 4, visits: 9);
      expect(p.progress, 1.0);
      expect(p.plannedCompletedCount, 4);
    });

    test('walk-ins do not inflate adherence', () {
      // Nothing planned was closed, so the plan is 0% done however busy the day.
      final p = plan(planned: 4, done: 0, visits: 5);
      expect(p.progress, 0.0);
    });

    test('partial progress is a real fraction, not a clamp', () {
      final p = plan(planned: 4, done: 1, visits: 6);
      expect(p.progress, 0.25);
    });

    test('extra calls are counted, not hidden', () {
      // They are real work; they just are not plan progress.
      expect(plan(planned: 4, done: 4, visits: 9).extraVisitCount, 5);
    });

    test('a day worked exactly to plan reports no extras', () {
      expect(plan(planned: 4, done: 4, visits: 4).extraVisitCount, 0);
    });

    test('extras never go negative', () {
      // Fewer visits than closed stops would otherwise print "-2 extra".
      expect(plan(planned: 4, done: 4, visits: 2).extraVisitCount, 0);
    });

    test('an unplanned day still shows honest progress', () {
      final p = plan(planned: 0, done: 0, visits: 3);
      expect(p.progress, 1.0);
    });

    test('an empty day is zero, not a division by zero', () {
      expect(plan(planned: 0, done: 0, visits: 0).progress, 0.0);
    });
  });

  group('a stop cannot be logged twice', () {
    final screen = File('lib/features/planner/day_planner_screen.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('starting a completed stop is refused', () {
      final fn = screen.substring(screen.indexOf('void _startVisit('));
      final body = fn.substring(0, fn.indexOf('Future<void> _skipVisit('));
      expect(body, contains('slot.status == PlannedSlotStatus.done'));
      expect(body, contains('Already logged for'));
    });

    test('the refusal returns rather than navigating on', () {
      final fn = screen.substring(screen.indexOf('void _startVisit('));
      final body = fn.substring(0, fn.indexOf('Future<void> _skipVisit('));
      final guard = body.indexOf('Already logged for');
      expect(body.substring(guard, body.indexOf('AppHaptics.medium()')),
          contains('return;'));
    });
  });

  group('the right client opens for the stop', () {
    final screen = File('lib/features/planner/day_planner_screen.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('a non-doctor stop is passed as a typed target', () {
      expect(screen, contains("slot.stopType == 'doctor'"));
      expect(screen, contains('targetType='));
      expect(screen, contains('targetId='));
    });

    test('a doctor stop keeps the parameter the form already understood', () {
      expect(screen, contains('doctorId=\${Uri.encodeQueryComponent(slot.doctorId)}'));
    });

    test('ids and names are encoded, so a name with & does not split the query',
        () {
      expect(screen, contains('Uri.encodeQueryComponent(slot.doctorName)'));
    });
  });
}
