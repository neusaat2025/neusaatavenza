import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Which long-running field-day operation is in flight.
enum FieldDayAction { none, checkIn, checkOut }

/// The step a check-in or check-out has reached.
///
/// Checking in is not one call. It waits on a GPS fix, runs integrity checks on
/// it, opens the camera, uploads the photo, and only then posts the session —
/// several seconds on a good connection and much longer on a bad one. The UI
/// used to show nothing at all between the tap and the result, so reps read the
/// button as dead and tapped it again. Naming the step is the cheapest way to
/// make the wait legible.
enum FieldDayPhase {
  idle,

  /// Waiting on a GPS fix.
  locating,

  /// Integrity checks on that fix — accuracy, staleness, mock detection.
  verifying,

  /// Camera open, waiting on the selfie.
  capturing,

  /// Uploading the selfie.
  uploading,

  /// Flushing queued location evidence before the session closes.
  syncing,

  /// Posting the session itself.
  submitting,

  success,
  failed,
}

/// Snapshot of an in-flight check-in or check-out.
class FieldDayProgress {
  const FieldDayProgress({
    this.action = FieldDayAction.none,
    this.phase = FieldDayPhase.idle,
    this.error,
    this.permissionDenied = false,
  });

  final FieldDayAction action;
  final FieldDayPhase phase;
  final String? error;

  /// The failure was a refused permission rather than something transient.
  ///
  /// Carried so the button can offer a route to settings: once camera or
  /// location access has been refused twice the system stops prompting, and a
  /// snack telling the rep to "enable it in Settings" left them to find their
  /// own way there — which is the shape of every permission dead end in the app.
  final bool permissionDenied;

  static const idle = FieldDayProgress();

  /// True while an operation owns the button. Success and failure are terminal
  /// display states, not work, so neither counts as busy.
  bool get busy => switch (phase) {
        FieldDayPhase.idle || FieldDayPhase.success || FieldDayPhase.failed => false,
        _ => true,
      };

  bool get succeeded => phase == FieldDayPhase.success;
  bool get failed => phase == FieldDayPhase.failed;

  /// Whether *this* action is the one running. Both buttons can be on screen at
  /// once during a state change, and only the tapped one should spin.
  bool isBusyWith(FieldDayAction candidate) => busy && action == candidate;

  /// What to show on the button while it works. Null when nothing is running.
  String? get message {
    if (!busy) return null;
    final checkingOut = action == FieldDayAction.checkOut;
    return switch (phase) {
      FieldDayPhase.locating => 'Capturing GPS…',
      FieldDayPhase.verifying => 'Verifying location…',
      FieldDayPhase.capturing => 'Waiting for your photo…',
      FieldDayPhase.uploading => 'Uploading photo…',
      FieldDayPhase.syncing => 'Syncing your route…',
      FieldDayPhase.submitting =>
        checkingOut ? 'Closing your session…' : 'Updating attendance…',
      _ => checkingOut ? 'Checking you out…' : 'Checking you in…',
    };
  }

  /// Rough completion, for the thin bar under the button. Deliberately coarse:
  /// a fake smooth percentage would be a lie, whereas five visible steps match
  /// what is actually happening.
  double get fraction => switch (phase) {
        FieldDayPhase.locating => 0.15,
        FieldDayPhase.verifying => 0.32,
        FieldDayPhase.capturing => 0.50,
        FieldDayPhase.uploading => 0.68,
        FieldDayPhase.syncing => 0.80,
        FieldDayPhase.submitting => 0.92,
        FieldDayPhase.success => 1,
        _ => 0,
      };

  FieldDayProgress copyWith({FieldDayAction? action, FieldDayPhase? phase, String? error}) =>
      FieldDayProgress(
        action: action ?? this.action,
        phase: phase ?? this.phase,
        error: error ?? this.error,
      );
}

class FieldDayProgressNotifier extends Notifier<FieldDayProgress> {
  @override
  FieldDayProgress build() => FieldDayProgress.idle;

  /// Claim the button for [action].
  ///
  /// Returns false when something is already running, and the caller **must**
  /// abandon its attempt. This is the single duplicate-submit guard: disabling
  /// the button in the UI stops the common case, but not a second tap that
  /// landed in the same frame, nor a caller reached from another screen.
  bool begin(FieldDayAction action) {
    if (state.busy) return false;
    state = FieldDayProgress(action: action, phase: FieldDayPhase.locating);
    return true;
  }

  /// Advance the running operation. Ignored once it has finished, so a late
  /// callback cannot resurrect a completed spinner.
  void to(FieldDayPhase phase) {
    if (!state.busy) return;
    state = state.copyWith(phase: phase);
  }

  void succeed() {
    state = FieldDayProgress(action: state.action, phase: FieldDayPhase.success);
  }

  void fail(String error, {bool permissionDenied = false}) {
    state = FieldDayProgress(
      action: state.action,
      phase: FieldDayPhase.failed,
      error: error,
      permissionDenied: permissionDenied,
    );
  }

  /// Back to a plain button. Called once the success or failure has been shown.
  void reset() => state = FieldDayProgress.idle;
}

final fieldDayProgressProvider =
    NotifierProvider<FieldDayProgressNotifier, FieldDayProgress>(FieldDayProgressNotifier.new);
