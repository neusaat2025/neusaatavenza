// The tools, driven by plain lists.
//
// No database here, deliberately. `sqflite_common_ffi` was removed from this
// project on purpose — it pulls `sqlite3` >= 3.5, whose build hook downloads a
// native library per target and breaks the Android build on a machine with no
// network, and a dev-only test convenience must not be able to break the
// shipping build (see the note atop `entity_cache_search_test.dart`).
//
// So `ToolContext` takes three functions rather than a database, and these tests
// supply them. That is better design regardless: a tool has no business knowing
// the cache is SQLite. The one place the two are wired together is
// `tool_context_factory.dart`.
//
// What is exercised here is where the bugs actually live: window boundaries, the
// several spellings a cached payload uses for the same field, and the difference
// between "nothing found" and "could not look".
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final now = DateTime(2026, 8, 20, 14, 30);
final registry = ToolRegistry(buildLocalTools());

/// An ISO timestamp `days` before the fixed "now".
String daysAgo(int days) => now.subtract(Duration(days: days)).toIso8601String();

ToolContext ctx({
  List<Map<String, dynamic>> doctors = const [],
  List<Map<String, dynamic>> visits = const [],
  List<ToolSearchHit> hits = const [],
  QueueCounts queue = (waiting: 0, stuck: 0),
  DateTime? at,
}) =>
    ToolContext(
      tenantId: 't1',
      userId: 'u1',
      now: at ?? now,
      readModule: (module) async => switch (module) {
        'doctors' => doctors,
        'visits' => visits,
        _ => const [],
      },
      search: (query, limit) async => hits.take(limit).toList(),
      queueCounts: () async => queue,
    );

void main() {
  group('coverage_gaps', () {
    test('names the doctors with no visit in the window', () async {
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Anand Rao', 'territory': 'Chennai South', 'tier': 'A'},
            {'id': 'd2', 'name': 'Dr Meera Iyer', 'territory': 'Chennai South', 'tier': 'B'},
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'scheduledAt': daysAgo(3)},
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows, hasLength(1));
      expect(result.rows.first.title, 'Dr Meera Iyer');
      expect(result.summary, contains('1 of 2'));
    });

    test('counts a visit older than the window as not visited', () async {
      // The boundary that decides the whole answer.
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Anand Rao'}
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'scheduledAt': daysAgo(45)}
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows, hasLength(1));
    });

    test('says so when every doctor has been seen', () async {
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Anand Rao'}
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'scheduledAt': daysAgo(2)}
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows, isEmpty);
      expect(result.summary, contains('Every doctor'));
    });

    test('does not claim full coverage when it has no doctors cached', () async {
      // The distinction that matters most in this file. An empty cache and full
      // coverage produce the same empty row list, and reporting the second when
      // it is the first is a lie told confidently to a rep who is offline.
      final result = await registry.run(ctx(), 'coverage_gaps', const {'days': 30});

      expect(result.summary, contains('no doctors cached'));
      expect(result.summary, isNot(contains('Every doctor')));
    });

    test('reads the visit date from whichever field the payload used', () async {
      // `entity_cache` holds whatever the API returned, and the visit endpoints
      // have used several spellings for the same instant.
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Anand Rao'}
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'visitDate': daysAgo(1)}
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows, isEmpty, reason: 'the visit should have counted');
    });

    test('survives a row with an unparseable date rather than throwing', () async {
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Anand Rao'}
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'scheduledAt': 'not a date'}
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      // Undated, so it cannot prove the doctor was seen.
      expect(result.rows, hasLength(1));
    });

    test('names a doctor with no name rather than showing a blank row', () async {
      final result = await registry.run(
        ctx(doctors: [
          {'id': 'd1'}
        ]),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows.first.title, 'Unnamed doctor');
    });
  });

  group('visits_in_period', () {
    test('counts today only, by default', () async {
      final result = await registry.run(
        ctx(visits: [
          {'id': 'v1', 'doctorName': 'Dr Rao', 'scheduledAt': daysAgo(0)},
          {'id': 'v2', 'doctorName': 'Dr Iyer', 'scheduledAt': daysAgo(4)},
        ]),
        'visits_in_period',
        const {},
      );

      expect(result.rows, hasLength(1));
      expect(result.summary, contains('1 visit recorded today'));
    });

    test('a seven-day window includes today and the six before it', () async {
      // Inclusive of today, so six days back rather than seven. Off by one here
      // is invisible on screen and wrong in the number a rep reports upward.
      final result = await registry.run(
        ctx(visits: [
          {'id': 'v1', 'scheduledAt': daysAgo(6)},
          {'id': 'v2', 'scheduledAt': daysAgo(7)},
        ]),
        'visits_in_period',
        const {'days': 7},
      );

      expect(result.rows, hasLength(1));
    });

    test('says nothing was recorded rather than returning a bare zero', () async {
      final result = await registry.run(ctx(), 'visits_in_period', const {'days': 1});

      expect(result.summary, contains('No visits recorded today'));
    });

    test('lists the most recent call first', () async {
      final result = await registry.run(
        ctx(visits: [
          {'id': 'old', 'doctorName': 'Dr Older', 'scheduledAt': daysAgo(5)},
          {'id': 'new', 'doctorName': 'Dr Newer', 'scheduledAt': daysAgo(1)},
        ]),
        'visits_in_period',
        const {'days': 30},
      );

      expect(result.rows.first.title, 'Dr Newer');
    });
  });

  group('pending_sync', () {
    test('separates work that is waiting from work that is stuck', () async {
      // Different problems needing different actions: waiting clears itself when
      // signal returns, stuck needs the rep to look at it. One combined number
      // would hide that.
      final result = await registry.run(
        ctx(queue: (waiting: 3, stuck: 2)),
        'pending_sync',
        const {},
      );

      expect(result.summary, contains('need attention'));
      expect(
        result.rows.map((r) => r.title),
        containsAll(<String>['Needs attention', 'Waiting to send']),
      );
    });

    test('reports a clean device', () async {
      final result = await registry.run(ctx(), 'pending_sync', const {});

      expect(result.summary, contains('has synced'));
    });

    test('does not raise an alarm for work that is merely waiting', () async {
      final result = await registry.run(
        ctx(queue: (waiting: 2, stuck: 0)),
        'pending_sync',
        const {},
      );

      expect(result.summary, isNot(contains('need attention')));
      expect(result.summary, contains('waiting to send'));
    });
  });

  group('find_customer', () {
    test('returns what search found', () async {
      final result = await registry.run(
        ctx(hits: const [
          ToolSearchHit(module: 'doctors', label: 'Dr Meera Iyer', detail: 'Chennai', id: 'd2'),
        ]),
        'find_customer',
        const {'query': 'meera'},
      );

      expect(result.rows.single.title, 'Dr Meera Iyer');
      expect(result.rows.single.subtitle, contains('doctors'));
    });

    test('asks for a name rather than listing everything', () async {
      final result = await registry.run(ctx(), 'find_customer', const {'query': '  '});

      expect(result.rows, isEmpty);
      expect(result.summary, contains('Tell me a name'));
    });

    test('refuses to run without its required argument', () async {
      // Matters once a model is choosing the arguments: they omit them.
      final result = await registry.run(ctx(), 'find_customer', const {});

      expect(result.summary, contains('I need the query'));
    });

    test('says nothing matched rather than showing an empty card', () async {
      final result = await registry.run(ctx(), 'find_customer', const {'query': 'zzz'});

      expect(result.summary, contains('Nothing on this device matches'));
    });
  });

  group('long results', () {
    test('cap the list but never the count', () async {
      // A rep acting on "12 doctors" when there were 40 is worse off than one
      // told the list was shortened, so the summary carries the true total.
      final doctors = List.generate(40, (i) => {'id': 'd$i', 'name': 'Doctor $i'});

      final result = await registry.run(
        ctx(doctors: doctors),
        'coverage_gaps',
        const {'days': 30},
      );

      expect(result.rows.length, lessThan(doctors.length));
      expect(result.truncated, isTrue);
      expect(result.summary, contains('40 of 40'));
    });
  });

  group('an unknown tool', () {
    test('is answered, not thrown', () async {
      // A model inventing a tool name is a normal outcome under pressure, and an
      // exception here would surface as a crash rather than a reply.
      final result = await registry.run(ctx(), 'no_such_tool', const {});

      expect(result.summary, contains("don't have a way"));
    });
  });

  group('planned work is not reported as work done', () {
    // The `visits` cache module comes from the bootstrap snapshot's
    // `upcomingVisits` — `scheduledAt >= now`. Every row in it is an
    // appointment, not a call. Before this was noticed, both tools below read
    // that module as history.
    test('a visit still in the diary is not a visit made today', () async {
      final result = await registry.run(
        ctx(visits: [
          {
            'id': 'v1',
            'status': 'planned',
            'doctorName': 'Dr Rao',
            'scheduledAt': daysAgo(0),
          },
        ]),
        'visits_in_period',
        const {'days': 1},
      );

      // "1 visit recorded today" for a call not yet made is the kind of number
      // a rep repeats to their manager.
      expect(result.rows, isEmpty);
      expect(result.summary, isNot(contains('1 visit')));
    });

    test('a doctor booked for later is not a doctor already covered', () async {
      final result = await registry.run(
        ctx(
          doctors: [
            {'id': 'd1', 'name': 'Dr Rao'},
          ],
          visits: [
            {'id': 'v1', 'doctorId': 'd1', 'status': 'planned', 'scheduledAt': daysAgo(0)},
          ],
        ),
        'coverage_gaps',
        const {'days': 30},
      );

      // Dr Rao has not been seen. An appointment is not a visit.
      expect(result.rows.map((r) => r.title), contains('Dr Rao'));
    });

    test('a completed visit still counts', () async {
      final result = await registry.run(
        ctx(visits: [
          {'id': 'v1', 'status': 'completed', 'doctorName': 'Dr Rao', 'scheduledAt': daysAgo(0)},
        ]),
        'visits_in_period',
        const {'days': 1},
      );

      expect(result.rows, hasLength(1));
    });

    test('a row with no status is kept rather than silently dropped', () async {
      // Older cached payloads omit it. Dropping them would trade an over-count
      // for an under-count, and an under-count is just as wrong.
      final result = await registry.run(
        ctx(visits: [
          {'id': 'v1', 'doctorName': 'Dr Rao', 'scheduledAt': daysAgo(0)},
        ]),
        'visits_in_period',
        const {'days': 1},
      );

      expect(result.rows, hasLength(1));
    });
  });
}
