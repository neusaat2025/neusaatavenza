// Catching a wrong tool choice after the data exists.
//
// The bug this is built around: an admin asked "how many MRs do we have", the
// model picked `visits_in_period` from the tool list, and the screen said
// "No visits recorded today." Every layer worked — the grammar produced a real
// tool name, the tool read the database correctly, the label honestly said the
// figure came from the device. The answer was still false, because nothing ever
// compared it to the question.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/answer_check.dart';

void main() {
  group('what the model is shown', () {
    test('carries the question and the result together', () {
      final input = buildAnswerCheckInput(
        'how many MRs do we have',
        const ToolResult(summary: 'No visits recorded today.'),
      );

      // Both halves, or there is nothing to compare.
      expect(input, contains('how many MRs do we have'));
      expect(input, contains('No visits recorded today.'));
    });

    test('includes enough rows to judge relevance and no more', () {
      final input = buildAnswerCheckInput(
        'who have I missed',
        ToolResult(
          summary: '9 doctors',
          rows: List.generate(
            9,
            (i) => ToolRow(title: 'Dr $i', subtitle: 'Chennai', trailing: '${i}d'),
          ),
        ),
      );

      expect(input, contains('Dr 0'));
      expect(input, contains('Dr 4'));
      // Capped: the rest is prefill the rep waits through, and the full list is
      // on screen underneath whatever the model decides.
      expect(input, isNot(contains('Dr 5')));
      expect(input, contains('4 more'));
    });

    test('describes a row by its own fields, inventing no context', () {
      final input = buildAnswerCheckInput(
        'x',
        const ToolResult(
          summary: 's',
          rows: [ToolRow(title: 'Dr Rao', subtitle: 'Chennai', trailing: '12d')],
        ),
      );

      expect(input, contains('Dr Rao (Chennai · 12d)'));
    });
  });

  group('the prompt', () {
    test('names refusal as a correct outcome', () {
      // A model rewarded only for answering will always answer. This is the
      // sentence that makes "no" available.
      final prompt = buildAnswerCheckPrompt().toLowerCase();

      expect(prompt, contains('false'));
      expect(prompt, contains('correct and expected'));
    });

    test('forbids figures that are not in the result', () {
      final prompt = buildAnswerCheckPrompt().toLowerCase();

      expect(prompt, contains('only numbers and names that appear'));
      expect(prompt, contains('never add a figure'));
    });
  });

  group('reading the verdict', () {
    test('accepts a clean approval', () {
      final check = parseAnswerCheck({
        'answers': true,
        'reply': '10 reports are waiting, the oldest 56 days old.',
      });

      expect(check!.answers, isTrue);
      expect(check.reply, contains('10 reports'));
    });

    test('accepts a refusal with no reply', () {
      final check = parseAnswerCheck({'answers': false, 'reply': ''});

      expect(check!.answers, isFalse);
    });

    test('treats an approval with nothing written as unusable', () {
      // "Yes this answers it" followed by silence is not an answer. Null sends
      // the caller back to the tool's own summary rather than a blank bubble.
      expect(parseAnswerCheck({'answers': true, 'reply': ''}), isNull);
      expect(parseAnswerCheck({'answers': true, 'reply': '   '}), isNull);
    });

    test('refuses to guess when the shape is wrong', () {
      // Every one of these must fall back to the tool's answer, never to a
      // silent pass or a crash.
      expect(parseAnswerCheck({'answers': 'yes', 'reply': 'x'}), isNull);
      expect(parseAnswerCheck({'reply': 'x'}), isNull);
      expect(parseAnswerCheck('not an object'), isNull);
      expect(parseAnswerCheck(null), isNull);
      expect(parseAnswerCheck([]), isNull);
    });

    test('a missing reply on a refusal is still a refusal', () {
      final check = parseAnswerCheck({'answers': false});

      expect(check!.answers, isFalse);
      expect(check.reply, isEmpty);
    });
  });

  group('the refusal text', () {
    test('says what was looked at, not just that it failed', () {
      final text = answerCheckRefusal('visits_in_period');

      // "I could not answer that" invites the same question again in different
      // words. Naming the lookup lets the rep see the misunderstanding.
      expect(text, contains('visits in period'));
      expect(text, isNot(contains('_')));
    });

    test('points at what can actually be asked', () {
      final text = answerCheckRefusal('visits_in_period').toLowerCase();

      expect(text, contains('doctors'));
      expect(text, contains('samples'));
      expect(text, contains('team'));
    });

    test('never claims the thing does not exist, only that it cannot look', () {
      final text = answerCheckRefusal('visits_in_period').toLowerCase();

      // The data may well exist on the server. "I have no way to look that up"
      // is true; "you have none" would be another false answer.
      expect(text, contains('do not have a way to look'));
    });
  });
}
