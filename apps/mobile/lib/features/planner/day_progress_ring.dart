import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

/// Completion dial for the day, sized for the planner header.
///
/// Animates from wherever it was so a visit logged mid-day reads as forward
/// motion rather than a jump.
class DayProgressRing extends StatelessWidget {
  const DayProgressRing({
    required this.progress,
    required this.done,
    required this.total,
    this.size = 62,
    super.key,
  });

  /// 0–1.
  final double progress;
  final int done;
  final int total;
  final double size;

  @override
  Widget build(BuildContext context) {
    final clamped = progress.clamp(0.0, 1.0);
    return Semantics(
      label: '$done of $total stops complete',
      // One node saying the whole thing, rather than a screen reader walking
      // "75%" then "3/4" then the label — the glyphs are decorative here.
      container: true,
      excludeSemantics: true,
      child: SizedBox(
        width: size,
        height: size,
        child: TweenAnimationBuilder<double>(
          tween: Tween(begin: 0, end: clamped),
          duration: const Duration(milliseconds: 650),
          curve: Curves.easeOutCubic,
          builder: (context, value, _) => Stack(
            alignment: Alignment.center,
            children: [
              SizedBox.expand(
                child: CircularProgressIndicator(
                  value: value,
                  strokeWidth: 5,
                  strokeCap: StrokeCap.round,
                  backgroundColor: Colors.white.withValues(alpha: 0.22),
                  valueColor: const AlwaysStoppedAnimation(Colors.white),
                ),
              ),
              Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    '${(value * 100).round()}%',
                    style: AppTextStyles.labelMd.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w800,
                      height: 1,
                    ),
                  ),
                  Text(
                    '$done/$total',
                    style: AppTextStyles.labelSm.copyWith(
                      color: Colors.white.withValues(alpha: 0.85),
                      fontSize: 9,
                      height: 1.3,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
