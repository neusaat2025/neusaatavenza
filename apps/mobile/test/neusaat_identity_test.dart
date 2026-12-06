// The app is Neusaat Avenza, package `com.neusaat.avenza`, on both platforms.
//
// It started as a copy of the Medigrand app (`com.medigrand.mgavenza`, "MG
// Avenza"). Shipping any of that identity would publish under the wrong name,
// collide with the Medigrand Play listing, or send push through Medigrand's
// Firebase project, so these pin the new identity and fail if the old one
// creeps back into the app's own sources.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/branding/tenant_branding.dart';

const _newId = 'com.neusaat.avenza';

void main() {
  final gradle = File('android/app/build.gradle.kts').readAsStringSync();

  test('Android package and name', () {
    expect(gradle, contains('applicationId = "$_newId"'));
    expect(gradle, contains('namespace = "$_newId"'));
    expect(gradle, contains('resValue("string", "app_name", "Neusaat Avenza")'));
    expect(File('android/app/src/main/kotlin/com/neusaat/avenza/MainActivity.kt').readAsStringSync(), startsWith('package $_newId'));
  });

  test('iOS bundle id and name', () {
    final project = File('ios/Runner.xcodeproj/project.pbxproj').readAsStringSync();
    expect(project, contains('PRODUCT_BUNDLE_IDENTIFIER = $_newId;'));
    expect(project, isNot(contains('pharmarepMobile')));
    expect(File('ios/Runner/Info.plist').readAsStringSync(), contains('<string>Neusaat Avenza</string>'));
  });

  test('a Firebase file for another package is never applied', () {
    expect(gradle, contains('googleServices.readText().contains("\\"$_newId\\"")'));
  });

  test('no built-in production address: a release names its API', () {
    final config = File('lib/core/config/app_config.dart').readAsStringSync();
    expect(config, isNot(contains('https://')));
  });

  test('a company with no branding falls back to Neusaat Avenza', () {
    const b = TenantBranding();
    expect(b.appName, 'Neusaat Avenza');
    expect(b.iconText, 'NA');
    expect(TenantBranding.fromJson(const {}).title, 'Neusaat Avenza');
  });

  test('no Medigrand identifier is left in the app, its plugin or platform files', () {
    final old = RegExp(r'medigrand|mgavenza|MG Avenza', caseSensitive: false);
    final hits = <String>[];
    for (final root in ['lib', 'android/app/src', 'ios/Runner', 'packages/avenza_diagnostics', 'integration_test']) {
      final dir = Directory(root);
      if (!dir.existsSync()) continue;
      for (final f in dir.listSync(recursive: true).whereType<File>()) {
        final p = f.path.replaceAll('\\', '/');
        if (p.contains('/build/') || p.contains('/.dart_tool/') || p.endsWith('GeneratedPluginRegistrant.java')) continue;
        if (!RegExp(r'\.(dart|kt|kts|xml|plist|yaml|swift|java)$').hasMatch(p)) continue;
        if (old.hasMatch(f.readAsStringSync())) hits.add(p);
      }
    }
    expect(hits, isEmpty);
  });
}
