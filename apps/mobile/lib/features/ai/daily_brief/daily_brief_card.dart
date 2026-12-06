import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/skeleton.dart';
import '../../agent/agent_models.dart';
import '../model_manager/model_manager.dart';
import 'daily_brief_service.dart';

class DailyBriefCard extends ConsumerStatefulWidget {
  const DailyBriefCard({required this.inputBuilder, super.key});
  final Future<DailyBriefInput?> Function() inputBuilder;

  @override
  ConsumerState<DailyBriefCard> createState() => _DailyBriefCardState();
}

class _DailyBriefCardState extends ConsumerState<DailyBriefCard> {
  bool _expanded = false;
  bool _loading = false;

  /// Why the last attempt produced nothing, if it produced nothing.
  ///
  /// Every failure here used to be silent: the spinner stopped, the card went
  /// back to saying "Generate your daily brief", and a rep who pressed it three
  /// times had no way to know whether the model was missing, the phone was too
  /// hot, or there was simply nothing to brief on.
  String? _failure;

  Future<void> _generate({bool force = false}) async {
    // Awaited, not read optimistically: before the manager resolves,
    // `valueOrNull` is null and this reports no model on a device that has
    // one — so the feature refuses itself for the first second after launch.
    final hasModel = (await ref.read(modelManagerProvider.future)).hasAnyModel;
    if (!hasModel) {
      setState(() => _failure = "Avenza AI isn't downloaded on this phone yet.");
      return;
    }
    setState(() { _loading = true; _failure = null; });
    try {
      final input = await widget.inputBuilder();
      if (input == null) {
        // Not a fault: there is genuinely nothing to summarise yet, and saying
        // so is different from saying the AI failed.
        if (mounted) setState(() => _failure = 'Nothing to brief on yet today.');
        return;
      }
      await ref.read(dailyBriefServiceProvider).generate(input, force: force);
      ref.invalidate(dailyBriefLatestProvider);
    } catch (error) {
      if (mounted) setState(() => _failure = agentErrorText(error));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final latest = ref.watch(dailyBriefLatestProvider);
    // Three states, not two. While the manager is still resolving there is
    // no answer yet, and rendering the "set up a model" prompt in that gap
    // flashes an instruction at a rep who already has one.
    final models = ref.watch(modelManagerProvider);
    final modelStateKnown = models.hasValue;
    final hasModel = models.valueOrNull?.hasAnyModel ?? false;

    return latest.when(
      loading: () => const SkeletonCard(height: 90),
      // A brief that cannot be read is not a reason for the card to vanish:
      // disappearing is indistinguishable from never having existed, and the
      // rep loses the only route to the feature.
      error: (_, __) => _BriefNotice(
        message: 'Your daily brief could not be loaded.',
        onRetry: () => _generate(force: true),
      ),
      data: (brief) {
        // Says how to get it rather than removing the feature from the screen.
        // This card is also the only place the AI is discoverable from the
        // dashboard, so hiding it hides the whole capability.
        // Nothing until the answer is known: a skeleton is honest about not
        // knowing yet, where the prompt below would be a false statement.
        if (!modelStateKnown) return const SkeletonCard(height: 90);
        if (!hasModel) {
          return const _BriefNotice(message: 'Get Avenza AI to receive a daily brief.');
        }
        if (_failure != null) {
          return _BriefNotice(message: _failure!, onRetry: () => _generate(force: true));
        }
        if (brief == null) {
          return Container(
            margin: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.sm),
            padding: const EdgeInsets.all(AppSpacing.lg),
            decoration: BoxDecoration(
              gradient: AppGradients.brand,
              borderRadius: BorderRadius.circular(AppRadius.lg),
            ),
            child: Row(children: [
              const Icon(Icons.auto_awesome, color: Colors.white),
              const SizedBox(width: 10),
              const Expanded(
                child: Text('Generate your daily brief',
                    style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
              ),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: AppColors.brand500),
                onPressed: _loading ? null : () => _generate(force: true),
                child: _loading
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Text('Generate'),
              ),
            ]),
          );
        }
        return GestureDetector(
          onTap: () => setState(() => _expanded = !_expanded),
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.sm),
            padding: const EdgeInsets.all(AppSpacing.lg),
            decoration: BoxDecoration(
              gradient: AppGradients.tonal(AppColors.brand500, Theme.of(context).brightness),
              borderRadius: BorderRadius.circular(AppRadius.lg),
              boxShadow: AppElevation.level1(Theme.of(context).brightness),
            ),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const Icon(Icons.wb_sunny_outlined, color: AppColors.warning),
                const SizedBox(width: 8),
                Expanded(child: Text(brief.greeting, style: AppTextStyles.headingMd)),
                Icon(_expanded ? Icons.expand_less : Icons.expand_more, color: Theme.of(context).colorScheme.onSurfaceVariant),
              ]),
              const SizedBox(height: 6),
              Text(brief.motivationalNote, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurface)),
              if (brief.urgentItem != null && brief.urgentItem!.isNotEmpty) ...[
                const SizedBox(height: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: BoxDecoration(
                    color: AppColors.danger.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Row(children: [
                    const Icon(Icons.priority_high, size: 16, color: AppColors.danger),
                    const SizedBox(width: 6),
                    Expanded(child: Text(brief.urgentItem!, style: const TextStyle(color: AppColors.danger, fontSize: 12, fontWeight: FontWeight.w600))),
                  ]),
                ),
              ],
              if (_expanded) ...[
                const SizedBox(height: 12),
                if (brief.todaySummary.isNotEmpty)
                  Text(brief.todaySummary, style: AppTextStyles.bodySm),
                const SizedBox(height: 8),
                for (final h in brief.highlights)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Icon(_iconFor(h.type), size: 14, color: _colorFor(h.type)),
                      const SizedBox(width: 6),
                      Expanded(child: Text(h.text, style: AppTextStyles.bodySm)),
                    ]),
                  ),
                const SizedBox(height: 6),
                Row(children: [
                  Text(
                    'Written on your phone · ${DateFormat('h:mm a').format(brief.generatedAt)}',
                    style: AppTextStyles.labelSm.copyWith(fontSize: 10.5, color: Theme.of(context).colorScheme.onSurfaceVariant),
                  ),
                  const Spacer(),
                  TextButton.icon(
                    onPressed: _loading ? null : () => _generate(force: true),
                    icon: const Icon(Icons.refresh, size: 14),
                    label: const Text('Regenerate'),
                  ),
                ]),
              ],
            ]),
          ),
        );
      },
    );
  }

  IconData _iconFor(String t) => switch (t) {
        'win' => Icons.celebration,
        'warning' => Icons.warning_amber,
        _ => Icons.task_alt,
      };

  Color _colorFor(String t) => switch (t) {
        'win' => AppColors.success,
        'warning' => AppColors.warning,
        _ => AppColors.brand500,
      };
}

/// A quiet line where the brief would be.
///
/// Deliberately not an error card: the commonest reasons are "no model yet" and
/// "nothing has happened today", neither of which is a fault, and dressing them
/// as failures teaches a rep to ignore the card.
class _BriefNotice extends StatelessWidget {
  const _BriefNotice({required this.message, this.onRetry});

  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.sm),
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Row(
        children: [
          Icon(Icons.auto_awesome_outlined, size: 18, color: scheme.onSurfaceVariant),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(
              message,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
          if (onRetry != null)
            TextButton(onPressed: onRetry, child: const Text('Retry')),
        ],
      ),
    );
  }
}
