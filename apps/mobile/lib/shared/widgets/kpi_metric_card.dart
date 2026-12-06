import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';
import 'enterprise_card.dart';

/// KpiMetricCard displays executive dashboard KPIs (Today's Calls, Revenue, Coverage, etc.)
/// with Material 3 styling, trend indicators, visual progress bars, and custom accent icons.
class KpiMetricCard extends StatelessWidget {
  const KpiMetricCard({
    required this.title,
    required this.value,
    required this.icon,
    super.key,
    this.subtitle,
    this.trendText,
    this.isPositiveTrend = true,
    this.progress,
    this.accentColor = AppColors.brand500,
    this.onTap,
  });

  final String title;
  final String value;
  final IconData icon;
  final String? subtitle;
  final String? trendText;
  final bool isPositiveTrend;
  final double? progress; // 0.0 to 1.0
  final Color accentColor;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return EnterpriseCard(
      onTap: onTap,
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  title.toUpperCase(),
                  style: AppTextStyles.overline.copyWith(
                    color: isDark
                        ? AppColors.textSecondaryDark
                        : AppColors.textSecondaryLight,
                    letterSpacing: 0.8,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: accentColor.withValues(alpha: isDark ? 0.2 : 0.1),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Icon(
                  icon,
                  size: 20,
                  color: accentColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            value,
            style: AppTextStyles.displayMd.copyWith(
              color: isDark
                  ? AppColors.textPrimaryDark
                  : AppColors.textPrimaryLight,
              fontWeight: FontWeight.bold,
            ),
          ),
          if (trendText != null || subtitle != null || progress != null) ...[
            const SizedBox(height: AppSpacing.md),
            if (progress != null) ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.full),
                child: LinearProgressIndicator(
                  value: progress!.clamp(0.0, 1.0),
                  minHeight: 6,
                  backgroundColor: accentColor.withValues(alpha: 0.15),
                  color: accentColor,
                ),
              ),
              const SizedBox(height: AppSpacing.xs),
            ],
            Row(
              children: [
                if (trendText != null) ...[
                  Icon(
                    isPositiveTrend
                        ? Icons.trending_up_rounded
                        : Icons.trending_down_rounded,
                    size: 16,
                    color: isPositiveTrend
                        ? AppColors.success
                        : AppColors.danger,
                  ),
                  const SizedBox(width: 4),
                  Text(
                    trendText!,
                    style: AppTextStyles.labelSm.copyWith(
                      color: isPositiveTrend
                          ? AppColors.success
                          : AppColors.danger,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(width: AppSpacing.xs),
                ],
                if (subtitle != null)
                  Expanded(
                    child: Text(
                      subtitle!,
                      style: AppTextStyles.labelSm.copyWith(
                        color: isDark
                            ? AppColors.textMutedDark
                            : AppColors.textMutedLight,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
