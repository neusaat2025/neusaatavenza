import 'dart:async';
import '../../features/notices/company_updates_api.dart';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:ui' show Color;

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/dio_client.dart';
import '../api/daily_plan_api.dart';
import '../api/dcr_api.dart';
import '../api/samples_api.dart';
import '../api/tour_plan_api.dart';
import '../api/field_day_api.dart';
import '../rbac/permissions.dart';
import '../router/app_router.dart';
import '../../features/notifications/notifications_screen.dart';
import 'notification_routes.dart';

/// Centralized notification wiring:
///  - Firebase Cloud Messaging (token + foreground display)
///  - flutter_local_notifications for scheduled / displayed alerts
///  - posts the FCM token to the API at /mobile/fcm-token
const String _deviceIdKey = 'fcm_device_id_v1';
final Random _random = Random();

/// Handles a message delivered while the app is backgrounded or killed.
///
/// Must be a top-level function annotated `@pragma('vm:entry-point')`: Android
/// spins up a separate isolate for it, and a closure or a method would not
/// survive tree-shaking in a release build.
///
/// Deliberately does almost nothing. A notification-carrying message is drawn
/// by the system without any Dart running, and this isolate has no access to
/// the app's providers — doing work here would need a second, duplicate stack.
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  // Firebase must be initialised in this isolate before anything touches it.
  await Firebase.initializeApp();
}

class NotificationsService {
  NotificationsService(this._ref);
  final Ref _ref;

  final FlutterLocalNotificationsPlugin _local = FlutterLocalNotificationsPlugin();
  StreamSubscription<RemoteMessage>? _fgSub;
  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  bool _initialized = false;

  /// One channel per category the server sends on. The ids must match
  /// `CHANNEL` in `apps/api/src/services/push.service.ts` exactly — Android
  /// silently drops a notification addressed to a channel that does not exist.
  ///
  /// Separate channels let a rep mute approvals without muting a security
  /// alert, which a single channel cannot express.
  static const List<AndroidNotificationChannel> _channels = [
    AndroidNotificationChannel(
      'pharmarep_default',
      'Neusaat Avenza alerts',
      description: 'Visit reminders and general notifications.',
      importance: Importance.high,
    ),
    AndroidNotificationChannel(
      'pharmarep_approvals',
      'Approvals',
      description: 'DCR, expense and tour plan decisions.',
      importance: Importance.high,
    ),
    AndroidNotificationChannel(
      'pharmarep_security',
      'Account & security',
      description: 'Account locks, appeals and fraud reviews.',
      importance: Importance.max,
    ),
  ];

  /// Where a tapped notification should go once the router is ready.
  ///
  /// A notification that launches the app from cold arrives before any
  /// navigator exists, so the route is parked here and drained by
  /// [attachRouter].
  static String? _pendingRoute;
  /// The Avenza mark in white, cut for the status bar (tool/build_app_icon.dart).
  /// The launcher icon is an opaque square and shows as a white block there.
  static const _statusIcon = '@drawable/ic_stat_avenza';
  static const _brandColour = Color(0xFF008080);

  static String? _pendingNotificationId;
  static void Function(String route)? _openRoute;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;

    // Local notifications
    await _local.initialize(
      const InitializationSettings(
        android: AndroidInitializationSettings('@drawable/ic_stat_avenza'),
        iOS: DarwinInitializationSettings(),
      ),
      onDidReceiveNotificationResponse: (response) => _handleLocalTap(response.payload),
    );
    final android = _local
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    for (final channel in _channels) {
      await android?.createNotificationChannel(channel);
    }

    // Ask for POST_NOTIFICATIONS here, *outside* the Firebase block below.
    //
    // This used to be requested only by `fcm.requestPermission` inside that
    // try/catch. Firebase is not wired up on Android (the google-services Gradle
    // plugin is never applied), so `Firebase.initializeApp()` throws, the catch
    // swallows it, and the permission was never requested at all. On Android 13+
    // notifications are denied until asked, which silently suppressed the
    // "field day active" foreground-service notification — leaving the app
    // recording location with no visible indicator, exactly what Play's
    // FOREGROUND_SERVICE_LOCATION policy prohibits.
    await ensureNotificationsAllowed();

    // Firebase / FCM — best-effort. Skips if Firebase not configured for the build.
    try {
      await Firebase.initializeApp();
      // Registered before anything else: Android needs the handler bound at
      // startup, and a message that arrives while the app is killed is
      // delivered to it directly.
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

      final fcm = FirebaseMessaging.instance;
      await fcm.requestPermission(alert: true, badge: true, sound: true);
      final token = await fcm.getToken();
      if (token != null) await _registerToken(token);
      _tokenSub = fcm.onTokenRefresh.listen(_registerToken);
      _fgSub = FirebaseMessaging.onMessage.listen(_onForeground);

      // Tapped while the app was merely backgrounded.
      _openedSub = FirebaseMessaging.onMessageOpenedApp.listen((message) {
        _handleRemoteTap(message.data);
      });

      // Tapped while the app was not running at all. The router does not exist
      // yet, so the destination is parked until `attachRouter` runs.
      final initial = await fcm.getInitialMessage();
      if (initial != null) {
        _handleRemoteTap(initial.data);
      }
    } catch (e) {
      if (kDebugMode) debugPrint('FCM init skipped: $e');
    }
  }

  /// Hand the service a way to navigate, and drain anything a cold start parked.
  ///
  /// Called once the router is built. Without this a notification that launched
  /// the app would open it on the dashboard, having said nothing about the
  /// thing the rep actually tapped.
  void attachRouter(void Function(String route) openRoute) {
    _openRoute = openRoute;
    final pending = _pendingRoute;
    if (pending != null) {
      _pendingRoute = null;
      final id = _pendingNotificationId;
      _pendingNotificationId = null;
      unawaited(_refreshDestination(pending).then((_) {
        openRoute(pending);
        return _markRead(id);
      }));
    }
  }

  void _handleTap(String? rawRoute, [String? notificationId]) {
    final route = sanitizeNotificationRoute(rawRoute);
    final open = _openRoute;
    if (open == null) {
      _pendingRoute = route;
      _pendingNotificationId = notificationId;
      return;
    }
    unawaited(_refreshDestination(route).then((_) {
      open(route);
      return _markRead(notificationId);
    }));
  }

  Future<void> _refreshDestination(String route) async {
    final uri = Uri.tryParse(route);
    if (uri?.path == AppRoutes.dailyPlan) {
      _ref.invalidate(dailyPlanProvider);
      return;
    }
    if (uri?.path == '/notices') {
      _ref.invalidate(companyUpdatesProvider);
      _ref.invalidate(companyUpdatesUnreadProvider);
      return; // The destination fetches the exact post and owns its unavailable/retry state.
    }
    try { await _ref.read(permissionsProvider.notifier).refresh(); } catch (_) { /* Router rechecks access. */ }
    if (uri?.path == '/order-fulfilment' && uri?.queryParameters['order'] != null) {
      try {
        await _ref.read(apiClientProvider).get<dynamic>(
            '/orders/${uri!.queryParameters['order']}/workflow');
      } catch (_) { /* Destination owns its authorized error state. */ }
      return;
    }
    if (uri?.path == '/stock-requests' && uri?.queryParameters['request'] != null) {
      try {
        await _ref.read(apiClientProvider).get<dynamic>(
            '/stock-requests/${uri!.queryParameters['request']}');
      } catch (_) { /* Destination owns its authorized error state. */ }
      return;
    }
    if (uri?.path == '/field-days' && uri?.queryParameters['session'] != null) {
      final sessionId = uri!.queryParameters['session']!;
      _ref.invalidate(managerFieldDayDetailProvider(sessionId));
      _ref.invalidate(managerFieldDaysProvider(null));
      _ref.invalidate(managerFieldDayAlertsProvider(null));
      try {
        await _ref.read(managerFieldDayDetailProvider(sessionId).future);
      } catch (_) {
        // The Field Days sheet renders its authorized retry state.
      }
      return;
    }
    if (uri?.path == '/dcr') {
      final reportId = uri?.queryParameters['report'];
      _ref.invalidate(dcrPageProvider);
      _ref.invalidate(dcrPendingCountProvider);
      _ref.invalidate(dcrTodayProvider);
      if (reportId != null) {
        _ref.invalidate(dcrDetailProvider(reportId));
        try {
          await _ref.read(dcrDetailProvider(reportId).future);
        } catch (_) {
          // The detail sheet owns its authorized error and retry state.
        }
      }
      return;
    }
    if (uri?.path != '/tour-plan') return;
    final month = uri?.queryParameters['month'];
    final planId = uri?.queryParameters['plan'];
    _ref.invalidate(pendingTourPlansProvider);
    _ref.invalidate(sampleAvailabilityProvider);
    if (month != null) {
      _ref.invalidate(myTourPlanProvider(month));
      _ref.invalidate(teamTourPlansProvider(month));
      _ref.invalidate(samplePlansForMonthProvider(month));
    }
    if (planId != null) {
      _ref.invalidate(tourPlanByIdProvider(planId));
      try { await _ref.read(tourPlanByIdProvider(planId).future); } catch (_) { /* Screen owns retry UI. */ }
    } else if (month != null) {
      try { await _ref.read(myTourPlanProvider(month).future); } catch (_) { /* Screen owns retry UI. */ }
    }
  }

  void _handleRemoteTap(Map<String, dynamic> data) {
    _handleTap(data['route']?.toString(), data['notificationId']?.toString());
  }

  void _handleLocalTap(String? payload) {
    if (payload == null || payload.isEmpty) return _handleTap(null);
    try {
      final data = jsonDecode(payload);
      if (data is Map) return _handleTap(data['route']?.toString(), data['notificationId']?.toString());
    } catch (_) {
      // Legacy local payloads contained only a route.
    }
    _handleTap(payload);
  }

  Future<void> _markRead(String? notificationId) async {
    if (notificationId == null || notificationId.isEmpty) return;
    try {
      await _ref.read(apiClientProvider).patch<dynamic>('/notifications/$notificationId/read');
      _ref.invalidate(notificationsProvider);
    } catch (error) {
      if (kDebugMode) debugPrint('Notification read synchronization failed: $error');
    }
  }

  /// Whether the app may post notifications, asking the user if it has not yet.
  ///
  /// Matters most before starting the field-day location foreground service: its
  /// persistent notification is the only thing telling a rep their movements are
  /// being recorded, and Play requires that indicator to be present.
  ///
  /// Returns false when the rep declines. Callers should warn rather than block —
  /// Android runs the service either way, and refusing to let someone start
  /// their working day over a notification prompt helps nobody.
  Future<bool> ensureNotificationsAllowed() async {
    final android = _local
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    // Non-Android platforms have no runtime gate here.
    if (android == null) return true;
    try {
      if (await android.areNotificationsEnabled() ?? false) return true;
      // No-ops below Android 13, where the permission is granted at install.
      return await android.requestNotificationsPermission() ?? false;
    } catch (e) {
      if (kDebugMode) debugPrint('Notification permission check failed: $e');
      return false;
    }
  }

  Future<void> _registerToken(String token) => registerToken(token);
  final Map<String, Future<void>> _registrations = {};
  String? _registeredKey;

  /// Retry the authenticated half of setup after login/session restoration.
  /// App startup can obtain an FCM token before the access token is restored;
  /// that first protected registration then 401s and token refresh may not
  /// happen for weeks. Calling this when auth becomes ready closes that race.
  Future<void> syncTokenRegistration({bool rethrowOnFailure = false}) async {
    try {
      if (Firebase.apps.isEmpty) await Firebase.initializeApp();
      final token = await FirebaseMessaging.instance.getToken();
      if (token == null || token.isEmpty) {
        if (rethrowOnFailure) throw StateError('Firebase returned no device token');
        return;
      }
      await registerToken(token, rethrowOnFailure: rethrowOnFailure);
    } catch (error) {
      if (kDebugMode) debugPrint('FCM token synchronization failed: $error');
      if (rethrowOnFailure) rethrow;
    }
  }

  /// Register this device's token with the API.
  ///
  /// Swallows failures by default — a rep opening the app has nothing to do
  /// about a registration that did not land, and an error there must not
  /// interrupt them. [rethrowOnFailure] is for the delivery diagnostic, which
  /// exists precisely to find out *why* nothing arrives and cannot report a
  /// failure it never sees.
  Future<void> registerToken(String token,
      {bool rethrowOnFailure = false}) async {
    try {
      final session = await _ref.read(tokenStorageProvider).snapshot();
      if (session.access == null) return;
      final device = await _deviceId();
      final key = '${session.generation}:$device:$token';
      if (_registeredKey == key && !rethrowOnFailure) return;
      final active = _registrations[key];
      if (active != null) {
        await active;
        return;
      }
      final dio = _ref.read(apiClientProvider);
      final operation = dio.post<dynamic>('/mobile/fcm-token', data: {
        'token': token,
        // Both are required by the API's `FcmBody`. `platform` was never sent,
        // so every registration failed Zod validation with a 400 and the catch
        // below swallowed it — no device was ever reachable.
        'platform': Platform.isIOS ? 'ios' : 'android',
        // Stable per install, so a token refresh updates this handset's row
        // instead of creating a second one. Keying on platform alone meant a
        // rep with a phone and a tablet kept only whichever registered last.
        'deviceId': device,
      }).then<void>((_) {
        _registeredKey = key;
      });
      _registrations[key] = operation;
      try {
        await operation;
      } finally {
        _registrations.remove(key);
      }
    } catch (e) {
      if (kDebugMode) debugPrint('FCM token registration failed: $e');
      if (rethrowOnFailure) rethrow;
    }
  }

  /// Drop this device's registration, so a shared handset stops delivering the
  /// previous rep's approvals to whoever signs in next.
  Future<void> unregisterDevice() async {
    _registeredKey = null;
    try {
      final dio = _ref.read(apiClientProvider);
      await dio.delete<dynamic>('/mobile/fcm-token/${await _deviceId()}');
    } catch (e) {
      if (kDebugMode) debugPrint('FCM unregister failed: $e');
    }
  }

  /// A random id minted once and kept for the life of the install.
  ///
  /// Deliberately not a hardware identifier: Play restricts those, and nothing
  /// here needs to survive a reinstall — a reinstall gets a new FCM token
  /// anyway, so a new device row is correct.
  Future<String>? _deviceIdFuture;
  Future<String> _deviceId() => _deviceIdFuture ??= _loadDeviceId().onError((error, stack) {
    _deviceIdFuture = null;
    Error.throwWithStackTrace(error!, stack);
  });

  Future<String> _loadDeviceId() async {
    final prefs = await SharedPreferences.getInstance();
    final existing = prefs.getString(_deviceIdKey);
    if (existing != null && existing.isNotEmpty) return existing;
    final minted = 'dev-${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
    await prefs.setString(_deviceIdKey, minted);
    return minted;
  }

  Future<void> _onForeground(RemoteMessage msg) async {
    final eventId = msg.data['eventId']?.toString();
    if (eventId != null) {
      final prefs = await SharedPreferences.getInstance();
      final seen = prefs.getStringList('seen_push_event_ids') ?? <String>[];
      if (seen.contains(eventId)) return;
      await prefs.setStringList('seen_push_event_ids', [eventId, ...seen].take(500).toList());
    }
    final n = msg.notification;
    _ref.invalidate(notificationsProvider);
    _ref.invalidate(companyUpdatesProvider);
    _ref.invalidate(companyUpdatesUnreadProvider);
    if (msg.data['entityType']?.toString() == 'ai_policy') {
      try { await _ref.read(permissionsProvider.notifier).refresh(); } catch (_) {}
    }
    if (n == null) return;
    final category = msg.data['category']?.toString();
    final channel = category == 'approval'
        ? _channels[1]
        : category == 'security' ? _channels[2] : _channels[0];
    await _local.show(
      (eventId ?? msg.messageId ?? msg.hashCode.toString()).hashCode & 0x7fffffff,
      n.title,
      n.body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channel.id, channel.name,
          channelDescription: channel.description,
          importance: channel.importance,
          priority: Priority.high,
          icon: _statusIcon,
          color: _brandColour,
        ),
        iOS: const DarwinNotificationDetails(),
      ),
      payload: jsonEncode({
        'route': sanitizeNotificationRoute(msg.data['route']?.toString()),
        'notificationId': msg.data['notificationId']?.toString(),
      }),
    );
  }

  /// Shows an immediate local notification. Used by the "Send test notification"
  /// button in Settings so a rep can confirm alerts are working on their device.
  Future<void> showTestNotification() async {
    await init();
    await _local.show(
      DateTime.now().millisecondsSinceEpoch ~/ 1000,
      'Notifications are working',
      'This is a test alert from Neusaat Avenza. You will receive visit reminders and updates here.',
      const NotificationDetails(
        android: AndroidNotificationDetails(
          'pharmarep_default',
          'Neusaat Avenza alerts',
          importance: Importance.high,
          priority: Priority.high,
          icon: _statusIcon,
          color: _brandColour,
        ),
        iOS: DarwinNotificationDetails(),
      ),
    );
  }

  /// Schedule a one-off local notification — used for visit reminders + check-in nudges.
  Future<void> scheduleAt({
    required int id,
    required String title,
    required String body,
    required DateTime when,
  }) async {
    // Note: zonedSchedule requires tzdata setup. For simplicity we use a delayed
    // foreground notification via show() if when ≤ now+1min, otherwise we just
    // record the reminder for the server-side scheduler to deliver via FCM.
    final delta = when.difference(DateTime.now());
    if (delta.isNegative || delta.inMinutes <= 1) {
      await _local.show(
        id,
        title,
        body,
        const NotificationDetails(
          android: AndroidNotificationDetails('pharmarep_default', 'Neusaat Avenza alerts', icon: _statusIcon, color: _brandColour),
          iOS: DarwinNotificationDetails(),
        ),
      );
      return;
    }
    // Fallback: post a server-side reminder so FCM delivers it on time.
    try {
      final dio = _ref.read(apiClientProvider);
      await dio.post<dynamic>('/mobile/reminders', data: {
        'title': title,
        'body': body,
        'fireAt': when.toUtc().toIso8601String(),
      });
    } catch (_) {}
  }

  Future<void> dispose() async {
    await _fgSub?.cancel();
    await _tokenSub?.cancel();
    await _openedSub?.cancel();
  }
}

final notificationsServiceProvider = Provider<NotificationsService>((ref) {
  final svc = NotificationsService(ref);
  ref.onDispose(() => svc.dispose());
  return svc;
});
