import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Consistent visual treatment for AI-generated guidance across the app.
///
/// Gives AI output a distinct, recognisable card: a brand-tinted surface, a
/// sparkle icon chip, and an "AI" eyebrow — so users can tell machine
/// suggestions apart from regular content. Use for receipt auto-fill notices,
/// visit-outcome suggestions, doctor visit-prep tips, etc.
class PrAiCallout extends StatelessWidget {
  const PrAiCallout({
    required this.child,
    this.eyebrow = 'AI SUGGESTION',
    this.icon = Icons.auto_awesome,
    this.accent = AppColors.brand500,
    this.onDismiss,
    this.padding = const EdgeInsets.all(AppSpacing.md),
    super.key,
  });

  final Widget child;
  final String eyebrow;
  final IconData icon;
  final Color accent;
  final VoidCallback? onDismiss;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        gradient: AppGradients.tonal(accent, Theme.of(context).brightness),
        borderRadius: BorderRadius.circular(AppRadius.lg),
        boxShadow: AppElevation.level1(Theme.of(context).brightness),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(7),
            decoration: BoxDecoration(
              color: accent.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Icon(icon, size: 16, color: accent),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  eyebrow,
                  style: AppTextStyles.labelSm.copyWith(
                    color: accent,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.8,
                  ),
                ),
                const SizedBox(height: 4),
                DefaultTextStyle.merge(
                  style: AppTextStyles.bodySm.copyWith(
                    color: Theme.of(context).colorScheme.onSurface,
                  ),
                  child: child,
                ),
              ],
            ),
          ),
          if (onDismiss != null)
            GestureDetector(
              onTap: onDismiss,
              child: Padding(
                padding: const EdgeInsets.only(left: AppSpacing.sm),
                child: Icon(Icons.close, size: 16, color: accent.withValues(alpha: 0.7)),
              ),
            ),
        ],
      ),
    );
  }
}
