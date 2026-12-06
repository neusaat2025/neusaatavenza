// The conversation, owned outside the screen.
//
// It used to live in the chat widget's State. Leaving the screen mid-answer
// disposed the widget, cancelled the subscription, and threw away a generation
// the phone had already spent ten seconds and real battery on — and coming back
// showed an empty conversation, as though the question had never been asked.
//
// These are source-level for the wiring, because driving the real controller
// needs the whole provider graph and a loaded 500 MB model. What they pin is
// the set of decisions that make the behaviour possible at all; a change to any
// one of them silently restores the old bug.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String read(String path) => File(path).readAsStringSync();

const controller = 'lib/features/agent/agent_chat_controller.dart';
const view = 'lib/features/agent/agent_chat_view.dart';
const screen = 'lib/features/agent/local_agent_screen.dart';

void main() {
  group('an answer outlives the screen', () {
    final source = read(controller);

    test('the provider is not auto-disposed', () {
      // The single property that makes this work. `NotifierProvider.autoDispose`
      // would tear the controller down with the last listener — which is the
      // widget — and cancel the generation.
      expect(source, contains('NotifierProvider<AgentChatController, AgentChatState>'));
      expect(source, isNot(contains('NotifierProvider.autoDispose')));
    });

    test('generation does not live in the widget', () {
      // The view may read and command; it must not own the in-flight answer.
      final viewSource = read(view);

      expect(viewSource, isNot(contains('localRoleAgentProvider')));
      expect(viewSource, contains('agentChatControllerProvider'));
    });

    test('a torn-down controller stops writing rather than throwing', () {
      // A generation started before sign-out keeps streaming afterwards, and
      // writing to a disposed notifier throws inside the agent's own loop.
      expect(source, contains('ref.onDispose(() => _alive = false)'));
      expect(source, contains('if (!_alive) return;'));
    });
  });

  group('an answer nobody saw', () {
    final source = read(controller);

    test('is raised only when the chat was not on screen', () {
      // A rep looking at the answer does not need to be told about it.
      expect(source, contains('if (!_visible) {'));
    });

    test('is raised by the controller, not by the widget', () {
      // The first version listened from the chat widget, which is disposed the
      // moment the rep leaves — so the one case the notification exists for was
      // the one case nothing was listening.
      expect(source, contains('Future<void> Function(ChatTurn)? onAnswerUnseen;'));

      final viewSource = read(view);
      expect(viewSource, contains('controller.onAnswerUnseen ??= _notifyAnswered;'));
      expect(
        viewSource,
        isNot(contains('takeUnseenAnswer')),
        reason: 'the view must not own this decision',
      );
    });

    test('the view tells the controller whether it is watching', () {
      final viewSource = read(view);

      expect(viewSource, contains('setVisible(true)'));
      expect(viewSource, contains('setVisible(false)'));
    });

    test('the notification carries the question, not a generic line', () {
      // "Your agent replied" gives no reason to open it. The rep's own question
      // as the title says what the answer is an answer *to*.
      final viewSource = read(view);

      expect(viewSource, contains('turn.question,'));
      expect(viewSource, contains('turn.answer,'));
    });

    test('a blocked notification channel does not break the chat', () {
      // The answer is in the conversation either way.
      final viewSource = read(view);
      final notifyAt = viewSource.indexOf('Future<void> _notifyAnswered');
      final tail = viewSource.substring(notifyAt);

      expect(tail, contains('} catch (_) {'));
    });
  });

  group('the send control', () {
    final viewSource = read(view);

    test('is white on both of its states', () {
      // It takes its foreground from the scheme otherwise, which did not carry
      // against the brand fill — and this is the one control on the screen that
      // must never be ambiguous.
      expect(viewSource, contains('icon: const Icon(Icons.stop, color: Colors.white)'));
      expect(viewSource, contains('icon: const Icon(Icons.arrow_upward, color: Colors.white)'));
      expect(viewSource, contains('foregroundColor: Colors.white'));
    });

    test('changes state visibly rather than swapping in place', () {
      expect(viewSource, contains('AnimatedSwitcher'));
    });
  });

  group('My Agent is the conversation', () {
    final screenSource = read(screen);

    test('the responsibility board is gone', () {
      // Its content has a home of its own now — Insights ranks the same signals
      // with evidence and a route. Repeating it here pushed the conversation
      // below the fold on the screen whose entire purpose is the conversation.
      expect(screenSource, isNot(contains('_ResponsibilityBoard')));
      expect(screenSource, isNot(contains('agentResponsibilitiesProvider')));
    });

    test('the screen is now only a host for the chat', () {
      expect(screenSource, contains('AgentChatView(header: SizedBox.shrink())'));
    });

    test('it stays small', () {
      // A guard against the board creeping back in some other form.
      expect(screenSource.split('\n').length, lessThan(120));
    });
  });
}
