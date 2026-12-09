import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';

class CompetitorMetric {
  const CompetitorMetric({required this.competitor, required this.shareOfVoice});
  final String competitor;
  final double shareOfVoice; // 0..1

  factory CompetitorMetric.fromJson(Map<String, dynamic> j) => CompetitorMetric(
        competitor: j['competitor'] as String,
        shareOfVoice: (j['shareOfVoice'] as num?)?.toDouble() ?? 0,
      );
}

class CompetitorRadar {
  const CompetitorRadar({required this.specialty, required this.metrics});
  final String specialty;
  final List<CompetitorMetric> metrics;

  factory CompetitorRadar.fromJson(Map<String, dynamic> j) => CompetitorRadar(
        specialty: j['specialty'] as String? ?? 'General',
        metrics: ((j['metrics'] as List?) ?? const [])
            .map((e) => CompetitorMetric.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

final _radarProvider = FutureProvider<List<CompetitorRadar>>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final r = await dio.get<dynamic>('/analytics/competitor-summary');
  final list = r.data is Map ? r.data['specialties'] : r.data;
  if (list is! List) throw StateError('Invalid competitor summary response');
  return list.whereType<Map>().map((item) => CompetitorRadar.fromJson(Map<String, dynamic>.from(item))).toList();
});

class CompetitorRadarScreen extends ConsumerWidget {
  const CompetitorRadarScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(_radarProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Competitor radar')),
      body: async.when(
        loading: () => const Padding(padding: EdgeInsets.all(AppSpacing.lg), child: SkeletonBox(height: 320)),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Failed to load', description: e.toString()),
        data: (rows) {
          if (rows.isEmpty) {
            return const EmptyStateView(
              icon: Icons.radar_outlined,
              title: 'No competitor data',
              description: 'Competitor intel will appear here once captured.',
            );
          }
          return ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [for (final r in rows) _RadarCard(r: r)],
          );
        },
      ),
    );
  }
}

class _RadarCard extends StatelessWidget {
  const _RadarCard({required this.r});
  final CompetitorRadar r;
  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: AppSpacing.lg),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        boxShadow: AppElevation.level1(Theme.of(context).brightness),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(r.specialty, style: AppTextStyles.titleLg),
          const SizedBox(height: AppSpacing.md),
          SizedBox(
            height: 240,
            child: CustomPaint(
              painter: _RadarPainter(
                metrics: r.metrics,
                color: AppColors.brand500,
                gridColor: Theme.of(context).colorScheme.outlineVariant,
                labelColor: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
              child: const SizedBox.expand(),
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              for (final m in r.metrics)
                Chip(
                  label: Text('${m.competitor} ${(m.shareOfVoice * 100).toStringAsFixed(0)}%'),
                  visualDensity: VisualDensity.compact,
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _RadarPainter extends CustomPainter {
  _RadarPainter({
    required this.metrics,
    required this.color,
    required this.gridColor,
    required this.labelColor,
  });
  final List<CompetitorMetric> metrics;
  final Color color;

  // A painter has no BuildContext, so theme-derived colours are passed in.
  final Color gridColor;
  final Color labelColor;

  @override
  void paint(Canvas canvas, Size size) {
    if (metrics.isEmpty) return;
    final center = size.center(Offset.zero);
    final radius = math.min(size.width, size.height) / 2 - 24;
    final n = metrics.length;

    final gridPaint = Paint()
      ..style = PaintingStyle.stroke
      ..color = gridColor
      ..strokeWidth = 1;

    // grid rings
    for (var ring = 1; ring <= 4; ring++) {
      final rr = radius * ring / 4;
      final path = Path();
      for (var i = 0; i <= n; i++) {
        final a = -math.pi / 2 + 2 * math.pi * i / n;
        final p = Offset(center.dx + rr * math.cos(a), center.dy + rr * math.sin(a));
        if (i == 0) {
          path.moveTo(p.dx, p.dy);
        } else {
          path.lineTo(p.dx, p.dy);
        }
      }
      canvas.drawPath(path, gridPaint);
    }

    // axes & labels
    final labelStyle = AppTextStyles.labelSm.copyWith(color: labelColor);
    for (var i = 0; i < n; i++) {
      final a = -math.pi / 2 + 2 * math.pi * i / n;
      final outer = Offset(center.dx + radius * math.cos(a), center.dy + radius * math.sin(a));
      canvas.drawLine(center, outer, gridPaint);
      final tp = TextPainter(
        text: TextSpan(text: metrics[i].competitor, style: labelStyle),
        textDirection: TextDirection.ltr,
      )..layout();
      final off = Offset(outer.dx - tp.width / 2, outer.dy - tp.height / 2 + (math.sin(a) * 12));
      tp.paint(canvas, off);
    }

    // value polygon
    final fillPaint = Paint()
      ..color = color.withValues(alpha: 0.25)
      ..style = PaintingStyle.fill;
    final strokePaint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2;
    final path = Path();
    for (var i = 0; i < n; i++) {
      final a = -math.pi / 2 + 2 * math.pi * i / n;
      final rr = radius * metrics[i].shareOfVoice.clamp(0, 1);
      final p = Offset(center.dx + rr * math.cos(a), center.dy + rr * math.sin(a));
      if (i == 0) {
        path.moveTo(p.dx, p.dy);
      } else {
        path.lineTo(p.dx, p.dy);
      }
    }
    path.close();
    canvas.drawPath(path, fillPaint);
    canvas.drawPath(path, strokePaint);
  }

  @override
  bool shouldRepaint(covariant _RadarPainter old) =>
      old.metrics != metrics ||
      old.color != color ||
      // Without these the radar would keep light-theme grid/labels after a
      // switch to dark, since nothing else about the painter changes.
      old.gridColor != gridColor ||
      old.labelColor != labelColor;
}
