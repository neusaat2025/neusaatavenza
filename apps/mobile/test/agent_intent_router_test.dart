// Tier 0: answering without a model at all.
//
// This is the honest baseline. A 270M model's tool selection has to beat *this*
// to justify its 289 MB, its battery and its heat — and it can only be compared
// against something that exists. The golden set below is also the eval set for
// that model when it lands, so a phrasing added here is a phrasing the model
// tier is measured on too.
//
// The rules are deliberately conservative. Falling through to the model costs a
// slower answer; matching the wrong rule costs a wrong one, and a rep who is
// told "no visits today" when they made nine stops trusting the feature.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/intent_router.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

void main() {
  _phrasingsSeenInTheField();

  group('normalising a question', () {
    test('ignores case, punctuation and spacing', () {
      expect(normalise("Who haven't I  seen?!"), 'who haven t i seen');
    });

    test('is empty for a question with nothing in it', () {
      expect(normalise('  ?? '), isEmpty);
    });
  });

  group('coverage questions route to coverage_gaps', () {
    // Real phrasings. An MR types the way they speak, not the way a schema is
    // named — "who have I missed" far more often than "show coverage gaps".
    const phrasings = [
      'which doctors have I not visited this month',
      'doctors not seen',
      'which doctors did I miss',
      'show me my coverage gaps',
      'coverage gap',
      'which dr are overdue',
      'doctors pending visit',
      'who are the uncovered doctors',
    ];

    for (final phrasing in phrasings) {
      test('"$phrasing"', () {
        expect(routeIntent(phrasing)?.tool, 'coverage_gaps', reason: phrasing);
      });
    }
  });

  group('visit questions route with the right window', () {
    test('today', () {
      final routed = routeIntent('how many visits today');
      expect(routed?.tool, 'visits_in_period');
      expect(routed?.args['days'], 1);
    });

    test('this week', () {
      expect(routeIntent('calls this week')?.args['days'], 7);
    });

    test('this month', () {
      expect(routeIntent('how many calls this month')?.args['days'], 30);
    });

    test('today beats the looser month rule', () {
      // Order matters: "visits today" contains neither "week" nor "month", but a
      // rule ordering mistake is the kind that only shows up on real phrasing.
      expect(routeIntent('visits today')?.args['days'], 1);
    });
  });

  group('sync questions route to pending_sync', () {
    for (final phrasing in [
      'is everything synced',
      'anything pending',
      'what has not been sent',
      'do I have unsent work',
    ]) {
      test('"$phrasing"', () {
        expect(routeIntent(phrasing)?.tool, 'pending_sync', reason: phrasing);
      });
    }
  });

  group('what the router deliberately does not claim', () {
    // Falling through is the designed outcome for anything ambiguous. The cost
    // is a slower answer from the model tier; the cost of guessing is a wrong
    // one delivered confidently.
    const fallThrough = [
      'summarise my meeting with Dr Rao',
      'draft my DCR for today',
      'what should I say about the new indication',
      'why is my incentive lower this month',
      'hello',
      '',
    ];

    for (final phrasing in fallThrough) {
      test('"$phrasing" falls through to the model', () {
        expect(routeIntent(phrasing), isNull, reason: phrasing);
      });
    }
  });


  group('sample questions route to sample_stock', () {
    for (final phrasing in [
      'do I have any CardioMax samples left',
      'how many samples do I have',
      'sample balance',
      'what stock am I carrying',
    ]) {
      test('"$phrasing"', () {
        expect(routeIntent(phrasing)?.tool, 'sample_stock', reason: phrasing);
      });
    }
  });

  group('plan questions route to todays_plan', () {
    for (final phrasing in [
      'what is my plan today',
      'show my beat for today',
      'how many stops are left on my plan',
    ]) {
      test('"$phrasing"', () {
        expect(routeIntent(phrasing)?.tool, 'todays_plan', reason: phrasing);
      });
    }
  });

  group('expense questions route to expense_summary', () {
    for (final phrasing in [
      'how much have I claimed',
      'my TA DA for this month',
      'are my expenses approved',
    ]) {
      test('"$phrasing"', () {
        expect(routeIntent(phrasing)?.tool, 'expense_summary', reason: phrasing);
      });
    }
  });

  group('rules do not steal one another', () {
    test('samples given on visits is a stock question, not a visit count', () {
      // Ordering guard. The visit rule would otherwise claim this because it
      // contains both "visits" and "today", and answer with a call count when
      // the rep asked what they are carrying.
      expect(routeIntent('samples left after my visits today')?.tool, 'sample_stock');
    });

    test('a plain visit count is still a visit count', () {
      expect(routeIntent('how many visits today')?.tool, 'visits_in_period');
    });
  });

  group('the router and the registry agree', () {
    test('every routed tool exists', () {
      // A typo here is a question that answers "I don't have a way to answer
      // that yet" — which reads to a rep as the whole feature being broken,
      // and is invisible in review.
      final registry = ToolRegistry(buildLocalTools());

      expect(
        routerIsSatisfiedBy(registry),
        isTrue,
        reason: 'routes to: ${routedToolNames()}; '
            'registered: ${registry.all.map((t) => t.name).toSet()}',
      );
    });

    test('has rules to check', () {
      // Guards every assertion above from passing vacuously on an empty rule set.
      expect(intentRuleCount, greaterThan(0));
    });
  });

  group('the tool registry', () {
    final registry = ToolRegistry(buildLocalTools());

    test('rejects two tools sharing a name', () {
      // One would silently shadow the other, and which one wins would depend on
      // list order.
      expect(
        () => ToolRegistry([CoverageGapsTool(), CoverageGapsTool()]),
        throwsArgumentError,
      );
    });

    test('gives every tool a description a person could match on', () {
      // This text is what a model selects against, so it is product copy rather
      // than a code comment — and an empty one makes the tool unreachable.
      for (final tool in registry.all) {
        expect(tool.description, isNotEmpty, reason: tool.name);
        expect(tool.description.split(' ').length, greaterThan(3), reason: tool.name);
      }
    });

    test('uses wire-safe tool names', () {
      // Names travel into a model's tool schema and a saved intent.
      for (final tool in registry.all) {
        expect(tool.name, matches(RegExp(r'^[a-z][a-z0-9_]*$')), reason: tool.name);
      }
    });
  });
}

// Phrasings that failed on a real device.
//
// Each of these fell through to the model, which then answered from the wrong
// tool with total confidence — the worst failure this feature has, because the
// data shown is real, just not an answer to the question asked.
void _phrasingsSeenInTheField() {
  group('phrasings that reached the model and should not have', () {
    test('"which doctor have not been visited" is a coverage question', () {
      // Answered "No visits recorded today." The words "not" and "visited" are
      // not adjacent here, so a substring match on 'not visited' misses it.
      expect(routeIntent('which doctor have not been visited')?.tool, 'coverage_gaps');
    });

    test('the same question in the tenses a rep actually types', () {
      for (final phrasing in [
        'which doctors have not been visited',
        'doctors not been seen',
        'which dr not covered',
      ]) {
        expect(routeIntent(phrasing)?.tool, 'coverage_gaps', reason: phrasing);
      }
    });

    test('"where am I supposed to be" is a plan question', () {
      // Answered "No visits recorded today." — a plausible-looking answer to a
      // question nobody asked.
      expect(routeIntent('where am I supposed to be')?.tool, 'todays_plan');
    });

    test('the same intent, other phrasings', () {
      for (final phrasing in [
        'where am i supposed to be today',
        'who am I seeing today',
        'what is my next stop',
      ]) {
        expect(routeIntent(phrasing)?.tool, 'todays_plan', reason: phrasing);
      }
    });

    test('a request to write is still not a tool question', () {
      // "draft a message to manager" was answered with sample stock, because
      // the grammar gave the model no way to decline. The router must not claim
      // it either — it belongs to the prose path.
      for (final phrasing in [
        'draft a message to manager',
        'draft a note for my manager',
        'help me write to my manager',
      ]) {
        expect(routeIntent(phrasing), isNull, reason: phrasing);
      }
    });
  });
}
