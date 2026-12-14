import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/tokens.dart';

/// Phase 6 — Soft geofence validator.
///
/// **Non-blocking by default.** A company may choose to refuse check-ins
/// outside a client's radius (Settings › Security › Client location rules);
/// only then does [checkBlocking] stop a visit, and the server applies the
/// same rule. Otherwise the geofence is purely an awareness nudge.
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
    bool blocking = false,
  }) {
    if (clinicLat == null || clinicLng == null) return 'Location captured · the clinic has no map location';
    final meters = haversineMeters(repLat, repLng, clinicLat, clinicLng);
    if (meters <= radiusMeters) return 'Within ${radiusMeters.round()} m of the clinic';
    final distance = _format(meters);
    return blocking
        ? '$distance from the clinic · outside the ${radiusMeters.round()} m radius, check-in not allowed'
        : '$distance from the clinic · will be marked for review';
  }

  static String _format(double meters) =>
      meters >= 1000 ? '${(meters / 1000).toStringAsFixed(1)} km' : '${meters.round()} m';

  /// Why a check-in would be refused where the company blocks check-ins
  /// outside the radius, or null when it may go ahead. Mirrors the server's
  /// `checkInRefusal`: the reading gets the benefit of its accuracy, and a
  /// reading less precise than [maxAccuracyMeters] is refused outright.
  static String? blockReason({
    required double repLat,
    required double repLng,
    required double? clinicLat,
    required double? clinicLng,
    required String clinicName,
    required double radiusMeters,
    required double accuracyMeters,
    required int maxAccuracyMeters,
  }) {
    if (clinicLat == null || clinicLng == null) return null;
    if (accuracyMeters > maxAccuracyMeters) {
      return 'GPS is accurate to ±${accuracyMeters.round()} m. Move outdoors and try again (±$maxAccuracyMeters m needed to check in).';
    }
    final measured = haversineMeters(repLat, repLng, clinicLat, clinicLng);
    final dist = math.max(0, measured - math.max(0, accuracyMeters)).toDouble();
    if (dist <= radiusMeters) return null;
    return 'You are ${_format(dist)} from $clinicName. Check-in is allowed within ${radiusMeters.round()} m.';
  }

  /// Where the company blocks check-ins outside the radius: shows why and
  /// what to do. Returns [GeofenceBlockChoice.allowed] when inside.
  static Future<GeofenceBlockChoice> checkBlocking(
    BuildContext context, {
    required double repLat,
    required double repLng,
    required double? clinicLat,
    required double? clinicLng,
    required String clinicName,
    required double radiusMeters,
    required double accuracyMeters,
    required int maxAccuracyMeters,
  }) async {
    final reason = blockReason(repLat: repLat, repLng: repLng, clinicLat: clinicLat, clinicLng: clinicLng,
        clinicName: clinicName, radiusMeters: radiusMeters, accuracyMeters: accuracyMeters, maxAccuracyMeters: maxAccuracyMeters);
    if (reason == null) return GeofenceBlockChoice.allowed;
    final poorReading = accuracyMeters > maxAccuracyMeters;
    final choice = await showModalBottomSheet<GeofenceBlockChoice>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
      ),
      builder: (sheetCtx) => _BlockSheet(reason: reason, offerPinCorrection: !poorReading),
    );
    return choice ?? GeofenceBlockChoice.dismissed;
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

enum GeofenceBlockChoice { allowed, refresh, correctPin, dismissed }

class _BlockSheet extends StatelessWidget {
  const _BlockSheet({required this.reason, required this.offerPinCorrection});

  final String reason;
  final bool offerPinCorrection;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.warning.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: const Icon(Icons.location_off_outlined, color: AppColors.warning),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Text('Check-in not allowed here',
                    style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
              ),
            ]),
            const SizedBox(height: AppSpacing.md),
            Text(reason, style: theme.textTheme.bodyLarge),
            if (offerPinCorrection) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(
                'If you are at the client and the map pin is in the wrong place, ask to correct it. Your manager approves the change.',
                style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ],
            const SizedBox(height: AppSpacing.lg),
            Row(children: [
              if (offerPinCorrection) ...[
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => Navigator.of(context).pop(GeofenceBlockChoice.correctPin),
                    child: const Text('Correct the pin'),
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
              ],
              Expanded(
                child: FilledButton(
                  onPressed: () => Navigator.of(context).pop(GeofenceBlockChoice.refresh),
                  child: const Text('Refresh location'),
                ),
              ),
            ]),
          ],
        ),
      ),
    );
  }
}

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
