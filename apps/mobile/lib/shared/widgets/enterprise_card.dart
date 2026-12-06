import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// EnterpriseCard is a primary container widget for Neusaat Avenza.
/// Features Material 3 rounded corners (16-20dp), subtle dual-layer elevation,
/// smooth tap ripple animations, and high contrast borders.
class EnterpriseCard extends StatelessWidget {
  const EnterpriseCard({
    required this.child,
    super.key,
    this.padding,
    this.margin,
    this.onTap,
    this.onLongPress,
    this.borderRadius = AppRadius.lg,
    this.elevationLevel = 1,
    this.backgroundColor,
    this.borderColor,
    this.gradient,
    this.clipBehavior = Clip.antiAlias,
  });

  final Widget child;
  final EdgeInsetsGeometry? padding;
  final EdgeInsetsGeometry? margin;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final double borderRadius;
  final int elevationLevel;
  final Color? backgroundColor;
  final Color? borderColor;
  final Gradient? gradient;
  final Clip clipBehavior;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    // Borderless: a card separates from the page via its fill + soft shadow,
    // not a 1px stroke. When no explicit fill is given, use the subtle
    // brightness-aware card wash so surfaces still read as distinct.
    final Gradient? effectiveGradient =
        gradient ?? (backgroundColor == null ? AppGradients.cardFill(theme.brightness) : null);
    final defaultBg = backgroundColor ??
        (isDark ? AppColors.bgCardDark : AppColors.bgCardLight);

    final shadows = AppElevation.of(context, level: elevationLevel);

    Widget content = Container(
      padding: padding ?? const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: effectiveGradient == null ? defaultBg : null,
        gradient: effectiveGradient,
        borderRadius: BorderRadius.circular(borderRadius),
      ),
      child: child,
    );

    if (onTap != null || onLongPress != null) {
      content = Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          onLongPress: onLongPress,
          borderRadius: BorderRadius.circular(borderRadius),
          splashColor: AppColors.brand500.withValues(alpha: 0.12),
          highlightColor: AppColors.brand500.withValues(alpha: 0.06),
          child: content,
        ),
      );
    }

    return Container(
      margin: margin,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(borderRadius),
        boxShadow: shadows,
        // Only stroke when a caller explicitly opts in.
        border: borderColor == null ? null : Border.all(color: borderColor!, width: 1.0),
      ),
      clipBehavior: clipBehavior,
      child: content,
    );
  }
}
