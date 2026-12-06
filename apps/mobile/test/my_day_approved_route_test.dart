// My Day's route comes from the approved plan.
//
// `todaysRouteProvider` read `/routes` only, and a `Route` cannot represent
// anything but a doctor: `RouteWaypoint.doctorId` is non-nullable, so
// `materialiseRoutesForPlan` reads `day.doctorIds` alone and skips a day with
// none. A rep whose approved day was three chemists and a stockist opened My
// Day to an empty route; one with a single doctor saw only that doctor.
//
// `/daily-plan` has no such limit — all four client types, in the plan's own
// order, now with coordinates. `/routes` stays the fallback for an unplanned
// day, which is the only thing it was ever able to describe.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source = File('lib/features/live/live_screen.dart').readAsStringSync();
  final code = source
      .split('\n')
      .where((l) => !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('///'))
      .join('\n');

  group('precedence', () {
    test('the approved plan is read before /routes', () {
      final planAt = code.indexOf('_approvedRouteForToday(ref)');
      final routesAt = code.indexOf("dio.get<dynamic>('/routes')");
      expect(planAt, greaterThan(-1));
      expect(routesAt, greaterThan(-1));
      expect(planAt, lessThan(routesAt),
          reason: 'reading /routes first would keep it the primary source');
    });

    test('a plan short-circuits the routes call', () {
      expect(code, contains('if (planned != null) return planned;'));
    });

    test('/routes survives as the unplanned-day fallback', () {
      // Deleting it would leave a rep with no plan seeing nothing at all.
      expect(code, contains("dio.get<dynamic>('/routes')"));
    });

    test('a failed plan fetch falls back rather than emptying the day', () {
      // Whole function, not a fixed window: the body grew when the day-order
      // override was added and a 900-char slice stopped reaching the catch.
      final fn = code.substring(code.indexOf('Future<LiveRoute?> _approvedRouteForToday'));
      final body = fn.substring(0, fn.indexOf('final todaysRouteProvider'));
      expect(body, contains('catch'));
      expect(body, contains('return null'));
    });
  });

  group('what it builds', () {
    final fn = code.substring(
      code.indexOf('Future<LiveRoute?> _approvedRouteForToday'),
      code.indexOf('final todaysRouteProvider'),
    );

    test('uses the plan endpoint, not the doctor-only route table', () {
      expect(fn, contains('.day(date)'));
      expect(fn, isNot(contains('/routes')));
    });

    test('plots only stops that have coordinates', () {
      // Matching what the /routes path already did — a stop at 0,0 is not a
      // location, it is a missing one.
      expect(fn, contains('plan.mappableStops'));
    });

    test('returns null when nothing can be plotted, so the fallback runs', () {
      expect(fn, contains('if (mappable.isEmpty) return null;'));
    });

    test('numbers stops in plan order', () {
      // The plan's order is what the manager approved; renumbering by distance
      // here would quietly disagree with the Daily Plan screen.
      expect(fn, contains('order: order++'));
    });
  });
}
