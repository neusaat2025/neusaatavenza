import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/elearning_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'course_detail_screen.dart';
import 'new_course_sheet.dart';
import 'learning_progress_store.dart';

/// The filter chips above the library. `not_started`/`in_progress` collapse
/// into "To do" because the API only ever reports `in_progress` for an
/// abandoned attempt, which the mobile flow cannot produce.
enum CourseFilter { all, todo, passed, retry, published, draft }

/// Public so the role split can be tested directly: which chips each role
/// sees is a permissions decision, not a styling one.
extension CourseFilterX on CourseFilter {
  String get label => switch (this) {
        CourseFilter.all => 'All',
        CourseFilter.todo => 'To do',
        CourseFilter.passed => 'Passed',
        CourseFilter.retry => 'Retry',
        CourseFilter.published => 'Published',
        CourseFilter.draft => 'Drafts',
      };

  bool matches(Course c) => switch (this) {
        CourseFilter.all => true,
        CourseFilter.todo => !c.hasAttempted,
        CourseFilter.passed => c.isPassed,
        CourseFilter.retry => c.myStatus == LearningStatus.failed,
        CourseFilter.published => c.isPublished,
        CourseFilter.draft => !c.isPublished,
      };

  /// Learner filters describe *my* progress; admin filters describe publish
  /// state. Web makes the same split, and for the same reason: an admin
  /// browsing the catalogue has no personal progress to filter by, and a rep
  /// cannot see drafts at all.
  static List<CourseFilter> forRole({required bool canManage}) => canManage
      ? const [CourseFilter.all, CourseFilter.published, CourseFilter.draft]
      : const [CourseFilter.all, CourseFilter.todo, CourseFilter.passed, CourseFilter.retry];
}

class ELearningScreen extends ConsumerStatefulWidget {
  const ELearningScreen({super.key});

  @override
  ConsumerState<ELearningScreen> createState() => _ELearningScreenState();
}

class _ELearningScreenState extends ConsumerState<ELearningScreen> {
  String _search = '';
  CourseFilter _filter = CourseFilter.all;

  Future<void> _createCourse() async {
    final created = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const NewCourseSheet(),
    );
    if (created == true && mounted) {
      ref.invalidate(coursesProvider);
      showAppSnack(context, 'Course created — add content and questions to publish it');
    }
  }

  /// Course authoring is admin work, exactly as on web. The API gates every
  /// write behind `requireRole(ADMIN)`, so hiding the affordance keeps a rep
  /// from discovering their permissions via a 403.
  ///
  /// This used to read `user.isManager`, which is a different question: a
  /// manager without `elearning: write` was shown the admin surface and would
  /// have been refused by the server. Web gates the same screen on
  /// `can("elearning", "write")`, so the two platforms now ask the same thing.
  bool get _isAdmin =>
      (ref.read(permissionsProvider).valueOrNull ?? const PermissionState())
          .can('elearning', AccessLevel.write);

  List<Course> _visible(List<Course> all) {
    final q = _search.trim().toLowerCase();
    return all.where((c) {
      if (!_filter.matches(c)) return false;
      if (q.isEmpty) return true;
      return c.title.toLowerCase().contains(q) ||
          (c.description ?? '').toLowerCase().contains(q) ||
          formatPeriodLabel(c.periodLabel).toLowerCase().contains(q);
    }).toList();
  }

  void _openCourse(String id) {
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => CourseDetailScreen(courseId: id),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(coursesProvider);

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: _isAdmin
          ? FloatingActionButton.extended(
              onPressed: _createCourse,
              icon: const Icon(Icons.add),
              label: const Text('New course'),
            )
          : null,
      body: PrRefreshIndicator(
        onRefresh: () async => ref.invalidate(coursesProvider),
        child: async.when(
          loading: () => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: const [
              SkeletonCard(height: 118),
              SizedBox(height: AppSpacing.md),
              SkeletonCard(height: 120),
              SkeletonCard(height: 120),
            ],
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load your courses",
                description: 'Pull down to try again.',
                action: OutlinedButton(
                  onPressed: () => ref.invalidate(coursesProvider),
                  child: const Text('Retry'),
                ),
              ),
            ],
          ),
          data: (all) => _body(all),
        ),
      ),
    );
  }

  Widget _body(List<Course> all) {
    final scheme = Theme.of(context).colorScheme;
    final items = _visible(all);
    final resume = _resumeCandidate(all);

    return ListView(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
      children: [
        _kpis(all),
        const SizedBox(height: AppSpacing.md),
        if (resume != null) ...[
          _ContinueCard(course: resume, onTap: () => _openCourse(resume.id)),
          const SizedBox(height: AppSpacing.md),
        ],
        TextField(
          decoration: InputDecoration(
            hintText: 'Search courses…',
            prefixIcon: const Icon(Icons.search),
            isDense: true,
            suffixIcon: _search.isEmpty
                ? null
                : IconButton(
                    icon: const Icon(Icons.close, size: 18),
                    onPressed: () => setState(() => _search = ''),
                  ),
          ),
          onChanged: (v) => setState(() => _search = v),
        ),
        const SizedBox(height: AppSpacing.sm),
        SizedBox(
          height: 36,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              for (final f in CourseFilterX.forRole(canManage: _isAdmin))
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    label: Text(f.label),
                    selected: _filter == f,
                    showCheckmark: false,
                    selectedColor: AppColors.violet500,
                    labelStyle: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w600,
                      color: _filter == f ? Colors.white : null,
                    ),
                    onSelected: (_) => setState(() => _filter = f),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        if (items.isEmpty)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.lg),
            child: EmptyStateView(
              icon: Icons.school_outlined,
              title: all.isEmpty ? 'No courses yet' : 'Nothing matches',
              description: all.isEmpty
                  ? (_isAdmin
                      ? 'Create a course on the web dashboard, then publish it here.'
                      : 'No training has been published for you yet.')
                  : 'Try a different search or filter.',
              action: all.isEmpty || (_search.isEmpty && _filter == CourseFilter.all)
                  ? null
                  : OutlinedButton(
                      onPressed: () => setState(() {
                        _search = '';
                        _filter = CourseFilter.all;
                      }),
                      child: const Text('Clear filters'),
                    ),
            ),
          )
        else ...[
          Text('${items.length} course${items.length == 1 ? '' : 's'}',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant)),
          const SizedBox(height: 6),
          for (var i = 0; i < items.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: _CourseCard(
                course: items[i],
                isAdmin: _isAdmin,
                onTap: () => _openCourse(items[i].id),
              ).animate(delay: (i.clamp(0, 12) * 35).ms).fadeIn(duration: 220.ms),
            ),
        ],
      ],
    );
  }

  /// The course to surface in Continue learning: the most recently opened one
  /// that is not yet passed. Falls back to nothing rather than guessing.
  Course? _resumeCandidate(List<Course> all) {
    if (_isAdmin) return null;
    Course? best;
    DateTime? bestAt;
    for (final c in all) {
      if (c.isPassed) continue;
      final at = ref.watch(learningProgressProvider(c.id)).lastOpenedAt;
      if (at == null) continue;
      if (bestAt == null || at.isAfter(bestAt)) {
        best = c;
        bestAt = at;
      }
    }
    return best;
  }

  Widget _kpis(List<Course> all) {
    final passed = all.where((c) => c.isPassed).length;
    final retry = all.where((c) => c.myStatus == LearningStatus.failed).length;
    final todo = all.where((c) => !c.hasAttempted).length;
    final published = all.where((c) => c.isPublished).length;

    return SizedBox(
      height: 118,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: _isAdmin
            ? [
                PrKpiCard(
                    label: 'Courses',
                    value: '${all.length}',
                    icon: Icons.school_outlined,
                    color: AppColors.violet500),
                const SizedBox(width: AppSpacing.sm),
                PrKpiCard(
                    label: 'Published',
                    value: '$published',
                    icon: Icons.public,
                    color: AppColors.success),
                const SizedBox(width: AppSpacing.sm),
                PrKpiCard(
                    label: 'Drafts',
                    value: '${all.length - published}',
                    icon: Icons.edit_note_outlined,
                    color: AppColors.warning),
              ]
            : [
                PrKpiCard(
                    label: 'Assigned',
                    value: '${all.length}',
                    icon: Icons.school_outlined,
                    color: AppColors.violet500),
                const SizedBox(width: AppSpacing.sm),
                PrKpiCard(
                    label: 'Passed',
                    value: '$passed',
                    icon: Icons.workspace_premium_outlined,
                    color: AppColors.success),
                const SizedBox(width: AppSpacing.sm),
                PrKpiCard(
                    label: 'To do',
                    value: '$todo',
                    icon: Icons.pending_actions_outlined,
                    color: AppColors.info),
                const SizedBox(width: AppSpacing.sm),
                PrKpiCard(
                    label: 'Retry',
                    value: '$retry',
                    icon: Icons.replay,
                    color: retry > 0 ? AppColors.warning : AppColors.success),
              ],
      ),
    );
  }
}

/// Picks up where the learner stopped — the mobile equivalent of web's
/// "click back into the course you had open".
class _ContinueCard extends ConsumerWidget {
  const _ContinueCard({required this.course, required this.onTap});
  final Course course;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final progress = ref.watch(learningProgressProvider(course.id));
    final total = course.materialCount;
    final read = progress.viewedContentIds.length.clamp(0, total);

    return PrCard(
      accentColor: AppColors.brand500,
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: AppColors.brand500.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: const Icon(Icons.play_arrow_rounded,
                size: 24, color: AppColors.brand500),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('CONTINUE LEARNING',
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w800,
                      letterSpacing: 1.1,
                      color: AppColors.brand500,
                    )),
                const SizedBox(height: 2),
                Text(course.title,
                    style: AppTextStyles.bodyMd
                        .copyWith(fontWeight: FontWeight.w600),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
                if (total > 0) ...[
                  const SizedBox(height: 6),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                      value: read / total,
                      minHeight: 4,
                      backgroundColor: Theme.of(context).dividerColor,
                      color: AppColors.brand500,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _CourseCard extends ConsumerWidget {
  const _CourseCard({
    required this.course,
    required this.isAdmin,
    required this.onTap,
  });

  final Course course;
  final bool isAdmin;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final progress = ref.watch(learningProgressProvider(course.id));
    final total = course.materialCount;
    final read = progress.viewedContentIds.length.clamp(0, total);

    return PrCard(
      accentColor: isAdmin
          ? (course.isPublished ? AppColors.success : AppColors.warning)
          : learningStatusColor(course.myStatus),
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              PrBadge(course.periodDisplay, tone: PrBadgeTone.info),
              const Spacer(),
              if (isAdmin)
                PrBadge(course.isPublished ? 'Published' : 'Draft',
                    tone: course.isPublished
                        ? PrBadgeTone.success
                        : PrBadgeTone.neutral)
              else
                PrBadge(course.myStatus.label,
                    tone: learningStatusTone(course.myStatus)),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(course.title,
              style: AppTextStyles.headingSm,
              maxLines: 2,
              overflow: TextOverflow.ellipsis),
          if ((course.description ?? '').isNotEmpty) ...[
            const SizedBox(height: 3),
            Text(course.description!,
                style: AppTextStyles.bodySm
                    .copyWith(color: scheme.onSurfaceVariant),
                maxLines: 2,
                overflow: TextOverflow.ellipsis),
          ],
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Icon(Icons.menu_book_outlined, size: 14, color: scheme.onSurfaceVariant),
              const SizedBox(width: 4),
              Text('$total material${total == 1 ? '' : 's'}',
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant)),
              const SizedBox(width: AppSpacing.md),
              Icon(Icons.quiz_outlined, size: 14, color: scheme.onSurfaceVariant),
              const SizedBox(width: 4),
              Text('${course.quizLength} question${course.quizLength == 1 ? '' : 's'}',
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            course.myScore != null
                ? 'Pass mark ${course.passScore}% · your score ${course.myScore}%'
                : 'Pass mark ${course.passScore}%',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
          ),
          if (!isAdmin && total > 0 && read > 0) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                      value: read / total,
                      minHeight: 4,
                      backgroundColor: Theme.of(context).dividerColor,
                      color: read == total ? AppColors.success : AppColors.violet500,
                    ),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Text('$read/$total read',
                    style: AppTextStyles.labelSm
                        .copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
