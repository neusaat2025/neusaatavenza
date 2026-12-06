import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';

class SampleAllocation {
  const SampleAllocation({
    required this.doctorId,
    required this.productId,
    required this.allocated,
    required this.used,
  });
  final String doctorId;
  final String productId;
  final int allocated;
  final int used;

  factory SampleAllocation.fromJson(Map<String, dynamic> j) => SampleAllocation(
        doctorId: j['doctorId'] as String,
        productId: j['productId'] as String,
        allocated: (j['allocatedUnits'] as num).toInt(),
        used: (j['usedUnits'] as num).toInt(),
      );
}

class SampleBudgetApi {
  SampleBudgetApi(this._dio);
  final Dio _dio;
  Future<List<SampleAllocation>> me() async {
    final r = await _dio.get<List<dynamic>>('/sample-budget/me');
    return (r.data ?? const [])
        .whereType<Map>()
        .map((e) => SampleAllocation.fromJson(e.cast<String, dynamic>()))
        .toList();
  }
}

final sampleBudgetApiProvider =
    Provider<SampleBudgetApi>((ref) => SampleBudgetApi(ref.watch(apiClientProvider)));

final mySampleBudgetProvider =
    FutureProvider<List<SampleAllocation>>((ref) => ref.watch(sampleBudgetApiProvider).me());

class SampleBudgetBar extends StatelessWidget {
  const SampleBudgetBar({super.key, required this.used, required this.allocated, required this.label});
  final int used;
  final int allocated;
  final String label;

  @override
  Widget build(BuildContext context) {
    final pct = allocated == 0 ? 0.0 : (used / allocated).clamp(0.0, 1.0);
    final color = pct >= 0.9
        ? AppColors.danger
        : pct >= 0.7
            ? AppColors.warning
            : AppColors.brand500;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: AppTextStyles.labelMd),
            Text('$used / $allocated', style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ],
        ),
        const SizedBox(height: 4),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: pct,
            minHeight: 6,
            backgroundColor: Theme.of(context).colorScheme.surfaceContainerHighest,
            valueColor: AlwaysStoppedAnimation(color),
          ),
        ),
      ],
    );
  }
}
