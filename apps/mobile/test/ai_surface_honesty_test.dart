// What every AI surface owes the rep.
//
// An audit of the eleven surfaces that touch the on-device model found the same
// defect in seven of them, and it was invisible from inside any one file: the
// reasoning directive was each caller's job, six features silently served
// hand-written defaults when the model returned nothing, and one rendered the
// model's raw internal monologue.
//
// None of that is a discipline problem. It is what happens when a rule lives in
// a code review rather than in a test, so the rules live here now. These are
// source-level because the alternative is pumping eleven widgets against a
// loaded 500 MB GGUF, and a test that needs that is a test nobody runs.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String read(String path) => File(path).readAsStringSync();

/// Every file that asks the model for something.
const modelCallers = [
  'lib/features/agent/local_role_agent.dart',
  'lib/features/ai/daily_brief/daily_brief_service.dart',
  'lib/features/ai/dcr_auto_fill_service.dart',
  'lib/features/ai/expense_ai/expense_classifier_service.dart',
  'lib/features/ai/explain/ai_explain_service.dart',
  'lib/features/ai/meeting_recorder/meeting_summarizer_service.dart',
  'lib/features/ai/visit_prep/visit_prep_service.dart',
  'lib/features/ai/voice_notes/voice_note_service.dart',
  'lib/features/visits/visit_outcome_ai_sheet.dart',
];

void main() {
  _modelCanUseTools();

  _modelStateIsAwaited();

  group('reasoning is handled once, at the runtime', () {
    test('no caller attaches the directive itself', () {
      // The original defect in its exact shape. One of nine call sites had the
      // directive and eight did not, and the failure is silent: the model
      // spends its whole budget inside `<think>`, the block never closes, the
      // stripped result is empty, and the caller reads that as "no answer".
      for (final path in modelCallers) {
        expect(read(path), isNot(contains('kNoThinkDirective')), reason: path);
      }
    });

    test('the runtime attaches it for everyone', () {
      final client = read('lib/features/ai/llama_client.dart');

      expect(client, contains('withNoThink(messages)'));
      expect(client, contains('messages: prepared'));
    });
  });

  group('reasoning never reaches the screen', () {
    test('a streaming consumer goes through visibleStream', () {
      // `chatStream` yields raw tokens and a reasoning block spans many of
      // them, so no single chunk looks like reasoning. The explain sheet
      // appended chunks and rendered the model talking to itself.
      final explain = read('lib/features/ai/explain/ai_explain_service.dart');

      expect(explain, contains('visibleStream(llama.chatStream('));
    });

    test('the sheet assigns the visible answer rather than appending', () {
      // Each event is the whole answer so far, not a delta. Appending is what
      // produced the bug, and it is the natural thing to write.
      final sheet = read('lib/shared/widgets/ai_explain_sheet.dart');

      expect(sheet, contains('_answer = visible'));
      expect(sheet, isNot(contains('_answer +=')));
    });
  });

  group('structured output is constrained, not requested politely', () {
    test('requestJson compiles a grammar by default', () {
      // Six features share this one helper, so a fault here is six faults. The
      // grammar makes malformed JSON unemittable rather than merely unlikely.
      final client = read('lib/features/ai/llama_client.dart');

      expect(client, contains('bool constrain = true'));
      expect(client, contains('grammar: constrain ? buildJsonObjectGrammar() : null'));
    });

    test('no caller opts out of the constraint', () {
      // `constrain: false` is the old behaviour, and its failure is invisible.
      // If one is ever needed it should arrive with a reason, and updating this
      // test is where that reason gets written down.
      for (final path in modelCallers) {
        expect(read(path), isNot(contains('constrain: false')), reason: path);
      }
    });
  });

  group('a fallback says it is a fallback', () {
    test('the visit outcome sheet does not present a rule as a recommendation', () {
      // The sharpest case: a hand-written default rendered under an AI callout
      // reading "RECOMMENDED NEXT STEP". A rep cannot tell that apart from a
      // real answer, and what they cannot tell apart they over-trust.
      final sheet = read('lib/features/visits/visit_outcome_ai_sheet.dart');

      expect(sheet, contains('_fromModel'));
      expect(sheet, contains("_fromModel ? 'RECOMMENDED NEXT STEP' : 'SUGGESTED NEXT STEP'"));
      expect(sheet, contains('Avenza AI did not answer'));
    });

    test('the daily brief reports why it produced nothing', () {
      final card = read('lib/features/ai/daily_brief/daily_brief_card.dart');

      expect(card, contains('_failure'));
      expect(card, contains('agentErrorText'));
    });

    test('visit prep reports why it produced nothing', () {
      final card = read('lib/features/ai/visit_prep/visit_prep_card.dart');

      expect(card, contains('_failure'));
      expect(card, contains('agentErrorText'));
    });
  });

  group('a surface never simply disappears', () {
    test('the daily brief offers a way forward instead of vanishing', () {
      // `SizedBox.shrink()` on a missing model deletes the feature from the
      // screen. Disappearing is indistinguishable from never having existed,
      // and this card is the only route to the AI from the dashboard.
      final card = read('lib/features/ai/daily_brief/daily_brief_card.dart');

      expect(card, contains('_BriefNotice'));
      expect(card, isNot(contains('error: (_, __) => const SizedBox.shrink()')));
    });
  });

  group('failures read as sentences, not as crashes', () {
    test('agentErrorText lives outside any one screen', () {
      // Three surfaces need the same answer to the same question, and it used
      // to sit on the agent screen where nothing else could reach it.
      expect(
        File('lib/features/agent/agent_models.dart').existsSync(),
        isTrue,
      );
      expect(read('lib/features/agent/agent_models.dart'), contains('String agentErrorText('));
    });
  });
}

// Reading model state before it exists.
//
// Found on a device, and it is the root cause of "the AI does not work
// anywhere": a rep opened the agent, asked a question, and was told to download
// a model that was already installed.
//
// `modelManagerProvider` is an AsyncNotifier whose `build()` awaits the
// documents directory, a scan of the models folder, and a secure-storage read —
// Android keystore decryption. Until that resolves `valueOrNull` is null, and
// `?? AiPhase.noModel` / `?? false` turn "not ready yet" into "you have none".
// The window is short, and opening a screen and typing is exactly how long it
// lasts.
void _modelStateIsAwaited() {
  const gates = [
    'lib/features/agent/local_role_agent.dart',
    'lib/features/ai/daily_brief/daily_brief_card.dart',
    'lib/features/ai/visit_prep/visit_prep_card.dart',
  ];

  group('a feature waits for model state rather than guessing', () {
    test('nothing turns an unresolved provider into a decision', () {
      // The rule, stated as the thing that actually matters: a gate may await
      // the resolved state, or it may check `hasValue` and render a third
      // 'not known yet' state — but it may not read `valueOrNull` and treat
      // the null as an answer.
      for (final path in gates) {
        final source = read(path);
        final awaitsIt = source.contains('await ref.read(modelManagerProvider.future)');
        final checksResolution = source.contains('hasValue');

        expect(
          awaitsIt || checksResolution,
          isTrue,
          reason: '\$path reads model state without waiting for it',
        );
      }
    });

    test('the agent awaits it outright', () {
      // It has no third state to render: a question was asked and needs an
      // answer, so waiting is the only correct behaviour.
      final agent = read('lib/features/agent/local_role_agent.dart');

      expect(agent, contains('await ref.read(modelManagerProvider.future)'));
      expect(agent, isNot(contains('valueOrNull?.phase ?? AiPhase.noModel')));
    });

    test('the cards render a third state rather than guessing', () {
      // A card is rebuilt when the provider resolves, so it can afford to show
      // 'not known yet' — but showing 'set up a model' in that gap flashes an
      // instruction at a rep who already has one.
      for (final path in const [
        'lib/features/ai/daily_brief/daily_brief_card.dart',
        'lib/features/ai/visit_prep/visit_prep_card.dart',
      ]) {
        expect(read(path), contains('modelStateKnown'), reason: path);
      }
    });
  });
}

// The model can reach the tools.
//
// The gap behind every weak answer in the field: `ask()` routed deterministically
// or fell straight through to prose, and on the prose path the model was handed
// the responsibility board and told to use nothing else. So "any visits" produced
// "the current local responsibilities do not include visits" — a paraphrase of a
// task list — instead of counting the visits sitting in SQLite.
//
// Measured before wiring it: with the tool list and a grammar, Qwen3-0.6B chose
// correctly on 5 of 5 real phrasings and extracted arguments. Without the list,
// 2 of 5. The list does the work.
void _modelCanUseTools() {
  final agent = read('lib/features/agent/local_role_agent.dart');

  group('the model is given the tools', () {
    test('selection is attempted before falling back to prose', () {
      final selectAt = agent.indexOf('_selectToolWithModel(question, llama, verdict)');
      final proseAt = agent.indexOf('await for (final chunk in llama.chatStream');

      expect(selectAt, greaterThan(0), reason: 'no tool selection step exists');
      expect(selectAt, lessThan(proseAt), reason: 'prose must be the fallback, not the default');
    });

    test('it is told what the tools are', () {
      // The single difference between 2/5 and 5/5.
      expect(agent, contains('buildToolSelectionPrompt(_tools)'));
    });

    test('its reply is grammar-constrained', () {
      // An invented tool name becomes unrepresentable rather than merely
      // discouraged, which is what makes this dependable at 0.6B.
      expect(agent, contains('grammar: buildToolCallGrammar(_tools)'));
    });

    test('an unknown tool name is refused', () {
      // The grammar makes it impossible; this is the belt to that braces, and
      // it costs one comparison.
      expect(agent, contains('_tools.byName(name) == null'));
    });

    test('small talk does not spend a generation choosing a tool', () {
      expect(agent, contains('if (!conversational) {'));
    });

    test('a warm phone skips selection rather than the answer', () {
      // Selection is a second generation on top of the answer. On a reduced
      // budget that allowance belongs to the answer itself.
      expect(agent, contains('if (verdict.allowance != InferenceAllowance.full) return null;'));
    });

    test('the answer still comes from the tool, not the model', () {
      // The model picks *what to look up*. The sentence and the rows are the
      // tool's, which is what keeps a wrong doctor name impossible rather than
      // merely unlikely.
      expect(agent, contains('_answerWithTool'));
      expect(agent, contains('_answerDeterministically(routed, question, user)'));
    });

    test('a model choice is traceable as one', () {
      // Recorded distinctly from a router pattern, so a bad answer is traced to
      // the model rather than blamed on a rule.
      expect(agent, contains("pattern: 'model'"));
    });

    test('any failure falls back rather than surfacing', () {
      // Null means the prose path runs, which is exactly the old behaviour — so
      // this can only add answers, never remove them.
      final selectAt = agent.indexOf('Future<RoutedIntent?> _selectToolWithModel');
      final body = agent.substring(selectAt, selectAt + 1600);

      expect(body, contains('} catch (_) {'));
      expect(body, contains('return null;'));
    });
  });
}
