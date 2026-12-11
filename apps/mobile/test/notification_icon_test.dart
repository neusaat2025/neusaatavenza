// The Avenza mark must show properly on every notification (2026-12-09).
//
// Foreground pushes and the app's own alerts used `@mipmap/ic_launcher`: an
// opaque square, which Android flattens to its alpha and draws as a plain white
// block in the status bar. Background pushes and the tracking notice used the
// launcher's monochrome layer, whose mark fills only half its canvas, so it
// showed as a speck. Every path now uses one status-bar icon cut for the job.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

const _densities = {'mdpi': 24, 'hdpi': 36, 'xhdpi': 48, 'xxhdpi': 72, 'xxxhdpi': 96};
const _res = 'android/app/src/main/res';

void main() {
  test('the status-bar icon exists at every density, transparent and filling its box', () {
    for (final entry in _densities.entries) {
      final file = File('$_res/drawable-${entry.key}/ic_stat_avenza.png');
      expect(file.existsSync(), isTrue, reason: file.path);
      final icon = img.decodePng(file.readAsBytesSync())!;
      expect(icon.width, entry.value, reason: file.path);
      expect(icon.height, entry.value, reason: file.path);
      var opaque = 0, minX = icon.width, maxX = -1;
      for (final p in icon) {
        if (p.a > 0 && (p.r < 250 || p.g < 250 || p.b < 250) && p.a > 128) {
          fail('${file.path}: status-bar icons must be white on transparent');
        }
        if (p.a > 128) {
          opaque++;
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
        }
      }
      // A launcher-style opaque square would be ~100%; the old mark was a speck.
      expect(opaque / (icon.width * icon.height), inInclusiveRange(0.08, 0.7), reason: file.path);
      expect((maxX - minX + 1) / icon.width, greaterThanOrEqualTo(0.75), reason: '${file.path} mark too small');
    }
  });

  test('background pushes, foreground pushes and the tracking notice all use it, in brand colour', () {
    final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
    expect(manifest, matches(RegExp(r'default_notification_icon"\s+android:resource="@drawable/ic_stat_avenza"')));
    expect(manifest, matches(RegExp(r'default_notification_color"\s+android:resource="@color/notification_brand"')));

    final service = File('lib/core/notifications/notifications_service.dart').readAsStringSync();
    expect(service, isNot(contains("'@mipmap/ic_launcher'")));
    expect(service, contains("AndroidInitializationSettings('@drawable/ic_stat_avenza')"));
    final details = RegExp(r'AndroidNotificationDetails\(').allMatches(service).length;
    expect(RegExp(r'icon: _statusIcon').allMatches(service).length, details, reason: 'every notification sets the icon');
    expect(RegExp(r'color: _brandColour').allMatches(service).length, details, reason: 'every notification sets the colour');

    final tracking = File('android/app/src/main/kotlin/com/neusaat/avenza/NativeFieldTrackingService.kt').readAsStringSync();
    expect(tracking, contains('.setSmallIcon(R.drawable.ic_stat_avenza)'));
  });
}
