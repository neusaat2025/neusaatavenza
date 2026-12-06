// Daily Plan parity and the bugs that made the old planner inert.
//
// Mobile re-implemented the day's scoring client-side against `/doctors`,
// reading `lat`, `lng`, `lastVisitedAt`, `hasPendingAction` and `lastFeedback`.
// That endpoint returns `latitude`, `longitude` and `lastVisitAt`, and has
// never had the other two. Every doctor therefore parsed as "no coordinates,
// never visited", so ranking collapsed to tier alone and the advertised
// "optimised route" was always 0 km of fixed 15-minute guesses.
//
// `/planner/today` already does this scoring server-side (and persists a
// hand-reordering), so that is the source of truth now.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/planner/day_progress_ring.dart';

/// A slot as `/planner/today` returns it.
Map<String, dynamic> slotJson({
  String id = 'd1',
  String tier = 'A',
  double? lat = 18.52,
  double? lng = 73.86,
  int? daysSince = 40,
}) =>
    {
      'doctorId': id,
      'doctorName': 'Dr $id',
      'specialty': 'Cardiology',
      'clinicName': 'Apollo',
      'city': 'Pune',
      'tier': tier,
      'lat': lat,
      'lng': lng,
      'score': 5,
      'daysSinceLastVisit': daysSince,
      'estimatedMinutes': 45,
    };

Map<String, dynamic> dayJson({
  List<Map<String, dynamic>> stops = const [],
  List<Map<String, dynamic>> visits = const [],
  List<Map<String, dynamic>> expenses = const [],
  int completedCount = 0,
}) =>
    {
      'date': '2026-08-12',
      'repId': 'r1',
      'workType': 'field',
      'notes': 'Start at the depot',
      'estimatedKm': 24.5,
      'routeOrder': ['s2', 's1'],
      'plannedStops': stops,
      'plannedCount': stops.length,
      'completedVisits': visits,
      'completedCount': completedCount,
      'samplesGiven': [
        {'product': 'Amlo 5mg', 'quantity': 12},
      ],
      'sampleAllocations': [
        {'productId': 'p1', 'allocatedUnits': 100, 'usedUnits': 88, 'remaining': 12},
      ],
      'expenses': expenses,
      'totalExpense': expenses.fold<double>(
          0, (sum, e) => sum + ((e['amount'] as num?)?.toDouble() ?? 0)),
    };

void main() {
  group('planner slot parsing', () {
    test('reads the coordinates the server actually sends', () {
      // These were hardcoded `null` server-side *and* read under the wrong
      // keys client-side, so no stop ever had a usable position.
      final slot = PlannerSlot.fromJson(slotJson());
      expect(slot.lat, 18.52);
      expect(slot.lng, 73.86);
      expect(slot.hasCoordinates, isTrue);
    });

    test('a stop without coordinates is flagged, not silently zeroed', () {
      final slot = PlannerSlot.fromJson(slotJson(lat: null, lng: null));
      expect(slot.hasCoordinates, isFalse);
      expect(slot.lat, isNull);
    });

    test('recency drives the tip, and never-visited is distinct from recent', () {
      expect(PlannerSlot.fromJson(slotJson(daysSince: null)).daysSinceLastVisit, isNull);
      expect(PlannerSlot.fromJson(slotJson(daysSince: 60)).daysSinceLastVisit, 60);
    });

    test('tier is normalised to upper case', () {
      expect(PlannerSlot.fromJson({...slotJson(), 'tier': 'b'}).tier, 'B');
    });

    test('a malformed slot falls back rather than throwing', () {
      final slot = PlannerSlot.fromJson({'doctorId': 'x'});
      expect(slot.doctorName, 'Doctor');
      expect(slot.tier, 'C');
      expect(slot.estimatedMinutes, 20);
    });
  });

  group('suggestions envelope', () {
    test('the endpoint answers an object, not a bare list', () {
      // Mobile tested `r.data is List`, which a Map never satisfies, so the
      // nudges silently never rendered. This pins the real shape.
      const payload = {
        'suggestions': [
          {'title': 'Visit Dr A (A)', 'doctorId': 'd1', 'subtitle': 'Not seen recently'},
        ],
      };
      final raw = payload['suggestions'];
      expect(raw, isA<List<dynamic>>());

      final parsed = (raw! as List)
          .whereType<Map<String, dynamic>>()
          .map(PlannerSuggestion.fromJson)
          .toList();
      expect(parsed.single.doctorId, 'd1');
      expect(parsed.single.title, 'Visit Dr A (A)');
    });
  });

  group('daily plan model', () {
    test('keeps the approved non-field purpose and completed outcome together', () {
      final plan = DailyPlan.fromJson({
        ...dayJson(),
        'workType': 'training',
        'plannedActivity': 'Complete the approved product-certification workshop.',
        'completedOutcome': 'Completed the workshop and submitted the assessment.',
        'attendance': {
          'state': 'completed',
          'activityConfirmation': {'summary': 'Completed the workshop and submitted the assessment.'},
        },
      });
      expect(plan.plannedActivity, contains('product-certification'));
      expect(plan.completedOutcome, contains('submitted the assessment'));
      expect(plan.attendance.state, 'completed');
    });

    test('parses every section of the day', () {
      final plan = DailyPlan.fromJson(dayJson(
        stops: [
          {'type': 'doctor', 'id': 's1', 'name': 'Dr One', 'code': 'D1'},
          {'type': 'chemist', 'id': 's2', 'name': 'Chem Two', 'code': null},
        ],
        visits: [
          {'id': 'v1', 'name': 'Dr One', 'visitType': 'doctor', 'status': 'completed'},
          {'id': 'v2', 'name': 'Chem Two', 'visitType': 'chemist', 'status': 'missed'},
        ],
        expenses: [
          {'id': 'e1', 'category': 'travel', 'amount': 250, 'status': 'approved', 'isAllowance': false},
        ],
        completedCount: 1,
      ));

      expect(plan.plannedCount, 2);
      expect(plan.completedCount, 1);
      expect(plan.missedCount, 1);
      expect(plan.totalExpense, 250);
      expect(plan.samplesGiven.single.quantity, 12);
      expect(plan.sampleAllocations.single.remaining, 12);
      expect(plan.estimatedKm, 24.5);
      expect(plan.routeOrder, ['s2', 's1']);
      expect(plan.notes, 'Start at the depot');
    });

    // Rewritten 2026-08-15. This used to pass `completedCount: 1` against four
    // statusless stops and expect 0.25 — measuring *visits logged* against
    // stops planned. That is what reported a four-stop day as "9/4", so the
    // fixture now says which stop was actually closed.
    test('progress measures against the plan when there is one', () {
      final plan = DailyPlan.fromJson(dayJson(
        stops: List.generate(
            4,
            (i) => {
                  'type': 'doctor',
                  'id': 'd$i',
                  'name': 'Dr $i',
                  'status': i == 0 ? 'completed' : 'planned',
                }),
        completedCount: 1,
      ));
      expect(plan.progress, 0.25);
    });

    test('a busy day that closed no planned stop is 0%, not busy-looking', () {
      // Five walk-ins and nothing from the plan: real work, no adherence.
      final plan = DailyPlan.fromJson(dayJson(
        stops: List.generate(4, (i) => {'type': 'doctor', 'id': 'd$i', 'name': 'Dr $i'}),
        completedCount: 5,
      ));
      expect(plan.progress, 0);
      expect(plan.extraVisitCount, 5);
    });

    test('an unplanned day still shows honest progress against logged visits', () {
      // Without this an ad-hoc day would sit at 0% however much was done,
      // because there were no planned stops to divide by.
      final plan = DailyPlan.fromJson(dayJson(
        visits: [
          {'id': 'v1', 'name': 'A', 'visitType': 'doctor', 'status': 'completed'},
          {'id': 'v2', 'name': 'B', 'visitType': 'doctor', 'status': 'completed'},
        ],
        completedCount: 2,
      ));
      expect(plan.plannedCount, 0);
      expect(plan.progress, 1.0);
    });

    test('an empty day divides by zero safely', () {
      final plan = DailyPlan.fromJson(dayJson());
      expect(plan.progress, 0);
      expect(plan.progress.isNaN, isFalse);
    });

    test('progress cannot exceed 1 when more was done than planned', () {
      // The clamp is still here, but it is no longer what keeps the figure
      // honest: the surplus is reported as extra rather than as plan progress.
      final plan = DailyPlan.fromJson(dayJson(
        stops: [
          {'type': 'doctor', 'id': 'd1', 'name': 'Dr One', 'status': 'completed'},
        ],
        completedCount: 3,
      ));
      expect(plan.progress, 1.0);
      expect(plan.extraVisitCount, 2);
    });

    test('isEmpty distinguishes a blank day from a worked one', () {
      expect(DailyPlan.fromJson(dayJson()).isEmpty, isFalse,
          reason: 'the fixture carries samples');

      final blank = DailyPlan.fromJson({
        'date': '2026-08-12',
        'repId': 'r1',
        'plannedStops': [],
        'completedVisits': [],
        'samplesGiven': [],
        'sampleAllocations': [],
        'expenses': [],
        'completedCount': 0,
        'totalExpense': 0,
      });
      expect(blank.isEmpty, isTrue);
    });

    test('visit timestamps parse, and absent ones stay null', () {
      final plan = DailyPlan.fromJson(dayJson(visits: [
        {
          'id': 'v1',
          'name': 'Dr One',
          'visitType': 'doctor',
          'status': 'completed',
          'scheduledAt': '2026-08-12T04:30:00.000Z',
          'completedAt': null,
        },
      ]));
      final visit = plan.completedVisits.single;
      expect(visit.scheduledAt, isNotNull);
      expect(visit.completedAt, isNull);
      expect(visit.isCompleted, isTrue);
      expect(visit.isMissed, isFalse);
    });
  });

  group('date key', () {
    test('formats a local date without a timezone component', () {
      // The endpoint validates `^\d{4}-\d{2}-\d{2}$`, so an ISO timestamp
      // would be rejected outright.
      expect(dayKey(DateTime(2026, 8, 3)), '2026-08-03');
      expect(dayKey(DateTime(2026, 12, 25)), '2026-12-25');
    });
  });

  group('progress ring', () {
    Future<void> pumpRing(WidgetTester tester, {required int done, required int total}) async {
      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(
          backgroundColor: Colors.black,
          body: Center(
            child: DayProgressRing(
              progress: total == 0 ? 0 : done / total,
              done: done,
              total: total,
            ),
          ),
        ),
      ));
      // Let the entry animation land.
      await tester.pumpAndSettle();
    }

    testWidgets('shows the percentage and the raw count', (tester) async {
      await pumpRing(tester, done: 3, total: 4);
      expect(find.text('75%'), findsOneWidget);
      expect(find.text('3/4'), findsOneWidget);
    });

    testWidgets('renders a zero day without dividing by zero', (tester) async {
      await pumpRing(tester, done: 0, total: 0);
      expect(find.text('0%'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('is announced as one phrase for screen readers', (tester) async {
      // Semantics is not built in tests unless it is switched on explicitly,
      // and the handle must be released before the test ends.
      final handle = tester.ensureSemantics();
      await pumpRing(tester, done: 2, total: 5);
      expect(find.bySemanticsLabel('2 of 5 stops complete'), findsOneWidget);
      handle.dispose();
    });
  });
}
