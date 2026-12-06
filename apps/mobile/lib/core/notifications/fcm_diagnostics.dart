import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_failure.dart';
import '../api/dio_client.dart';
import 'notifications_service.dart';

/// Where the delivery chain stopped.
///
/// Ordered as the chain runs, so the first failure is the one to fix — a device
/// with no Firebase configuration also has no token, and reporting the token as
/// the problem would send someone looking in the wrong place.
enum FcmCheckStatus {
  delivered,
  notConfigured,
  permissionDenied,
  tokenUnavailable,
  registrationFailed,
  senderUnavailable,
  suppressed,
  notDelivered,
}

class FcmCheckResult {
  const FcmCheckResult({
    required this.status,
    required this.title,
    required this.detail,
    this.fix,
    this.token,
  });

  final FcmCheckStatus status;
  final String title;
  final String detail;

  /// What to actually do about it. Null only when nothing is wrong.
  final String? fix;

  /// The registration token, when the run got far enough to have one. Useful
  /// when the failure has to be chased on the server side.
  final String? token;

  bool get ok => status == FcmCheckStatus.delivered;
}

/// Proves — or disproves — that a push notification can reach this handset.
///
/// The settings screen previously offered "Send test notification", which
/// displayed a **local** notification. That proves the channel exists and the
/// OS permission is granted, and nothing else: not that Firebase started, not
/// that a token was issued, not that the server holds that token, and not that
/// a message can travel from the server to this device. It reported
/// "Notifications are working" on a handset where no push would ever arrive,
/// which is worse than offering no test at all.
///
/// This runs the real chain and reports the first link that breaks.
class FcmDiagnostics {
  FcmDiagnostics(this._ref);
  final Ref _ref;

  /// FCM is best-effort and a cold connection on a field network genuinely
  /// takes seconds, so the window is generous. A false "did not arrive" would
  /// send somebody debugging a system that works.
  static const _deliveryWindow = Duration(seconds: 25);

  Future<FcmCheckResult> run() async {
    // 1 ─ Did Firebase start on this device?
    if (Firebase.apps.isEmpty) {
      try {
        await Firebase.initializeApp();
      } catch (error) {
        return FcmCheckResult(
          status: FcmCheckStatus.notConfigured,
          title: 'Push is not configured in this build',
          detail: 'Firebase could not start: ${_short(error)}',
          fix: 'This build has no usable Firebase configuration. It needs '
              'google-services.json covering this exact package name, and a '
              'rebuild — the file is read at build time, not at runtime.',
        );
      }
    }

    // 2 ─ Will Android let anything be shown?
    final allowed = await _ref.read(notificationsServiceProvider).ensureNotificationsAllowed();
    if (!allowed) {
      return const FcmCheckResult(
        status: FcmCheckStatus.permissionDenied,
        title: 'Notifications are blocked on this device',
        detail: 'Android will not let this app post notifications, so nothing '
            'can be displayed even if it is delivered.',
        fix: 'Open settings and allow notifications for Neusaat Avenza, then run '
            'the check again.',
      );
    }

    // 3 ─ Does Google issue this install a token?
    String? token;
    try {
      token = await FirebaseMessaging.instance
          .getToken()
          .timeout(const Duration(seconds: 15));
    } catch (error) {
      return FcmCheckResult(
        status: FcmCheckStatus.tokenUnavailable,
        title: 'No device token was issued',
        detail: 'Firebase declined to issue a token: ${_short(error)}',
        fix: 'This device needs working Google Play services and a connection. '
            'An emulator without Play services cannot receive push at all.',
      );
    }
    if (token == null || token.isEmpty) {
      return const FcmCheckResult(
        status: FcmCheckStatus.tokenUnavailable,
        title: 'No device token was issued',
        detail: 'Firebase returned no registration token for this install.',
        fix: 'Check Google Play services and the connection, then try again.',
      );
    }

    // 4 ─ Will the server store it? Re-registered rather than assumed: the
    // token may have rotated since the app started, and a stale row on the
    // server addresses a device that no longer answers to it.
    try {
      await _ref.read(notificationsServiceProvider).registerToken(token, rethrowOnFailure: true);
    } catch (error) {
      return FcmCheckResult(
        status: FcmCheckStatus.registrationFailed,
        title: 'This device could not be registered',
        detail: 'The server would not store the token: '
            '${ApiFailure.from(error).userMessage}',
        token: token,
        fix: 'The token is valid but nothing can be addressed to it. Check the '
            'API is reachable and you are still signed in, then try again.',
      );
    }

    // 5 ─ Listen before sending. A fast delivery would otherwise arrive before
    // the subscription existed and be recorded as a failure.
    final delivered = Completer<void>();
    StreamSubscription<RemoteMessage>? subscription;
    String? expectedEventId;

    subscription = FirebaseMessaging.onMessage.listen((message) {
      final id = message.data['eventId']?.toString();
      if (id != null && id.isNotEmpty && id == expectedEventId && !delivered.isCompleted) {
        delivered.complete();
      }
    });

    try {
      // 6 ─ Ask the server to push to this user, and see whether it arrives.
      final response = await _ref.read(apiClientProvider).post<dynamic>('/mobile/fcm-test');
      final data = response.data is Map
          ? Map<String, dynamic>.from(response.data as Map)
          : const <String, dynamic>{};
      expectedEventId = data['eventId']?.toString();

      final skipped = data['skipped']?.toString();
      if (skipped != null && skipped.isNotEmpty && skipped != 'null') {
        // The server declined to send, and said why. Reported as its own
        // outcome rather than waited out to a timeout — "your quiet hours
        // blocked it" is a setting, not a broken delivery chain.
        return FcmCheckResult(
          status: skipped == 'disabled'
              ? FcmCheckStatus.senderUnavailable
              : FcmCheckStatus.suppressed,
          title: switch (skipped) {
            'disabled' => 'The server cannot send push notifications',
            'no_device' => 'The server has no device on file for you',
            'quiet_hours' => 'Your quiet hours blocked the test',
            _ => 'Your notification settings blocked the test',
          },
          detail: switch (skipped) {
            'disabled' =>
              'The API has no Firebase credential configured, so it cannot '
                  'send to any device.',
            'no_device' =>
              'The token registered a moment ago but the send found no device. '
                  'This usually means the registration did not commit.',
            'quiet_hours' =>
              'The message was withheld because the current time falls inside '
                  'your quiet hours.',
            _ => 'Push, or this category, is switched off for your account.',
          },
          token: token,
          fix: switch (skipped) {
            'disabled' =>
              'A server-side setup step: the Firebase service account has not '
                  'been provided to the API.',
            'quiet_hours' => 'Run the check outside your quiet hours window.',
            _ => 'Turn notifications back on for your account, then re-run.',
          },
        );
      }

      if ((data['sent'] as num?)?.toInt() == 0) {
        return FcmCheckResult(
          status: FcmCheckStatus.notDelivered,
          title: 'The server sent to nothing',
          detail: 'No device accepted the message, though this one is '
              'registered. The token may have been rejected by Google.',
          token: token,
          fix: 'Reinstall the app to force a fresh token, then run the check '
              'again.',
        );
      }

      await delivered.future.timeout(_deliveryWindow);
      return FcmCheckResult(
        status: FcmCheckStatus.delivered,
        title: 'Push notifications are working',
        detail: 'A message was sent from the server and arrived on this device.',
        token: token,
      );
    } on TimeoutException {
      return FcmCheckResult(
        status: FcmCheckStatus.notDelivered,
        title: 'The test did not arrive',
        detail: 'The server accepted the message but nothing reached this '
            'device within ${_deliveryWindow.inSeconds} seconds.',
        token: token,
        fix: 'Check this device is online and that battery optimisation is not '
            'restricting Neusaat Avenza in the background. Some manufacturers '
            'suspend background delivery aggressively.',
      );
    } catch (error) {
      return FcmCheckResult(
        status: FcmCheckStatus.notDelivered,
        title: 'The test could not be sent',
        detail: ApiFailure.from(error).userMessage,
        token: token,
        fix: 'Check the connection and try again.',
      );
    } finally {
      await subscription.cancel();
    }
  }

  static String _short(Object error) {
    final text = error.toString();
    return text.length > 140 ? '${text.substring(0, 140)}…' : text;
  }
}

final fcmDiagnosticsProvider = Provider<FcmDiagnostics>(FcmDiagnostics.new);
