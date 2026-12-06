import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/location/field_day_tracking_service.dart';
import 'package:pharmarep_mobile/core/location/tracking_reliability.dart';

/// A reported day had 63 points over five hours and ~299 minutes of "gaps".
/// These pin the phone-side fixes: the backup fix cadence, keeping the tracker
/// alive when the app is swiped away, and asking for the settings Android uses
/// to freeze it.
void main() {
  group('backup fix cadence', () {
    final now = DateTime(2026, 10, 1, 10);

    test('fixes once 75 s have passed, so a still phone never goes 300 s silent', () {
      expect(watchdogShouldCapture(now.subtract(const Duration(seconds: 74)), now), isFalse);
      expect(watchdogShouldCapture(now.subtract(const Duration(seconds: 75)), now), isTrue);
      expect(watchdogShouldCapture(null, now), isTrue);
    });

    test('worst-case spacing stays under the server gap rule', () {
      // Fix due at 75 s, seen by the next 60 s tick, plus up to 20 s for the fix.
      final worst = kWatchdogStaleAfter + kWatchdogTick + const Duration(seconds: 20);
      expect(worst.inSeconds, lessThan(300));
    });
  });

  group('phones that need their own auto-start switch', () {
    test('known battery-aggressive brands', () {
      for (final brand in ['Xiaomi', 'redmi', 'OPPO', 'realme', 'vivo', 'OnePlus', 'HUAWEI', 'honor', 'Samsung']) {
        expect(TrackingReliability.needsAutoStartHelp(brand), isTrue, reason: brand);
      }
    });

    test('everyone else is not bothered', () {
      for (final brand in ['google', 'motorola', '']) {
        expect(TrackingReliability.needsAutoStartHelp(brand), isFalse, reason: brand);
      }
    });
  });

  group('wiring', () {
    final tracker = File('lib/core/location/field_day_tracking_service.dart').readAsStringSync();
    final button = File('lib/features/field_day/field_day_action_button.dart').readAsStringSync();
    final activity = File('android/app/src/main/kotlin/com/neusaat/avenza/MainActivity.kt').readAsStringSync();
    final manifest = File('android/app/src/main/AndroidManifest.xml')
        .readAsStringSync()
        .replaceAll(RegExp(r'<!--[\s\S]*?-->'), '');
    final nativeService = File('android/app/src/main/kotlin/com/neusaat/avenza/NativeFieldTrackingService.kt').readAsStringSync();

    test('swiping the app away does not stop a recording field day', () {
      expect(tracker, contains('TrackingReliability.setKeepAlive(true)'));
      expect(tracker, contains('TrackingReliability.setKeepAlive(false)'));
      expect(activity, contains('provideFlutterEngine'));
      expect(activity, contains('TrackingReliabilityPlugin.keepAlive'));
      expect(manifest, contains('.NativeFieldTrackingService'));
      expect(nativeService, contains('START_STICKY'));
      expect(nativeService, contains('store.append(row)'));
    });

    test('the start of a field day asks for the settings that keep it recording', () {
      expect(button, contains('TrackingReliabilityPrompt.ensure(context)'));
      // After the location gate, before the day starts.
      expect(button.indexOf('TrackingReliabilityPrompt.ensure'),
          greaterThan(button.indexOf('LocationPermissionGate.ensure(')));
      expect(button.indexOf('TrackingReliabilityPrompt.ensure'),
          lessThan(button.indexOf('.startDay()')));
    });

    test('the battery exemption can actually be requested', () {
      expect(manifest, contains('android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'));
    });

    test('background location stays undeclared (no Play special review)', () {
      expect(manifest, isNot(contains('android.permission.ACCESS_BACKGROUND_LOCATION')));
    });
  });
}
