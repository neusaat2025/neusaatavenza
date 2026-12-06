import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/elearning_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';

/// The assessment, one question per screen.
///
/// Web presents every question on a single scrolling form because a desktop
/// can show them all. On a phone that is a long, easy-to-lose-your-place list
/// with a Submit button far below the fold, so this paginates and keeps a
/// visible answered-count — the same submission, same scoring, same
/// all-questions-required rule the API and web both enforce.
class QuizScreen extends ConsumerStatefulWidget {
  const QuizScreen({required this.course, super.key});
  final Course course;

  @override
  ConsumerState<QuizScreen> createState() => _QuizScreenState();
}

class _QuizScreenState extends ConsumerState<QuizScreen> {
  final _answers = <String, int>{};
  final _page = PageController();
  int _index = 0;
  bool _submitting = false;
  bool _reviewing = false;
  String? _error;

  List<LearningQuestion> get _questions => widget.course.questions;

  bool get _allAnswered => _questions.every((q) => _answers.containsKey(q.id));

  int get _answeredCount => _answers.length;

  @override
  void dispose() {
    _page.dispose();
    super.dispose();
  }

  void _choose(LearningQuestion q, int option) {
    AppHaptics.light();
    setState(() {
      _answers[q.id] = option;
      _error = null;
    });
    // Move on once answered — but never skip past an unanswered question the
    // learner came back to fix.
    if (_index < _questions.length - 1 && !_reviewing) {
      Future.delayed(const Duration(milliseconds: 220), () {
        if (mounted && _index < _questions.length - 1) {
          _page.nextPage(
              duration: const Duration(milliseconds: 260), curve: Curves.easeOut);
        }
      });
    }
  }

  Future<void> _submit() async {
    if (!_allAnswered) {
      setState(() => _error = 'Answer every question before submitting.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final result = await ref
          .read(elearningApiProvider)
          .submit(widget.course.id, _answers);
      ref.invalidate(coursesProvider);
      ref.invalidate(courseProvider(widget.course.id));
      if (mounted) Navigator.of(context).pop(result);
    } catch (e) {
      if (mounted) setState(() => _error = _reason(e));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  String _reason(Object error) {
    if (error is DioException) {
      final data = error.response?.data;
      final message =
          data is Map ? (data['message'] ?? data['error'])?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return 'Could not submit your answers. Check your connection and try again.';
  }

  Future<bool> _confirmExit() async {
    if (_answers.isEmpty) return true;
    final leave = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Leave the exam?'),
        content: const Text(
            'Your answers are not saved until you submit. You will start again '
            'from the first question.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Keep going')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Leave'),
          ),
        ],
      ),
    );
    return leave ?? false;
  }

  Future<void> _handleExit() async {
    if (!await _confirmExit()) return;
    if (!mounted) return;
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final total = _questions.length;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleExit();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(_reviewing ? 'Review answers' : 'Exam'),
          bottom: PreferredSize(
            preferredSize: const Size.fromHeight(4),
            child: LinearProgressIndicator(
              value: total == 0 ? 0 : _answeredCount / total,
              minHeight: 4,
              backgroundColor: scheme.surfaceContainerHighest,
            ),
          ),
        ),
        body: _reviewing ? _review(scheme) : _questionPager(scheme),
        bottomNavigationBar: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (_error != null) ...[
                  Text(_error!,
                      textAlign: TextAlign.center,
                      style: AppTextStyles.labelSm
                          .copyWith(color: AppColors.danger)),
                  const SizedBox(height: AppSpacing.sm),
                ],
                Row(
                  children: [
                    Text('$_answeredCount of $total answered',
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                    const Spacer(),
                    if (!_reviewing && _index < total - 1)
                      TextButton(
                        onPressed: () => _page.nextPage(
                            duration: const Duration(milliseconds: 240),
                            curve: Curves.easeOut),
                        child: const Text('Skip'),
                      ),
                  ],
                ),
                const SizedBox(height: AppSpacing.sm),
                if (_reviewing)
                  Row(
                    children: [
                      Expanded(
                        child: PrButton('Back to questions',
                            variant: PrButtonVariant.ghost,
                            onPressed: _submitting
                                ? null
                                : () => setState(() => _reviewing = false)),
                      ),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        flex: 2,
                        child: PrButton('Submit exam',
                            loading: _submitting,
                            onPressed:
                                _allAnswered && !_submitting ? _submit : null),
                      ),
                    ],
                  )
                else
                  PrButton(
                    _allAnswered ? 'Review & submit' : 'Review answers',
                    fullWidth: true,
                    icon: const Icon(Icons.fact_check_outlined,
                        size: 18, color: Colors.white),
                    onPressed: _answers.isEmpty
                        ? null
                        : () => setState(() => _reviewing = true),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _questionPager(ColorScheme scheme) => PageView.builder(
        controller: _page,
        onPageChanged: (i) => setState(() => _index = i),
        itemCount: _questions.length,
        itemBuilder: (context, i) {
          final q = _questions[i];
          final chosen = _answers[q.id];
          return SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('QUESTION ${i + 1} OF ${_questions.length}',
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w800,
                      letterSpacing: 1.2,
                      color: scheme.onSurfaceVariant,
                    )),
                const SizedBox(height: AppSpacing.sm),
                Text(q.text, style: AppTextStyles.headingMd),
                const SizedBox(height: AppSpacing.lg),
                for (var oi = 0; oi < q.options.length; oi++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _OptionTile(
                      label: q.options[oi],
                      letter: String.fromCharCode(65 + oi),
                      selected: chosen == oi,
                      onTap: () => _choose(q, oi),
                    ),
                  ),
              ],
            ),
          ).animate(key: ValueKey(q.id)).fadeIn(duration: 200.ms);
        },
      );

  Widget _review(ColorScheme scheme) => ListView(
        padding: const EdgeInsets.all(AppSpacing.lg),
        children: [
          Text(
            _allAnswered
                ? 'Everything is answered. Tap any question to change your answer.'
                : 'Some questions are still blank — the exam cannot be submitted '
                    'until all are answered.',
            style: AppTextStyles.bodySm.copyWith(
              color: _allAnswered ? scheme.onSurfaceVariant : AppColors.warning,
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          for (var i = 0; i < _questions.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: PrCard(
                accentColor: _answers.containsKey(_questions[i].id)
                    ? AppColors.success
                    : AppColors.warning,
                onTap: () {
                  setState(() {
                    _reviewing = false;
                    _index = i;
                  });
                  // The pager is rebuilt by the setState above; jump once it is
                  // attached again.
                  WidgetsBinding.instance.addPostFrameCallback((_) {
                    if (_page.hasClients) _page.jumpToPage(i);
                  });
                },
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('${i + 1}. ${_questions[i].text}',
                              style: AppTextStyles.bodyMd,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis),
                          const SizedBox(height: 2),
                          Text(
                            _answers.containsKey(_questions[i].id)
                                ? _questions[i]
                                    .options[_answers[_questions[i].id]!]
                                : 'Not answered',
                            style: AppTextStyles.labelSm.copyWith(
                              color: _answers.containsKey(_questions[i].id)
                                  ? AppColors.success
                                  : AppColors.warning,
                              fontWeight: FontWeight.w600,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ),
                    ),
                    Icon(Icons.chevron_right, color: scheme.onSurfaceVariant),
                  ],
                ),
              ),
            ),
        ],
      );
}

class _OptionTile extends StatelessWidget {
  const _OptionTile({
    required this.label,
    required this.letter,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final String letter;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: selected
          ? AppColors.brand500.withValues(alpha: 0.1)
          : scheme.surfaceContainerLowest,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadius.md),
            border: Border.all(
              color: selected ? AppColors.brand500 : scheme.outlineVariant,
              width: selected ? 1.6 : 1,
            ),
          ),
          child: Row(
            children: [
              Container(
                width: 28,
                height: 28,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: selected ? AppColors.brand500 : Colors.transparent,
                  border: Border.all(
                      color: selected ? AppColors.brand500 : scheme.outlineVariant),
                ),
                child: Text(letter,
                    style: AppTextStyles.labelMd.copyWith(
                      fontWeight: FontWeight.w800,
                      color: selected ? Colors.white : scheme.onSurfaceVariant,
                    )),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Text(label,
                    style: AppTextStyles.bodyMd.copyWith(
                      fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                    )),
              ),
              if (selected)
                const Icon(Icons.check_circle, size: 20, color: AppColors.brand500),
            ],
          ),
        ),
      ),
    );
  }
}
