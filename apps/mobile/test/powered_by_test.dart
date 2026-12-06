import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/config/app_config.dart';

/// Neusaat's credit: small, at the bottom, never in a header — the client's
/// brand owns those. These keep the wording fixed and the spots from being
/// dropped by a refactor.
void main() {
  test('is spelled the one way', () {
    expect(AppConfig.vendorName, 'Neusaat Technologies');
    expect(AppConfig.poweredBy, 'Powered by Neusaat Technologies');
  });

  for (final file in [
    'lib/shared/widgets/app_shell.dart', // bottom of the More drawer
    'lib/features/auth/login_screen.dart', // bottom of sign-in
    'lib/features/splash/splash_screen.dart', // bottom edge of the splash
  ]) {
    test('is shown by $file', () {
      expect(File(file).readAsStringSync(), contains('AppConfig.poweredBy'));
    });
  }

  test('is credited in Settings › About', () {
    expect(File('lib/features/settings/settings_screen.dart').readAsStringSync(),
        contains('AppConfig.vendorName'));
  });
}
