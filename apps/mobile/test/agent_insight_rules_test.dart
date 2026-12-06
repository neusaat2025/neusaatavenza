// What the agent notices without being asked.
//
// The bar for an unrequested card is higher than for an answer: it competes
// with the rep's actual job, so it has to be true, specific, and able to show
// its working. These tests are mostly about the *quiet* cases — a rule that
// fires when it should not is worse than one that never fires, because it
// teaches a rep to ignore the screen.
//
// No database: the rules read through `ToolContext`'s function seams, the same
// way the chat tools do.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight_engine.dart';
import 'package:pharmarep_mobile/features/agent/insights/manager_rules.dart';
import 'package:pharmarep_mobile/features/agent/insights/rep_rules.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final registry = ToolRegistry(buildLocalTools());

/// Mid-afternoon: inside the window the time-gated rules care about.
final workingHours = DateTime(2026, 9, 2, 14, 30);

String daysAgo(int days, DateTime from) =>
    from.subtract(Duration(days: days)).toIso8601String();

InsightContext ctx({
  List<Map<String, dynamic>> doctors = const [],
  List<Map<String, dynamic>> visits = const [],
  List<Map<String, dynamic>> samples = const [],
  List<Map<String, dynamic>> plan = const [],
  List<Map<String, dynamic>> expenses = const [],
  QueueCounts queue = (waiting: 0, stuck: 0),
  bool unreadable = false,
  DateTime? at,
  String role = 'mr',
}) =>
    InsightContext(
      registry: registry,
      role: role,
      tools: ToolContext(
        tenantId: 't1',
        userId: 'u1',
        now: at ?? workingHours,
        readModule: (module) async {
          // A cache that cannot be read is not the same as a cache with
          // nothing in it, and the rules must not confuse the two.
          if (unreadable) throw StateError('cache unavailable');
          return switch (module) {
            'doctors' => doctors,
            'visits' => visits,
            'samples' => samples,
            'daily_plan' => plan,
            'expenses' => expenses,
            _ => const [],
          };
        },
        search: (query, limit) async => const [],
        queueCounts: () async => queue,
      ),
    );

void main() {
  _reviewerRules();

  group('work that failed to send', () {
    test('is the most urgent thing the agent can find', () async {
      // Waiting work clears itself when signal returns. Stuck work sits there
      // while the rep believes it was submitted.
      final insight = await syncStuck(ctx(queue: (waiting: 0, stuck: 2)));

      expect(insight, isNotNull);
      expect(insight!.severity, InsightSeverity.critical);
      expect(insight.title, contains('2 items'));
    });

    test('says nothing about work that is merely waiting', () async {
      expect(await syncStuck(ctx(queue: (waiting: 5, stuck: 0))), isNull);
    });
  });

  group('a day with nothing logged', () {
    test('is not mentioned in the morning', () async {
      // At 08:40 an empty day is not a finding, it is the morning.
      final insight = await dayNotStarted(ctx(at: DateTime(2026, 9, 2, 8, 40)));

      expect(insight, isNull);
    });

    test('is not mentioned once the day is over', () async {
      expect(await dayNotStarted(ctx(at: DateTime(2026, 9, 2, 21, 0))), isNull);
    });

    test('is raised in the middle of the working day', () async {
      final insight = await dayNotStarted(ctx());

      expect(insight?.severity, InsightSeverity.high);
    });

    test('is not claimed when the cache could not be read', () async {
      // The distinction that matters most here. A tool that failed and a day
      // with no visits produce the same empty result, and reporting the
      // second when it is the first tells a rep their morning did not happen.
      expect(await dayNotStarted(ctx(unreadable: true)), isNull);
    });

    test('stays quiet once something has been logged', () async {
      final insight = await dayNotStarted(ctx(visits: [
        {'id': 'v1', 'doctorName': 'Dr Rao', 'scheduledAt': daysAgo(0, workingHours)},
      ]));

      expect(insight, isNull);
    });
  });

  group('coverage', () {
    test('names the doctors rather than asserting a problem', () async {
      // A card that says coverage is slipping and cannot name anyone is a
      // notification with extra steps.
      final insight = await coverageSlipping(ctx(doctors: [
        for (var i = 0; i < 12; i++) {'id': 'd$i', 'name': 'Doctor $i'},
      ]));

      expect(insight!.evidence, isNotEmpty);
      expect(insight.title, contains('12 doctors'));
      expect(insight.route, isNotNull);
    });

    test('weighs a few differently from a lot', () async {
      final few = await coverageSlipping(ctx(doctors: [
        {'id': 'd1', 'name': 'Dr Rao'},
      ]));
      final many = await coverageSlipping(ctx(doctors: [
        for (var i = 0; i < 12; i++) {'id': 'd$i', 'name': 'Doctor $i'},
      ]));

      expect(few!.severity.index, greaterThan(many!.severity.index));
    });

    test('says nothing when every doctor has been seen', () async {
      final insight = await coverageSlipping(ctx(
        doctors: [
          {'id': 'd1', 'name': 'Dr Rao'}
        ],
        visits: [
          {'id': 'v1', 'doctorId': 'd1', 'scheduledAt': daysAgo(2, workingHours)}
        ],
      ));

      expect(insight, isNull);
    });

    test('says nothing when there are no doctors cached', () async {
      // An empty cache and full coverage look identical here, and claiming
      // either would be a guess.
      expect(await coverageSlipping(ctx()), isNull);
    });
  });

  group('samples', () {
    test('are only raised against a day that has calls planned', () async {
      // "You have no samples" is unhelpful on a day with no visits planned.
      final insight = await outOfSamples(ctx(samples: [
        {'id': 's1', 'productName': 'CardioMax', 'quantity': 0},
      ]));

      expect(insight, isNull);
    });

    test('are raised when a plan exists and a line is empty', () async {
      final insight = await outOfSamples(ctx(
        plan: [
          {'id': 'p1', 'name': 'Dr Rao', 'status': 'planned'}
        ],
        samples: [
          {'id': 's1', 'productName': 'CardioMax', 'quantity': 0},
          {'id': 's2', 'productName': 'Neurofen', 'quantity': 8},
        ],
      ));

      expect(insight!.evidence.single.title, 'CardioMax');
    });

    test('stay quiet when everything is in stock', () async {
      final insight = await outOfSamples(ctx(
        plan: [
          {'id': 'p1', 'name': 'Dr Rao', 'status': 'planned'}
        ],
        samples: [
          {'id': 's2', 'productName': 'Neurofen', 'quantity': 8}
        ],
      ));

      expect(insight, isNull);
    });
  });

  group('an untouched plan', () {
    test('is raised when nothing on it is done', () async {
      final insight = await planUntouched(ctx(plan: [
        {'id': 'p1', 'name': 'Dr Rao', 'status': 'planned'},
        {'id': 'p2', 'name': 'Dr Iyer', 'status': 'planned'},
      ]));

      expect(insight!.title, contains('2 planned stops'));
    });

    test('stops once the rep has started', () async {
      // One completed stop means the day is under way; the card would be
      // nagging rather than informing.
      final insight = await planUntouched(ctx(plan: [
        {'id': 'p1', 'name': 'Dr Rao', 'status': 'completed'},
        {'id': 'p2', 'name': 'Dr Iyer', 'status': 'planned'},
      ]));

      expect(insight, isNull);
    });
  });

  group('ranking', () {
    test('puts the urgent thing first whatever order the rules ran in', () async {
      final insights = await runInsightRules(
        ctx(
          queue: (waiting: 0, stuck: 1),
          doctors: [
            {'id': 'd1', 'name': 'Dr Rao'}
          ],
        ),
        rules: repRules,
      );

      expect(insights.first.kind, 'sync.stuck');
    });

    test('caps the list, because a screen that shows everything ranks nothing', () async {
      final many = [
        for (var i = 0; i < 12; i++)
          Insight(kind: 'k$i', severity: InsightSeverity.normal, title: 't$i', detail: 'd'),
      ];

      expect(rankInsights(many).length, kInsightLimit);
    });

    test('prefers the finding that can show its working', () async {
      const withEvidence = Insight(
        kind: 'a',
        severity: InsightSeverity.normal,
        title: 'a',
        detail: 'd',
        evidence: [ToolRow(title: 'Dr Rao')],
      );
      const without = Insight(
        kind: 'b', severity: InsightSeverity.normal, title: 'b', detail: 'd');

      expect(rankInsights(const [without, withEvidence]).first.kind, 'a');
    });

    test('is stable for the same data', () async {
      // A list that reshuffles between two passes over identical data reads as
      // noise, and the order stops meaning anything.
      final first = await runInsightRules(ctx(queue: (waiting: 0, stuck: 1)), rules: repRules);
      final second = await runInsightRules(ctx(queue: (waiting: 0, stuck: 1)), rules: repRules);

      expect(first.map((i) => i.kind), second.map((i) => i.kind));
    });

    test('one broken rule does not cost the whole pass', () async {
      Future<Insight?> explodes(InsightContext _) async => throw StateError('bad rule');

      final insights = await runInsightRules(
        ctx(queue: (waiting: 0, stuck: 1)),
        rules: [explodes, syncStuck],
      );

      expect(insights.single.kind, 'sync.stuck');
    });

    test('a quiet day produces nothing at all', () async {
      // The commonest outcome, and it must not be dressed up. A rule set that
      // always finds something is a banner, not a set of rules.
      final insights = await runInsightRules(ctx(at: DateTime(2026, 9, 2, 9, 0)), rules: repRules);

      expect(insights, isEmpty);
    });
  });

  group('what may interrupt someone', () {
    test('only the top two severities', () async {
      const insights = [
        Insight(kind: 'a', severity: InsightSeverity.critical, title: 'a', detail: 'd'),
        Insight(kind: 'b', severity: InsightSeverity.high, title: 'b', detail: 'd'),
        Insight(kind: 'c', severity: InsightSeverity.normal, title: 'c', detail: 'd'),
        Insight(kind: 'd', severity: InsightSeverity.low, title: 'd', detail: 'd'),
      ];

      expect(notifiable(insights).map((i) => i.kind), ['a', 'b']);
    });

    test('expenses never buzz a pocket', () async {
      // Money owed matters and is not time-critical. It must never outrank a
      // doctor going unvisited, and it must never interrupt.
      final insight = await expensesPending(ctx(expenses: [
        {'id': 'e1', 'amount': 450, 'status': 'pending', 'date': daysAgo(2, workingHours)},
      ]));

      expect(insight!.severity.mayNotify, isFalse);
    });
  });

  group('every rule', () {
    test('gives its finding a stable kind and a place to go', () async {
      // `kind` doubles as the dedupe key, so a background pass every two hours
      // updates one card rather than stacking twelve identical ones.
      final insights = await runInsightRules(
        ctx(
          queue: (waiting: 0, stuck: 1),
          doctors: [
            {'id': 'd1', 'name': 'Dr Rao'}
          ],
          plan: [
            {'id': 'p1', 'name': 'Dr Rao', 'status': 'planned'}
          ],
          expenses: [
            {'id': 'e1', 'amount': 450, 'status': 'pending', 'date': daysAgo(1, workingHours)}
          ],
        ),
        rules: repRules,
        limit: 99,
      );

      expect(insights, isNotEmpty);
      for (final insight in insights) {
        expect(insight.kind, matches(RegExp(r'^[a-z_]+\.[a-z_]+$')), reason: insight.kind);
        expect(insight.route, isNotNull, reason: insight.kind);
        expect(insight.title, isNotEmpty, reason: insight.kind);
        expect(insight.detail, isNotEmpty, reason: insight.kind);
      }
    });

    test('has a distinct kind', () async {
      final kinds = <String>{};
      final insights = await runInsightRules(
        ctx(queue: (waiting: 0, stuck: 1), doctors: [
          {'id': 'd1', 'name': 'Dr Rao'}
        ]),
        rules: repRules,
        limit: 99,
      );

      for (final insight in insights) {
        expect(kinds.add(insight.kind), isTrue, reason: 'duplicate ${insight.kind}');
      }
    });
  });
}

// Rules for people who review other people's work.
//
// Short by necessity, not by neglect. Every tool reads what is cached on *this*
// device, and a manager's device caches their own visits and the DCR queue
// waiting on them — not their team's activity. Team-level monitoring needs a
// team-scoped sync that does not exist, and inventing those findings would be
// worse than omitting them: a manager who acts on a guess is acting on nothing.
void _reviewerRules() {
  InsightContext reviewerCtx({
    List<Map<String, dynamic>> dcrs = const [],
    QueueCounts queue = (waiting: 0, stuck: 0),
    String role = 'manager',
  }) =>
      InsightContext(
        registry: registry,
        role: role,
        tools: ToolContext(
          tenantId: 't1',
          userId: 'u1',
          now: workingHours,
          readModule: (module) async => module == 'dcr' ? dcrs : const [],
          search: (_, __) async => const [],
          queueCounts: () async => queue,
        ),
      );

  group('reports waiting for approval', () {
    test('name who is waiting, not just how many', () async {
      final insight = await approvalsWaiting(reviewerCtx(dcrs: [
        {'id': 'd1', 'repName': 'A. Kumar', 'territory': 'Chennai South', 'submittedAt': daysAgo(1, workingHours)},
        {'id': 'd2', 'repName': 'S. Iyer', 'territory': 'Chennai North', 'submittedAt': daysAgo(2, workingHours)},
      ]));

      expect(insight!.evidence.map((r) => r.title), containsAll(['A. Kumar', 'S. Iyer']));
      expect(insight.route, '/manager/dcr-approval');
    });

    test('weigh a long wait above a big pile', () async {
      // Twenty submitted this morning is a busy day. One that has waited a
      // fortnight is somebody's expense claim sitting unpaid.
      final stale = await approvalsWaiting(reviewerCtx(dcrs: [
        {'id': 'd1', 'repName': 'A. Kumar', 'submittedAt': daysAgo(14, workingHours)},
      ]));
      final fresh = await approvalsWaiting(reviewerCtx(dcrs: [
        for (var i = 0; i < 3; i++)
          {'id': 'd$i', 'repName': 'Rep $i', 'submittedAt': daysAgo(0, workingHours)},
      ]));

      expect(stale!.severity.index, lessThan(fresh!.severity.index));
    });

    test('put the oldest first', () async {
      // The queue's problem is its tail, not its head.
      final insight = await approvalsWaiting(reviewerCtx(dcrs: [
        {'id': 'new', 'repName': 'Newest', 'submittedAt': daysAgo(1, workingHours)},
        {'id': 'old', 'repName': 'Oldest', 'submittedAt': daysAgo(9, workingHours)},
      ]));

      expect(insight!.evidence.first.title, 'Oldest');
    });

    test('say nothing when the queue is empty', () async {
      expect(await approvalsWaiting(reviewerCtx()), isNull);
    });
  });

  group('who gets which rules', () {
    test('a rep gets field work', () {
      expect(rulesForRole('mr'), same(repRules));
      expect(rulesForRole('rep'), same(repRules));
    });

    test('a manager gets the approval queue', () {
      expect(rulesForRole('manager'), same(managerRules));
      expect(managerRules, contains(approvalsWaiting));
    });

    test('an owner is not told about a field plan they do not have', () {
      // A card telling an owner their day plan is untouched would appear on
      // every screen they open and mean nothing.
      for (final role in const ['owner', 'admin', 'super_admin']) {
        expect(rulesForRole(role), same(executiveRules), reason: role);
      }
      expect(executiveRules, isNot(contains(planUntouched)));
      expect(executiveRules, isNot(contains(dayNotStarted)));
    });

    test('everyone is told about their own unsent work', () {
      // True of any device, whoever is holding it.
      for (final rules in [repRules, managerRules, executiveRules]) {
        expect(rules, contains(syncStuck));
      }
    });

    test('an unknown role still gets something true', () {
      expect(rulesForRole('something_new'), isNotEmpty);
    });
  });
}
