// The approved plan is the foundation of the day, not a scored suggestion.
//
// `buildToday()` went straight to `/planner/today`, which the API documents as
// a "scored slate of doctors" — `prisma.doctor.findMany` ranked by tier and
// recency, with no knowledge of the tour plan. A rep whose approved day was
// three chemists and a stockist saw four unrelated doctors, and the header
// above the list (which does read `/daily-plan`) described a different day from
// the list beneath it.
//
// Since 1.3.7 the slate is not a fallback either: a day without an approved
// field route is empty, because a scored slate would put unrelated clients in
// front of the rep as if they were the plan.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source = File('lib/features/planner/planner_engine.dart').readAsStringSync();
  final code = source
      .split('\n')
      .where((l) => !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('*'))
      .join('\n');

  group('the approved plan is the only source', () {
    final build = code.substring(
      code.indexOf('Future<DayPlan> buildToday'),
      code.indexOf('Future<List<PlannedSlot>> _approvedStops'),
    );

    test('the approved plan is read', () {
      expect(build, contains('_approvedStops('));
    });

    test('the scored slate is never consulted', () {
      expect(build, isNot(contains('_api.today()')));
    });

    test('a plan with stops is scheduled as approved', () {
      expect(build, contains('return _rebuild(approved, start, from)'));
    });

    test('a day without an approved field route is empty', () {
      expect(build, contains('if (approved.isEmpty)'));
      expect(build, contains('slots: const []'));
      final fn = code.substring(code.indexOf('Future<List<PlannedSlot>> _approvedStops'));
      expect(fn.substring(0, 700), contains('if (!plan.hasApprovedFieldRoute) return const []'));
    });

    test('a failed plan fetch yields an empty day, not unrelated clients', () {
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
