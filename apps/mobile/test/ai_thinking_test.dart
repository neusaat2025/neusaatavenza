// Qwen3 thinking control — the cause of the 1–2 minute greeting.
//
// Qwen3 is a hybrid-reasoning model with **thinking on by default**: it writes
// `<think> … </think>` before the answer. Two consequences were reported from a
// real device:
//
//   * raw reasoning was displayed to the user, and
//   * "hi" took one to two minutes, because the reasoning pass consumed most of
//     a 320-token budget before the model produced a single visible word.
//
// Qwen3's official switch is `enable_thinking=false` in its Jinja chat
// template, which pre-fills an empty think block. That path is unreachable
// here: `llama_flutter_android` formats chat with its own hand-written ChatML
// builder (`ChatTemplates.kt`) rather than the GGUF's embedded template. The
// `/no_think` soft directive is the model's other supported switch, and is what
// this uses. `stripThinking` is the safety net for turns where reasoning is
// deliberately kept on.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/llama_client.dart';

void main() {
  group('stripThinking', () {
    test('removes a closed reasoning block and keeps the answer', () {
      const raw = '<think>\nThe user said hi. I should greet them.\n</think>\n\n'
          'Hello! How can I help you today?';
      expect(stripThinking(raw), 'Hello! How can I help you today?');
    });

    test('handles a single-line block', () {
      expect(stripThinking('<think>trivial</think>Hi there.'), 'Hi there.');
    });

    test('removes several blocks', () {
      const raw = '<think>a</think>First.<think>b</think> Second.';
      expect(stripThinking(raw), 'First. Second.');
    });

    test('drops everything after an unclosed block', () {
      // The token budget ran out mid-reasoning, so there is no answer after it
      // — showing the partial reasoning would be worse than showing nothing,
      // and the caller turns an empty result into a retryable message.
      const raw = 'Hello.<think>Now let me consider the quarterly';
      expect(stripThinking(raw), 'Hello.');
    });

    test('removes a stray closing tag', () {
      // Happens when the template consumed the opening tag.
      expect(stripThinking('Reasoning done.</think>\nThe answer.'),
          'Reasoning done.\nThe answer.');
    });

    test('is case-insensitive', () {
      expect(stripThinking('<THINK>x</THINK>Answer.'), 'Answer.');
    });

    test('leaves ordinary text alone', () {
      const answer = 'Your highest priority is the DCR backlog.';
      expect(stripThinking(answer), answer);
    });

    test('returns empty when the model only reasoned', () {
      // Caller treats empty as "retry", rather than rendering a blank bubble.
      expect(stripThinking('<think>still thinking…</think>'), isEmpty);
    });

    test('does not eat legitimate angle brackets', () {
      const raw = 'Use the < 30 day filter, then > 80% coverage.';
      expect(stripThinking(raw), raw);
    });
  });

  group('isConversationalTurn', () {
    test('recognises greetings, which need no reasoning at all', () {
      for (final greeting in ['hi', 'Hi', 'hello', 'Hey', 'good morning', 'thanks', 'ok']) {
        expect(isConversationalTurn(greeting), isTrue, reason: greeting);
      }
    });

    test('ignores punctuation and case', () {
      expect(isConversationalTurn('Hi!'), isTrue);
      expect(isConversationalTurn('  hello.  '), isTrue);
    });

    // Named for what the flag now decides. It no longer gates reasoning — that
    // is `allowReasoning`, and it is off for every turn — but it still decides
    // the token budget and whether retrieved context is worth prefilling.
    test('treats a business question as needing context and a fuller budget', () {
      for (final question in [
        'what are my responsibilities?',
        'which doctors have I not visited this month',
        'summarise my coverage against plan for the quarter',
      ]) {
        expect(isConversationalTurn(question), isFalse, reason: question);
      }
    });

    test('a long message is never small talk, whatever words it starts with', () {
      // Guards the obvious bypass: "hi, now analyse my territory coverage…"
      // must not be answered with a one-sentence budget and no context.
      expect(
        isConversationalTurn('hi can you analyse my territory coverage for last quarter'),
        isFalse,
      );
    });

    test('an empty message is conversational, not an analysis request', () {
      expect(isConversationalTurn(''), isTrue);
      expect(isConversationalTurn('   '), isTrue);
    });
  });

  group('the no-think directive', () {
    test('is the exact token Qwen3 was trained on', () {
      // Not a paraphrase. `/nothink` or `no_think` do nothing.
      expect(kNoThinkDirective, '/no_think');
    });
  });

  // Reasoning is off, and the prompt now says so on every turn.
  //
  // A reversal of the previous rule, which kept thinking for anything not
  // recognisably small talk. That made the common case the slow case, and
  // worse than slow: a Qwen3 reasoning block routinely runs past the answer
  // budget, the block never closes, `stripThinking` correctly discards
  // everything after the unclosed tag, and the rep is told the model returned
  // an empty response. Two minutes of waiting, then an error.
  group('allowReasoning', () {
    test('is off for small talk', () {
      expect(allowReasoning(conversational: true), isFalse);
    });

    test('is off for analytical turns too, on this hardware', () {
      // A 0.6-1.7B model's reasoning is of limited worth, and on a mid-range
      // phone it costs the whole answer. Trading it for an answer that
      // actually arrives is the right side of that bargain.
      expect(allowReasoning(conversational: false), isFalse);
    });

    test('ignores a measured speed it has no threshold for yet', () {
      // The parameter exists so the decision has one home when real mid-range
      // numbers exist. Every device benchmarked publicly for these models is a
      // flagship, so there is no figure to set a threshold against.
      expect(
        allowReasoning(conversational: false, measuredTokensPerSecond: 60),
        isFalse,
        reason: 'no threshold is defined; the answer must not vary with input',
      );
    });
  });

  _promptWiring();
  _noThinkAttachment();
}

// The directive has to reach the prompt, not merely exist.
//
// The original bug was not a missing switch — `/no_think` was defined and
// used. It was applied inside the `if (conversational)` branch, so it reached
// only the turns that were already fast. Source-level because `ask()` needs a
// loaded GGUF model, and a test that needs a 500 MB download is a test nobody
// runs.
void _promptWiring() {
  final agent = File('lib/features/agent/local_role_agent.dart').readAsStringSync();

  group('the agent prompt', () {
    test('no longer attaches the directive itself', () {
      // It moved to `chatStream`, where it applies to every caller. Leaving a
      // copy here would send it twice, which reads to the model as emphasis
      // and occasionally as literal text to echo back.
      // Assembled from parts so this file carries no escape of its own: the
      // string being searched for is itself an escape sequence in source.
      final quote = String.fromCharCode(39);
      final backslash = String.fromCharCode(92);
      final directiveWrite = 'userPrompt.write($quote${backslash}n';
      expect(agent, isNot(contains(directiveWrite)));
    });

    test('passes its reasoning decision to the runtime', () {
      expect(agent, contains('reasoning: reasoning,'));
    });

    test('asks allowReasoning rather than deciding inline', () {
      expect(agent, contains('allowReasoning(conversational:'));
    });

    test('no longer glues the directive onto the greeting only', () {
      // The exact shape of the original defect: the directive interpolated into
      // the greeting string, so it never reached an analytical turn. Assembled
      // from parts to keep this file free of Dart interpolation of its own.
      final defect = [r"'", r'$question', r'\n', r'$kNoThinkDirective', r"'"].join();
      expect(agent, isNot(contains(defect)));
    });

    test('budgets answer tokens, not a reasoning allowance', () {
      // 320 funded a think block first; 256 is answer text against a 180-word cap.
      expect(agent, contains('conversational ? 48 : 256'));
    });
  });
}

// The directive, attached centrally.
//
// This was every caller's job and seven of eight forgot, which is not a
// discipline problem: the failure is silent. The model spends its whole budget
// inside `<think>`, the block never closes, `stripThinking` correctly discards
// all of it, and the caller receives an empty string it reasonably treats as
// "the model had nothing to say". Six features degraded to hand-written
// defaults on-device and nothing anywhere said so.
void _noThinkAttachment() {
  ChatMessage user(String content) => ChatMessage(role: 'user', content: content);
  const system = ChatMessage(role: 'system', content: 'You are an agent.');

  group('withNoThink', () {
    test('attaches to the last user message', () {
      // Last, not first: it is the most recent instruction the model sees, and
      // a directive in the system prompt is routinely ignored by a 0.6B once
      // the user turn is long.
      final out = withNoThink([system, user('how many visits today')]);

      expect(out.last.content, endsWith(kNoThinkDirective));
      expect(out.first.content, system.content, reason: 'system must be untouched');
    });

    test('is idempotent', () {
      // The agent used to add it too. Sending it twice reads as emphasis, and
      // sometimes as literal text for the model to echo.
      final once = withNoThink([user('hello')]);
      final twice = withNoThink(once);

      expect(twice.single.content, once.single.content);
    });

    test('leaves a conversation with no user turn alone', () {
      // Inventing a user message to carry a directive would change what the
      // model is being asked.
      final out = withNoThink([system]);

      expect(out.single.content, system.content);
    });

    test('does not disturb earlier user turns', () {
      final out = withNoThink([user('first'), system, user('second')]);

      expect(out[0].content, 'first');
      expect(out[2].content, endsWith(kNoThinkDirective));
    });

    test('keeps the original question intact ahead of the directive', () {
      expect(withNoThink([user('how many visits today')]).single.content,
          startsWith('how many visits today'));
    });
  });

  group('the runtime attaches it, not the caller', () {
    final client = File('lib/features/ai/llama_client.dart').readAsStringSync();

    test('chatStream applies it unless reasoning was asked for', () {
      expect(client, contains('final prepared = reasoning ? messages : withNoThink(messages);'));
    });

    test('and sends the prepared messages, not the originals', () {
      // The bug this catches is a one-word slip that leaves the directive
      // computed and unused, and it would look correct in review.
      expect(client, contains('messages: prepared'));
    });
  });
}
