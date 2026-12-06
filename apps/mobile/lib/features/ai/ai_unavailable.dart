/// What a surface shows when the AI could not answer.
///
/// Written because three screens each invented their own version of this and
/// all three were wrong in the same direction. A voice note rendered six empty
/// fields under the footer "AI-generated · review before saving". A meeting
/// showed "Summary unavailable." under "AI-generated · review before sharing".
/// The agent said "Open Settings › AI Model to download one" — accurate, and a
/// dead end, because it is a sentence rather than a button.
///
/// None of them said the one thing that was true and useful: **no model is
/// installed, here is how to install it.**
///
/// So this derives the reason from live model state rather than taking a
/// message, which means every surface tells the same story and a new one cannot
/// invent a worse version of it.
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/tokens.dart';
import 'model_manager/model_manager.dart';

/// Why the AI is not answering, and what to do about it.
typedef AiUnavailableReason = ({String message, bool canSetUp, bool transient});

/// Read the model state and say what it means for a rep.
///
/// Each phase gets its own sentence because each needs a different response:
/// downloading resolves itself, no-model needs an action, failed needs a retry.
/// Collapsing them into "AI unavailable" was what made the feature feel broken
/// rather than unconfigured.
AiUnavailableReason describeAiUnavailable(ModelManagerState? state) {
  final phase = state?.phase ?? AiPhase.noModel;
  return switch (phase) {
    AiPhase.noModel => (
        message: "Avenza AI isn't downloaded on this phone yet.",
        canSetUp: true,
        transient: false,
      ),
    AiPhase.downloading => (
        message: 'Avenza AI is still downloading. This works as soon as it finishes.',
        canSetUp: false,
        transient: true,
      ),
    AiPhase.verifying => (
        message: 'Avenza AI is getting ready. This takes a moment the first time.',
        canSetUp: false,
        transient: true,
      ),
    AiPhase.failed => (
        message: state?.error ?? "Avenza AI couldn't start. Please try again.",
        canSetUp: true,
        transient: false,
      ),
    // Ready or loading, yet the caller had nothing to show: the model ran and
    // produced nothing usable. Distinct from every case above, and the only one
    // where retrying the same thing is worth suggesting.
    AiPhase.loading || AiPhase.ready => (
        message: 'The AI did not produce a result this time.',
        canSetUp: false,
        transient: true,
      ),
  };
}

/// The panel a surface shows in place of an AI result.
class AiUnavailable extends ConsumerWidget {
  const AiUnavailable({this.message, this.onRetry, this.compact = false, super.key});

  /// The specific reason, when the caller has one.
  ///
  /// Every refusal in `LocalRoleAgent.ask` already carries a sentence written
  /// for a rep — which model phase it is, that the phone is too hot, what the
  /// loader actually failed on. Deriving a message from phase alone throws that
  /// away and replaces it with a generic line, which is worse for the rep and
  /// leaves nothing to diagnose from.
  ///
  /// The phase still decides whether a **setup button** makes sense, so both
  /// halves are used: their words, our action.
  final String? message;

  /// Offered only when retrying could plausibly differ — the caller knows
  /// whether its work is repeatable, so it decides.
  final VoidCallback? onRetry;

  /// Inline in a card rather than filling a screen.
  final bool compact;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final reason = describeAiUnavailable(ref.watch(modelManagerProvider).valueOrNull);
    final shown = message ?? reason.message;

    return Container(
      padding: EdgeInsets.all(compact ? AppSpacing.md : AppSpacing.lg),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                reason.transient ? Icons.hourglass_empty : Icons.auto_awesome_outlined,
                size: 18,
                color: scheme.onSurfaceVariant,
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(
                  shown,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                ),
              ),
            ],
          ),
          if (reason.canSetUp || onRetry != null) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                if (reason.canSetUp)
                  // A button, not an instruction. "Open Settings › AI Model" is
                  // accurate and asks a rep in a clinic corridor to go and find
                  // it, which is the same as not offering it at all.
                  FilledButton.tonalIcon(
                    onPressed: () => context.push('/ai/setup'),
                    icon: const Icon(Icons.download_outlined, size: 18),
                    label: const Text('Get Avenza AI'),
                  ),
                if (reason.canSetUp && onRetry != null) const SizedBox(width: AppSpacing.sm),
                if (onRetry != null)
                  TextButton(onPressed: onRetry, child: const Text('Try again')),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
