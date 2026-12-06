import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

enum PremiumSurfaceTone { neutral, brand, sales, success, warning, danger }

Color premiumToneColor(PremiumSurfaceTone tone, BuildContext context) => switch (tone) {
      PremiumSurfaceTone.brand => AppColors.brand500,
      PremiumSurfaceTone.sales => AppColors.sales500,
      PremiumSurfaceTone.success => AppColors.success,
      PremiumSurfaceTone.warning => AppColors.warning,
      PremiumSurfaceTone.danger => AppColors.danger,
      PremiumSurfaceTone.neutral => Theme.of(context).colorScheme.onSurfaceVariant,
    };

class PremiumPanel extends StatelessWidget {
  const PremiumPanel({
    required this.child,
    this.padding = const EdgeInsets.all(AppSpacing.lg),
    this.tone = PremiumSurfaceTone.neutral,
    this.emphasized = false,
    this.onTap,
    super.key,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final PremiumSurfaceTone tone;
  final bool emphasized;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = premiumToneColor(tone, context);
    final brightness = theme.brightness;
    final content = AnimatedContainer(
      duration: AppMotion.fast,
      padding: padding,
      decoration: BoxDecoration(
        gradient: emphasized
            ? AppGradients.tonal(accent, brightness)
            : AppGradients.cardFill(brightness),
        borderRadius: BorderRadius.circular(AppRadius.lg),
        boxShadow: emphasized ? AppElevation.level2(brightness) : AppElevation.level1(brightness),
      ),
      child: child,
    );
    if (onTap == null) return content;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: content,
      ),
    );
  }
}

class PremiumActionTile extends StatelessWidget {
  const PremiumActionTile({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.tone = PremiumSurfaceTone.brand,
    this.badge,
    super.key,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback? onTap;
  final PremiumSurfaceTone tone;
  final Widget? badge;

  @override
  Widget build(BuildContext context) {
    final accent = premiumToneColor(tone, context);
    return PremiumPanel(
      onTap: onTap,
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Row(
        children: [
          Container(
            width: 42,
            height: 42,
            decoration: BoxDecoration(
              color: accent.withValues(alpha: 0.11),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Icon(icon, color: accent, size: 21),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(child: Text(title, style: AppTextStyles.headingSm)),
                    if (badge != null) badge!,
                  ],
                ),
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Icon(Icons.arrow_forward_rounded, size: 19, color: Theme.of(context).colorScheme.onSurfaceVariant),
        ],
      ),
    );
  }
}

class PremiumFormSection extends StatelessWidget {
  const PremiumFormSection({
    required this.title,
    required this.children,
    this.subtitle,
    this.icon,
    super.key,
  });

  final String title;
  final String? subtitle;
  final IconData? icon;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return PremiumPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (icon != null) ...[
                Icon(icon, color: AppColors.brand500, size: 21),
                const SizedBox(width: AppSpacing.sm),
              ],
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: AppTextStyles.headingMd),
                    if (subtitle != null) ...[
                      const SizedBox(height: AppSpacing.xs),
                      Text(subtitle!, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                    ],
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.lg),
          ...children,
        ],
      ),
    );
  }
}

class PremiumStickyActions extends StatelessWidget {
  const PremiumStickyActions({required this.children, super.key});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          boxShadow: AppElevation.level2(Theme.of(context).brightness),
        ),
        child: Row(mainAxisAlignment: MainAxisAlignment.end, children: children),
      ),
    );
  }
}
