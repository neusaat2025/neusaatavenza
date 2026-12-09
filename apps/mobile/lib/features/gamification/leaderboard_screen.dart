import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/smart_empty_states.dart';
import 'leaderboard_models.dart';

enum LbPeriod { week, month, quarter }

extension on LbPeriod {
  String get query => name;
}

final _periodProvider = StateProvider<LbPeriod>((_) => LbPeriod.week);

final _leaderboardProvider =
    FutureProvider.family<List<LeaderboardEntry>, LbPeriod>((ref, period) async {
  final dio = ref.watch(apiClientProvider);
  final r = await dio.get<dynamic>('/gamification/leaderboard',
      queryParameters: {'period': period.query});
  final data = r.data is Map ? r.data['entries'] : r.data;
  if (data is! List) throw StateError('Invalid leaderboard response');
  return data.whereType<Map>().map((item) => LeaderboardEntry.fromJson(Map<String, dynamic>.from(item))).toList();
});

class LeaderboardScreen extends ConsumerWidget {
  const LeaderboardScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(_periodProvider);
    final async = ref.watch(_leaderboardProvider(period));

    return Scaffold(
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: SegmentedButton<LbPeriod>(
              segments: const [
                ButtonSegment(value: LbPeriod.week, label: Text('Week')),
                ButtonSegment(value: LbPeriod.month, label: Text('Month')),
                ButtonSegment(value: LbPeriod.quarter, label: Text('Quarter')),
              ],
              selected: {period},
              onSelectionChanged: (s) => ref.read(_periodProvider.notifier).state = s.first,
            ),
          ),
          Expanded(
            child: async.when(
              loading: () => ListView.builder(
                itemCount: 6,
                itemBuilder: (_, __) => const Padding(
                  padding: EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 6),
                  child: SkeletonBox(height: 64),
                ),
              ),
              error: (e, _) => Center(child: Text('Failed: $e')),
              data: (rows) {
                if (rows.isEmpty) return SmartEmptyStates.leaderboardEmpty();
                return ListView(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                  children: [
                    if (rows.isNotEmpty) _WeeklyWinnerCard(top: rows.first),
                    const SizedBox(height: AppSpacing.md),
                    for (var i = 0; i < rows.length; i++)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 4),
                        child: _LbRow(entry: rows[i]).animate().fadeIn(delay: (i * 40).ms).slideY(begin: 0.15),
                      ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _WeeklyWinnerCard extends StatelessWidget {
  const _WeeklyWinnerCard({required this.top});
  final LeaderboardEntry top;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.xl),
      ),
      child: Row(
        children: [
          const Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 44)
              .animate(onPlay: (c) => c.repeat(reverse: true))
              .scaleXY(begin: 1, end: 1.1, duration: 1200.ms, curve: Curves.easeInOut),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('This week\u2019s champion',
                    style: AppTextStyles.labelMd.copyWith(color: Colors.white70)),
                Text(top.name,
                    style: AppTextStyles.titleLg.copyWith(color: Colors.white, fontWeight: FontWeight.w800)),
                Text('${top.points} pts',
                    style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _LbRow extends StatelessWidget {
  const _LbRow({required this.entry});
  final LeaderboardEntry entry;

  @override
  Widget build(BuildContext context) {
    final delta = entry.delta;
    final theme = Theme.of(context);
    final color = entry.isCurrentUser ? theme.colorScheme.primaryContainer : theme.cardColor;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
      decoration: BoxDecoration(
        color: color,
        border: entry.isCurrentUser
            ? Border.all(color: AppColors.brand500)
            : null,
        borderRadius: BorderRadius.circular(AppRadius.md),
        boxShadow: entry.isCurrentUser ? null : AppElevation.level1(theme.brightness),
      ),
      child: Row(
        children: [
          SizedBox(
            width: 32,
            child: Text('#${entry.rank}',
                style: AppTextStyles.headingMd.copyWith(fontWeight: FontWeight.w800, fontSize: 15)),
          ),
          const SizedBox(width: AppSpacing.sm),
          CircleAvatar(
            radius: 18,
            backgroundColor: AppColors.brand50,
            child: Text(_initials(entry.name),
                style: AppTextStyles.headingSm.copyWith(fontWeight: FontWeight.w700, color: AppColors.brand500)),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(entry.name, style: AppTextStyles.headingSm),
                    if (entry.personalBest) ...[
                      const SizedBox(width: 6),
                      const Icon(Icons.stars_rounded, size: 14, color: AppColors.warning),
                    ],
                  ],
                ),
                Text('${entry.points} pts',
                    style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              ],
            ),
          ),
          if (delta != null && delta != 0) _DeltaChip(delta: delta),
        ],
      ),
    );
  }

  String _initials(String s) {
    final parts = s.trim().split(RegExp(r'\s+'));
    if (parts.isEmpty || parts.first.isEmpty) return '?';
    if (parts.length == 1) return parts.first[0].toUpperCase();
    return (parts.first[0] + parts.last[0]).toUpperCase();
  }
}

class _DeltaChip extends StatelessWidget {
  const _DeltaChip({required this.delta});
  final int delta;
  @override
  Widget build(BuildContext context) {
    final up = delta > 0;
    final color = up ? AppColors.success : AppColors.danger;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(99),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(up ? Icons.arrow_upward : Icons.arrow_downward, size: 12, color: color),
          const SizedBox(width: 2),
          Text(delta.abs().toString(),
              style: AppTextStyles.labelMd.copyWith(color: color, fontWeight: FontWeight.w700)),
        ],
      ),
    ).animate().slideX(begin: 0.5, duration: 250.ms).fadeIn();
  }
}
