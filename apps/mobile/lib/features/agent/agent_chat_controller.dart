/// The conversation, owned outside the screen.
///
/// It used to live in the chat widget's `State`. That meant leaving the screen
/// mid-answer disposed the widget, cancelled the stream subscription, and threw
/// away a generation the phone had already spent ten seconds and a measurable
/// amount of battery on. Coming back showed an empty conversation, as though
/// the question had never been asked.
///
/// Holding it in a notifier — deliberately **not** auto-disposed — means the
/// generation runs to completion whether or not anything is watching, the
/// answer is stored, and the chat is simply there when the rep returns.
///
/// It also makes the interesting states testable without pumping a widget:
/// asking, streaming, stopped, failed.
library;

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../ai/llama_client.dart';
import '../auth/auth_notifier.dart';
import 'agent_chat_history.dart';
import 'agent_models.dart';
import 'local_role_agent.dart';

class AgentChatState {
  const AgentChatState({
    this.turns = const [],
    this.pending,
    this.partial = '',
    this.asking = false,
    this.error,
    this.loading = true,
  });

  final List<ChatTurn> turns;

  /// The question in flight, shown immediately so a rep sees what they sent.
  final String? pending;

  /// The visible answer so far. Empty while the model is still reasoning,
  /// which is what separates "thinking" from "writing" on screen.
  final String partial;

  final bool asking;
  final String? error;
  final bool loading;

  bool get generating => partial.isNotEmpty;

  AgentChatState copyWith({
    List<ChatTurn>? turns,
    String? pending,
    bool clearPending = false,
    String? partial,
    bool? asking,
    String? error,
    bool clearError = false,
    bool? loading,
  }) =>
      AgentChatState(
        turns: turns ?? this.turns,
        pending: clearPending ? null : (pending ?? this.pending),
        partial: partial ?? this.partial,
        asking: asking ?? this.asking,
        error: clearError ? null : (error ?? this.error),
        loading: loading ?? this.loading,
      );
}

class AgentChatController extends Notifier<AgentChatState> {
  /// True while the chat is on screen.
  ///
  /// The only thing this changes is whether a finished answer raises a
  /// notification: a rep looking at the answer does not need to be told about
  /// it. Set by the view, because only the view knows.
  bool _visible = false;


  String? _lastQuestion;

  /// False once the provider has been torn down (sign-out, container
  /// disposal). Checked before every state write, because a generation started
  /// before that point keeps streaming afterwards and writing to a disposed
  /// notifier throws inside the agent's own loop.
  bool _alive = true;

  @override
  AgentChatState build() {
    _alive = true;
    ref.onDispose(() => _alive = false);
    // Load in the background: the composer must be usable immediately, and a
    // rep with something to ask should not wait on a history read.
    unawaited(_load());
    return const AgentChatState();
  }

  void setVisible(bool visible) => _visible = visible;

  /// Raise the notification for an answer nobody saw.
  ///
  /// Injected so the controller stays testable and free of plugin imports, and
  /// set once by whatever wires the app together.
  ///
  /// **It has to live here, not in the view.** The first version listened from
  /// the chat widget — which is disposed the moment the rep leaves, so the one
  /// case the notification exists for was the one case nothing was listening.
  Future<void> Function(ChatTurn)? onAnswerUnseen;

  Future<void> _load() async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) {
      state = state.copyWith(loading: false);
      return;
    }
    try {
      final history = await ref.read(agentChatHistoryProvider.future);
      await history.purgeExpired();
      final turns = await history.load(tenantId: user.tenantId, userId: user.id);
      state = state.copyWith(turns: turns, loading: false);
    } catch (_) {
      // A history that cannot be read is not a reason to block asking.
      state = state.copyWith(loading: false);
    }
  }

  Future<void> ask(String question) async {
    final text = question.trim();
    if (text.isEmpty || state.asking) return;

    _lastQuestion = text;
    state = state.copyWith(
      asking: true,
      pending: text,
      partial: '',
      clearError: true,
    );

    try {
      final answer = await ref.read(localRoleAgentProvider).ask(
            text,
            onPartial: (partial) {
              // Guarded: the notifier may have been disposed if the whole
              // provider container went away (sign-out), and writing to state
              // then throws inside the agent's stream loop.
              if (!_alive) return;
              state = state.copyWith(partial: partial);
            },
          );
      if (!_alive) return;

      final turn = ChatTurn(
        id: answer.runId,
        question: text,
        answer: answer.text,
        provenance: answer.provenance,
        askedAt: DateTime.now(),
        rows: answer.rows,
        sources: answer.sources,
        stoppedEarly: answer.stoppedEarly,
        freshness: answer.freshness,
      );
      // Raised here, from the object that outlives the screen. A rep still
      // looking at the chat does not need telling.
      if (!_visible) {
        final notify = onAnswerUnseen;
        if (notify != null) unawaited(notify(turn));
      }

      state = state.copyWith(
        turns: [...state.turns, turn],
        clearPending: true,
      );
    } catch (error) {
      if (!_alive) return;
      state = state.copyWith(error: agentErrorText(error));
    } finally {
      if (_alive) state = state.copyWith(asking: false, partial: '');
    }
  }

  /// Ask the last question again.
  Future<void> retryLast() async {
    final question = _lastQuestion;
    if (question == null || state.asking) return;
    await ask(question);
  }

  /// Cancel at the runtime, not in the UI.
  ///
  /// Dropping the subscription would hide the tokens while the phone carried on
  /// decoding them, spending exactly the battery and heat the rep pressed stop
  /// to avoid.
  Future<void> stop() => ref.read(llamaClientProvider).cancel();

  Future<void> deleteTurn(String id) async {
    final history = await ref.read(agentChatHistoryProvider.future);
    await history.deleteTurn(id);
    if (!_alive) return;
    state = state.copyWith(turns: state.turns.where((t) => t.id != id).toList());
  }

  Future<void> clear() async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return;
    final history = await ref.read(agentChatHistoryProvider.future);
    await history.clear(tenantId: user.tenantId, userId: user.id);
    if (!_alive) return;
    state = state.copyWith(turns: const []);
  }
}

/// Deliberately not auto-disposed.
///
/// That single property is what lets an answer finish after the rep has walked
/// away from the screen.
final agentChatControllerProvider =
    NotifierProvider<AgentChatController, AgentChatState>(AgentChatController.new);
