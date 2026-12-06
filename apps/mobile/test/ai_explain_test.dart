// The AI explanation layer — Phase 2 of the local-LLM integration.
//
// The model narrates figures the backend already calculated. It never computes
// them, and it is never given data the user could not already see on the screen
// the action was invoked from. These tests cover the two parts where that can
// silently go wrong: what gets into the prompt, and what the prompt tells the
// model it may say.
//
// The service itself is not unit-tested here — it needs a loaded 1.7B model, so
// its behaviour is a device concern, not a suite concern.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/mobile_api_contracts.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';
import 'package:pharmarep_mobile/features/ai/explain/explain_facts.dart';
import 'package:pharmarep_mobile/features/ai/explain/explain_prompts.dart';
import 'package:pharmarep_mobile/features/ai/explain/explain_request.dart';

void main() {
  ExplainRequest request({
    ExplainKind kind = ExplainKind.leaderboard,
    Map<String, Object?>? facts,
    String basis = 'August 2026 territory analytics',
    DateTime? asOf,
    String? question,
  }) =>
      ExplainRequest(
        kind: kind,
        facts: facts ??
            {
              'sales': 840000,
              'target': 1000000,
              'achievementPercent': 84,
              'plannedVisits': 150,
              'completedVisits': 126,
              'dcrApprovalPercent': 91,
            },
        basis: basis,
        asOf: asOf,
        question: question,
      );

  group('context builder', () {
    test('renders facts as compact labelled lines', () {
      final block = request().factsBlock();
      expect(block, contains('Sales: 840000'));
      expect(block, contains('Achievement percent: 84'));
      // Not JSON: braces and quotes are tokens spent on syntax, and a small
      // model reads plain lines at least as well.
      expect(block, isNot(contains('{')));
      expect(block, isNot(contains('"')));
    });

    test('drops nulls instead of sending the word null', () {
      // A missing figure narrated as "null" becomes "zero" in the answer.
      final block = request(facts: {'sales': 840000, 'target': null}).factsBlock();
      expect(block, contains('Sales'));
      expect(block, isNot(contains('Target')));
      expect(block.toLowerCase(), isNot(contains('null')));
    });

    test('drops blank strings for the same reason', () {
      final block = request(facts: {'sales': 100, 'territory': '   '}).factsBlock();
      expect(block, isNot(contains('Territory')));
    });

    test('caps the number of lines, because prefill is what the user waits on', () {
      final many = {for (var i = 0; i < 100; i++) 'metric$i': i};
      final lines = request(facts: many).factsBlock(maxLines: 12).split('\n');
      expect(lines, hasLength(12));
    });

    test('prints whole doubles without a trailing decimal', () {
      // "84" reads as a percentage; "84.0" reads as a machine artefact.
      expect(request(facts: {'achievementPercent': 84.0}).factsBlock(),
          contains('Achievement percent: 84'));
      expect(request(facts: {'growthPercent': 3.5}).factsBlock(),
          contains('Growth percent: 3.5'));
    });

    test('is empty when there is nothing to explain', () {
      // The service refuses on this rather than inviting the model to fill
      // the silence.
      expect(request(facts: const {}).factsBlock(), isEmpty);
      expect(request(facts: {'a': null}).factsBlock(), isEmpty);
    });
  });

  group('prompt contract', () {
    test('forbids inventing values, in every kind', () {
      for (final kind in ExplainKind.values) {
        final system = ExplainPrompts.systemFor(kind).toLowerCase();
        expect(system, contains('never'), reason: '$kind');
        expect(system, contains('only the figures given'), reason: '$kind');
      }
    });

    test('forbids unevidenced causes', () {
      // The specific failure this guards: asked why performance is low, a small
      // model reaches for plausible causes it has no evidence for — weather, a
      // competitor, someone on leave — and states them as fact.
      final system = ExplainPrompts.systemFor(ExplainKind.leaderboard).toLowerCase();
      expect(system, contains('cause'));
      expect(system, contains('not evidenced'));
    });

    test('tells the model the score is not its to revise', () {
      // Predictions are computed by a deterministic worker. The model explains
      // the score; it does not get a vote on it.
      final system = ExplainPrompts.systemFor(ExplainKind.prediction).toLowerCase();
      expect(system, contains('not yours to revise'));
    });

    test('bans markdown, which the sheet renders as literal characters', () {
      for (final kind in ExplainKind.values) {
        expect(ExplainPrompts.systemFor(kind).toLowerCase(), contains('no markdown'),
            reason: '$kind');
      }
    });
  });

  group('user turn', () {
    test('leads with provenance, then the figures', () {
      final user = ExplainPrompts.userFor(request());
      expect(user.indexOf('Source:'), 0);
      expect(user, contains('August 2026 territory analytics'));
      expect(user.indexOf('Sales'), greaterThan(user.indexOf('Source:')));
    });

    test('includes a follow-up question when there is one', () {
      final user = ExplainPrompts.userFor(request(question: 'Why is completion low?'));
      expect(user, contains('Question: Why is completion low?'));
    });

    test('omits the question line entirely when there is none', () {
      expect(ExplainPrompts.userFor(request()), isNot(contains('Question:')));
      expect(ExplainPrompts.userFor(request(question: '   ')), isNot(contains('Question:')));
    });
  });

  group('token budget', () {
    test('is sized per kind, not one ceiling for everything', () {
      final budgets = ExplainKind.values.map(ExplainPrompts.maxTokensFor).toSet();
      expect(budgets.length, greaterThan(1));
    });

    test('a three-sentence summary gets less than a longer one', () {
      // Every unused token is latency the rep waits through, and a model given
      // 320 tokens for three sentences will write more than three.
      expect(ExplainPrompts.maxTokensFor(ExplainKind.leaderboard),
          lessThan(ExplainPrompts.maxTokensFor(ExplainKind.insights)));
    });

    test('no budget approaches the agent’s 320-token ceiling', () {
      for (final kind in ExplainKind.values) {
        expect(ExplainPrompts.maxTokensFor(kind), lessThanOrEqualTo(180), reason: '$kind');
      }
    });
  });

  // The recurring defect in this codebase is a client reading field names the
  // API never sends. `/analytics/overview` returns exactly four arrays —
  // `weeks[{weekStart,visits}]`, `topDoctors[{id,name,specialty,visits}]`,
  // `leaderboard[{id,name,visits,dcrTotal,approvalRate}]` and
  // `productCoverage[{id,name,category,samplesGiven}]`. These tests pin that
  // contract, so renaming a key on the server fails here rather than silently
  // producing an explanation with nothing in it.
  group('leaderboard facts', () {
    final rankings = <Map<String, dynamic>>[
      {'id': 'r1', 'name': 'Ramesh K', 'territory': 'North', 'score': 142, 'rank': 1,
        'badges': [{'type': 'streak_30', 'earnedAt': '2026-08-01T00:00:00.000Z'}]},
      {'id': 'r2', 'name': 'Priya N', 'territory': 'South', 'score': 118, 'rank': 2, 'badges': []},
      {'id': 'r3', 'name': 'Imran S', 'territory': 'North', 'score': 61, 'rank': 3, 'badges': []},
    ];

    test('reads rank, name and score as the endpoint sends them', () {
      final facts = leaderboardFacts(rankings);
      expect(facts['standings'], '#1 Ramesh K 142; #2 Priya N 118; #3 Imran S 61');
    });

    test('preserves the order the server sorted', () {
      // The API already sorted by score and assigned ranks. Re-sorting here
      // could disagree with the list the user is looking at.
      final facts = leaderboardFacts(rankings.reversed.toList());
      expect(facts['standings']!.toString().indexOf('Imran S'),
          lessThan(facts['standings']!.toString().indexOf('Ramesh K')));
    });

    test('drops badges, whose type values are opaque codes', () {
      // A model shown "streak_30" with no legend will invent a meaning for it.
      expect(leaderboardFacts(rankings).values.join(' '), isNot(contains('streak_30')));
    });

    test('computes no gaps, averages or totals of its own', () {
      final facts = leaderboardFacts(rankings);
      // 142 - 118 = 24 is the model's comparison to make from figures it can
      // see, not a number this layer asserts.
      expect(facts.values.join(' '), isNot(contains('24')));
      expect(facts.keys.join(' ').toLowerCase(), isNot(contains('gap')));
    });

    test('caps the standings so prefill stays short', () {
      final many = [
        for (var i = 1; i <= 40; i++) {'name': 'Rep $i', 'score': 100 - i, 'rank': i},
      ];
      expect((leaderboardFacts(many)['standings']! as String).split(';'), hasLength(8));
    });

    test('omits the territory line when no row carries one', () {
      final facts = leaderboardFacts([
        {'name': 'Ramesh K', 'score': 10, 'rank': 1},
      ]);
      expect(facts['territories'], isNull);
    });

    test('yields nothing before the module has loaded', () {
      expect(leaderboardFactsFromRows(const []), isEmpty);
    });
  });

  group('leaderboard contract', () {
    test('the module can actually fetch, and reads the rankings key', () {
      // The defect this pins: a nav entry with no contract behind it. The
      // screen rendered an empty list forever because nothing fetched.
      final contract = MobileApiContracts.forRoute('/leaderboard');
      expect(contract, isNotNull);
      expect(contract!.endpoint, '/leaderboard');
      expect(contract.itemKeys, contains('rankings'));
    });

    test('sends no query parameters, because the server defaults them all', () {
      // period=month, metric=visits, compare=false are Zod defaults. Sending
      // our own would silently disagree with the basis line on the sheet.
      expect(MobileApiContracts.forRoute('/leaderboard')!.queryParameters, isEmpty);
    });
  });

  group('incentives', () {
    test('are gone from the app — no module, screen or endpoint', () {
      // The feature was removed. A leftover contract or presentation spec would
      // put a menu entry back that calls an API route which no longer exists.
      expect(AppModules.byId('incentives'), isNull);
      expect(MobileApiContracts.forRoute('/incentives'), isNull);
      expect(ModulePresentationSpec.forId('incentives'), isNull);
      expect(ExplainKind.values.map((k) => k.name), isNot(contains('incentives')));
    });
  });

  group('module opt-in', () {
    test('only the structured-figure modules offer an explanation', () {
      // The line drawn during this work: an explanation pays off where the
      // screen shows figures and no prose. Insights already ships finished
      // sentences ("DCR approval rate 87%"), so narrating it would be a
      // paraphrase with latency attached — hence no opt-in there.
      for (final id in ['leaderboard']) {
        expect(ModulePresentationSpec.forId(id)?.explain, isNotNull, reason: id);
      }
      for (final id in ['users', 'compliance', 'insights', 'reports', 'routes']) {
        expect(ModulePresentationSpec.forId(id)?.explain, isNull, reason: id);
      }
    });

    test('each opted-in module uses its own prompt kind', () {
      expect(ModulePresentationSpec.forId('leaderboard')!.explain!.kind,
          ExplainKind.leaderboard);
    });

    test('names what it explains, not the technology', () {
      final spec = ModulePresentationSpec.forId('leaderboard')!.explain!;
      final label = '${spec.title} ${spec.basis}'.toLowerCase();
      for (final word in ['ai', 'llm', 'model', 'qwen', 'gpt']) {
        expect(label.split(RegExp(r'\W+')), isNot(contains(word)), reason: word);
      }
    });
  });

  group('freshness', () {
    ExplainResult resultAt(DateTime asOf) =>
        ExplainResult(answer: 'x', facts: const {}, basis: 'b', asOf: asOf);

    final now = DateTime(2026, 8, 13, 12, 0);

    test('states how old the data is rather than implying it is live', () {
      expect(resultAt(now.subtract(const Duration(minutes: 12))).freshnessLabel(now: now),
          '12 minutes ago');
      expect(resultAt(now.subtract(const Duration(hours: 3))).freshnessLabel(now: now),
          '3 hours ago');
      expect(resultAt(now.subtract(const Duration(days: 2))).freshnessLabel(now: now),
          '2 days ago');
    });

    test('singularises', () {
      expect(resultAt(now.subtract(const Duration(minutes: 1))).freshnessLabel(now: now),
          '1 minute ago');
      expect(resultAt(now.subtract(const Duration(days: 1))).freshnessLabel(now: now),
          '1 day ago');
    });

    test('collapses anything under a minute to "just now"', () {
      expect(resultAt(now.subtract(const Duration(seconds: 20))).freshnessLabel(now: now),
          'just now');
    });

    test('never renders a negative age from a clock skew', () {
      expect(resultAt(now.add(const Duration(minutes: 5))).freshnessLabel(now: now), 'just now');
    });

    test('is null when the caller did not supply a timestamp', () {
      // Better to say nothing than to invent a freshness the app does not know.
      expect(
        const ExplainResult(answer: 'x', facts: {}, basis: 'b').freshnessLabel(),
        isNull,
      );
    });
  });
}
