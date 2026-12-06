import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import '../../core/theme/tokens.dart';

/// Shimmering skeleton block, matches the web `Skeleton` component.
class SkeletonBox extends StatelessWidget {
  const SkeletonBox({
    this.height = 16,
    this.width = double.infinity,
    this.radius = AppRadius.sm,
    super.key,
  });

  final double height;
  final double width;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final base = dark ? const Color(0xFF1F2937) : const Color(0xFFE5E7EB);
    final hi = dark ? const Color(0xFF2C3849) : const Color(0xFFF3F4F6);
    return Container(
      height: height,
      width: width,
      decoration: BoxDecoration(
        color: base,
        borderRadius: BorderRadius.circular(radius),
      ),
    ).animate(onPlay: (c) => c.repeat()).shimmer(
          duration: 1200.ms,
          color: hi,
        );
  }
}

class SkeletonCard extends StatelessWidget {
  const SkeletonCard({this.height = 92, super.key});
  final double height;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.xs),
      child: SkeletonBox(height: height, radius: AppRadius.lg),
    );
  }
}
