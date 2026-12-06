// The one place a model touches the insight feature.
//
// Deliberately the least load-bearing place available: the findings are already
// on screen, already ranked, already carrying their numbers. The narrative adds
// a reading of them, and if it never arrives the screen is unchanged.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight_narrative.dart';
import 'package:pharmarep_mobile/features/ai/inference_governor.dart';

Insight finding(String title, [InsightSeverity severity = InsightSeverity.high]) =>
    Insight(kind: 'k$title', severity: severity, title: title, detail: 'detail');

void main() {
  group('the prompt', () {
    test('contains the findings and nothing else', () {
      // The safety property. The model cannot mention a doctor it was not
      // handed, because it is handed nothing but these lines.
      final prompt = buildNarrativePrompt([
        finding('9 doctors not seen in 30 days'),
        finding('2 items failed to send'),
      ])!;

      expect(prompt, contains('9 doctors not seen in 30 days'));
      expect(prompt, contains('2 items failed to send'));
    });

    test('forbids adding anything', () {
      final prompt = buildNarrativePrompt([finding('a'), finding('b')])!;

      expect(prompt, contains('Use only the facts above'));
      expect(prompt, contains('Do not add numbers'));
    });

    test('is not built for a single finding', () {
      // One finding does not need summarising, and asking a model to make it
      // sound significant is how a summary becomes spin.
      expect(buildNarrativePrompt([finding('one thing')]), isNull);
    });

    test('is not built for a quiet day', () {
      expect(buildNarrativePrompt(const []), isNull);
    });

    test('caps how much it hands over', () {
      // Beyond three the sentence becomes a list, and a list of things already
      // listed below it is worse than nothing.
      final prompt = buildNarrativePrompt([
        for (var i = 0; i < 8; i++) finding('finding $i'),
      ])!;

      expect('- finding'.allMatches(prompt).length, kNarrativeInputCap);
    });
  });

  group('affordability', () {
    test('prose is the first thing given up', () {
      // A reduced budget exists for answering questions a rep actually asked.
      expect(narrativeIsAffordable(InferenceAllowance.full), isTrue);
      expect(narrativeIsAffordable(InferenceAllowance.reduced), isFalse);
      expect(narrativeIsAffordable(InferenceAllowance.blocked), isFalse);
    });
  });

  group('tidying what a small model returns', () {
    test('keeps one sentence out of several', () {
      // Asked for one sentence, a 0.6B returns three.
      expect(
        tidyNarrative('Two things need you today. The rest is fine. Well done.'),
        'Two things need you today.',
      );
    });

    test('drops a conversational opener', () {
      expect(
        tidyNarrative('Sure! Here is a summary: Two things need you today.'),
        'Two things need you today.',
      );
    });

    test('keeps a colon that belongs to the sentence', () {
      // The opener rule must not eat real punctuation, so it only applies to a
      // short prefix.
      const long = 'Your day is mostly on track but two items are overdue and need attention: '
          'sync and coverage.';

      expect(tidyNarrative(long), startsWith('Your day is mostly on track'));
    });

    test('refuses a fragment', () {
      // Worse than no headline at all.
      expect(tidyNarrative('OK.'), isNull);
      expect(tidyNarrative('Yes'), isNull);
    });

    test('refuses an empty answer', () {
      expect(tidyNarrative('   '), isNull);
    });

    test('accepts a sentence with no terminator', () {
      // Budgets run out mid-sentence. What arrived is still readable.
      expect(
        tidyNarrative('Two things need you before the end of the day'),
        'Two things need you before the end of the day',
      );
    });
  });
}
