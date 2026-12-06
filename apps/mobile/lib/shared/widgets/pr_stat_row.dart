import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// A labelled row with a tinted leading icon tile.
///
/// Replaces the near-identical `_InfoRow` / `_StatChip` / executive-summary row
/// implementations that were duplicated across the owner dashboard, rep
/// dashboard and doctor detail screens.
///
/// ```
/// ┌──┐  LABEL
/// │ ▲│  Value text wrapping to two lines
/// └──┘
/// ```
class PrStatRow extends StatelessWidget {
  const PrStatRow({
    required this.icon,
    required this.label,
    required this.value,
    this.tone,
    this.onTap,
    this.trailing,
    super.key,
  });

  final IconData icon;

  /// Small uppercase eyebrow above the value.
  final String label;

  final String value;

  /// Accent for the icon tile. Defaults to the brand colour.
  final Color? tone;

  final VoidCallback? onTap;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = tone ?? AppColors.brand500;

    final row = Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: accent.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Icon(icon, color: accent, size: 19),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  label.toUpperCase(),
                  style: AppTextStyles.overline.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
                const SizedBox(height: 2),
                Text(
                  value,
                  style: AppTextStyles.bodyMd.copyWith(color: theme.colorScheme.onSurface),
                ),
              ],
            ),
          ),
          if (trailing != null) ...[
            const SizedBox(width: AppSpacing.sm),
            trailing!,
          ] else if (onTap != null) ...[
            const SizedBox(width: AppSpacing.sm),
            Icon(Icons.chevron_right_rounded, size: 20, color: theme.colorScheme.onSurfaceVariant),
          ],
        ],
      ),
    );

    if (onTap == null) return row;

    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: row,
      ),
    );
  }
}
