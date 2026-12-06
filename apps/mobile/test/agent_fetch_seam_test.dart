// Cache first, server second — and the difference between "nothing there" and
// "could not look".
//
// This seam is the one place those two sources are combined, so this file is
// where the combining rules are pinned. Everything else in the agent inherits
// its behaviour from here, which is the point of having one `rows()` rather
// than a fallback invented separately inside each tool.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';

final _now = DateTime(2026, 8, 20, 14, 30);

/// Records what the seam asked for, so tests can assert on the request itself
/// and not only on the rows that came back.
class _Recorder {
  final calls = <({String path, Map<String, Object?> query})>[];

  Future<Object?> Function(String, Map<String, Object?>) returning(Object? body) =>
      (path, query) async {
        calls.add((path: path, query: query));
        return body;
      };
}

ToolContext _ctx({
  List<Map<String, dynamic>> cached = const [],
  Future<Object?> Function(String, Map<String, Object?>)? fetch,
  Future<List<Map<String, dynamic>>> Function(String)? readModule,
}) =>
    ToolContext(
      tenantId: 't1',
      userId: 'u1',
      now: _now,
      readModule: readModule ?? (_) async => cached,
      search: (query, limit) async => const [],
      queueCounts: () async => (waiting: 0, stuck: 0),
      fetch: fetch,
    );

void main() {
  group('ToolContext.rows', () {
    test('uses the cache and does not touch the network when it has rows', () async {
      final http = _Recorder();
      final ctx = _ctx(
        cached: [
          {'id': 'd1', 'name': 'Dr Rao'},
        ],
        fetch: http.returning([
          {'id': 'd2', 'name': 'Dr Server'},
        ]),
      );

      final result = await ctx.rows('doctors', path: '/doctors');

      expect(result.rows.single['name'], 'Dr Rao');
      expect(result.freshness, DataFreshness.cached);
      // The important half: reps are often offline and always on metered data.
      // A cache hit must cost nothing.
      expect(http.calls, isEmpty);
    });

    test('falls through to the server when the cache is empty', () async {
      final http = _Recorder();
      final ctx = _ctx(
        fetch: http.returning([
          {'id': 'd2', 'name': 'Dr Server'},
        ]),
      );

      final result = await ctx.rows(
        'doctors',
        path: '/doctors',
        query: {'limit': 20, 'territoryId': null},
      );

      expect(result.rows.single['name'], 'Dr Server');
      expect(result.freshness, DataFreshness.live);
      expect(http.calls.single.path, '/doctors');
    });

    test('reports unavailable — not empty — when the call fails', () async {
      final ctx = _ctx(fetch: (path, query) async => null);

      final result = await ctx.rows('doctors', path: '/doctors');

      expect(result.rows, isEmpty);
      // The distinction this whole type exists for. A rep told "you have no
      // doctors" because their signal dropped will act on it.
      expect(result.freshness, DataFreshness.unavailable);
      expect(result.freshness, isNot(DataFreshness.cached));
    });

    test('an empty server answer is empty, not unavailable', () async {
      final ctx = _ctx(fetch: (path, query) async => const []);

      final result = await ctx.rows('doctors', path: '/doctors');

      expect(result.rows, isEmpty);
      expect(result.freshness, DataFreshness.live);
    });

    test('stays cache-only when the caller supplied no client', () async {
      final ctx = _ctx();

      final result = await ctx.rows('doctors', path: '/doctors');

      expect(result.rows, isEmpty);
      // Absent client behaves as offline rather than as an error, so the
      // unprompted insight pass and the tests share one code path with the chat.
      expect(result.freshness, DataFreshness.cached);
    });

    test('stays cache-only when the tool named no server path', () async {
      final http = _Recorder();
      final ctx = _ctx(fetch: http.returning([
        {'id': 'x'},
      ]));

      final result = await ctx.rows('samples');

      expect(result.rows, isEmpty);
      expect(result.freshness, DataFreshness.cached);
      // A tool with no server equivalent must not accidentally fetch some
      // other endpoint's rows.
      expect(http.calls, isEmpty);
    });

    test('an unreadable cache still lets the server answer', () async {
      final ctx = _ctx(
        readModule: (_) async => throw StateError('cache corrupt'),
        fetch: (path, query) async => [
          {'id': 'd2'},
        ],
      );

      final result = await ctx.rows('doctors', path: '/doctors');

      expect(result.rows, hasLength(1));
      expect(result.freshness, DataFreshness.live);
    });

    test('sends no role, user or tenant hint in the query', () async {
      final http = _Recorder();
      final ctx = _ctx(fetch: http.returning(const []));

      await ctx.rows('doctors', path: '/doctors', query: {'limit': 20});

      // Scope is the server's decision, made from the bearer token.
      // A device that also passes a role creates a second answer to the same
      // question, and the one that leaks is the one nobody tested.
      final keys = http.calls.single.query.keys.map((k) => k.toLowerCase());
      expect(keys, isNot(contains('role')));
      expect(keys, isNot(contains('userid')));
      expect(keys, isNot(contains('tenantid')));
      expect(keys, isNot(contains('repid')));
    });
  });

  group('ToolResult', () {
    test('defaults to cached, the honest default for an untaught tool', () {
      const result = ToolResult(summary: 'x');
      expect(result.freshness, DataFreshness.cached);
    });

    test('an empty result can still say it could not look', () {
      const result = ToolResult.empty('x', freshness: DataFreshness.unavailable);
      expect(result.rows, isEmpty);
      expect(result.freshness, DataFreshness.unavailable);
    });
  });

  group('rowsFromBody — the shapes this API actually returns', () {
    test('unwraps the items wrapper used by most list endpoints', () {
      // /visits, /doctors, /dcr, /expenses, /samples/stock, /inventory/expiry
      // and /coverage/me/gaps all return this.
      final rows = rowsFromBody({
        'items': [
          {'id': 'v1'},
        ],
        'page': 1,
        'total': 1,
      });
      expect(rows, hasLength(1));
      expect(rows!.single['id'], 'v1');
    });

    test('unwraps an endpoint-specific key with no help', () {
      // /team/status returns {reps: [...]}, /team/coverage-gaps {gaps: [...]}.
      // Neither is a conventional name, and neither needs teaching.
      expect(rowsFromBody({'reps': [{'userId': 'u1'}]}), hasLength(1));
      expect(rowsFromBody({'gaps': [{'doctorId': 'd1'}]}), hasLength(1));
    });

    test('refuses to guess when the body holds two lists', () {
      // /daily-plan returns plannedStops and completedVisits. Picking one
      // silently answers a different question than the one asked.
      final body = {
        'plannedStops': [{'id': 's1'}],
        'completedVisits': [{'id': 'v1'}],
      };
      expect(rowsFromBody(body), isNull);
      expect(rowsFromBody(body, key: 'plannedStops')!.single['id'], 's1');
      expect(rowsFromBody(body, key: 'completedVisits')!.single['id'], 'v1');
    });

    test('a named key that is missing is a contract change, not an empty list', () {
      expect(rowsFromBody({'items': []}, key: 'plannedStops'), isNull);
    });

    test('takes a bare array as-is', () {
      expect(rowsFromBody([{'id': 'x'}]), hasLength(1));
      expect(rowsFromBody([]), isEmpty);
    });

    test('an error envelope yields null, never zero rows', () {
      expect(rowsFromBody({'error': 'Forbidden'}), isNull);
      expect(rowsFromBody('nonsense'), isNull);
      expect(rowsFromBody(null), isNull);
    });
  });

  group('rows() with a key', () {
    test('an unparseable body reports unavailable, not empty', () async {
      final ctx = _ctx(fetch: (path, query) async => {'error': 'Forbidden'});
      final result = await ctx.rows('plan', path: '/daily-plan', key: 'plannedStops');
      expect(result.rows, isEmpty);
      // A rep denied by the server must not be told their plan is empty.
      expect(result.freshness, DataFreshness.unavailable);
    });

    test('reads the named list past the noise around it', () async {
      final ctx = _ctx(fetch: (path, query) async => {
            'date': '2026-08-20',
            'plannedStops': [{'id': 's1', 'name': 'Dr Rao'}],
            'completedVisits': [],
          });
      final result = await ctx.rows('plan', path: '/daily-plan', key: 'plannedStops');
      expect(result.rows.single['name'], 'Dr Rao');
      expect(result.freshness, DataFreshness.live);
    });
  });

  group('an unreadable cache', () {
    test('is unavailable, not empty, when there is nowhere else to look', () async {
      final ctx = _ctx(readModule: (_) async => throw StateError('cache gone'));

      final result = await ctx.rows('visits');

      expect(result.rows, isEmpty);
      // Regression: swallowing the exception once turned 'I could not read your
      // visits' into 'you have logged no visits today', and the insight rules
      // raised a high-severity card on the strength of it.
      expect(result.freshness, DataFreshness.unavailable);
    });

    test('is not unavailable when the server answers instead', () async {
      final ctx = _ctx(
        readModule: (_) async => throw StateError('cache gone'),
        fetch: (path, query) async => [
          {'id': 'v1'},
        ],
      );

      final result = await ctx.rows('visits', path: '/visits');

      expect(result.freshness, DataFreshness.live);
    });
  });

  group('nested rows', () {
    test('flattens a shelf-per-territory into product lines', () {
      // /samples/stock. Read unflattened, the tool sees shelves where it
      // expects products and reports zero units with full confidence.
      final rows = rowsFromBody({
        'items': [
          {
            'territoryId': 'ter-1',
            'territoryName': 'North',
            'totalOnHand': 15,
            'lines': [
              {'productName': 'CardioMax', 'onHand': 10, 'batchNo': 'BT1'},
              {'productName': 'CardioMax', 'onHand': 5, 'batchNo': 'BT2'},
            ],
          },
          {
            'territoryId': 'ter-2',
            'territoryName': 'South',
            'lines': [
              {'productName': 'Neurofen', 'onHand': 4},
            ],
          },
        ],
      }, key: 'items[].lines');

      expect(rows, hasLength(3));
      expect(rows!.first['productName'], 'CardioMax');
      // The shelf's scalars ride along, so a line knows where it sits.
      expect(rows.first['territoryName'], 'North');
      expect(rows.last['territoryName'], 'South');
      // …but never overwrite the line's own fields.
      expect(rows.first['onHand'], 10);
    });

    test('an empty shelf contributes nothing rather than a blank row', () {
      final rows = rowsFromBody({
        'items': [
          {'territoryId': 'ter-1', 'lines': []},
        ],
      }, key: 'items[].lines');
      expect(rows, isEmpty);
    });

    test('a missing outer list is a contract change, not an empty shelf', () {
      expect(rowsFromBody({'other': []}, key: 'items[].lines'), isNull);
    });
  });

  group('rows the cache holds but cannot answer with', () {
    // The bootstrap snapshot fills the `visits` module from `upcomingVisits` —
    // `scheduledAt >= now`. Rows are present; none of them are work done.
    final upcoming = [
      {'id': 'v1', 'status': 'planned', 'doctorId': 'd1'},
      {'id': 'v2', 'status': 'planned', 'doctorId': 'd2'},
    ];

    test('a cache full of the wrong rows is not a cache hit', () async {
      final http = _Recorder();
      final ctx = _ctx(
        cached: upcoming,
        fetch: http.returning([
          {'id': 'v9', 'status': 'completed'},
        ]),
      );

      final result = await ctx.rows(
        'visits',
        path: '/visits',
        accept: (row) => row['status'] == 'completed',
      );

      // Without this the tool reports two visits made today, both of which are
      // appointments still in the diary.
      expect(result.rows.single['id'], 'v9');
      expect(result.freshness, DataFreshness.live);
      expect(http.calls, hasLength(1));
    });

    test('filters the server answer by the same rule', () async {
      final ctx = _ctx(
        fetch: (path, query) async => [
          {'id': 'a', 'status': 'completed'},
          {'id': 'b', 'status': 'missed'},
        ],
      );

      final result = await ctx.rows(
        'visits',
        path: '/visits',
        accept: (row) => row['status'] == 'completed',
      );

      // One rule, applied wherever the rows came from — otherwise the answer
      // changes meaning depending on whether the device had signal.
      expect(result.rows.map((r) => r['id']), ['a']);
    });

    test('offline with only unusable rows says so', () async {
      final ctx = _ctx(cached: upcoming, fetch: (path, query) async => null);

      final result = await ctx.rows(
        'visits',
        path: '/visits',
        accept: (row) => row['status'] == 'completed',
      );

      // An honest refusal, not a count of zero and not a count of two.
      expect(result.rows, isEmpty);
      expect(result.freshness, DataFreshness.unavailable);
    });
  });
}
