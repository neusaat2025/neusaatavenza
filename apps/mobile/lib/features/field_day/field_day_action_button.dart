import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/field_day_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';
import '../../shared/widgets/animated_counter.dart';
import '../../shared/widgets/app_snack.dart';
import '../../core/location/tracking_reliability.dart';
import '../../shared/widgets/location_permission_gate.dart';
import 'field_day_controller.dart';
import 'field_day_progress.dart';
import '../../core/api/dcr_api.dart';

/// The check-in / check-out button, and the only place either is triggered.
///
/// It exists because the operation is slow and used to be silent. The button
/// now owns the whole feedback loop: it disables itself the instant it is
/// tapped, names the step it is on, shows how far along it is, and reports the
/// outcome — so the rep is never looking at a control that appears to have done
/// nothing.
class FieldDayActionButton extends ConsumerStatefulWidget {
  const FieldDayActionButton({
    required this.session,
    this.expanded = true,
    super.key,
  });

  /// Null means no day has been started yet.
  final FieldDaySessionModel? session;

  /// Full-width. False renders a compact button for tight rows.
  final bool expanded;

  @override
  ConsumerState<FieldDayActionButton> createState() => _FieldDayActionButtonState();
}

class _FieldDayActionButtonState extends ConsumerState<FieldDayActionButton> {
  bool get _checkedIn => widget.session?.active == true;
  bool get _resumable => widget.session?.resumable ?? true;

  Future<void> _checkIn() async {
    final resuming = widget.session != null;
    final accepted = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(resuming ? 'Check in again?' : 'Start field day?'),
        content: Text(
          resuming
              ? 'A selfie and precise location are required each time you check in. '
                  'Avenza resumes recording your route in the background and shows a '
                  'persistent notification until you check out again. Your stops so far '
                  'are kept.'
              : 'A start selfie and precise location are required. While the field day is '
                  'active, Avenza records your route in the background and shows a '
                  'persistent notification. Tracking stops at checkout or automatic closure.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton.icon(
            onPressed: () => Navigator.pop(context, true),
            icon: const Icon(Icons.play_arrow_rounded),
            label: const Text('Continue'),
          ),
        ],
      ),
    );
    if (accepted != true || !mounted) return;

    // Settled before the controller runs, and with a route out of a permanent
    // refusal. `startDay()` throws "Allow precise location before starting your
    // field day" when capture comes back null — true, but a rep who had already
    // refused twice got that same sentence every attempt with no way to act on
    // it, because Android stops showing the prompt after the second refusal.
    //
    // Foreground location is the whole requirement, and asking for more made
    // check-in impossible. This gate used to pass `needsBackground: true`, on
    // the reasonable-sounding grounds that a field day records a route while the
    // app is not in front. But the route is recorded by a *location foreground
    // service* (`FieldDayTrackingService`, and the notification config it
    // starts), which keeps running with the app backgrounded and the screen off
    // on a while-in-use grant alone — which is exactly why the manifest
    // deliberately does not declare ACCESS_BACKGROUND_LOCATION.
    //
    // And with that permission absent from the manifest, geolocator returns
    // `whileInUse` unconditionally on Android 10+ (see
    // PermissionManager.checkPermissionStatus: no background permission declared
    // means no `always`, whatever the rep grants). So requiring background here
    // was a gate nobody could pass: every check-in was refused, and the dialog's
    // "Open settings" led to a permission page with no "Allow all the time" on
    // it to find. `permission_recovery_test.dart` pins the two halves together.
    final allowed = await LocationPermissionGate.ensure(
      context,
      ref,
      reason: 'record your route while your field day is running',
    );
    if (!allowed || !mounted) return;

    // Precise location, battery saving and the phone maker's auto-start switch
    // decide whether the route keeps recording. Asked here, never blocking.
    await TrackingReliabilityPrompt.ensure(context);
    if (!mounted) return;

    AppHaptics.light();
    final notificationsVisible = await ref.read(fieldDayControllerProvider.notifier).startDay();
    if (!notificationsVisible && mounted) {
      // A dialog rather than a snack, and one that can actually fix it. The
      // snack said "Enable notifications in Settings" and offered no way there
      // — and once notifications have been refused twice the system stops
      // prompting, so the rep had no route at all.
      //
      // Not blocking: tracking is already running, and the missing banner is
      // Play-policy visibility rather than a broken field day.
      await PermissionRecoveryDialog.show(
        context,
        title: 'Notifications are off',
        message: 'Your field day is running, but without notifications you will '
            'not see the banner showing that your location is being recorded.',
      );
    }
  }

  Future<void> _checkOut() async {
    // Told up front, so the camera is never a surprise after confirming.
    final requireSelfie = ref.read(fieldDayConfigProvider).valueOrNull?.requireEndSelfie ?? false;
    final accepted = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Check out?'),
        content: Text(
          '${requireSelfie ? 'You will be asked for a selfie, which is recorded with your current location. Pending location evidence is synchronized before tracking stops. ' : 'Your pending location evidence will be synchronized before tracking stops. '}'
          'Your route stops being recorded until you check in again. You can check '
          'in as many times as you need today.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not yet')),
          FilledButton.icon(
            onPressed: () => Navigator.pop(context, true),
            icon: Icon(requireSelfie ? Icons.camera_alt_outlined : Icons.stop_circle_outlined),
            label: Text(requireSelfie ? 'Take selfie & check out' : 'Check out'),
          ),
        ],
      ),
    );
    if (accepted != true || !mounted) return;

    AppHaptics.light();
    try {
      await ref.read(fieldDayControllerProvider.notifier).checkout(requireSelfie: requireSelfie);
    } catch (_) {
      // Surfaced by the progress listener below; rethrowing here would only
      // produce an unhandled async error.
    }
  }

  @override
  Widget build(BuildContext context) {
    final progress = ref.watch(fieldDayProgressProvider);

    // Terminal states are announced once and then cleared, so the button
    // returns to normal without the caller having to reset anything.
    ref.listen(fieldDayProgressProvider, (previous, next) {
      if (previous?.phase == next.phase) return;
      if (next.succeeded) {
        // Today's DCR shows the check-in and check-out times; refresh it so it
        // does not still say "still out" after checking out.
        ref.invalidate(dcrTodayProvider);
        AppHaptics.success();
        SuccessFlashOverlay.show(
          context,
          message: next.action == FieldDayAction.checkOut ? 'Checked out' : 'Checked in',
        );
        Future<void>.delayed(AppMotion.slow, () {
          if (mounted) ref.read(fieldDayProgressProvider.notifier).reset();
        });
      } else if (next.failed) {
        AppHaptics.error();
        if (next.permissionDenied) {
          // A refused permission is not something a snack can fix — the system
          // has stopped prompting, so the only way forward is the settings page.
          unawaited(PermissionRecoveryDialog.show(
            context,
            title: 'Permission needed',
            message: '${next.error} A check-in needs it to record where and '
                'when your field day started.',
          ));
        } else {
          showAppSnack(context, next.error ?? 'Something went wrong', error: true);
        }
        Future<void>.delayed(const Duration(seconds: 3), () {
          if (mounted) ref.read(fieldDayProgressProvider.notifier).reset();
        });
      }
    });

    if (!_checkedIn && !_resumable) return const SizedBox.shrink();

    final action = _checkedIn ? FieldDayAction.checkOut : FieldDayAction.checkIn;
    final busy = progress.isBusyWith(action);
    // Disabled — not merely ignored — while *either* action runs, so the
    // control visibly stops accepting input rather than silently swallowing
    // taps.
    final onPressed = progress.busy ? null : (_checkedIn ? _checkOut : _checkIn);

    final label = busy
        ? (progress.message ?? 'Working…')
        : _checkedIn
            ? 'Check out'
            : widget.session == null
                ? 'Start day'
                : 'Check in again';

    final button = _checkedIn
        ? OutlinedButton.icon(
            onPressed: onPressed,
            icon: _leading(busy, Icons.stop_circle_outlined, AppColors.danger),
            label: Text(label, overflow: TextOverflow.ellipsis),
          )
        : FilledButton.icon(
            onPressed: onPressed,
            icon: _leading(busy, Icons.play_arrow_rounded, Colors.white),
            label: Text(label, overflow: TextOverflow.ellipsis),
          );

    return Column(
      // `stretch` needs a bounded width. The compact variant is dropped into
      // rows that do not provide one, which asserted with an infinite-width
      // constraint the moment it rendered.
      crossAxisAlignment: widget.expanded ? CrossAxisAlignment.stretch : CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Semantics(
          // Screen readers get the step too, not just a spinner.
          liveRegion: busy,
          button: true,
          enabled: onPressed != null,
          label: label,
          child: button,
        ),
        // A coarse five-step bar. Deliberately not a smooth fake percentage:
        // it moves when something real happens and is still otherwise.
        AnimatedSize(
          duration: AppMotion.fast,
          curve: AppMotion.curveInOut,
          child: busy
              ? Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.sm),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(AppRadius.full),
                    child: TweenAnimationBuilder<double>(
                      tween: Tween(begin: 0, end: progress.fraction),
                      duration: AppMotion.normal,
                      curve: AppMotion.curveOut,
                      builder: (context, value, _) => LinearProgressIndicator(
                        value: value,
                        minHeight: 4,
                        backgroundColor: AppColors.brand500.withValues(alpha: 0.14),
                        valueColor: const AlwaysStoppedAnimation(AppColors.brand500),
                      ),
                    ),
                  ),
                )
              : const SizedBox.shrink(),
        ),
      ],
    );
  }

  Widget _leading(bool busy, IconData icon, Color spinnerColor) => busy
      ? SizedBox(
          width: 18,
          height: 18,
          child: CircularProgressIndicator(strokeWidth: 2.2, color: spinnerColor),
        )
      : Icon(icon);
}
