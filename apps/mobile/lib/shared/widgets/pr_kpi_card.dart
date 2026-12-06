import 'dart:math' as math;

import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Compact KPI stat card used in dashboard rows.
class PrKpiCard extends StatelessWidget {
  const PrKpiCard({
    required this.label,
    required this.value,
    required this.icon,
    required this.color,
    this.trend,
    this.trendUp,
    this.sparkValues,
    this.onTap,
    super.key,
  });

  final String label;
  final String value;
  final IconData icon;
  final Color color;
  /// e.g. "+12%" — shown with green/red tint based on [trendUp].
  final String? trend;
  final bool? trendUp;
  final List<double>? sparkValues;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final trendColor = (trendUp ?? true) ? AppColors.success : AppColors.danger;

    return SizedBox(
      width: 160,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            gradient: AppGradients.cardFill(Theme.of(context).brightness),
            borderRadius: BorderRadius.circular(AppRadius.lg),
            boxShadow: AppElevation.level1(Theme.of(context).brightness),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Icon(icon, size: 16, color: color),
                  ),
                  if (trend != null) ...[
                    const Spacer(),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                      decoration: BoxDecoration(
                        color: trendColor.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(AppRadius.full),
                      ),
                      child: Text(
                        trend!,
                        style: AppTextStyles.labelSm.copyWith(color: trendColor, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(label,
                  style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis),
              const SizedBox(height: 2),
              TweenAnimationBuilder<double>(
                tween: Tween(begin: 0, end: double.tryParse(value) ?? 0),
                duration: const Duration(milliseconds: 700),
                curve: Curves.easeOutExpo,
                builder: (_, v, __) => Text(
                  double.tryParse(value) != null ? v.toInt().toString() : value,
                  style: AppTextStyles.displayMd.copyWith(color: Theme.of(context).colorScheme.onSurface),
                ),
              ),
              if (sparkValues != null && sparkValues!.length >= 2) ...[
                const SizedBox(height: AppSpacing.sm),
                SizedBox(
                  height: 24,
                  width: double.infinity,
                  child: CustomPaint(
                    painter: _SparklinePainter(values: sparkValues!, color: color),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Tiny area sparkline for [PrKpiCard]; normalises [values] across the width.
class _SparklinePainter extends CustomPainter {
  _SparklinePainter({required this.values, required this.color});

  final List<double> values;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (values.length < 2) return;
    final minV = values.reduce(math.min);
    final maxV = values.reduce(math.max);
    final flat = (maxV - minV).abs() < 1e-9;
    final range = flat ? 1.0 : (maxV - minV);
    final dx = size.width / (values.length - 1);
    double yFor(double v) => flat ? size.height / 2 : size.height - ((v - minV) / range) * size.height;

    final line = Path();
    final fill = Path()..moveTo(0, size.height);
    for (var i = 0; i < values.length; i++) {
      final x = dx * i;
      final y = yFor(values[i]);
      if (i == 0) {
        line.moveTo(x, y);
      } else {
        line.lineTo(x, y);
      }
      fill.lineTo(x, y);
    }
    fill.lineTo(size.width, size.height);
    fill.close();

    canvas.drawPath(
      fill,
      Paint()
        ..color = color.withValues(alpha: 0.12)
        ..style = PaintingStyle.fill,
    );
    canvas.drawPath(
      line,
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..strokeJoin = StrokeJoin.round
        ..strokeCap = StrokeCap.round,
    );
  }

  @override
  bool shouldRepaint(covariant _SparklinePainter old) =>
      old.values != values || old.color != color;
}
