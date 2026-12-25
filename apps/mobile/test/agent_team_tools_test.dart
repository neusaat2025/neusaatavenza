// The first tools that answer for other people.
//
// These have no cache behind them, so every test here supplies a server and the
// interesting cases are the ones where it does not answer. The ordering
// assertions matter more than usual: a manager reads three lines before locking
// the phone, so being right about *which* three is most of the value.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final _now = DateTime(2026, 8, 20, 14, 30);
final _registry = ToolRegistry(buildLocalTools());

ToolContext _ctx({Object? body, bool offline = false}) => ToolContext(
      tenantId: 't1',
      userId: 'u1',
      now: _now,
      readModule: (_) async => const [],
      search: (query, limit) async => const [],
      queueCounts: () async => (waiting: 0, stuck: 0),
      fetch: offline ? (path, query) async => null : (path, query) async => body,
    );

void main() {
  group('team_status', () {
    Future<ToolResult> run({Object? body, bool offline = false}) =>
        _registry.run(_ctx(body: body, offline: offline), 'team_status', const {});

    test('puts reps who have not started above reps who are merely behind', () async {
      final result = await run(body: {
        'reps': [
          {'userId': 'a', 'name': 'Behind', 'visitsToday': 2, 'plannedToday': 9},
          {'userId': 'b', 'name': 'Not started', 'visitsToday': 0, 'plannedToday': 3},
          {'userId': 'c', 'name': 'Done', 'visitsToday': 8, 'plannedToday': 8},
        ],
      });

      // "Has not begun" outranks "is behind" even though Behind is seven calls
      // short and Not started only three. A rep who has not moved at 2pm is a
      // different problem from one working through a long list.
      expect(result.rows.map((r) => r.title), ['Not started', 'Behind', 'Done']);
      expect(result.rows.first.trailing, 'not started');
    });

    test('summarises the team, not the manager', () async {
      final result = await run(body: {
        'reps': [
          {'name': 'A', 'visitsToday': 3, 'plannedToday': 5, 'dcrPending': 2},
          {'name': 'B', 'visitsToday': 0, 'plannedToday': 4},
        ],
      });

      expect(result.summary, contains('3 calls logged by 2 reps today'));
      expect(result.summary, contains('1 not started'));
      expect(result.summary, contains('2 reports unfiled'));
    });

    test('an unplanned day reads as a count, not as a fraction of zero', () async {
      final result = await run(body: {
        'reps': [
          {'name': 'A', 'visitsToday': 3, 'plannedToday': 0},
        ],
      });

      // "3 of 0 planned" looks like a bug and gets ignored.
      expect(result.rows.single.subtitle, '3 calls');
    });

    test('offline says it could not look, never that the team did nothing', () async {
      final result = await run(offline: true);

      expect(result.freshness, DataFreshness.unavailable);
      expect(result.summary, contains('could not reach'));
      // The failure that matters: a manager told their team logged nothing
      // today, on the strength of a dropped connection, will start ringing
      // people.
      expect(result.summary, isNot(contains('0 calls')));
    });

    test('a rep hitting the 403 gets the same honest refusal', () async {
      // requireRole rejects them; `_fetchRows` collapses every failure to null.
      // The point is that a refusal cannot present as data about other people.
      final result = await run(offline: true);

      expect(result.rows, isEmpty);
      expect(result.freshness, DataFreshness.unavailable);
    });

    test('an empty team is empty, not unreachable', () async {
      final result = await run(body: {'reps': []});

      expect(result.freshness, DataFreshness.live);
      expect(result.summary, contains('nobody on your team'));
    });
  });

  group('team_coverage_gaps', () {
    Future<ToolResult> run({Object? body, bool offline = false}) =>
        _registry.run(_ctx(body: body, offline: offline), 'team_coverage_gaps', const {});

    test('orders by tier first, then by how long it has been', () async {
      final result = await run(body: {
        'gaps': [
          {'doctorId': '1', 'doctorName': 'C recent', 'tier': 'C', 'daysSinceLastVisit': 60},
          {'doctorId': '2', 'doctorName': 'A recent', 'tier': 'A', 'daysSinceLastVisit': 22},
          {'doctorId': '3', 'doctorName': 'A old', 'tier': 'A', 'daysSinceLastVisit': 45},
        ],
      });

      // A-tier at 22 days outranks C-tier at 60: this is the order the visits
      // should be made in, not the order the numbers are largest in.
      expect(result.rows.map((r) => r.title), ['A old', 'A recent', 'C recent']);
      // Shown to users as "Category" since 1.3.22.
      expect(result.summary, contains('2 of them Category A'));
    });

    test('never-visited reads as words, not as 9999 days', () async {
      final result = await run(body: {
        'gaps': [
          {'doctorName': 'Dr Rao', 'tier': 'A', 'daysSinceLastVisit': 9999},
        ],
      });

      expect(result.rows.single.trailing, 'never visited');
    });

    test('a missing tier is treated as C rather than dropped', () async {
      final result = await run(body: {
        'gaps': [
          {'doctorName': 'Untiered', 'daysSinceLastVisit': 30},
        ],
      });

      expect(result.rows.single.trailing, contains('Category C'));
      expect(result.summary, isNot(contains('Category A')));
    });
  });

  group('expiry_risk', () {
    Future<ToolResult> run({
      Object? body,
      bool offline = false,
      Map<String, Object?> args = const {},
    }) =>
        _registry.run(_ctx(body: body, offline: offline), 'expiry_risk', args);

    test('counts what is inside thirty days separately', () async {
      final result = await run(body: {
        'items': [
          {'productName': 'CardioMax', 'batchNo': 'B1', 'daysLeft': 12, 'severity': 'critical'},
          {'productName': 'Neurofen', 'batchNo': 'B2', 'daysLeft': 70, 'severity': 'warning'},
        ],
      });

      expect(result.summary, contains('2 batches'));
      expect(result.summary, contains('1 inside 30'));
      expect(result.rows.first.subtitle, 'Batch B1');
    });

    test('already-expired stock says so rather than counting down past zero', () async {
      final result = await run(body: {
        'items': [
          {'productName': 'Old', 'daysLeft': -3},
        ],
      });

      expect(result.rows.single.trailing, 'expired');
    });

    test('nothing expiring is a real answer, not a failure', () async {
      final result = await run(body: {'items': []});

      expect(result.freshness, DataFreshness.live);
      expect(result.summary, contains('Nothing expires'));
    });

    test('the window reaches the server rather than only the summary', () async {
      final seen = <Map<String, Object?>>[];
      final ctx = ToolContext(
        tenantId: 't1',
        userId: 'u1',
        now: _now,
        readModule: (_) async => const [],
        search: (query, limit) async => const [],
        queueCounts: () async => (waiting: 0, stuck: 0),
        fetch: (path, query) async {
          seen.add(query);
          return {'items': []};
        },
      );

      await _registry.run(ctx, 'expiry_risk', const {'days': 30});

      // Filtering after the fact would pull a year of batches over a rep's data
      // to throw most of them away.
      expect(seen.single['days'], 30);
    });
  });
}
