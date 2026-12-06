import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/tokens.dart';

/// Phase 6 — Soft geofence validator.
///
/// **Non-blocking by design.** This file MUST NOT prevent a visit from
/// being submitted. The spec mandates that only mock-location detection
/// blocks; the geofence is purely an awareness nudge.
///
/// Thresholds (metres from the doctor's clinic):
///   * <= 300m  → silent OK
///   * 300m – 1500m → soft warning bottom-sheet, allow override
///   * > 1500m  → stronger warning bottom-sheet, still allow override
///
/// All copy avoids the words "fraud", "cheat", "suspicious".
class GeofenceValidator {
  GeofenceValidator._();

  static const double softThresholdMeters = 300;
  static const double hardThresholdMeters = 1500;

  /// Great-circle distance between two lat/lng points (Haversine), in metres.
  static double haversineMeters(
    double lat1,
    double lng1,
    double lat2,
    double lng2,
  ) {
    const earthRadius = 6371000.0; // metres
    final dLat = _deg2rad(lat2 - lat1);
    final dLng = _deg2rad(lng2 - lng1);
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(_deg2rad(lat1)) *
            math.cos(_deg2rad(lat2)) *
            math.sin(dLng / 2) *
            math.sin(dLng / 2);
    final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
    return earthRadius * c;
  }

  static double _deg2rad(double deg) => deg * math.pi / 180.0;

  /// The line under the location on the visit confirm step: what the
  /// geofence check on submit will find, not merely that GPS was captured.
  static String confirmLabel({
    required double repLat,
    required double repLng,
    required double? clinicLat,
    required double? clinicLng,
    required double radiusMeters,
  }) {
    if (clinicLat == null || clinicLng == null) return 'Location captured · the clinic has no map location';
    final meters = haversineMeters(repLat, repLng, clinicLat, clinicLng);
    if (meters <= radiusMeters) return 'Within ${radiusMeters.round()} m of the clinic';
    final distance = meters >= 1000 ? '${(meters / 1000).toStringAsFixed(1)} km' : '${meters.round()} m';
    return '$distance from the clinic · will be marked for review';
  }

  /// Returns the validation level for the given distance.
  static GeofenceLevel levelFor(double meters, {double radiusMeters = softThresholdMeters}) {
    if (meters <= radiusMeters) return GeofenceLevel.ok;
    if (meters <= hardThresholdMeters) return GeofenceLevel.soft;
    return GeofenceLevel.hard;
  }

  /// Show the awareness bottom-sheet if needed.
  ///
  /// Returns `true` when the rep chooses to proceed (or no sheet was needed).
  /// Returns `false` only when the rep taps "Update location". The caller
  /// SHOULD still allow submission either way — this is a UX hint, not a gate.
  static Future<bool> maybeWarn(
    BuildContext context, {
    required double repLat,
    required double repLng,
    required double? clinicLat,
    required double? clinicLng,
    required String clinicName,
    double radiusMeters = softThresholdMeters,
    double accuracyMeters = 0,
    bool overrideEnabled = false,
  }) async {
    if (clinicLat == null || clinicLng == null) return true;
    final measured = haversineMeters(repLat, repLng, clinicLat, clinicLng);
    final dist = math.max(0, measured - math.max(0, accuracyMeters)).toDouble();
    final level = levelFor(dist, radiusMeters: radiusMeters);
    if (level == GeofenceLevel.ok || overrideEnabled) return true;

    final proceed = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
      ),
      builder: (sheetCtx) => _GeofenceSheet(
        clinicName: clinicName,
        distanceMeters: dist,
        level: level,
        radiusMeters: radiusMeters,
      ),
    );
    return proceed ?? true;
  }
}

enum GeofenceLevel { ok, soft, hard }

class _GeofenceSheet extends StatelessWidget {
  const _GeofenceSheet({
    required this.clinicName,
    required this.distanceMeters,
    required this.level,
    required this.radiusMeters,
  });

  final String clinicName;
  final double distanceMeters;
  final GeofenceLevel level;
  final double radiusMeters;

  String _formatDistance() {
    if (distanceMeters >= 1000) {
      return '${(distanceMeters / 1000).toStringAsFixed(1)} km';
    }
    return '${distanceMeters.round()} m';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isHard = level == GeofenceLevel.hard;
    final color = isHard ? AppColors.warning : AppColors.info;
    final icon = isHard ? Icons.location_off_outlined : Icons.location_searching;

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg,
          AppSpacing.lg,
          AppSpacing.lg,
          AppSpacing.lg,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(
                  color: theme.dividerColor,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: Icon(icon, color: color),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Text(
                    'Location check',
                    style: theme.textTheme.titleMedium
                        ?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            Text(
              'You appear to be ${_formatDistance()} from $clinicName, outside the approved ${radiusMeters.round()} m radius.',
              style: theme.textTheme.bodyLarge,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              isHard
                  ? 'This visit will be marked for review. You can still submit it if the clinic location is incorrect or you are meeting elsewhere.'
                  : 'Double-check that you have arrived at the clinic. You can still submit if this looks right.',
              style: theme.textTheme.bodyMedium
                  ?.copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => Navigator.of(context).pop(false),
                    child: const Text('Update location'),
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: FilledButton(
                    onPressed: () => Navigator.of(context).pop(true),
                    child: const Text('Continue anyway'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
