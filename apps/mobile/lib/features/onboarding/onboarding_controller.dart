import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// C1 — first-run onboarding gate.
///
/// Tracks whether the rep has completed the guided welcome + permission
/// pre-prompts. The flag is persisted with [SharedPreferences] so the flow is
/// shown exactly once per install. Stored separately from auth so it survives
/// logout/login.
class OnboardingController extends StateNotifier<OnboardingStatus> {
  OnboardingController() : super(OnboardingStatus.unknown) {
    _load();
  }

  static const _flag = 'onboarding_completed_v1';

  /// Resolve the flag, and never leave the status at [OnboardingStatus.unknown].
  ///
  /// The router treats `unknown` as "still bootstrapping" and holds the splash
  /// — a screen that starts no work of its own. This runs fire-and-forget from
  /// the constructor, so an exception from `SharedPreferences.getInstance()`
  /// (a corrupt prefs file, a restore onto a device that cannot read it) was
  /// an unhandled async error: swallowed in release, and the status stayed
  /// `unknown` for the life of the process. The app sat on the splash forever.
  ///
  /// Falling back to `pending` matches what an absent flag already does, so a
  /// rep whose prefs are unreadable walks the welcome flow again rather than
  /// staring at a spinner. Annoying once; not stuck.
  Future<void> _load() async {
    var done = false;
    try {
      final prefs = await SharedPreferences.getInstance();
      done = prefs.getBool(_flag) ?? false;
    } catch (error) {
      if (kDebugMode) debugPrint('Onboarding flag unreadable: $error');
    }
    state = done ? OnboardingStatus.completed : OnboardingStatus.pending;
  }

  /// Marks onboarding as completed and persists the flag.
  Future<void> complete() async {
    // The state moves regardless of whether the flag persists. If prefs are
    // unwritable the rep sees onboarding again next launch, which is a great
    // deal better than being unable to leave it now.
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_flag, true);
    } catch (error) {
      if (kDebugMode) debugPrint('Could not persist the onboarding flag: $error');
    }
    state = OnboardingStatus.completed;
  }
}

enum OnboardingStatus { unknown, pending, completed }

final onboardingControllerProvider =
    StateNotifierProvider<OnboardingController, OnboardingStatus>(
  (ref) => OnboardingController(),
);
