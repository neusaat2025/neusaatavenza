// The approved plan is the foundation of the day, not a scored suggestion.
//
// `buildToday()` went straight to `/planner/today`, which the API documents as
// a "scored slate of doctors" — `prisma.doctor.findMany` ranked by tier and
// recency, with no knowledge of the tour plan. A rep whose approved day was
// three chemists and a stockist saw four unrelated doctors, and the header
// above the list (which does read `/daily-plan`) described a different day from
// the list beneath it.
//
// The slate is still correct for a day with no approved plan — that is what it
// was built for — so this checks the precedence, not the removal.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source = File('lib/features/planner/planner_engine.dart').readAsStringSync();
  final code = source
      .split('\n')
      .where((l) => !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('*'))
      .join('\n');

  group('precedence', () {
    test('the approved plan is consulted before the slate', () {
      final approvedAt = code.indexOf('_approvedStops(');
      final slateAt = code.indexOf('_api.today()');
      expect(approvedAt, greaterThan(-1), reason: 'approved stops must be read');
      expect(slateAt, greaterThan(-1), reason: 'the slate stays the fallback');
      expect(approvedAt, lessThan(slateAt),
          reason: 'reading the slate first would make it the primary source again');
    });

    test('a plan with stops short-circuits the slate entirely', () {
      expect(code, contains('if (approved.isNotEmpty) return _rebuild(approved, start, from)'));
    });

    test('the slate still serves an unplanned day', () {
      expect(code, contains('return _schedule(slate, start, from)'));
    });

    test('a failed plan fetch falls through rather than emptying the day', () {
      // A network blip must not present the rep with no day at all.
      final fn = code.substring(code.indexOf('Future<List<PlannedSlot>> _approvedStops'));
      expect(fn.substring(0, 700), contains('return const []'));
      expect(fn.substring(0, 700), contains('catch'));
    });
  });

  group('the plan keeps its own shape', () {
    test('approved stops are not re-flowed geographically', () {
      // `routeOrder` is the sequence the rep arranged and the manager approved.
      // Resequencing it silently would be a different day from the one on file.
      final build = code.substring(
        code.indexOf('Future<DayPlan> buildToday'),
        code.indexOf('Future<List<PlannedSlot>> _approvedStops'),
      );
      expect(build, isNot(contains('_nearestNeighbour')));
    });

    test('every client type can be a stop, not just doctors', () {
      expect(code, contains('stopType: stop.type'));
      expect(code, contains("this.stopType = 'doctor'"));
    });

    test('server status maps onto the slot lifecycle', () {
      expect(code, contains("'completed' => PlannedSlotStatus.done"));
      expect(code, contains("'missed' => PlannedSlotStatus.skipped"));
      expect(code, contains("'in_progress' => PlannedSlotStatus.enRoute"));
    });

    test('coordinates carry through so the day can be mapped and measured', () {
      expect(code, contains('lat: stop.lat'));
      expect(code, contains('lng: stop.lng'));
    });
  });
}
