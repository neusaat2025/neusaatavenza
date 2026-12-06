/// What the agent found, what you can ask it, and what you can hand it.
///
/// This replaces a launcher. The old screen was four tiles that opened other
/// screens — nothing on it was an insight, and it was identical for a rep, a
/// manager and an owner.
///
/// Three bands, in the order they are needed:
///
///  1. **Needs you** — findings the agent computed unprompted, ranked. The
///     reason to open the screen at all.
///  2. **Ask** — one line into the chat, plus the questions this role actually
///     asks. Typing is the fallback; the suggestions carry the discovery.
///  3. **Capture** — voice note and meeting, here rather than behind a tile.
///     Both are fifteen-second actions and a tile that opens a screen that
///     opens a recorder is two taps too many.
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../../../shared/widgets/skeleton.dart';
import '../../auth/auth_notifier.dart';
import '../tools/agent_tool.dart';
import 'insight.dart';
import 'insight_provider.dart';
import 'insight_runner.dart';

class InsightsScreen extends ConsumerStatefulWidget {
  const InsightsScreen({super.key});

  @override
  ConsumerState<InsightsScreen> createState() => _InsightsScreenState();
}

class _InsightsScreenState extends ConsumerState<InsightsScreen> {
  @override
  void initState() {
    super.initState();
    // Runs the pass when the screen opens, which is what makes the agent
    // proactive without waking the device: findings a rep never thought to ask
    // for are computed and, if they cross the bar, raised as a notification
    // they will still see later.
    //
    // Unawaited: the screen renders from its own provider and must not wait on
    // a notification round trip.
    Future.microtask(() => ref.read(insightRunnerProvider).run());
  }

  @override
  Widget build(BuildContext context) {
    final insights = ref.watch(insightsProvider);
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role ?? 'mr';

    return Scaffold(
      appBar: PrAppBar(
        title: 'Insights',
        // Says where these come from. The whole screen rests on the claim that
        // nothing here left the device, so it is stated rather than implied.
        subtitle: 'Prepared on this device',
        actions: [
          IconButton(
            tooltip: 'Check again',
            onPressed: () => ref.invalidate(insightsProvider),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: RefreshIndicator(
          onRefresh: () async => ref.invalidate(insightsProvider),
          child: ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              _BandLabel(
                title: 'Needs you',
                caption: switch (insights) {
                  AsyncData(:final value) when value.isEmpty => 'Nothing outstanding',
                  AsyncData(:final value) => '${value.length} found from your own records',
                  _ => 'Checking your records',
                },
              ),
              const SizedBox(height: AppSpacing.md),
              _Findings(insights: insights),
              const SizedBox(height: AppSpacing.xl),
              const _BandLabel(title: 'Ask', caption: 'Answered on this device'),
              const SizedBox(height: AppSpacing.md),
              _AskBand(role: role),
              const SizedBox(height: AppSpacing.xl),
              const _BandLabel(title: 'Capture', caption: 'Recording stays on this device'),
              const SizedBox(height: AppSpacing.md),
              const _CaptureBand(),
            ],
          ),
        ),
      ),
    );
  }
}

class _BandLabel extends StatelessWidget {
  const _BandLabel({required this.title, required this.caption});

  final String title;
  final String caption;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.baseline,
      textBaseline: TextBaseline.alphabetic,
      children: [
        Text(title, style: AppTextStyles.headingSm),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: Text(
            caption,
            style: AppTextStyles.labelSm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ),
      ],
    );
  }
}

class _Findings extends StatelessWidget {
  const _Findings({required this.insights});

  final AsyncValue<List<Insight>> insights;

  @override
  Widget build(BuildContext context) {
    return insights.when(
      loading: () => const Column(
        children: [SkeletonCard(height: 72), SizedBox(height: 8), SkeletonCard(height: 72)],
      ),
      // Rules read the device's own database. A failure here is a cache
      // problem, not an AI problem, and saying "AI unavailable" would send a
      // rep to look in the wrong place.
      error: (_, __) => const _Quiet(
        icon: Icons.sync_problem,
        message: 'Your records could not be read on this device.',
      ),
      data: (found) {
        if (found.isEmpty) {
          // A quiet day is the commonest healthy outcome and must not look like
          // a failure or an empty feature.
          return const _Quiet(
            icon: Icons.check_circle_outline,
            message: 'Nothing needs you right now. Everything is logged, sent and covered.',
          );
        }
        return Column(children: [for (final insight in found) _FindingCard(insight: insight)]);
      },
    );
  }
}

class _Quiet extends StatelessWidget {
  const _Quiet({required this.icon, required this.message});

  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Row(
        children: [
          Icon(icon, size: 20, color: scheme.onSurfaceVariant),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(message,
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          ),
        ],
      ),
    );
  }
}

/// One finding, with the rows it came from.
class _FindingCard extends StatelessWidget {
  const _FindingCard({required this.insight});

  final Insight insight;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final route = insight.route;
    // At most three rows on the card. The evidence is there to let a rep check
    // the claim at a glance, not to reproduce the list — the route does that.
    final shown = insight.evidence.take(3).toList();

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: route == null ? null : () => context.go(route),
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Severity as form, not only as words, so what needs attention
              // reads before anything is actually read.
              Container(
                width: 4,
                height: 44,
                margin: const EdgeInsets.only(right: AppSpacing.md, top: 2),
                decoration: BoxDecoration(
                  color: _toneFor(insight.severity),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(insight.title,
                        style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(insight.detail,
                        style: AppTextStyles.bodySm
                            .copyWith(color: scheme.onSurfaceVariant)),
                    if (shown.isNotEmpty) ...[
                      const SizedBox(height: AppSpacing.sm),
                      for (final row in shown) _EvidenceRow(row: row),
                      if (insight.evidence.length > shown.length)
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Text(
                            '+${insight.evidence.length - shown.length} more',
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant),
                          ),
                        ),
                    ],
                  ],
                ),
              ),
              if (route != null)
                Icon(Icons.chevron_right, color: scheme.onSurfaceVariant),
            ],
          ),
        ),
      ),
    );
  }

  static Color _toneFor(InsightSeverity severity) => switch (severity) {
        InsightSeverity.critical => AppColors.danger,
        InsightSeverity.high => AppColors.warning,
        InsightSeverity.normal => AppColors.brand500,
        InsightSeverity.low => AppColors.medicalGreen,
      };
}

class _EvidenceRow extends StatelessWidget {
  const _EvidenceRow({required this.row});

  final ToolRow row;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final subtitle = row.subtitle;

    return Padding(
      padding: const EdgeInsets.only(bottom: 2),
      child: Row(
        children: [
          Expanded(
            child: Text(
              subtitle == null || subtitle.isEmpty ? row.title : '${row.title} · $subtitle',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
          if (row.trailing != null)
            Text(row.trailing!,
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _AskBand extends StatelessWidget {
  const _AskBand({required this.role});

  final String role;

  /// Questions the deterministic router answers instantly.
  ///
  /// Chosen from what Tier 0 can serve without a model, so tapping one always
  /// works — even with no model installed, on a hot phone, offline. A suggested
  /// question that needs the model would fail for exactly the rep who has not
  /// set one up, which is the rep most in need of a way in.
  static const _repQuestions = [
    'Which doctors have I not visited this month?',
    'How many visits did I make today?',
    'Do I have samples left?',
  ];

  static const _managerQuestions = [
    'How many visits did I make today?',
    'Is everything synced?',
    'What is my plan today?',
  ];

  List<String> get _questions =>
      switch (role.toLowerCase()) { 'mr' || 'rep' => _repQuestions, _ => _managerQuestions };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Card(
          margin: EdgeInsets.zero,
          clipBehavior: Clip.antiAlias,
          child: ListTile(
            leading: const Icon(Icons.forum_outlined, color: AppColors.brand500),
            title: const Text('Ask your agent'),
            subtitle: Text('Visits, coverage, samples, plan, expenses',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.go('/agent'),
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.xs,
          children: [
            for (final question in _questions)
              ActionChip(
                label: Text(question, style: AppTextStyles.labelSm),
                onPressed: () => context.go('/agent'),
              ),
          ],
        ),
      ],
    );
  }
}

class _CaptureBand extends StatelessWidget {
  const _CaptureBand();

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: _CaptureAction(
            icon: Icons.mic_none,
            label: 'Voice note',
            caption: 'After a call',
            onTap: () => context.push('/ai/voice-note'),
          ),
        ),
        const SizedBox(width: AppSpacing.md),
        Expanded(
          child: _CaptureAction(
            icon: Icons.groups_outlined,
            label: 'Record meeting',
            caption: 'Standup or session',
            onTap: () => context.push('/ai/meetings/new'),
          ),
        ),
      ],
    );
  }
}

class _CaptureAction extends StatelessWidget {
  const _CaptureAction({
    required this.icon,
    required this.label,
    required this.caption,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final String caption;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, color: AppColors.brand500),
              const SizedBox(height: AppSpacing.sm),
              Text(label, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
              Text(caption,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}
