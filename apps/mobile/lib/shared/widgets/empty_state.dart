import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';
import 'pr_button.dart';

class EmptyStateView extends StatelessWidget {
  const EmptyStateView({
    required this.icon,
    required this.title,
    required this.description,
    this.action,
    this.tone,
    super.key,
  });

  final IconData icon;
  final String title;
  final String description;
  final Widget? action;

  /// Accent for the icon tile. Defaults to brand.
  final Color? tone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = tone ?? AppColors.brand500;

    return Center(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 72,
              height: 72,
              decoration: BoxDecoration(
                // Tint derived from the accent so this works in both themes —
                // it previously hardcoded brand50, which glared on dark.
                color: accent.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(AppRadius.xl),
              ),
              child: Icon(icon, size: 32, color: accent),
            ),
            const SizedBox(height: AppSpacing.lg),
            Text(
              title,
              style: AppTextStyles.titleLg.copyWith(color: theme.colorScheme.onSurface),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              description,
              style: AppTextStyles.bodyMd.copyWith(color: theme.colorScheme.onSurfaceVariant),
              textAlign: TextAlign.center,
            ),
            if (action != null) ...[
              const SizedBox(height: AppSpacing.xl),
              action!,
            ],
          ],
        ),
      ),
    );
  }
}

/// Standard failure state with an optional retry.
///
/// Screens previously rendered raw `Text('Failed: $e')` or borrowed
/// `EmptyStateView` with a cloud-off icon; this gives errors one consistent,
/// non-alarming treatment.
class PrErrorView extends StatelessWidget {
  const PrErrorView({
    this.title = 'Something went wrong',
    this.message,
    this.onRetry,
    this.icon = Icons.error_outline_rounded,
    super.key,
  });

  final String title;
  final String? message;
  final VoidCallback? onRetry;
  final IconData icon;

  /// Builds from a thrown object, trimming Dart's noisy `Exception:` prefix.
  factory PrErrorView.from(Object error, {VoidCallback? onRetry}) {
    var text = error.toString();
    if (text.startsWith('Exception: ')) text = text.substring(11);
    return PrErrorView(message: text, onRetry: onRetry);
  }

  @override
  Widget build(BuildContext context) {
    return EmptyStateView(
      icon: icon,
      title: title,
      description: message ?? 'Please try again in a moment.',
      tone: AppColors.danger,
      action: onRetry == null
          ? null
          : PrButton('Try again', onPressed: onRetry, variant: PrButtonVariant.secondary),
    );
  }
}
