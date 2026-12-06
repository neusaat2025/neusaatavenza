import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';

class DrScore {
  const DrScore({
    required this.doctorId,
    required this.score,
    required this.band,
    required this.breakdown,
  });
  final String doctorId;
  final int score;
  final String band;
  final Map<String, int> breakdown;

  factory DrScore.fromJson(Map<String, dynamic> j) => DrScore(
        doctorId: j['doctorId'] as String,
        score: (j['score'] as num).toInt(),
        band: j['band'] as String,
        breakdown: ((j['breakdown'] as Map?)?.cast<String, dynamic>() ?? const {})
            .map((k, v) => MapEntry(k, (v as num?)?.toInt() ?? 0)),
      );
}

class DrScoreApi {
  DrScoreApi(this._dio);
  final Dio _dio;

  Future<List<DrScore>> me() async {
    final r = await _dio.get<List<dynamic>>('/dr-score/me');
    return (r.data ?? const [])
        .whereType<Map>()
        .map((e) => DrScore.fromJson(e.cast<String, dynamic>()))
        .toList();
  }

  Future<DrScore> doctor(String id) async {
    final r = await _dio.get<Map<String, dynamic>>('/dr-score/doctor/$id');
    return DrScore.fromJson(r.data ?? const {});
  }
}

final drScoreApiProvider = Provider<DrScoreApi>((ref) => DrScoreApi(ref.watch(apiClientProvider)));

final myDrScoresProvider =
    FutureProvider<List<DrScore>>((ref) => ref.watch(drScoreApiProvider).me());

class DrScoreGauge extends StatelessWidget {
  const DrScoreGauge({super.key, required this.score, this.size = 120});
  final int score;
  final double size;

  Color get _color {
    if (score >= 90) return AppColors.success;
    if (score >= 70) return AppColors.brand500;
    if (score >= 50) return AppColors.warning;
    if (score >= 30) return AppColors.danger;
    return AppColors.textMutedLight;
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _GaugePainter(
          score: score,
          color: _color,
          trackColor: Theme.of(context).colorScheme.surfaceContainerHighest,
        ),
        child: Center(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text('$score',
                  style: AppTextStyles.displayLg.copyWith(fontSize: size * 0.28, color: _color)),
              Text('/ 100', style: AppTextStyles.labelSm.copyWith(fontSize: size * 0.1, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}

class _GaugePainter extends CustomPainter {
  _GaugePainter({required this.score, required this.color, required this.trackColor});
  final int score;
  final Color color;

  /// Painters have no BuildContext, so the theme-derived track is passed in.
  final Color trackColor;

  @override
  void paint(Canvas canvas, Size size) {
    final stroke = size.width * 0.1;
    final radius = (size.width - stroke) / 2;
    final center = Offset(size.width / 2, size.height / 2);
    final bg = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round
      ..color = trackColor;
    canvas.drawCircle(center, radius, bg);
    final fg = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round
      ..color = color;
    final sweep = (score.clamp(0, 100) / 100) * 2 * math.pi;
    canvas.drawArc(Rect.fromCircle(center: center, radius: radius), -math.pi / 2, sweep, false, fg);
  }

  @override
  bool shouldRepaint(covariant _GaugePainter old) =>
      old.score != score || old.color != color || old.trackColor != trackColor;
}

class DrScoreScreen extends ConsumerWidget {
  const DrScoreScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(myDrScoresProvider);
    return Scaffold(
      // Title bar comes from AppShell for module routes.
      body: async.when(
        loading: () => const Column(children: [SkeletonCard(height: 120), SkeletonCard(height: 120), SkeletonCard(height: 120)]),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Could not load', description: e.toString()),
        data: (scores) {
          if (scores.isEmpty) {
            return const _DrScoreEmptyState();
          }
          return ListView.separated(
            padding: const EdgeInsets.all(AppSpacing.md),
            itemCount: scores.length,
            separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
            itemBuilder: (_, i) {
              final s = scores[i];
              return PrCard(
                child: Row(
                  children: [
                    DrScoreGauge(score: s.score, size: 90),
                    const SizedBox(width: AppSpacing.md),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(s.band, style: AppTextStyles.headingMd),
                          Text('Doctor ${s.doctorId.substring(0, 8)}',
                              style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                          const SizedBox(height: AppSpacing.xs),
                          Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            children: s.breakdown.entries
                                .map((e) => Chip(
                                      visualDensity: VisualDensity.compact,
                                      label: Text('${e.key}: ${e.value}', style: AppTextStyles.labelSm),
                                    ))
                                .toList(),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              );
            },
          );
        },
      ),
    );
  }
}

/// C7 — friendlier empty state. Instead of a bare "no data" message, show an
/// illustrative gauge plus the factors that build a score, so a new rep
/// understands what a healthy doctor relationship looks like and how to get
/// there. The sample value is clearly labelled as a typical example, not real
/// data.
class _DrScoreEmptyState extends StatelessWidget {
  const _DrScoreEmptyState();

  static const _factors = <({IconData icon, String label, String hint})>[
    (icon: Icons.event_repeat_outlined, label: 'Visit regularly', hint: 'Meet your doctors on a steady schedule'),
    (icon: Icons.medication_outlined, label: 'Share samples', hint: 'Hand out samples and detail your products'),
    (icon: Icons.receipt_long_outlined, label: 'Track prescriptions', hint: 'Log RCPA and prescription intent'),
    (icon: Icons.note_alt_outlined, label: 'Keep good notes', hint: 'Record clear DCRs after each call'),
  ];

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.md),
      children: [
        PrCard(
          child: Column(
            children: [
              const SizedBox(height: AppSpacing.sm),
              const DrScoreGauge(score: 72, size: 120),
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 4),
                decoration: BoxDecoration(
                  color: AppColors.bgElevated,
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
                child: Text(
                  'Typical score (example)',
                  style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              const Text(
                'No scored doctors yet',
                style: AppTextStyles.headingMd,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: AppSpacing.xs),
              Text(
                'Log a few visits and your real scores will appear here. '
                'This example shows what a healthy relationship looks like.',
                style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: AppSpacing.sm),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        const Text('How a score is built', style: AppTextStyles.headingSm),
        const SizedBox(height: AppSpacing.sm),
        ..._factors.map(
          (f) => Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: PrCard(
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: AppColors.brand50,
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Icon(f.icon, color: AppColors.brand600, size: 20),
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(f.label, style: AppTextStyles.headingSm),
                        Text(
                          f.hint,
                          style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}
