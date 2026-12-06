// The three tools a rep uses between calls.
//
// Same seam as `agent_tools_test.dart` — plain lists, no database — for the same
// reason: `sqflite_common_ffi` is deliberately absent from this project, and a
// tool has no business knowing the cache is SQLite.
//
// The assertions here are mostly about the difference between two things that
// look identical on screen and mean opposite things to a rep standing in a car
// park: "you have none of this" and "I could not look".
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final now = DateTime(2026, 8, 20, 14, 30);
final registry = ToolRegistry(buildLocalTools());

String daysAgo(int days) => now.subtract(Duration(days: days)).toIso8601String();

ToolContext ctx({
  List<Map<String, dynamic>> samples = const [],
  List<Map<String, dynamic>> dailyPlan = const [],
  List<Map<String, dynamic>> tourPlan = const [],
  List<Map<String, dynamic>> expenses = const [],
}) =>
    ToolContext(
      tenantId: 't1',
      userId: 'u1',
      now: now,
      readModule: (module) async => switch (module) {
        'samples' => samples,
        'daily_plan' => dailyPlan,
        'tour_plan' => tourPlan,
        'expenses' => expenses,
        _ => const [],
      },
      search: (query, limit) async => const [],
      queueCounts: () async => (waiting: 0, stuck: 0),
    );

void main() {
  group('sample_stock', () {
    test('totals the units on hand', () async {
      final result = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': 12, 'batchNo': 'B-441'},
          {'id': 's2', 'productName': 'Neurofen', 'quantity': 4},
        ]),
        'sample_stock',
        const {},
      );

      expect(result.summary, contains('16 units'));
      expect(result.rows, hasLength(2));
      expect(result.rows.first.subtitle, 'Batch B-441');
    });

    test('keeps a zero-quantity line', () async {
      // "CardioMax: 0" *is* the answer to "do I have CardioMax". Filtering the
      // row out would leave the rep unable to tell out-of-stock from not-carried,
      // and they would go on offering it to a doctor.
      final result = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': 0}
        ]),
        'sample_stock',
        const {},
      );

      expect(result.rows, hasLength(1));
      expect(result.rows.single.trailing, '0');
    });

    test('narrows to one product, case-insensitively', () async {
      final result = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': 12},
          {'id': 's2', 'productName': 'Neurofen', 'quantity': 4},
        ]),
        'sample_stock',
        const {'product': 'cardio'},
      );

      expect(result.rows.single.title, 'CardioMax');
      expect(result.summary, contains('12 units'));
    });

    test('distinguishes an empty shelf from an empty cache', () async {
      final noCache = await registry.run(ctx(), 'sample_stock', const {});
      final noMatch = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'Neurofen', 'quantity': 4}
        ]),
        'sample_stock',
        const {'product': 'cardio'},
      );

      expect(noCache.summary, contains('no sample stock cached'));
      expect(noMatch.summary, contains('matches'));
      expect(noMatch.summary, isNot(contains('cached on this device yet')));
    });

    test('reads a quantity that arrived as a string', () async {
      final result = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': '12'}
        ]),
        'sample_stock',
        const {},
      );

      expect(result.summary, contains('12 units'));
    });

    test('says one unit rather than 1 units', () async {
      final result = await registry.run(
        ctx(samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': 1}
        ]),
        'sample_stock',
        const {},
      );

      expect(result.summary, contains('1 unit across'));
    });

    test('caps the list but not the total', () async {
      final result = await registry.run(
        ctx(samples: List.generate(
          40,
          (i) => {'id': 's$i', 'productName': 'Product $i', 'quantity': 1},
        )),
        'sample_stock',
        const {},
      );

      expect(result.truncated, isTrue);
      expect(result.rows.length, lessThan(40));
      expect(result.summary, contains('40 units'));
      expect(result.summary, contains('40 lines'));
    });
  });

  group('todays_plan', () {
    test('counts what is left, not what was planned', () async {
      final result = await registry.run(
        ctx(dailyPlan: [
          {'id': 'p1', 'name': 'Dr Anand Rao', 'status': 'completed'},
          {'id': 'p2', 'name': 'Dr Meera Iyer', 'status': 'planned'},
          {'id': 'p3', 'name': 'Dr Suresh K', 'status': 'planned'},
        ]),
        'todays_plan',
        const {},
      );

      expect(result.summary, contains('2 of 3'));
      expect(result.rows, hasLength(3));
    });

    test('congratulates a finished day rather than reporting zero left', () async {
      final result = await registry.run(
        ctx(dailyPlan: [
          {'id': 'p1', 'name': 'Dr Anand Rao', 'status': 'done'}
        ]),
        'todays_plan',
        const {},
      );

      expect(result.summary, contains('All 1 planned stops are done'));
    });

    test('falls back to the tour plan when the daily plan is not cached', () async {
      // Which module holds the day depends on which screen last synced, and a
      // rep who has only opened the tour planner still has a plan.
      final result = await registry.run(
        ctx(tourPlan: [
          {'id': 'p1', 'name': 'Dr Anand Rao', 'status': 'planned'}
        ]),
        'todays_plan',
        const {},
      );

      expect(result.rows.single.title, 'Dr Anand Rao');
    });

    test('does not claim an empty day when nothing is cached', () async {
      final result = await registry.run(ctx(), 'todays_plan', const {});

      expect(result.summary, contains('no plan cached'));
      expect(result.summary, isNot(contains('are done')));
    });

    test('treats an unrecognised status as still to do', () async {
      // Safer direction to be wrong in: a stop shown as outstanding costs a
      // second glance, a stop hidden as done costs the call.
      final result = await registry.run(
        ctx(dailyPlan: [
          {'id': 'p1', 'name': 'Dr Anand Rao', 'status': 'rescheduled'}
        ]),
        'todays_plan',
        const {},
      );

      expect(result.summary, contains('1 of 1'));
    });
  });

  group('expense_summary', () {
    test('totals the window and flags what is pending', () async {
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'e1', 'category': 'Travel', 'amount': 450, 'status': 'pending', 'date': daysAgo(2)},
          {'id': 'e2', 'category': 'Lodging', 'amount': 1200, 'status': 'approved', 'date': daysAgo(5)},
        ]),
        'expense_summary',
        const {},
      );

      expect(result.summary, contains('1650'));
      expect(result.summary, contains('1 still pending'));
      expect(result.rows, hasLength(2));
    });

    test('a 30-day window includes today and the 29 days before it', () async {
      // Inclusive of today, matching every other window in the tool layer. Off
      // by one here is invisible on screen and wrong in the figure a rep quotes.
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'in', 'amount': 100, 'date': daysAgo(29)},
          {'id': 'out', 'amount': 100, 'date': daysAgo(30)},
        ]),
        'expense_summary',
        const {'days': 30},
      );

      expect(result.rows, hasLength(1));
      expect(result.summary, contains('100'));
    });

    test('honours a narrower window', () async {
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'e1', 'amount': 100, 'date': daysAgo(2)},
          {'id': 'e2', 'amount': 100, 'date': daysAgo(20)},
        ]),
        'expense_summary',
        const {'days': 7},
      );

      expect(result.rows, hasLength(1));
      expect(result.summary, contains('last 7 days'));
    });

    test('stays silent about approvals when nothing is pending', () async {
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'e1', 'amount': 100, 'status': 'approved', 'date': daysAgo(1)}
        ]),
        'expense_summary',
        const {},
      );

      expect(result.summary, isNot(contains('pending')));
    });

    test('says nothing was claimed rather than showing an empty card', () async {
      final result = await registry.run(ctx(), 'expense_summary', const {});

      expect(result.summary, contains('No expense claims'));
      expect(result.rows, isEmpty);
    });

    test('reads a claim dated by whichever field the payload used', () async {
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'e1', 'amount': 100, 'expenseDate': daysAgo(1)}
        ]),
        'expense_summary',
        const {},
      );

      expect(result.rows, hasLength(1));
    });

    test('drops a claim it cannot date rather than counting it', () async {
      // An undated claim cannot be proven to fall inside the window, and
      // inflating a reimbursement total is the one error a rep will act on.
      final result = await registry.run(
        ctx(expenses: [
          {'id': 'e1', 'amount': 9999}
        ]),
        'expense_summary',
        const {},
      );

      expect(result.summary, contains('No expense claims'));
    });
  });
}
