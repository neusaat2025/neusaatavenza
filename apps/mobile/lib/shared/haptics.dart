import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Centralised haptic feedback. All calls are wrapped in try/catch so that
/// devices without haptics (or with haptics disabled in OS settings) silently
/// no-op instead of crashing or logging spam.
class AppHaptics {
  AppHaptics._();

  static bool _reduceMotion = false;

  /// Should be called once early in app boot (e.g. from `main.dart` after
  /// `WidgetsFlutterBinding.ensureInitialized()`). Picks up the user's OS
  /// "reduce motion" / "disable system animations" preference so that we can
  /// turn haptics off automatically for accessibility.
  static void init() {
    try {
      final features = WidgetsBinding.instance.platformDispatcher.accessibilityFeatures;
      _reduceMotion = features.disableAnimations;
    } catch (_) {
      _reduceMotion = false;
    }
  }

  static bool get isMuted => _reduceMotion;

  static Future<void> _safe(Future<void> Function() fn) async {
    if (_reduceMotion) return;
    try {
      await fn();
    } catch (_) {
      // Silently swallow — device may not support haptics.
    }
  }

  static Future<void> light() => _safe(HapticFeedback.lightImpact);
  static Future<void> medium() => _safe(HapticFeedback.mediumImpact);
  static Future<void> heavy() => _safe(HapticFeedback.heavyImpact);
  static Future<void> select() => _safe(HapticFeedback.selectionClick);

  /// Soft double-tap pattern for positive confirmations (visit logged,
  /// DCR approved, etc.).
  static Future<void> success() async {
    if (_reduceMotion) return;
    try {
      await HapticFeedback.lightImpact();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      await HapticFeedback.lightImpact();
    } catch (_) {}
  }

  /// Heavy double-tap pattern for errors / rejections.
  static Future<void> error() async {
    if (_reduceMotion) return;
    try {
      await HapticFeedback.heavyImpact();
      await Future<void>.delayed(const Duration(milliseconds: 100));
      await HapticFeedback.heavyImpact();
    } catch (_) {}
  }
}
