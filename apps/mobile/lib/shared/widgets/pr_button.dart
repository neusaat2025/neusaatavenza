import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

enum PrButtonVariant { primary, secondary, ghost, destructive }

/// Unified button with variant system + loading state.
///
/// Sizing, shape and typography come from the button themes in `AppTheme`, so
/// this stays a thin wrapper — it only owns variant selection and the loading
/// affordance.
class PrButton extends StatelessWidget {
  const PrButton(
    this.label, {
    required this.onPressed,
    this.variant = PrButtonVariant.primary,
    this.loading = false,
    this.icon,
    this.fullWidth = false,
    super.key,
  });

  final String label;
  final VoidCallback? onPressed;
  final PrButtonVariant variant;
  final bool loading;
  final Widget? icon;
  final bool fullWidth;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    // The spinner previously hardcoded white, which was invisible on the
    // secondary/ghost variants' light background.
    final spinnerColor = switch (variant) {
      PrButtonVariant.primary || PrButtonVariant.destructive => Colors.white,
      PrButtonVariant.secondary || PrButtonVariant.ghost =>
        theme.brightness == Brightness.light ? AppColors.brand600 : AppColors.brand500,
    };

    final child = loading
        ? SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 2.2, color: spinnerColor),
          )
        : icon != null
            ? Row(
                mainAxisSize: MainAxisSize.min,
                children: [icon!, const SizedBox(width: AppSpacing.sm), Flexible(child: Text(label, overflow: TextOverflow.ellipsis))],
              )
            : Text(label, overflow: TextOverflow.ellipsis);

    final effectiveOnPressed = loading ? null : onPressed;
    final enabled = effectiveOnPressed != null;

    final Widget btn = switch (variant) {
      // Primary is a vibrant brand gradient. A transparent FilledButton sits on
      // top so it keeps the themed size, padding, ripple and text style.
      PrButtonVariant.primary => DecoratedBox(
          decoration: BoxDecoration(
            gradient: enabled ? AppGradients.brand : null,
            color: enabled ? null : (theme.brightness == Brightness.light ? AppColors.borderLight : AppColors.borderDark),
            borderRadius: BorderRadius.circular(AppRadius.md),
            boxShadow: enabled ? AppElevation.level1(theme.brightness) : null,
          ),
          child: FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Colors.transparent,
              shadowColor: Colors.transparent,
              elevation: 0,
            ),
            onPressed: effectiveOnPressed,
            child: child,
          ),
        ),
      PrButtonVariant.secondary => OutlinedButton(onPressed: effectiveOnPressed, child: child),
      PrButtonVariant.ghost => TextButton(onPressed: effectiveOnPressed, child: child),
      PrButtonVariant.destructive => FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.danger,
            foregroundColor: Colors.white,
          ),
          onPressed: effectiveOnPressed,
          child: child,
        ),
    };

    return fullWidth ? SizedBox(width: double.infinity, child: btn) : btn;
  }
}
