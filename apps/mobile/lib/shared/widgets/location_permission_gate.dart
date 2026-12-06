import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/permissions/app_settings.dart';
import '../../core/permissions/location_access.dart';
import '../../core/theme/tokens.dart';

/// Ask for location, explain it, and offer the only route that actually fixes a
/// permanent refusal.
///
/// The app checked permission in twenty-two places and offered a way out in
/// none of them. Once a rep had refused twice, Android stops showing the prompt
/// entirely — `requestPermission()` returns `deniedForever` instantly — so the
/// feature simply did nothing, every time, with no explanation and no way back
/// short of the rep knowing to visit Android settings themselves.
///
/// Returns true when access is granted and the caller may proceed.
class LocationPermissionGate {
  /// Ensure location access, prompting and explaining as needed.
  ///
  /// [reason] completes the sentence "Location is needed to …" and is the only
  /// thing a caller has to supply — the state-specific wording comes from
  /// [LocationAccess] so every screen says the same thing about the same state.
  ///
  /// There is no "needs background" option, deliberately. It existed, the field
  /// day check-in was its only caller, and because the manifest declares no
  /// background location permission it was a gate no rep could pass — see
  /// `LocationAccess`.
  static Future<bool> ensure(
    BuildContext context,
    WidgetRef ref, {
    required String reason,
    /// When false the caller can carry on without location — the dialog offers
    /// to continue instead of only offering to fix it.
    bool required = true,
  }) async {
    final service = ref.read(locationAccessServiceProvider);
    final access = await service.ensure();
    if (access.isGranted) return true;
    if (!context.mounted) return false;

    final resolved = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => _LocationDialog(
        access: access,
        reason: reason,
        required: required,
        service: service,
      ),
    );

    // Re-check rather than trusting the trip to settings: the rep may have
    // granted it, changed nothing, or come back by the back button, and the
    // three are indistinguishable from here.
    if (resolved == true) {
      return (await service.check()).isGranted;
    }
    return false;
  }
}

class _LocationDialog extends StatelessWidget {
  const _LocationDialog({
    required this.access,
    required this.reason,
    required this.required,
    required this.service,
  });

  final LocationAccess access;
  final String reason;
  final bool required;
  final LocationAccessService service;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return AlertDialog(
      icon: Icon(
        access == LocationAccess.serviceDisabled
            ? Icons.location_disabled
            : Icons.location_on_outlined,
        color: AppColors.warning,
      ),
      title: const Text('Location needed'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Why first — a permission request without a reason is the one people
          // refuse, and a refusal here is what created this dead end.
          Text('Location is needed to $reason.', style: AppTextStyles.bodyMd),
          const SizedBox(height: AppSpacing.sm),
          Text(access.message, style: AppTextStyles.bodySm.copyWith(color: muted)),
          if (access.needsSettings) ...[
            const SizedBox(height: AppSpacing.sm),
            Text(
              access == LocationAccess.serviceDisabled
                  ? 'Switch location on, then come back to this screen.'
                  : 'Open settings, allow Location, then come back to this screen.',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context, false),
          // A required action says "Cancel" because there is nothing to
          // continue to; an optional one says "Not now" and lets them past.
          child: Text(required ? 'Cancel' : 'Continue without location'),
        ),
        FilledButton(
          onPressed: () async {
            if (access.needsSettings) {
              await service.openSettingsFor(access);
            }
            if (context.mounted) Navigator.pop(context, true);
          },
          child: Text(access.actionLabel),
        ),
      ],
    );
  }
}

/// A permission the system will no longer prompt for, and the way back.
///
/// Used for camera and notifications, which have no location-style state
/// machine but land in the same dead end: once refused twice, the platform
/// stops asking and every message in the app said "enable it in Settings"
/// without offering to take anybody there.
class PermissionRecoveryDialog {
  static Future<void> show(
    BuildContext context, {
    required String title,
    required String message,
  }) async {
    final open = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        icon: const Icon(Icons.lock_outline, color: AppColors.warning),
        title: Text(title),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(message, style: AppTextStyles.bodyMd),
            const SizedBox(height: AppSpacing.sm),
            Text(
              'Open settings, allow it, then come back to this screen.',
              style: AppTextStyles.labelSm.copyWith(
                color: Theme.of(dialogContext).colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Open settings'),
          ),
        ],
      ),
    );
    if (open == true) await openAppSettingsPage();
  }
}
