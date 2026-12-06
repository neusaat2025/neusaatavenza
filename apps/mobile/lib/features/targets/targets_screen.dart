import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/skeleton.dart';

class TargetPacing {
  const TargetPacing({
    required this.month,
    required this.target,
    required this.actual,
    required this.pacing,
  });
  final String month;
  final Map<String, dynamic>? target;
  final Map<String, dynamic> actual;
  final Map<String, dynamic> pacing;

  factory TargetPacing.fromJson(Map<String, dynamic> j) => TargetPacing(
        month: j['month'] as String,
        target: (j['target'] as Map?)?.cast<String, dynamic>(),
        actual: (j['actual'] as Map).cast<String, dynamic>(),
        pacing: (j['pacing'] as Map).cast<String, dynamic>(),
      );
}

class TargetApi {
  TargetApi(this._dio);
  final Dio _dio;
  Future<TargetPacing> me({String? month}) async {
    final r = await _dio.get<Map<String, dynamic>>(
      '/targets/me',
      queryParameters: month != null ? {'month': month} : null,
    );
    return TargetPacing.fromJson(r.data ?? const {});
  }
}

final targetApiProvider = Provider<TargetApi>((ref) => TargetApi(ref.watch(apiClientProvider)));
final myTargetProvider = FutureProvider<TargetPacing>((ref) => ref.watch(targetApiProvider).me());

class TargetsScreen extends ConsumerWidget {
  const TargetsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(myTargetProvider);
    return Scaffold(
      // Title bar comes from AppShell for module routes.
      body: async.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [
            SkeletonBox(height: 56), SizedBox(height: AppSpacing.md),
            SkeletonBox(height: 56), SizedBox(height: AppSpacing.md),
            SkeletonBox(height: 56), SizedBox(height: AppSpacing.md),
            SkeletonBox(height: 56),
          ]),
        ),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Could not load', description: e.toString()),
        data: (t) {
          if (t.target == null) {
            return EmptyStateView(
              icon: Icons.track_changes_outlined,
              title: 'No target set',
              description: 'No target has been set for ${t.month}.',
            );
          }
          return ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              Text('Day ${t.pacing['daysElapsed']} / ${t.pacing['daysTotal']}',
                  style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: 12),
              _row(context, 'Visits', t.actual['visits'] as int, t.target!['visitTarget'] as int,
                  pacing: t.pacing['visits'] as String),
              _row(context, 'Category A', t.actual['tierAVisits'] as int, t.target!['tierATarget'] as int),
              _row(context, 'DCRs approved', t.actual['dcrs'] as int, t.target!['dcrTarget'] as int,
                  pacing: t.pacing['dcrs'] as String),
              _row(context, 'Expenses', (t.actual['expenseAmount'] as num).toInt(),
                  t.target!['expenseBudget'] as int),
            ],
          );
        },
      ),
    );
  }

  Widget _row(BuildContext context, String label, int actual, int target, {String? pacing}) {
    final pct = target == 0 ? 0.0 : (actual / target).clamp(0.0, 1.0);
    final pacingTone = pacing == 'ahead'
        ? PrBadgeTone.success
        : pacing == 'behind'
            ? PrBadgeTone.danger
            : PrBadgeTone.brand;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(label, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
              Row(children: [
                Text('$actual / $target',
                    style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                if (pacing != null) ...[
                  const SizedBox(width: AppSpacing.sm),
                  PrBadge(pacing, tone: pacingTone),
                ]
              ]),
            ],
          ),
          const SizedBox(height: 4),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(
              value: pct,
              minHeight: 6,
              backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
              valueColor: const AlwaysStoppedAnimation(AppColors.brand500),
            ),
          ),
        ],
      ),
    );
  }
}
