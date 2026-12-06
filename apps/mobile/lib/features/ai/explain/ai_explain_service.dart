import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/rbac/permissions.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';
import 'explain_prompts.dart';
import 'explain_request.dart';

/// Why an explanation could not be produced, in words a rep can act on.
class ExplainUnavailable implements Exception {
  const ExplainUnavailable(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Turns figures the app already holds into a short narrative.
///
/// This is the "AI orchestration layer" — deliberately small, because most of it
/// already existed as a convention. Five services (`daily_brief_service`,
/// `visit_prep_service`, `expense_classifier_service`,
/// `meeting_summarizer_service`, `voice_note_service`) each do
/// *ensureModelLoaded → prompt → parse* in their own way. This names that shape
/// so the module integrations share one implementation instead of adding a sixth.
///
/// What it deliberately is **not**:
///
///   * not a second model manager — [ModelManager.ensureModelLoaded] stays the
///     only thing that loads Qwen3, and the lazy single-load behaviour is reused
///     as-is;
///   * not an intent router — the caller already knows what it wants;
///   * not a tool executor — there are no tools, and a 1.7B model on a phone
///     cannot sustain multi-step loops.
class AiExplainService {
  AiExplainService(this._ref);
  final Ref _ref;

  /// Stream an explanation, token by token.
  ///
  /// Streaming rather than awaiting the whole completion: on a mid-range phone
  /// a four-sentence answer takes long enough that a blank sheet reads as a
  /// hang. The caller renders text as it arrives.
  ///
  /// Throws [ExplainUnavailable] when there is no usable model — with the
  /// reason, because "downloading", "verifying" and "failed" are different
  /// situations and a rep can act on each differently.
  Stream<String> stream(ExplainRequest request) async* {
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) {
      throw const ExplainUnavailable('AI is not available for this tenant or account.');
    }
    final manager = _ref.read(modelManagerProvider.notifier);
    final phase = _ref.read(modelManagerProvider).valueOrNull?.phase ?? AiPhase.noModel;

    switch (phase) {
      case AiPhase.noModel:
        throw const ExplainUnavailable(
            "Avenza AI isn't downloaded yet. Open Profile › AI › Avenza AI packs to get it.");
      case AiPhase.downloading:
        throw const ExplainUnavailable(
            'Avenza AI is still downloading. The figures above are unaffected.');
      case AiPhase.verifying:
        throw const ExplainUnavailable('Avenza AI is getting ready. Try again in a moment.');
      case AiPhase.failed:
        throw ExplainUnavailable(
            _ref.read(modelManagerProvider).valueOrNull?.error ?? "Avenza AI couldn't start. Please try again.");
      case AiPhase.loading:
      case AiPhase.ready:
        break;
    }

    final llama = await manager.ensureModelLoaded();
    if (llama == null) {
      throw ExplainUnavailable(
          _ref.read(modelManagerProvider).valueOrNull?.error ?? "Avenza AI couldn't start. Please try again.");
    }

    if (request.factsBlock().isEmpty) {
      // Nothing to explain is not a model problem, and asking anyway would
      // invite the model to fill the silence.
      throw const ExplainUnavailable('There are no figures to explain yet.');
    }

    // Wrapped, because `chatStream` yields raw tokens and a reasoning block
    // spans many of them. This used to be handed straight to the sheet, which
    // appended the chunks — so a rep asking why a figure moved was shown the
    // model's internal monologue instead of an explanation.
    //
    // Each event is the whole visible answer, not a delta; the sheet assigns.
    yield* visibleStream(llama.chatStream(
      [
        ChatMessage(role: 'system', content: ExplainPrompts.systemFor(request.kind)),
        ChatMessage(role: 'user', content: ExplainPrompts.userFor(request)),
      ],
      maxTokens: ExplainPrompts.maxTokensFor(request.kind),
    ));
  }

  /// The whole explanation, for callers that cannot show partial text.
  ///
  /// [stream] already yields stripped text, and each event is the whole answer
  /// rather than a delta — so this takes the last event rather than
  /// concatenating, which would repeat the answer once per token.
  Future<ExplainResult> explain(ExplainRequest request) async {
    var answer = '';
    await for (final visible in stream(request)) {
      answer = visible;
    }
    if (answer.isEmpty) {
      throw const ExplainUnavailable(
          "Avenza AI couldn't explain this just now. Try again.");
    }
    return ExplainResult(
      answer: answer,
      facts: request.facts,
      basis: request.basis,
      asOf: request.asOf,
    );
  }
}

final aiExplainServiceProvider =
    Provider<AiExplainService>((ref) => AiExplainService(ref));
