import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/elearning_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../../core/api/api_failure.dart';
import 'attempt_review_screen.dart';
import 'new_course_sheet.dart';
import 'content_viewer_screen.dart';
import 'learning_progress_store.dart';
import 'question_editor_sheet.dart';
import 'quiz_screen.dart';

PrBadgeTone learningStatusTone(LearningStatus s) => switch (s) {
      LearningStatus.passed => PrBadgeTone.success,
      LearningStatus.failed => PrBadgeTone.warning,
      LearningStatus.inProgress => PrBadgeTone.info,
      LearningStatus.notStarted => PrBadgeTone.neutral,
    };

Color learningStatusColor(LearningStatus s) => switch (s) {
      LearningStatus.passed => AppColors.success,
      LearningStatus.failed => AppColors.warning,
      LearningStatus.inProgress => AppColors.info,
      LearningStatus.notStarted => AppColors.violet500,
    };

IconData contentIcon(LearningContentType t) => switch (t) {
      LearningContentType.pdf => Icons.picture_as_pdf_outlined,
      LearningContentType.ppt => Icons.slideshow_outlined,
      LearningContentType.video => Icons.play_circle_outline,
    };

class CourseDetailScreen extends ConsumerStatefulWidget {
  const CourseDetailScreen({required this.courseId, super.key});
  final String courseId;

  @override
  ConsumerState<CourseDetailScreen> createState() => _CourseDetailScreenState();
}

class _CourseDetailScreenState extends ConsumerState<CourseDetailScreen> {
  QuizResult? _result;

  /// A file is being read and sent. Held here rather than in the button so the
  /// whole material section can disable while it runs.
  bool _uploading = false;

  /// Course consumption needs read access, but every authoring affordance must
  /// follow the tenant's access-control matrix. A manager/admin role alone is
  /// not enough when e-learning has explicitly been set to read only.
  bool get _canManage =>
      (ref.watch(permissionsProvider).valueOrNull ?? const PermissionState())
          .can('elearning', AccessLevel.write);

  Future<void> _open(Course course, LearningContentItem content) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => ContentViewerScreen(
        courseId: course.id,
        content: content,
      ),
    ));
  }

  Future<void> _startExam(Course course) async {
    final result = await Navigator.of(context).push<QuizResult>(
      MaterialPageRoute(builder: (_) => QuizScreen(course: course)),
    );
    if (result != null && mounted) setState(() => _result = result);
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message =
          data is Map ? (data['message'] ?? data['error'])?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _togglePublish(Course course) async {
    try {
      await ref
          .read(elearningApiProvider)
          .updateCourse(course.id, isPublished: !course.isPublished);
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
      if (mounted) {
        showAppSnack(context,
            course.isPublished ? 'Course unpublished' : 'Course published');
      }
    } catch (e) {
      if (mounted) {
        showAppSnack(
            context, _reason(e, 'Could not change the publish state.'),
            error: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(courseProvider(widget.courseId));

    return Scaffold(
      // AppShell already resizes for the keyboard, and this screen is pushed
      // inside its navigator — so resizing again subtracted the keyboard height
      // a second time and left a blank band that size below any focused field.
      // Same fix the visits screens carry.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(
        title: const Text('Course'),
        actions: [
          if (_canManage && async.hasValue)
            IconButton(
              tooltip: async.value!.isPublished ? 'Unpublish' : 'Publish',
              icon: Icon(async.value!.isPublished
                  ? Icons.unpublished_outlined
                  : Icons.publish_outlined),
              onPressed: () => _togglePublish(async.value!),
            ),
        ],
      ),
      body: PrRefreshIndicator(
        onRefresh: () async => ref.invalidate(courseProvider(widget.courseId)),
        child: async.when(
          loading: () => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: const [
              SkeletonCard(height: 120),
              SizedBox(height: AppSpacing.sm),
              SkeletonCard(height: 80),
              SkeletonCard(height: 80),
            ],
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load this course",
                description: _reason(e, 'Pull down to try again.'),
                action: OutlinedButton(
                  onPressed: () => ref.invalidate(courseProvider(widget.courseId)),
                  child: const Text('Retry'),
                ),
              ),
            ],
          ),
          data: _body,
        ),
      ),
    );
  }

  Widget _body(Course course) {
    final scheme = Theme.of(context).colorScheme;
    final progress = ref.watch(learningProgressProvider(course.id));
    final read = course.contents.where((c) => progress.hasViewed(c.id)).length;
    final total = course.contents.length;

    return ListView(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            PrBadge(course.periodDisplay, tone: PrBadgeTone.info),
            // The list, not the legacy single value: a course for reps *and*
            // managers reads as one or the other otherwise.
            PrBadge(course.audienceLabel, tone: PrBadgeTone.neutral),
            PrBadge('Pass ${course.passScore}%', tone: PrBadgeTone.neutral),
            if (_canManage)
              PrBadge(course.isPublished ? 'Published' : 'Draft',
                  tone: course.isPublished
                      ? PrBadgeTone.success
                      : PrBadgeTone.neutral)
            else
              PrBadge(course.myStatus.label,
                  tone: learningStatusTone(course.myStatus)),
          ],
        ),
        const SizedBox(height: AppSpacing.md),
        Text(course.title, style: AppTextStyles.headingLg),
        if ((course.description ?? '').isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(course.description!,
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
        ],
        const SizedBox(height: AppSpacing.lg),

        if (total > 0) _materialProgress(read, total, scheme),

        // ── Material ──────────────────────────────────────────────────────
        const SizedBox(height: AppSpacing.lg),
        _sectionLabel('Learning material · $total', scheme),
        const SizedBox(height: AppSpacing.sm),
        if (_canManage) ...[
          _AddMaterialButton(
            busy: _uploading,
            onPick: () => _addMaterial(course),
          ),
          const SizedBox(height: AppSpacing.sm),
        ],
        if (course.contents.isEmpty)
          Text('No material has been added to this course yet.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          for (var i = 0; i < course.contents.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: _MaterialTile(
                index: i + 1,
                content: course.contents[i],
                // Server first, local mirror as the fallback: the server's
                // copy survives a reinstall and follows the learner across
                // devices, which the on-device one never did.
                viewed: course.contents[i].viewed ||
                    progress.hasViewed(course.contents[i].id),
                resumeSeconds: course.contents[i].position > 0
                    ? course.contents[i].position
                    : progress.positionFor(course.contents[i].id),
                onTap: () => _open(course, course.contents[i]),
                // Authoring lives on the tile rather than a separate screen:
                // renaming and removing are the two things an author does to
                // material, and both are one tap from where they see it.
                onRename: _canManage
                    ? () => _renameMaterial(course, course.contents[i])
                    : null,
                onDelete: _canManage
                    ? () => _deleteMaterial(course, course.contents[i])
                    : null,
              ).animate(delay: (i.clamp(0, 10) * 30).ms).fadeIn(duration: 200.ms),
            ),

        // ── Assessment ────────────────────────────────────────────────────
        const SizedBox(height: AppSpacing.lg),
        _sectionLabel('Assessment', scheme),
        const SizedBox(height: AppSpacing.sm),
        if (_canManage)
          _adminAssessment(course, scheme)
        else if (_result != null)
          _resultCard(course, _result!)
        else
          _learnerAssessment(course, read, total, scheme),

        if (_canManage) ...[
          const SizedBox(height: AppSpacing.lg),
          _sectionLabel('Course', scheme),
          const SizedBox(height: AppSpacing.sm),
          _adminCourseActions(course, scheme),
          const SizedBox(height: AppSpacing.lg),
          _sectionLabel('Results', scheme),
          const SizedBox(height: AppSpacing.sm),
          _results(course),
        ],
      ],
    );
  }

  Widget _materialProgress(int read, int total, ColorScheme scheme) => PrCard(
        accentColor: AppColors.violet500,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.menu_book_outlined,
                    size: 16, color: scheme.onSurfaceVariant),
                const SizedBox(width: 6),
                const Text('Your reading', style: AppTextStyles.headingSm),
                const Spacer(),
                Text('$read of $total',
                    style: AppTextStyles.labelSm.copyWith(
                        fontWeight: FontWeight.w700,
                        color: scheme.onSurfaceVariant)),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: total == 0 ? 0 : read / total,
                minHeight: 6,
                backgroundColor: Theme.of(context).dividerColor,
                color: read == total ? AppColors.success : AppColors.violet500,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              // Reading is tracked on this device only — say so rather than
              // implying the server knows.
              read == total
                  ? 'All material read on this device.'
                  : 'Tracked on this device. Your exam result is what counts.',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
          ],
        ),
      );

  Widget _learnerAssessment(
      Course course, int read, int total, ColorScheme scheme) {
    if (!course.hasExam) {
      return Text('This course has no assessment.',
          style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant));
    }

    final unread = total - read;
    // The server decides whether the assessment is open and says why not; this
    // reports that rather than re-deriving it, so the screen can never offer a
    // button that submit would refuse.
    final blocked = course.quizBlockedReason;
    final canTake = course.canTakeQuiz && blocked == null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (course.hasAttempted)
          PrCard(
            accentColor: learningStatusColor(course.myStatus),
            child: Row(
              children: [
                Icon(
                  course.isPassed ? Icons.verified_outlined : Icons.replay,
                  color: learningStatusColor(course.myStatus),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        course.isPassed
                            ? 'You passed this course'
                            : 'Not passed yet',
                        style: AppTextStyles.bodyMd
                            .copyWith(fontWeight: FontWeight.w600),
                      ),
                      if (course.myScore != null)
                        Text(
                          'Your last score: ${course.myScore}% · pass mark ${course.passScore}%',
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        if (course.hasAttempted) const SizedBox(height: AppSpacing.sm),

        // Past sittings, so a learner can open any of them and see what they
        // got wrong. `/courses/:id/results` is admin-only, so without this a
        // rep could see one score and nothing else.
        if (course.myAttempts.isNotEmpty) ...[
          for (final a in course.myAttempts.take(5))
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: _AttemptRow(
                attempt: a,
                onReview: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => AttemptReviewScreen(attemptId: a.id),
                  ),
                ),
              ),
            ),
          const SizedBox(height: AppSpacing.sm),
        ],

        if (blocked != null)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: Row(
              children: [
                const Icon(Icons.lock_outline, size: 15, color: AppColors.warning),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(blocked,
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
                ),
              ],
            ),
          )
        else if (unread > 0)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: Text(
              '$unread material${unread == 1 ? '' : 's'} still unread — you can '
              'take the exam anyway.',
              style: AppTextStyles.labelSm.copyWith(color: AppColors.warning),
            ),
          ),
        PrButton(
          course.hasAttempted ? 'Retake exam' : 'Start exam',
          icon: const Icon(Icons.play_arrow_rounded, size: 20, color: Colors.white),
          fullWidth: true,
          onPressed: canTake ? () => _startExam(course) : null,
        ),
        const SizedBox(height: 6),
        Text(
          [
            '${course.quizLength} question${course.quizLength == 1 ? '' : 's'}',
            'pass mark ${course.passScore}%',
            if (course.attemptsLeft != null)
              '${course.attemptsLeft} attempt${course.attemptsLeft == 1 ? '' : 's'} left',
          ].join(' · '),
          textAlign: TextAlign.center,
          style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
        ),
      ],
    );
  }

  Widget _resultCard(Course course, QuizResult result) {
    final scheme = Theme.of(context).colorScheme;
    final color = result.passed ? AppColors.success : AppColors.danger;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PrCard(
          accentColor: color,
          child: Column(
            children: [
              Icon(result.passed ? Icons.workspace_premium : Icons.cancel_outlined,
                  size: 44, color: color),
              const SizedBox(height: AppSpacing.sm),
              Text('${result.score}%',
                  style: AppTextStyles.displayMd.copyWith(color: color)),
              Text(
                '${result.correct} of ${result.total} correct',
                style: AppTextStyles.bodyMd
                    .copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: 4),
              Text(
                result.passed
                    ? 'Passed — well done.'
                    : 'Pass mark is ${result.passScore}%. Review the material and try again.',
                textAlign: TextAlign.center,
                style: AppTextStyles.bodySm
                    .copyWith(color: scheme.onSurfaceVariant),
              ),
            ],
          ),
        ).animate().fadeIn(duration: 260.ms).scaleXY(begin: 0.96, curve: Curves.easeOutBack),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: PrButton('Back to library',
                  variant: PrButtonVariant.ghost,
                  onPressed: () => Navigator.of(context).pop()),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              flex: 2,
              child: PrButton(
                result.passed ? 'Retake' : 'Try again',
                onPressed: () {
                  setState(() => _result = null);
                  _startExam(course);
                },
              ),
            ),
          ],
        ),
      ],
    );
  }

  /// Edit the course itself, or remove it.
  ///
  /// Mobile had neither: an author could create a course on the phone and then
  /// had to open the web dashboard to correct a typo in its title or delete it.
  Widget _adminCourseActions(Course course, ColorScheme scheme) => Row(
        children: [
          Expanded(
            child: PrButton(
              'Edit details',
              variant: PrButtonVariant.secondary,
              icon: const Icon(Icons.edit_outlined, size: 18),
              onPressed: () => _editCourse(course),
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: PrButton(
              'Delete',
              variant: PrButtonVariant.ghost,
              icon: const Icon(Icons.delete_outline, size: 18, color: AppColors.danger),
              onPressed: () => _deleteCourse(course),
            ),
          ),
        ],
      );

  /// Pick a file, upload it, and attach it to the course.
  ///
  /// Two calls, deliberately: `/elearning/upload` stores the bytes and returns
  /// a key, then `/courses/:id/content` records it. Storage is only reachable
  /// on the API's internal network, so the bytes go through the API rather than
  /// to a presigned URL.
  Future<void> _addMaterial(Course course) async {
    final picked = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: ELearningApi.uploadExtensions,
      withData: true,
    );
    final file = picked?.files.firstOrNull;
    if (file == null) return;

    // `withData: true` normally fills this, but a very large file on a
    // memory-pressured device can come back with a path and no bytes.
    final bytes = file.bytes;
    if (bytes == null) {
      if (mounted) {
        showAppSnack(context, 'That file could not be read. Try a smaller one.', error: true);
      }
      return;
    }

    setState(() => _uploading = true);
    try {
      final api = ref.read(elearningApiProvider);
      final stored = await api.uploadContentFile(bytes: bytes, filename: file.name);
      await api.addContent(
        course.id,
        // The filename without its extension — an author can rename it after.
        title: file.name.replaceAll(RegExp(r'\.[^.]+$'), ''),
        type: stored.type,
        s3Key: stored.key,
        // Appended, so uploading does not reshuffle what is already there.
        order: course.contents.length,
      );
      if (!mounted) return;
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
      showAppSnack(context, 'Material added');
    } catch (error) {
      if (mounted) {
        showAppSnack(context, _reason(error, 'Could not upload that file.'), error: true);
      }
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _renameMaterial(Course course, LearningContentItem content) async {
    final controller = TextEditingController(text: content.title);
    final title = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Rename material'),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(labelText: 'Title'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (title == null || title.isEmpty || !mounted) return;
    try {
      await ref.read(elearningApiProvider).updateContent(content.id, title: title);
      if (!mounted) return;
      ref.invalidate(courseProvider(course.id));
    } catch (error) {
      if (mounted) showAppSnack(context, _reason(error, 'Could not rename it.'), error: true);
    }
  }

  Future<void> _deleteMaterial(Course course, LearningContentItem content) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Remove this material?'),
        content: Text('"${content.title}" will be removed from the course.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Keep')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await ref.read(elearningApiProvider).deleteContent(content.id);
      if (!mounted) return;
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
    } catch (error) {
      if (mounted) showAppSnack(context, _reason(error, 'Could not remove it.'), error: true);
    }
  }

  /// Write a new question, or amend an existing one.
  ///
  /// Mobile could do neither: a course created on the phone could not be
  /// published from the phone, because publishing needs a question and there
  /// was no way to write one.
  Future<void> _editQuestion(Course course, LearningQuestion? question) async {
    final draft = await showModalBottomSheet<QuestionDraft>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => QuestionEditorSheet(
        initial: question,
        existingAttempts: course.attemptCount,
      ),
    );
    if (draft == null || !mounted) return;

    try {
      final api = ref.read(elearningApiProvider);
      if (question == null) {
        await api.addQuestion(
          course.id,
          text: draft.text,
          options: draft.options,
          correctIndex: draft.correctIndex,
          // Appended, so adding does not reshuffle the existing paper.
          order: course.questions.length,
        );
      } else {
        await api.updateQuestion(
          question.id,
          text: draft.text,
          options: draft.options,
          correctIndex: draft.correctIndex,
        );
      }
      if (!mounted) return;
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
      showAppSnack(context, question == null ? 'Question added' : 'Question updated');
    } catch (error) {
      if (mounted) {
        showAppSnack(context, _reason(error, 'Could not save the question.'), error: true);
      }
    }
  }

  Future<void> _deleteQuestion(Course course, LearningQuestion question) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this question?'),
        content: Text(
          course.isPublished
              // A published course with no questions cannot be sat, and the API
              // refuses to publish one — so removing the last question is worth
              // warning about rather than discovering later.
              ? 'This course is published. Removing questions changes the '
                  'assessment for anyone who has not yet taken it.'
              : 'The question will be removed from the assessment.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Keep')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await ref.read(elearningApiProvider).deleteQuestion(question.id);
      if (!mounted) return;
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
    } catch (error) {
      if (mounted) {
        showAppSnack(context, _reason(error, 'Could not delete the question.'), error: true);
      }
    }
  }

  Future<void> _editCourse(Course course) async {
    final saved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => NewCourseSheet(initial: course),
    );
    if (saved == true && mounted) {
      ref.invalidate(courseProvider(course.id));
      ref.invalidate(coursesProvider);
    }
  }

  Future<void> _deleteCourse(Course course) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this course?'),
        content: Text(
          course.isPublished
              // Said plainly: deleting a published course takes it away from
              // learners mid-way and discards their attempts with it.
              ? '"${course.title}" is published. Deleting it removes the material, '
                  'the assessment and every result recorded against it. '
                  'This cannot be undone.'
              : '"${course.title}" and its material will be removed. This cannot be undone.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Keep')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete course'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await ref.read(elearningApiProvider).deleteCourse(course.id);
      if (!mounted) return;
      ref.invalidate(coursesProvider);
      Navigator.of(context).pop();
    } catch (error) {
      if (mounted) showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
    }
  }

  Widget _adminAssessment(Course course, ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (course.questions.isEmpty)
            Text(
              'No questions yet. A course cannot be published without an '
              'assessment — add a question below.',
              style: AppTextStyles.bodySm.copyWith(color: AppColors.warning),
            )
          else
            for (var i = 0; i < course.questions.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: PrCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${i + 1}. ${course.questions[i].text}',
                          style: AppTextStyles.bodyMd),
                      const SizedBox(height: 4),
                      for (var oi = 0;
                          oi < course.questions[i].options.length;
                          oi++)
                        Row(
                          children: [
                            Icon(
                              course.questions[i].correctIndex == oi
                                  ? Icons.check_circle
                                  : Icons.radio_button_unchecked,
                              size: 14,
                              color: course.questions[i].correctIndex == oi
                                  ? AppColors.success
                                  : scheme.onSurfaceVariant,
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(course.questions[i].options[oi],
                                  style: AppTextStyles.labelSm.copyWith(
                                    color: course.questions[i].correctIndex == oi
                                        ? AppColors.success
                                        : scheme.onSurfaceVariant,
                                  )),
                            ),
                          ],
                        ),
                      const Divider(height: AppSpacing.lg),
                      Row(
                        children: [
                          TextButton.icon(
                            onPressed: () =>
                                _editQuestion(course, course.questions[i]),
                            icon: const Icon(Icons.edit_outlined, size: 15),
                            label: const Text('Edit'),
                            style: TextButton.styleFrom(
                                visualDensity: VisualDensity.compact),
                          ),
                          TextButton.icon(
                            onPressed: () =>
                                _deleteQuestion(course, course.questions[i]),
                            icon: const Icon(Icons.delete_outline, size: 15),
                            label: const Text('Delete'),
                            style: TextButton.styleFrom(
                              visualDensity: VisualDensity.compact,
                              foregroundColor: AppColors.danger,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
          const SizedBox(height: AppSpacing.sm),
          PrButton(
            'Add question',
            variant: PrButtonVariant.secondary,
            fullWidth: true,
            icon: const Icon(Icons.add, size: 18),
            onPressed: () => _editQuestion(course, null),
          ),
        ],
      );

  Widget _results(Course course) {
    final scheme = Theme.of(context).colorScheme;
    final async = ref.watch(courseResultsProvider(course.id));
    return async.when(
      loading: () => const SkeletonCard(height: 80),
      error: (_, __) => Text('Could not load results.',
          style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
      data: (results) {
        if (results.items.isEmpty) {
          return Text('Nobody has taken this assessment yet.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant));
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            PrCard(
              child: Row(
                children: [
                  _stat('Attempts', '${results.attempts}', scheme),
                  _stat('Pass rate', '${results.passRate}%', scheme),
                  _stat('Average', '${results.averageScore}%', scheme),
                  _stat('Passed', '${results.learnersPassed}', scheme),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            for (final r in results.items)
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                title: Text(r.userName, style: AppTextStyles.bodySm),
                subtitle: r.submittedAt == null
                    ? null
                    : Text(DateFormat('d MMM yyyy · h:mm a').format(r.submittedAt!),
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('${r.score}%',
                        style: AppTextStyles.labelMd
                            .copyWith(fontWeight: FontWeight.w700)),
                    const SizedBox(width: 6),
                    PrBadge(r.status.label, tone: learningStatusTone(r.status)),
                  ],
                ),
              ),
          ],
        );
      },
    );
  }

  Widget _stat(String label, String value, ColorScheme scheme) => Expanded(
        child: Column(
          children: [
            Text(value,
                style: AppTextStyles.headingSm
                    .copyWith(fontWeight: FontWeight.w800)),
            Text(label,
                style: AppTextStyles.labelSm
                    .copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      );

  Widget _sectionLabel(String text, ColorScheme scheme) => Text(
        text.toUpperCase(),
        style: AppTextStyles.labelSm.copyWith(
          fontWeight: FontWeight.w800,
          letterSpacing: 1.2,
          color: scheme.onSurfaceVariant,
        ),
      );
}

class _MaterialTile extends StatelessWidget {
  const _MaterialTile({
    required this.index,
    required this.content,
    required this.viewed,
    required this.resumeSeconds,
    required this.onTap,
    this.onRename,
    this.onDelete,
  });

  final int index;
  final LearningContentItem content;
  final bool viewed;
  final int resumeSeconds;
  final VoidCallback onTap;

  /// Authoring actions. Null for a learner, which is what hides them.
  final VoidCallback? onRename;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final resume = resumeSeconds > 0 && content.type == LearningContentType.video;

    return PrCard(
      accentColor: viewed ? AppColors.success : AppColors.violet500,
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: (viewed ? AppColors.success : AppColors.violet500)
                  .withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Icon(contentIcon(content.type),
                size: 19,
                color: viewed ? AppColors.success : AppColors.violet500),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('$index. ${content.title}',
                    style: AppTextStyles.bodyMd
                        .copyWith(fontWeight: FontWeight.w600),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  resume
                      ? '${content.type.label} · resume at '
                          '${(resumeSeconds ~/ 60).toString().padLeft(2, '0')}:'
                          '${(resumeSeconds % 60).toString().padLeft(2, '0')}'
                      : content.type.label,
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
          if (onRename != null || onDelete != null)
            PopupMenuButton<String>(
              tooltip: 'Material actions',
              icon: Icon(Icons.more_vert, size: 18, color: scheme.onSurfaceVariant),
              onSelected: (value) =>
                  value == 'rename' ? onRename?.call() : onDelete?.call(),
              itemBuilder: (_) => [
                if (onRename != null)
                  const PopupMenuItem(value: 'rename', child: Text('Rename')),
                if (onDelete != null)
                  const PopupMenuItem(value: 'delete', child: Text('Remove')),
              ],
            )
          else if (viewed)
            const Icon(Icons.check_circle, size: 18, color: AppColors.success)
          else
            Icon(Icons.chevron_right, color: scheme.onSurfaceVariant),
        ],
      ),
    );
  }
}

/// Upload a file and attach it to the course.
class _AddMaterialButton extends StatelessWidget {
  const _AddMaterialButton({required this.busy, required this.onPick});

  final bool busy;
  final VoidCallback onPick;

  @override
  Widget build(BuildContext context) => PrButton(
        busy ? 'Uploading…' : 'Add material',
        variant: PrButtonVariant.secondary,
        loading: busy,
        fullWidth: true,
        icon: const Icon(Icons.upload_file_outlined, size: 18),
        onPressed: busy ? null : onPick,
      );
}

/// One past sitting, with a way into its answer review.
class _AttemptRow extends StatelessWidget {
  const _AttemptRow({required this.attempt, required this.onReview});

  final LearningAttempt attempt;
  final VoidCallback onReview;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final passed = attempt.status == LearningStatus.passed;
    final color = passed ? AppColors.success : AppColors.danger;

    return InkWell(
      onTap: onReview,
      borderRadius: BorderRadius.circular(AppRadius.sm),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
        child: Row(
          children: [
            Icon(passed ? Icons.check_circle_outline : Icons.replay, size: 16, color: color),
            const SizedBox(width: AppSpacing.sm),
            Text('${attempt.score}%',
                style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700, color: color)),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Text(
                attempt.submittedAt == null
                    ? 'Submitted'
                    : DateFormat('d MMM yyyy').format(attempt.submittedAt!),
                style: AppTextStyles.labelSm.copyWith(color: muted),
              ),
            ),
            Text('Review', style: AppTextStyles.labelSm.copyWith(color: AppColors.brand500)),
            Icon(Icons.chevron_right, size: 16, color: muted),
          ],
        ),
      ),
    );
  }
}
