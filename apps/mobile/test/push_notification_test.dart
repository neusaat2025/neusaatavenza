// Push notifications, on the client side.
//
// Three of these pin defects that made push impossible before:
//   - The registration call never sent `platform`, which the API's `FcmBody`
//     requires — so every registration 400d and the catch swallowed it. No
//     device was ever reachable.
//   - The Google Services Gradle plugin was never applied, so
//     `Firebase.initializeApp()` threw and the whole FCM block was skipped.
//   - There was no background handler and no tap handling, so a delivered
//     notification could not open anything.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/notifications/notification_routes.dart';
import 'package:pharmarep_mobile/core/router/app_router.dart';

void main() {
  group('a notification cannot navigate anywhere it likes', () {
    test('payroll alerts reach the authorized reconciliation screen', () {
      expect(sanitizeNotificationRoute('/payroll-status?request=claim-1'),
          '/payroll-status?request=claim-1');
      expect(
          sanitizeNotificationRoute(
              'https://example.com/payroll-status?request=claim-1'),
          AppRoutes.notifications);
      expect(sanitizeNotificationRoute('/settings/integrations/payroll'),
          '/settings/integrations/payroll');
      expect(
          sanitizeNotificationRoute(
              'https://example.com/settings/integrations/payroll'),
          AppRoutes.notifications);
    });
    test('an allowlisted route is kept', () {
      expect(sanitizeNotificationRoute(AppRoutes.dcr), AppRoutes.dcr);
      expect(sanitizeNotificationRoute(AppRoutes.appeal), AppRoutes.appeal);
    });

    test('an unknown route falls back rather than throwing inside go()', () {
      // A stale route from an older server build would otherwise leave the app
      // on a blank screen.
      expect(sanitizeNotificationRoute('/not-a-real-route'),
          AppRoutes.notifications);
    });

    test('an empty or missing route still lands somewhere', () {
      // The rep tapped something and is owed a destination.
      expect(sanitizeNotificationRoute(null), AppRoutes.notifications);
      expect(sanitizeNotificationRoute(''), AppRoutes.notifications);
      expect(sanitizeNotificationRoute('   '), AppRoutes.notifications);
    });

    test('surrounding whitespace does not defeat the allowlist', () {
      expect(sanitizeNotificationRoute('  ${AppRoutes.dcr}  '), AppRoutes.dcr);
    });

    test('every allowlisted route is one the router actually declares', () {
      // A route in this set that the router does not serve is a dead link the
      // allowlist would happily hand to `go()`.
      final router = File('lib/core/router/app_router.dart').readAsStringSync();
      for (final route in notificationDeepLinkRoutes) {
        expect(router, contains("'$route'"),
            reason: '$route is not declared in AppRoutes');
      }
    });

    test('the allowlist is deep-link targets, not the whole app', () {
      // Login, splash and onboarding are not notification destinations.
      expect(notificationDeepLinkRoutes, isNot(contains(AppRoutes.login)));
      expect(notificationDeepLinkRoutes, isNot(contains(AppRoutes.splash)));
      expect(notificationDeepLinkRoutes, isNot(contains(AppRoutes.onboarding)));
    });
  });

  group('the client is wired the way the API expects', () {
    final service = File('lib/core/notifications/notifications_service.dart')
        .readAsStringSync();

    test('registration sends platform and deviceId, which the API requires',
        () {
      // `FcmBody` requires `platform`; sending only the token 400d every time.
      expect(service, contains("'platform':"));
      expect(service, contains("'deviceId':"));
    });

    test('registration is retried after authentication becomes available', () {
      final auth =
          File('lib/features/auth/auth_notifier.dart').readAsStringSync();
      expect(service, contains('syncTokenRegistration'));
      expect(auth, contains('syncTokenRegistration()'));
    });

    test('foreground approval messages use the approvals channel', () {
      expect(service, contains("category == 'approval'"));
      expect(service, contains('_channels[1]'));
    });

    test('the device id is minted and stored, not derived from hardware', () {
      // Play restricts hardware identifiers, and a reinstall gets a new FCM
      // token anyway — so a new device row is the correct outcome.
      expect(service, contains('_deviceIdKey'));
      expect(service, contains('SharedPreferences'));
      expect(service, isNot(contains('androidId')));
    });

    test('signing out drops this device', () {
      // A shared handset would otherwise keep delivering the previous rep's
      // approvals to whoever signs in next.
      expect(service, contains('unregisterDevice'));
      expect(service, contains("delete<dynamic>('/mobile/fcm-token/"));
    });

    test('a background handler is registered as a top-level entry point', () {
      // Android runs it in its own isolate; a closure or a method would not
      // survive tree-shaking in release.
      expect(service, contains("@pragma('vm:entry-point')"));
      expect(service, contains('FirebaseMessaging.onBackgroundMessage('));
      expect(service,
          contains('Future<void> firebaseMessagingBackgroundHandler('));
    });

    test('a tapped notification is handled from both background and cold start',
        () {
      expect(service, contains('FirebaseMessaging.onMessageOpenedApp'));
      expect(service, contains('getInitialMessage()'));
      expect(service, contains('_pendingRoute'));
    });

    test('the tapped route is sanitised before it reaches the router', () {
      expect(service, contains('sanitizeNotificationRoute('));
    });

    test('channel ids match the ones the server addresses', () {
      // Android silently drops a notification sent to a channel that does not
      // exist on the device, so these must agree exactly.
      final push =
          File('../api/src/services/push.service.ts').readAsStringSync();
      for (final id in [
        'pharmarep_default',
        'pharmarep_approvals',
        'pharmarep_security'
      ]) {
        expect(service, contains("'$id'"),
            reason: '$id channel is not created on the client');
        expect(push, contains('"$id"'),
            reason: '$id is not addressed by the server');
      }
    });
  });

  group('a backgrounded message can still be drawn', () {
    final manifest =
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
    final service = File('lib/core/notifications/notifications_service.dart')
        .readAsStringSync();

    test('a default channel is declared for messages the app cannot handle',
        () {
      // When a message arrives backgrounded or killed, the FCM SDK builds the
      // notification itself and no Dart runs. Without this, Android 8+ posts it
      // to an SDK-created "Miscellaneous" channel outside the app's own — so a
      // rep who muted a category still gets it, at the wrong importance.
      expect(
          manifest,
          contains(
              'com.google.firebase.messaging.default_notification_channel_id'));
    });

    test('the declared default is a channel the app actually creates', () {
      // Naming a channel that does not exist is the same as naming none.
      final after = manifest.split('default_notification_channel_id').last;
      final value =
          RegExp('android:value="([^"]+)"').firstMatch(after)?.group(1);
      expect(value, isNotNull, reason: 'no default channel value found');
      expect(service, contains("'$value'"),
          reason: '$value is declared but never created in Dart');
    });

    test('a white status-bar icon is declared', () {
      // Falling back to the launcher icon renders a plain white square: the
      // status bar keeps only the alpha channel of whatever it is given. The
      // launcher's monochrome layer is half empty and showed as a speck, so
      // the icon is cut for the status bar (see notification_icon_test.dart).
      expect(manifest,
          contains('com.google.firebase.messaging.default_notification_icon'));
      expect(manifest, contains('@drawable/ic_stat_avenza'));
    });

    test('that icon exists in every density Android will look in', () {
      for (final density in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
        expect(
          File('android/app/src/main/res/drawable-$density/ic_stat_avenza.png')
              .existsSync(),
          isTrue,
          reason: 'ic_stat_avenza is missing for $density',
        );
      }
    });
  });

  group('the delivery check proves the whole chain', () {
    final diag =
        File('lib/core/notifications/fcm_diagnostics.dart').readAsStringSync();
    final settings =
        File('lib/features/settings/settings_screen.dart').readAsStringSync();
    final service = File('lib/core/notifications/notifications_service.dart')
        .readAsStringSync();

    test('it asks the server to send, rather than showing a local notification',
        () {
      // The old button displayed a *local* notification and reported
      // "Notifications are working" — proving the channel existed and nothing
      // about FCM. It said push worked on devices where none would arrive.
      expect(diag, contains("post<dynamic>('/mobile/fcm-test')"));
      expect(settings, isNot(contains('showTestNotification')));
    });

    test('it listens before it sends', () {
      // A fast delivery would otherwise arrive before the subscription existed
      // and be recorded as a failure.
      final listenAt = diag.indexOf('FirebaseMessaging.onMessage.listen');
      final sendAt = diag.indexOf("post<dynamic>('/mobile/fcm-test')");
      expect(listenAt, greaterThan(0));
      expect(listenAt, lessThan(sendAt),
          reason: 'the send happens before the listener exists');
    });

    test('it matches the exact message it sent', () {
      // Any other notification arriving mid-check would otherwise read as
      // success.
      expect(diag, contains("message.data['eventId']"));
      expect(diag, contains('id == expectedEventId'));
    });

    test('every failure carries what to do about it', () {
      // A bare "not delivered" sends somebody looking in the wrong place.
      for (final status in [
        'notConfigured',
        'permissionDenied',
        'tokenUnavailable',
        'registrationFailed',
        'senderUnavailable',
        'suppressed',
        'notDelivered',
      ]) {
        expect(diag, contains(status), reason: '$status is not reported');
      }
      expect(diag, contains('fix:'));
    });

    test('a suppressed send is distinguished from a broken one', () {
      // Quiet hours and a switched-off category are settings, not faults, and
      // waiting them out to a timeout would report the wrong problem.
      expect(diag, contains("skipped == 'disabled'"));
      expect(diag, contains("'quiet_hours'"));
      expect(diag, contains("'no_device'"));
    });

    test('the diagnostic can see a registration failure the app normally hides',
        () {
      // Ordinary registration swallows errors on purpose — a rep can do nothing
      // about one. The check exists to find out why nothing arrives, so it
      // cannot use a call that hides the answer.
      expect(service, contains('rethrowOnFailure'));
      expect(diag, contains('rethrowOnFailure: true'));
    });

    test('the test message does not use the category that bypasses settings',
        () {
      // `security` overrides quiet hours and preferences, so testing with it
      // would report success on a device suppressing every real notification.
      expect(diag, isNot(contains("category: 'security'")));
    });
  });

  group('the build works with or without the Firebase secret', () {
    final appGradle = File('android/app/build.gradle.kts').readAsStringSync();
    final settingsGradle =
        File('android/settings.gradle.kts').readAsStringSync();

    test('the Google Services plugin is declared', () {
      // Without it the JSON is never compiled into resources and
      // `Firebase.initializeApp()` throws — which is why FCM never ran at all.
      expect(settingsGradle, contains('com.google.gms.google-services'));
    });

    test('but applied only when google-services.json is present', () {
      // The plugin fails the build outright when the file is missing, so a
      // fresh clone or a CI job without the secret would not build.
      expect(appGradle, contains('val googleServices = file("google-services.json")'));
      expect(appGradle, contains('googleServices.exists() &&'));
      expect(appGradle,
          contains('apply(plugin = "com.google.gms.google-services")'));
    });
  });
}
