import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';

class RepRoi {
  const RepRoi({
    required this.userId,
    required this.name,
    required this.tierAVisits,
    required this.tierBVisits,
    required this.tierCVisits,
    required this.costIndex,
  });
  final String userId;
  final String name;
  final int tierAVisits;
  final int tierBVisits;
  final int tierCVisits;
  final double costIndex;

  /// ROI = (A×3 + B×1.5) / costIndex.
  double get roi {
    if (costIndex <= 0) return 0;
    return (tierAVisits * 3 + tierBVisits * 1.5) / costIndex;
  }

  factory RepRoi.fromJson(Map<String, dynamic> j) => RepRoi(
        userId: j['userId'] as String,
        name: j['name'] as String? ?? '',
        tierAVisits: (j['tierAVisits'] as num?)?.toInt() ?? 0,
        tierBVisits: (j['tierBVisits'] as num?)?.toInt() ?? 0,
        tierCVisits: (j['tierCVisits'] as num?)?.toInt() ?? 0,
        costIndex: (j['costIndex'] as num?)?.toDouble() ?? 1,
      );
}

final _repRoiProvider = FutureProvider<List<RepRoi>>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final r = await dio.get<dynamic>('/analytics/rep-roi');
  final list = r.data is Map ? r.data['reps'] : r.data;
  if (list is! List) throw StateError('Invalid rep ROI response');
  return list.whereType<Map>().map((item) => RepRoi.fromJson(Map<String, dynamic>.from(item))).toList();
});

class RepRoiScreen extends ConsumerWidget {
  const RepRoiScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(_repRoiProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Rep ROI')),
      body: async.when(
        loading: () => const Padding(padding: EdgeInsets.all(AppSpacing.lg), child: SkeletonBox(height: 320)),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Failed to load', description: e.toString()),
        data: (rows) {
          if (rows.isEmpty) {
            return const EmptyStateView(
              icon: Icons.insights_outlined,
              title: 'No ROI data',
              description: 'No data for the current period.',
            );
          }
          rows.sort((a, b) => b.roi.compareTo(a.roi));
          return ListView.separated(
            padding: const EdgeInsets.all(AppSpacing.lg),
            itemCount: rows.length,
            separatorBuilder: (_, __) => const SizedBox(height: 8),
            itemBuilder: (_, i) => _RoiRow(r: rows[i]),
          );
        },
      ),
    );
  }
}

class _RoiRow extends StatelessWidget {
  const _RoiRow({required this.r});
  final RepRoi r;

  Color _color() {
    if (r.roi > 1.2) return AppColors.success;
    if (r.roi >= 0.8) return AppColors.warning;
    return AppColors.danger;
  }

  @override
  Widget build(BuildContext context) {
    final color = _color();
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        border: Border.all(color: color.withValues(alpha: 0.4)),
        color: color.withValues(alpha: 0.05),
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Row(
        children: [
          Container(
            width: 56,
            padding: const EdgeInsets.symmetric(vertical: 8),
            decoration: BoxDecoration(
              color: color,
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Center(
              child: Text(r.roi.toStringAsFixed(2),
                  style: AppTextStyles.headingSm.copyWith(color: Colors.white, fontWeight: FontWeight.w800)),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(r.name, style: AppTextStyles.headingMd, maxLines: 1, overflow: TextOverflow.ellipsis),
                Text('A: ${r.tierAVisits}  ·  B: ${r.tierBVisits}  ·  C: ${r.tierCVisits}',
                    style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Text('₹${r.costIndex.toStringAsFixed(0)}',
              style: AppTextStyles.headingSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}
