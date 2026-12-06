import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/elearning_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';

/// What a learner actually got wrong.
///
/// The chosen answers were always stored on the attempt and never returned, so
/// failing told a rep *that* they failed and nothing else — no way to know what
/// to study before sitting it again. For a training module that is most of the
/// point of the result.
class AttemptReviewScreen extends ConsumerWidget {
  const AttemptReviewScreen({required this.attemptId, super.key});

  final String attemptId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final review = ref.watch(attemptReviewProvider(attemptId));

    return Scaffold(
      appBar: AppBar(title: const Text('Answer review')),
      body: review.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [SkeletonCard(height: 96), SkeletonCard(height: 120)]),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.error_outline,
          title: 'Could not load this attempt',
          description: ApiFailure.from(error).userMessage,
        ),
        data: (r) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            _Summary(review: r),
            const SizedBox(height: AppSpacing.lg),
            const Text('Every question', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            for (var i = 0; i < r.questions.length; i++) ...[
              _QuestionCard(index: i, question: r.questions[i]),
              const SizedBox(height: AppSpacing.sm),
            ],
          ],
        ),
      ),
    );
  }
}

class _Summary extends StatelessWidget {
  const _Summary({required this.review});
  final AttemptReview review;

  @override
  Widget build(BuildContext context) {
    final passed = review.status == LearningStatus.passed;
    final color = passed ? AppColors.success : AppColors.danger;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return PrCard(
      accentColor: color,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(passed ? Icons.workspace_premium : Icons.cancel_outlined, color: color, size: 28),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('${review.score}%', style: AppTextStyles.displayMd.copyWith(color: color)),
                    Text(
                      '${review.correctCount} of ${review.questions.length} correct · '
                      'pass mark ${review.passScore}%',
                      style: AppTextStyles.bodySm.copyWith(color: muted),
                    ),
                  ],
                ),
              ),
              PrBadge(passed ? 'Passed' : 'Not passed',
                  tone: passed ? PrBadgeTone.success : PrBadgeTone.danger),
            ],
          ),
          if (review.submittedAt != null) ...[
            const SizedBox(height: AppSpacing.sm),
            Text(
              'Submitted ${DateFormat('d MMM yyyy, h:mm a').format(review.submittedAt!)}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
        ],
      ),
    );
  }
}

class _QuestionCard extends StatelessWidget {
  const _QuestionCard({required this.index, required this.question});

  final int index;
  final ReviewedQuestion question;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final unanswered = question.chosenIndex == null;

    return PrCard(
      accentColor: question.correct ? AppColors.success : AppColors.danger,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${index + 1}.', style: AppTextStyles.bodyMd.copyWith(color: muted)),
              const SizedBox(width: AppSpacing.sm),
              Expanded(child: Text(question.text, style: AppTextStyles.bodyMd)),
              Icon(
                question.correct ? Icons.check_circle : Icons.cancel,
                size: 18,
                color: question.correct ? AppColors.success : AppColors.danger,
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          for (var i = 0; i < question.options.length; i++)
            _OptionRow(
              text: question.options[i],
              isCorrect: i == question.correctIndex,
              isChosen: i == question.chosenIndex,
            ),
          if (unanswered) ...[
            const SizedBox(height: 4),
            // Distinct from picking the wrong option, and worth saying: running
            // out of time reads differently from misunderstanding the material.
            Text('You did not answer this question.',
                style: AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
          ],
        ],
      ),
    );
  }
}

class _OptionRow extends StatelessWidget {
  const _OptionRow({
    required this.text,
    required this.isCorrect,
    required this.isChosen,
  });

  final String text;
  final bool isCorrect;
  final bool isChosen;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    // Three states worth telling apart: the right answer, what the learner
    // picked instead, and everything else.
    final (icon, color, note) = switch ((isCorrect, isChosen)) {
      (true, true) => (Icons.check_circle, AppColors.success, 'Your answer — correct'),
      (true, false) => (Icons.check_circle_outline, AppColors.success, 'Correct answer'),
      (false, true) => (Icons.cancel, AppColors.danger, 'Your answer'),
      (false, false) => (Icons.circle_outlined, muted, null),
    };

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  text,
                  style: AppTextStyles.bodySm.copyWith(
                    color: isCorrect || isChosen ? null : muted,
                    fontWeight: isCorrect ? FontWeight.w600 : null,
                  ),
                ),
                if (note != null)
                  Text(note, style: AppTextStyles.labelSm.copyWith(color: color)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
