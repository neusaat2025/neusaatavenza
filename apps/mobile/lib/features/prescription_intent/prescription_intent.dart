import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';

class IntentFunnel {
  const IntentFunnel({
    required this.total,
    required this.yes,
    required this.maybe,
    required this.no,
    required this.confirmed,
    required this.conversionRate,
  });
  final int total;
  final int yes;
  final int maybe;
  final int no;
  final int confirmed;
  final int conversionRate;

  factory IntentFunnel.fromJson(Map<String, dynamic> j) => IntentFunnel(
        total: (j['total'] as num).toInt(),
        yes: (j['yes'] as num).toInt(),
        maybe: (j['maybe'] as num).toInt(),
        no: (j['no'] as num).toInt(),
        confirmed: (j['confirmed'] as num).toInt(),
        conversionRate: (j['conversionRate'] as num).toInt(),
      );
}

class PrescriptionIntentApi {
  PrescriptionIntentApi(this._dio);
  final Dio _dio;

  Future<void> record({
    required String visitId,
    required String productId,
    required String intent, // YES | MAYBE | NO
    required String confidence, // HIGH | MEDIUM | LOW
  }) async {
    await _dio.post<dynamic>('/prescription-intent', data: {
      'visitId': visitId,
      'productId': productId,
      'intent': intent,
      'confidence': confidence,
    });
  }

  Future<IntentFunnel> funnel() async {
    final r = await _dio.get<Map<String, dynamic>>('/prescription-intent/funnel/me');
    return IntentFunnel.fromJson(r.data ?? const {});
  }
}

final prescriptionIntentApiProvider =
    Provider<PrescriptionIntentApi>((ref) => PrescriptionIntentApi(ref.watch(apiClientProvider)));

final myIntentFunnelProvider =
    FutureProvider<IntentFunnel>((ref) => ref.watch(prescriptionIntentApiProvider).funnel());

class PrescriptionIntentTracker extends ConsumerStatefulWidget {
  const PrescriptionIntentTracker({
    super.key,
    required this.visitId,
    required this.productId,
    required this.productName,
  });
  final String visitId;
  final String productId;
  final String productName;

  @override
  ConsumerState<PrescriptionIntentTracker> createState() => _PrescriptionIntentTrackerState();
}

class _PrescriptionIntentTrackerState extends ConsumerState<PrescriptionIntentTracker> {
  String? _intent;
  String _confidence = 'MEDIUM';
  bool _submitting = false;
  bool _saved = false;

  Future<void> _submit() async {
    if (_intent == null) return;
    setState(() => _submitting = true);
    try {
      await ref.read(prescriptionIntentApiProvider).record(
            visitId: widget.visitId,
            productId: widget.productId,
            intent: _intent!,
            confidence: _confidence,
          );
      if (mounted) setState(() => _saved = true);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Could not record intent')));
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.productName, style: AppTextStyles.headingSm, maxLines: 1, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 8),
            const Text('Will the doctor prescribe?', style: AppTextStyles.labelMd),
            Wrap(spacing: 6, children: ['YES', 'MAYBE', 'NO'].map((v) {
              final sel = _intent == v;
              return ChoiceChip(
                label: Text(v),
                selected: sel,
                onSelected: _saved ? null : (_) => setState(() => _intent = v),
              );
            }).toList()),
            const SizedBox(height: 4),
            const Text('Confidence', style: AppTextStyles.labelMd),
            Wrap(spacing: 6, children: ['LOW', 'MEDIUM', 'HIGH'].map((v) {
              final sel = _confidence == v;
              return ChoiceChip(
                label: Text(v),
                selected: sel,
                onSelected: _saved ? null : (_) => setState(() => _confidence = v),
              );
            }).toList()),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerRight,
              child: FilledButton(
                onPressed: _saved || _submitting || _intent == null ? null : _submit,
                child: Text(_saved ? 'Saved' : 'Save intent'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class IntentFunnelScreen extends ConsumerWidget {
  const IntentFunnelScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(myIntentFunnelProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Prescription Funnel')),
      body: async.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text('Could not load: $e')),
        data: (f) => Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _stage('Recorded intents', f.total, AppColors.brand500),
              _stage('YES', f.yes, AppColors.success),
              _stage('MAYBE', f.maybe, AppColors.warning),
              _stage('NO', f.no, AppColors.danger),
              _stage('Confirmed', f.confirmed, AppColors.violet500),
              const SizedBox(height: 16),
              Text('Conversion rate: ${f.conversionRate}%',
                  style: AppTextStyles.titleLg),
            ],
          ),
        ),
      ),
    );
  }

  Widget _stage(String label, int n, Color color) => Container(
        margin: const EdgeInsets.only(bottom: 6),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.15), borderRadius: BorderRadius.circular(8)),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: AppTextStyles.headingSm.copyWith(color: color)),
            Text('$n', style: AppTextStyles.headingSm.copyWith(color: color, fontWeight: FontWeight.w700)),
          ],
        ),
      );
}
