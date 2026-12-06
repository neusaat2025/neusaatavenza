// The Android build config, checked from Dart because nothing else checks it.
//
// Two failures this pins, both from removing the `dev` / `staging` product
// flavors — the removal was correct, but two things had been derived from the
// flavor list and quietly stopped working once it was empty:
//
//   - The Android Studio run configuration still asked for `--flavor prod`, so
//     every run from the IDE failed with "Task 'assembleProdDebug' not found".
//   - The release-keystore guard built its task names from `productFlavors`,
//     so it matched nothing and stopped guarding anything at all.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final gradle = File('android/app/build.gradle.kts').readAsStringSync();
  final iosInfo = File('ios/Runner/Info.plist').readAsStringSync();
  final pubspec = File('pubspec.yaml').readAsStringSync();

  group('no build variant is requested that Gradle does not define', () {
    test('the app defines no product flavors', () {
      // `dev` / `staging` suffixed the applicationId, and the Google Services
      // plugin refuses a package name with no client in google-services.json.
      // If flavors come back, everything below needs revisiting with them.
      expect(gradle, isNot(contains('productFlavors {')));
      expect(gradle, isNot(contains('flavorDimensions')));
    });

    test('no run configuration names a flavor', () {
      // A `buildFlavor` option here becomes `--flavor` when the IDE launches
      // the app, and with no flavors defined Gradle fails on a task name that
      // cannot exist. `flutter run` from a terminal reads none of this, so the
      // command line keeps working and only the IDE breaks — which makes it
      // look like an IDE fault rather than a stale config.
      //
      // Both directories, and the `.idea` one matters more: it holds the
      // configuration the IDE actually has selected, and it is gitignored, so
      // no search that respects ignore files will ever show it.
      for (final dir in [Directory('.run'), Directory('.idea/runConfigurations')]) {
        if (!dir.existsSync()) continue;
        for (final entity in dir.listSync()) {
          if (entity is! File || !entity.path.endsWith('.xml')) continue;
          expect(
            entity.readAsStringSync(),
            isNot(contains('buildFlavor')),
            reason: '${entity.path} requests a flavor, but the app defines none '
                '— the build fails with "Task \'assemble<Flavor>Debug\' not found"',
          );
        }
      }
    });

    test('CI does not ask for one either', () {
      // The release workflow passed `--flavor "$FLAVOR"`, so every `mobile-v*`
      // tag would have failed the same way the IDE run did — and nobody would
      // have found out until a release was cut.
      final workflow = File('../../.github/workflows/mobile-build.yml');
      if (!workflow.existsSync()) return;
      expect(
        workflow.readAsStringSync(),
        isNot(contains('--flavor')),
        reason: 'the release workflow requests a flavor the app does not define',
      );
    });
  });

  group('a release bundle cannot be signed with debug keys', () {
    test('the guard matches a task that exists', () {
      // It used to map over `productFlavors` — an empty list once the flavors
      // were gone, so the set was empty and the guard never fired. With no
      // flavors the app-bundle task is exactly `:app:bundleRelease`.
      expect(gradle, contains(':app:bundleRelease'));
      // Matched as interpolation rather than the bare identifier, which also
      // appears in the comment explaining why this changed.
      expect(gradle, isNot(contains(r'"bundle${')));
    });

    test('it still refuses rather than falling back to debug signing', () {
      // A debug-signed bundle costs a full build and a ~90 MB upload before
      // Play Console rejects it.
      expect(gradle, contains('hasReleaseKeystore'));
      expect(gradle, contains('throw GradleException('));
    });

    test('but only for a bundle, so --release APK builds still work', () {
      // `flutter run --release` on a machine with no keystore provisioned must
      // keep working; only the artifact that goes to Play is gated.
      expect(gradle, isNot(contains(':app:assembleRelease"')));
    });
  });

  test('the app name survives without the flavors that used to define it', () {
    // `android:label` points at `@string/app_name` and there is no strings.xml,
    // so this resValue is its only definition. It lived in the flavor blocks.
    expect(gradle, contains('resValue("string", "app_name", "Neusaat Avenza")'));
    expect(iosInfo, contains('<string>Neusaat Avenza</string>'));
  });

  test('release builds package the branded launcher icon on both platforms', () {
    expect(pubspec, contains('android: true'));
    expect(pubspec, contains('ios: true'));
    expect(File('assets/branding/app_icon.png').existsSync(), isTrue);
  });
}
