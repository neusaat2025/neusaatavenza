import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';
import 'enterprise_card.dart';

/// DoctorListItemCard displays a doctor in lists with rich enterprise styling.
/// Includes Doctor Avatar/Photo, Specialization Chip, Hospital/Territory, Distance badge,
/// last visit details, and quick action triggers.
class DoctorListItemCard extends StatelessWidget {
  const DoctorListItemCard({
    required this.name,
    required this.specialization,
    required this.hospital,
    required this.territory,
    super.key,
    this.photoUrl,
    this.distance,
    this.lastVisit,
    this.onTap,
    this.onStartVisit,
    this.onCall,
  });

  final String name;
  final String specialization;
  final String hospital;
  final String territory;
  final String? photoUrl;

  /// Real straight-line distance from the device, or null when either the
  /// device fix or the doctor's coordinates are unavailable.
  ///
  /// `outstandingAmount` and `prescriptionShare` used to sit here too. Their
  /// only caller derived them from the list index — `index % 3` and
  /// `75 - index * 5` — and they rendered exactly like genuine business
  /// figures. No API field backs either, so they were removed rather than
  /// left to be acted on.
  final String? distance;
  final String? lastVisit;
  final VoidCallback? onTap;
  final VoidCallback? onStartVisit;

  /// Null when the doctor has no phone number — the button is then hidden
  /// rather than rendered with a no-op handler.
  final VoidCallback? onCall;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    final initials = name
        .trim()
        .split(' ')
        .take(2)
        .map((e) => e.isNotEmpty ? e[0] : '')
        .join()
        .toUpperCase();

    return EnterpriseCard(
      onTap: onTap,
      margin: const EdgeInsets.only(bottom: AppSpacing.md),
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Avatar
              Container(
                width: 52,
                height: 52,
                decoration: BoxDecoration(
                  gradient: AppGradients.brand,
                  shape: BoxShape.circle,
                  boxShadow: AppElevation.of(context, level: 1),
                ),
                child: Center(
                  child: Text(
                    initials.isEmpty ? 'DR' : initials,
                    style: AppTextStyles.headingMd.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              // Doctor Details
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            name,
                            style: AppTextStyles.titleLg.copyWith(
                              color: isDark
                                  ? AppColors.textPrimaryDark
                                  : AppColors.textPrimaryLight,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (distance != null)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: AppSpacing.sm,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: AppColors.brand500.withValues(
                                  alpha: isDark ? 0.2 : 0.1),
                              borderRadius:
                                  BorderRadius.circular(AppRadius.full),
                            ),
                            child: Row(
                              children: [
                                const Icon(
                                  Icons.near_me_rounded,
                                  size: 12,
                                  color: AppColors.brand500,
                                ),
                                const SizedBox(width: 4),
                                Text(
                                  distance!,
                                  style: AppTextStyles.labelSm.copyWith(
                                    color: AppColors.brand500,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 2),
                    if (specialization.isNotEmpty || hospital.isNotEmpty) Text(
                      [specialization, hospital].where((value) => value.trim().isNotEmpty).join(' · '),
                      style: AppTextStyles.bodySm.copyWith(
                        color: isDark
                            ? AppColors.textSecondaryDark
                            : AppColors.textSecondaryLight,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 4),
                    if (territory.isNotEmpty || lastVisit != null) Wrap(
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (territory.isNotEmpty) Icon(
                          Icons.location_on_outlined,
                          size: 14,
                          color: isDark
                              ? AppColors.textMutedDark
                              : AppColors.textMutedLight,
                        ),
                        const SizedBox(width: 2),
                        if (territory.isNotEmpty) Text(
                          territory,
                          style: AppTextStyles.labelSm.copyWith(
                            color: isDark
                                ? AppColors.textMutedDark
                                : AppColors.textMutedLight,
                          ),
                        ),
                        if (lastVisit != null) ...[
                          const SizedBox(width: AppSpacing.sm),
                          Text(
                            '•  Last visit: $lastVisit',
                            style: AppTextStyles.labelSm.copyWith(
                              color: isDark
                                  ? AppColors.textMutedDark
                                  : AppColors.textMutedLight,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              if (onStartVisit != null)
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: onStartVisit,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.brand500,
                      foregroundColor: Colors.white,
                      elevation: 0,
                      padding: const EdgeInsets.symmetric(
                        vertical: AppSpacing.sm,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(AppRadius.xl),
                      ),
                    ),
                    icon: const Icon(Icons.play_arrow_rounded, size: 18),
                    label: const Text('Start Visit'),
                  ),
                ),
              if (onStartVisit != null && onCall != null)
                const SizedBox(width: AppSpacing.md),
              if (onCall != null)
                OutlinedButton.icon(
                  onPressed: onCall,
                  style: OutlinedButton.styleFrom(
                    foregroundColor: isDark
                        ? AppColors.textPrimaryDark
                        : AppColors.textPrimaryLight,
                    side: BorderSide(
                      color: isDark
                          ? AppColors.borderDark
                          : AppColors.borderMed,
                    ),
                    padding: const EdgeInsets.symmetric(
                      horizontal: AppSpacing.md,
                      vertical: AppSpacing.sm,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(AppRadius.xl),
                    ),
                  ),
                  icon: const Icon(Icons.phone_outlined, size: 16),
                  label: const Text('Call'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
