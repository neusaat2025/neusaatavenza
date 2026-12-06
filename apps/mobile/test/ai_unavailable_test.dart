// What a rep is told when the AI cannot answer.
//
// Three screens each invented their own version of this and all three were
// wrong in the same direction: a voice note rendered six empty fields under
// "AI-generated · review before saving"; a meeting showed "Summary
// unavailable." in the brand banner under "Key takeaway", footed with
// "AI-generated · review before sharing"; the agent said "Open Settings › AI
// Model to download one", which is accurate and is a dead end, because it is a
// sentence rather than a button.
//
// None of them said the true and useful thing: no model is installed, here is
// how to install it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/ai_unavailable.dart';
import 'package:pharmarep_mobile/features/ai/meeting_recorder/meeting_summarizer_service.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/model_manager.dart';

ModelManagerState state(AiPhase phase, {String? error}) =>
    ModelManagerState(phase: phase, error: error);

void main() {
  group('the reason given', () {
    test('offers setup when there is no model', () {
      // The only case where a button is the answer, and the case the screenshots
      // showed on every surface.
      final reason = describeAiUnavailable(state(AiPhase.noModel));

      expect(reason.canSetUp, isTrue);
      expect(reason.message, contains("isn't downloaded"));
    });

    test('does not offer setup for something already in progress', () {
      // A download button during a download is a second download.
      for (final phase in [AiPhase.downloading, AiPhase.verifying]) {
        expect(describeAiUnavailable(state(phase)).canSetUp, isFalse, reason: '$phase');
      }
    });

    test('says a download will fix itself', () {
      final reason = describeAiUnavailable(state(AiPhase.downloading));

      expect(reason.transient, isTrue);
      expect(reason.message, contains('as soon as it finishes'));
    });

    test('carries the real reason a load failed', () {
      // The manager already knows why — "not enough storage", "file corrupt" —
      // and replacing that with a generic line throws away the only thing that
      // tells a rep what to do.
      final reason = describeAiUnavailable(
        state(AiPhase.failed, error: 'Not enough storage to load this model.'),
      );

      expect(reason.message, 'Not enough storage to load this model.');
      expect(reason.canSetUp, isTrue);
    });

    test('falls back to something true when a failure has no message', () {
      expect(describeAiUnavailable(state(AiPhase.failed)).message, isNotEmpty);
    });

    test('distinguishes a model that ran and produced nothing', () {
      // Different from every case above: the model is installed and working, so
      // offering to set one up would be nonsense, and retrying is the only
      // thing that could differ.
      final reason = describeAiUnavailable(state(AiPhase.ready));

      expect(reason.canSetUp, isFalse);
      expect(reason.message, contains('did not produce a result'));
    });

    test('treats an unknown state as no model rather than assuming one', () {
      // Null is what every surface sees before the manager has loaded. Assuming
      // a model exists produces a spinner that never resolves.
      expect(describeAiUnavailable(null).canSetUp, isTrue);
    });

    test('every phase has its own sentence', () {
      // Collapsing these into "AI unavailable" is what made an unconfigured
      // feature look like a broken one.
      final messages = AiPhase.values.map((p) => describeAiUnavailable(state(p)).message).toSet();

      expect(messages.length, greaterThanOrEqualTo(4));
    });
  });

  group('the surfaces use it', () {
    test('the voice note stops claiming an empty extraction is AI-generated', () {
      final screen = File('lib/features/ai/voice_notes/voice_note_screen.dart').readAsStringSync();

      expect(screen, contains('extractedAnything'));
      expect(screen, contains('AiUnavailable'));
    });

    test('a meeting summary knows whether it is one', () {
      final service =
          File('lib/features/ai/meeting_recorder/meeting_summarizer_service.dart').readAsStringSync();
      final screen =
          File('lib/features/ai/meeting_recorder/meeting_detail_screen.dart').readAsStringSync();

      expect(service, contains('bool get isSummarised'));
      expect(screen, contains('if (!summarised)'));
      // The footer is a claim, so it is made only when something was generated.
      expect(screen, contains('if (summarised)'));
    });

    test('the agent offers a button rather than an instruction', () {
      final chat = File('lib/features/agent/agent_chat_view.dart').readAsStringSync();

      // The message comes from the controller's error, and the retry re-asks
      // the last question rather than making the rep retype it.
      expect(chat, contains('AiUnavailable('));
      expect(chat, contains('message: chat.error'));
      expect(chat, contains('retryLast()'));
    });

    test('the panel routes somewhere that exists', () {
      // A button to a route that is not registered is worse than the sentence
      // it replaced.
      final panel = File('lib/features/ai/ai_unavailable.dart').readAsStringSync();
      final router = File('lib/core/router/app_router.dart').readAsStringSync();

      expect(panel, contains("context.push('/ai/setup')"));
      expect(router, contains('AppRoutes.aiSetup'));
    });
  });

  group('a meeting summary knows whether it is one', () {
    // Behaviour, not source text: the placeholder and a real summary must be
    // distinguishable, because every screen decision downstream turns on it.
    test('the placeholder is not a summary', () {
      expect(MeetingSummary.empty().isSummarised, isFalse);
    });

    test('a one-liner alone is enough to be one', () {
      const summary = MeetingSummary(
        title: 'Team Standup',
        duration: '12 min',
        keyPoints: [],
        actionItems: [],
        decisions: [],
        followUps: [],
        attendeeSummary: null,
        oneLiner: 'Agreed to re-detail CardioMax at the next call.',
      );

      expect(summary.isSummarised, isTrue);
    });

    test('key points alone are enough, even with no one-liner', () {
      // A model that filled the list and skipped the headline still produced
      // something worth showing.
      const summary = MeetingSummary(
        title: 'Team Standup',
        duration: '',
        keyPoints: ['Stock arrives Thursday'],
        actionItems: [],
        decisions: [],
        followUps: [],
        attendeeSummary: null,
        oneLiner: '',
      );

      expect(summary.isSummarised, isTrue);
    });

    test('the placeholder text is not mistaken for content', () {
      // The exact regression: comparing only `oneLiner.isNotEmpty` makes
      // "Summary unavailable." look like a summary, which is how it reached
      // the brand banner under the heading "Key takeaway".
      const summary = MeetingSummary(
        title: 'Meeting',
        duration: '',
        keyPoints: [],
        actionItems: [],
        decisions: [],
        followUps: [],
        attendeeSummary: null,
        oneLiner: 'Summary unavailable.',
      );

      expect(summary.isSummarised, isFalse);
    });
  });

  group('the reason from the caller wins', () {
    // A regression caught on a device. The panel replaced the specific message
    // `ask()` had thrown with a generic line derived from phase — so a rep saw
    // "The AI did not produce a result this time" when the real reason was
    // something actionable, and there was nothing left to diagnose from.
    test('an explicit message is preferred over the phase text', () {
      final panel = File('lib/features/ai/ai_unavailable.dart').readAsStringSync();

      expect(panel, contains('final String? message;'));
      expect(panel, contains('final shown = message ?? reason.message;'));
    });

    test('the chat passes what the agent threw', () {
      final chat = File('lib/features/agent/agent_chat_view.dart').readAsStringSync();

      expect(chat, contains('message: chat.error'));
    });

    test('the phase still decides whether setup is offered', () {
      // Their words, our action: a specific message must not suppress the
      // button that is the only way out of the commonest failure.
      final panel = File('lib/features/ai/ai_unavailable.dart').readAsStringSync();

      expect(panel, contains('if (reason.canSetUp)'));
    });

    test('a failed turn stops claiming it is still thinking', () {
      // A spinner above an error panel says the answer is still coming.
      final chat = File('lib/features/agent/agent_chat_view.dart').readAsStringSync();

      // The question bubble stays after a failure — it is what the rep asked —
      // but the spinner must not.
      expect(chat, contains('if (chat.error == null)'));
    });
  });
}
