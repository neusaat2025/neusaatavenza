/// Today, in one place.
///
/// The daily brief had no screen. The AI hub offered a tile called
/// "Daily brief · Review today's priorities" which called `context.go('/dashboard')`
/// — it dropped a rep on the dashboard and left them to find a card.
///
/// The important design decision here is what the screen is *for*. A screen
/// that only renders a generated paragraph is worth nothing on the days the
/// model does not run, which on this hardware is many of them. So the priorities
/// come first and come from the device's own data — the same computed signals
/// the agent uses — and the generated brief sits above them as commentary when
/// it exists.
///
/// That inverts the usual arrangement, deliberately: **the part that always
/// works is the part that carries the screen**, and the AI is an enhancement
/// that can be absent without leaving a hole.
///
/// Every priority is tappable. A brief that tells a rep they have ten pending
/// DCRs and then makes them go and find the DCR screen has done half a job.
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/api/dashboard_api.dart';
import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/empty_state.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../../../shared/widgets/skeleton.dart';
import '../../agent/agent_models.dart';
import '../../agent/local_role_agent.dart';
import '../ai_unavailable.dart';
import '../model_manager/model_manager.dart';
import 'daily_brief_service.dart';

class DailyBriefScreen extends ConsumerStatefulWidget {
  const DailyBriefScreen({super.key});

  @override
  ConsumerState<DailyBriefScreen> createState() => _DailyBriefScreenState();
}

class _DailyBriefScreenState extends ConsumerState<DailyBriefScreen> {
  bool _generating = false;
  String? _failure;

  Future<void> _generate() async {
    if (_generating) return;
    setState(() { _generating = true; _failure = null; });
    try {
      // Awaited rather than read: before the manager resolves, `valueOrNull` is
      // null and this would report no model on a device that has one.
      final hasModel = (await ref.read(modelManagerProvider.future)).hasAnyModel;
      if (!hasModel) {
        setState(() => _failure = "Avenza AI isn't downloaded on this phone yet.");
        return;
      }

      // Built from the same dashboard summary the card on the dashboard uses,
      // so the two cannot describe different days.
      final summary = await ref.read(dashboardSummaryProvider.future);
      final input = DailyBriefInput(
        yesterdayVisits: summary.visitsToday,
        pendingDcrs: summary.pendingDcrs,
        pendingExpenses: 0,
        monthlyTargetPct: 0,
        upcomingVisitsToday:
            summary.recentActivity.map((entry) => entry.title).take(5).toList(),
        unacknowledgedAlerts: summary.alerts.map((entry) => entry.message).toList(),
      );
      await ref.read(dailyBriefServiceProvider).generate(input, force: true);
      ref.invalidate(dailyBriefLatestProvider);
    } catch (error) {
      if (mounted) setState(() => _failure = agentErrorText(error));
    } finally {
      if (mounted) setState(() => _generating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final brief = ref.watch(dailyBriefLatestProvider);
    final priorities = ref.watch(agentResponsibilitiesProvider);

    return Scaffold(
      appBar: PrAppBar(
        title: 'Today',
        subtitle: DateFormat('EEEE, d MMMM').format(DateTime.now()),
        actions: [
          IconButton(
            tooltip: 'Regenerate brief',
            onPressed: _generating ? null : _generate,
            icon: _generating
                ? const SizedBox(
                    width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            _BriefSection(
              brief: brief,
              failure: _failure,
              generating: _generating,
              onGenerate: _generate,
            ),
            const SizedBox(height: AppSpacing.xl),
            const Text('What needs you today', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.xs),
            Text(
              // Says where these came from, because the section above may be
              // model-written and this one never is. A rep should be able to
              // tell which half to double-check.
              'From your own records on this device.',
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.md),
            _Priorities(priorities: priorities),
          ],
        ),
      ),
    );
  }
}

/// The generated half — present when it is, absent honestly when it is not.
class _BriefSection extends StatelessWidget {
  const _BriefSection({
    required this.brief,
    required this.failure,
    required this.generating,
    required this.onGenerate,
  });

  final AsyncValue<DailyBrief?> brief;
  final String? failure;
  final bool generating;
  final VoidCallback onGenerate;

  @override
  Widget build(BuildContext context) {
    if (generating) return const SkeletonCard(height: 120);
    if (failure != null) return AiUnavailable(message: failure, onRetry: onGenerate);

    return brief.when(
      loading: () => const SkeletonCard(height: 120),
      error: (_, __) => AiUnavailable(onRetry: onGenerate),
      data: (value) {
        if (value == null) {
          return _NoBriefYet(onGenerate: onGenerate);
        }
        return _BriefCard(brief: value, onRegenerate: onGenerate);
      },
    );
  }
}

class _NoBriefYet extends StatelessWidget {
  const _NoBriefYet({required this.onGenerate});

  final VoidCallback onGenerate;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('No brief for today yet', style: AppTextStyles.headingSm),
          const SizedBox(height: AppSpacing.xs),
          Text(
            // Points at what is already useful below, so the screen is not a
            // dead end while the model is absent or busy.
            'Your priorities are below either way. A brief adds a short summary '
            'of yesterday and what it means for today.',
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.md),
          FilledButton.icon(
            onPressed: onGenerate,
            icon: const Icon(Icons.auto_awesome, size: 18),
            label: const Text('Write my brief'),
          ),
        ],
      ),
    );
  }
}

class _BriefCard extends StatelessWidget {
  const _BriefCard({required this.brief, required this.onRegenerate});

  final DailyBrief brief;
  final VoidCallback onRegenerate;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (brief.greeting.isNotEmpty)
            Text(brief.greeting,
                style: const TextStyle(
                    color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700)),
          if (brief.todaySummary.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(brief.todaySummary,
                style: const TextStyle(color: Colors.white, height: 1.4)),
          ],
          if (brief.urgentItem case final urgent? when urgent.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(Icons.priority_high, color: Colors.white, size: 18),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(urgent,
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
                ),
              ],
            ),
          ],
          for (final highlight in brief.highlights) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(_iconFor(highlight.type), color: Colors.white70, size: 16),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(highlight.text,
                      style: const TextStyle(color: Colors.white70)),
                ),
              ],
            ),
          ],
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(
                child: Text(
                  // Where it came from and when. A brief written this morning
                  // and a brief written on Monday read identically otherwise.
                  '${brief.isOnDevice ? 'Written on this device' : 'Generated'} · '
                  '${DateFormat('h:mm a').format(brief.generatedAt)}'
                  '${brief.isFresh ? '' : ' · may be out of date'}',
                  style: const TextStyle(color: Colors.white70, fontSize: 11),
                ),
              ),
              TextButton(
                onPressed: onRegenerate,
                style: TextButton.styleFrom(foregroundColor: Colors.white),
                child: const Text('Rewrite'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  static IconData _iconFor(String type) => switch (type) {
        'win' => Icons.trending_up,
        'warning' => Icons.warning_amber_rounded,
        _ => Icons.check_circle_outline,
      };
}

/// The half that always works.
class _Priorities extends StatelessWidget {
  const _Priorities({required this.priorities});

  final AsyncValue<List<AgentResponsibility>> priorities;

  @override
  Widget build(BuildContext context) {
    return priorities.when(
      loading: () => const Column(
        children: [SkeletonCard(height: 64), SizedBox(height: 8), SkeletonCard(height: 64)],
      ),
      error: (_, __) => const EmptyStateView(
        icon: Icons.error_outline,
        title: 'Priorities unavailable',
        description: 'Your records could not be read on this device.',
      ),
      data: (items) {
        if (items.isEmpty) {
          return const EmptyStateView(
            icon: Icons.check_circle_outline,
            title: 'Nothing outstanding',
            description: 'No overdue calls, pending reports or unsent work today.',
          );
        }
        return Column(
          children: [for (final item in items) _PriorityTile(item: item)],
        );
      },
    );
  }
}

class _PriorityTile extends StatelessWidget {
  const _PriorityTile({required this.item});

  final AgentResponsibility item;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final route = item.route;

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      clipBehavior: Clip.antiAlias,
      child: ListTile(
        leading: Container(
          width: 4,
          height: 40,
          decoration: BoxDecoration(
            color: _toneFor(item.priority),
            borderRadius: BorderRadius.circular(2),
          ),
        ),
        title: Text(item.title, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
        subtitle: Text(item.detail,
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
        // Tappable when there is somewhere to go. Telling a rep they have ten
        // pending DCRs and then making them find the DCR screen is half a job.
        trailing: route == null ? null : const Icon(Icons.chevron_right),
        onTap: route == null ? null : () => context.go(route),
      ),
    );
  }

  static Color _toneFor(AgentPriority priority) => switch (priority) {
        AgentPriority.urgent => AppColors.danger,
        AgentPriority.high => AppColors.warning,
        AgentPriority.normal => AppColors.brand500,
        AgentPriority.low => AppColors.medicalGreen,
      };
}
