import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Demo mode for screenshots, sales demos, and Play-Store previews.
///
/// Activates when **either**:
///   * the app is running in `kDebugMode`, **or**
///   * the user triple-taps the version-number row on Settings.
///
/// While enabled, network requests are intercepted by the demo fixtures so the
/// UI looks fully populated even with no backend. The toggle is invisible in
/// release builds unless explicitly enabled by the user.
class DemoMode {
  DemoMode._();
  static final instance = DemoMode._();

  static const _flag = 'demo_mode_enabled';
  static const _allowReleaseDemo = bool.fromEnvironment('ALLOW_DEMO_MODE');

  bool _enabled = false;
  bool get _canUseDemo => kDebugMode || _allowReleaseDemo;
  bool get isEnabled => _canUseDemo && (kDebugMode || _enabled);

  Future<void> load() async {
    if (!_canUseDemo) {
      _enabled = false;
      return;
    }
    final prefs = await SharedPreferences.getInstance();
    _enabled = prefs.getBool(_flag) ?? false;
  }

  Future<void> enable() async {
    if (!_canUseDemo) return;
    _enabled = true;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_flag, true);
  }

  Future<void> disable() async {
    _enabled = false;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_flag, false);
  }

  /// Increments the secret tap counter on the settings version row. Returns
  /// true if demo-mode just flipped on.
  int _tapStreak = 0;
  DateTime _lastTap = DateTime.fromMillisecondsSinceEpoch(0);

  Future<bool> recordVersionTap() async {
    if (!_canUseDemo) return false;
    final now = DateTime.now();
    if (now.difference(_lastTap).inSeconds > 1) {
      _tapStreak = 0;
    }
    _tapStreak += 1;
    _lastTap = now;
    if (_tapStreak >= 3) {
      _tapStreak = 0;
      if (_enabled) {
        await disable();
        return false;
      }
      await enable();
      return true;
    }
    return false;
  }
}

final demoModeProvider = Provider<DemoMode>((_) => DemoMode.instance);
