import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The phone-side settings that decide whether a field day's route keeps
/// recording — talks to `TrackingReliabilityPlugin.kt`.
///
/// A reported day had five hours of "tracking gaps". The tracker itself was
/// fine; Android was freezing it. Three things cause that, and none was ever
/// asked about: the battery-saving list, the phone maker's own auto-start
/// switch, and swiping the app away (which ended the Dart tracker with the
/// screen). Every call here is best-effort and never throws: a phone that
/// cannot answer is treated as one that needs no help.
class TrackingReliability {
  TrackingReliability._();

  static const _channel = MethodChannel('com.neusaat.avenza/tracking_reliability');
  static Future<void> Function(Map<String, dynamic>)? _locationCallback;
  static bool _handlerInstalled = false;

  static void setNativeLocationCallback(
      Future<void> Function(Map<String, dynamic>)? callback) {
    _locationCallback = callback;
    if (_handlerInstalled) return;
    _handlerInstalled = true;
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'nativeLocation' || call.arguments is! Map) return;
      final handler = _locationCallback;
      if (handler != null) {
        await handler(Map<String, dynamic>.from(call.arguments as Map));
      }
    });
  }

  /// Phone makers whose battery managers kill background apps unless the app
  /// is switched on in their own auto-start screen.
  static const autoStartBrands = {
    'xiaomi', 'redmi', 'poco', 'oppo', 'realme', 'vivo', 'iqoo', 'oneplus', 'huawei', 'honor', 'samsung',
  };

  static bool needsAutoStartHelp(String manufacturer) =>
      autoStartBrands.contains(manufacturer.trim().toLowerCase());

  /// While true, swiping the app away does not stop route recording.
  static Future<void> setKeepAlive(bool active) =>
      _call<void>('setKeepAlive', {'active': active});

  static Future<bool> isIgnoringBatteryOptimizations() async =>
      await _call<bool>('isIgnoringBatteryOptimizations') ?? true;

  static Future<bool> requestIgnoreBatteryOptimizations() async =>
      await _call<bool>('requestIgnoreBatteryOptimizations') ?? false;

  static Future<bool> openAutoStartSettings() async =>
      await _call<bool>('openAutoStartSettings') ?? false;

  static Future<String> manufacturer() async => await _call<String>('manufacturer') ?? '';

  static Future<bool> isBackgroundRestricted() async =>
      await _call<bool>('isBackgroundRestricted') ?? false;

  static Future<bool> startNativeTracking({
    required String sessionId,
    required String segmentId,
    required String tenantId,
    required String userId,
    required int initialSequence,
    required String apiBaseUrl,
    String? evidenceToken,
    bool adaptiveCapture = false,
    bool batchedTransport = false,
    bool stationaryPilot = false,
    DateTime? segmentStartedAt,
    int movingIntervalSeconds = 30,
    int stationaryIntervalSeconds = 120,
    int nativeUploadIntervalSeconds = 120,
  }) async => await _call<bool>('startNativeTracking', {
        'sessionId': sessionId,
        'segmentId': segmentId,
        'tenantId': tenantId,
        'userId': userId,
        'initialSequence': initialSequence,
        'apiBaseUrl': apiBaseUrl,
        'adaptiveCapture': adaptiveCapture,
        'batchedTransport': batchedTransport,
        'stationaryPilot': stationaryPilot,
        'segmentStartedAt': segmentStartedAt?.millisecondsSinceEpoch,
        'movingIntervalSeconds': movingIntervalSeconds,
        'stationaryIntervalSeconds': stationaryIntervalSeconds,
        'nativeUploadIntervalSeconds': nativeUploadIntervalSeconds,
        if (evidenceToken != null) 'evidenceToken': evidenceToken,
      }) ?? false;

  static Future<void> stopNativeTracking() => _call<void>('stopNativeTracking');
  static Future<void> uploadNativeEvidence({bool businessEvent = false, String? tenantId, String? userId}) => _call<void>('uploadNativeEvidence', {'businessEvent': businessEvent, 'tenantId': tenantId, 'userId': userId});
  static Future<void> refreshEvidenceCredential(String sessionId, String token, String apiBaseUrl) =>
      _call<void>('refreshEvidenceCredential', {'sessionId': sessionId, 'token': token, 'apiBaseUrl': apiBaseUrl});
  static Future<List<String>> evidenceCredentialSessions(String tenantId, String userId) async =>
      (await _call<List<dynamic>>('evidenceCredentialSessions', {'tenantId': tenantId, 'userId': userId}) ?? []).whereType<String>().toList();
  static Future<Map<dynamic, dynamic>> nativeEvidenceHealth(String tenantId, String userId) async =>
      await _call<Map<dynamic, dynamic>>('nativeEvidenceHealth', {'tenantId': tenantId, 'userId': userId}) ?? const {};

  static Future<List<Map<String, dynamic>>> pendingNativePoints({int limit = 500}) async {
    final rows = await _call<List<dynamic>>('pendingNativePoints', {'limit': limit}) ?? const [];
    return rows.whereType<Map>().map((row) => Map<String, dynamic>.from(row)).toList();
  }

  static Future<void> acknowledgeNativePoints(List<String> ids) =>
      _call<void>('ackNativePoints', {'ids': ids});

  static Future<T?> _call<T>(String method, [Map<String, Object?>? arguments]) async {
    if (!Platform.isAndroid) return null;
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } catch (_) {
      return null;
    }
  }
}

/// The one-time check before a field day starts. Never blocks the day.
class TrackingReliabilityPrompt {
  TrackingReliabilityPrompt._();

  static const _autoStartPromptedKey = 'tracking.autostart_prompted';

  static Future<void> ensure(BuildContext context) async {
    if (!Platform.isAndroid) return;
    await _ensurePrecise(context);
    if (!context.mounted) return;
    await _ensureBatteryExemption(context);
    if (!context.mounted) return;
    await _ensureBackgroundAccess(context);
    if (!context.mounted) return;
    await _ensureAutoStart(context);
  }

  static Future<void> _ensureBackgroundAccess(BuildContext context) async {
    if (!await TrackingReliability.isBackgroundRestricted() || !context.mounted) return;
    final open = await _ask(
      context,
      icon: Icons.phonelink_lock_outlined,
      title: 'Allow background activity',
      message: 'Android is currently restricting Avenza in the background. Remove it from Sleeping apps and allow background activity so your route is not interrupted.',
      action: 'Open settings',
    );
    if (open) await TrackingReliability.openAutoStartSettings();
  }

  /// Approximate location is accurate to a kilometre or more, so every point
  /// would be skipped as weak GPS and the day would count no distance at all.
  static Future<void> _ensurePrecise(BuildContext context) async {
    LocationAccuracyStatus status;
    try {
      status = await Geolocator.getLocationAccuracy();
    } catch (_) {
      return;
    }
    if (status != LocationAccuracyStatus.reduced || !context.mounted) return;
    final open = await _ask(
      context,
      icon: Icons.my_location_rounded,
      title: 'Turn on precise location',
      message: 'Avenza has only approximate location, which is too rough to measure your travel — '
          'your distance would show as zero. In Settings, open Location and switch on "Use precise location".',
      action: 'Open settings',
    );
    if (open) await Geolocator.openAppSettings();
  }

  static Future<void> _ensureBatteryExemption(BuildContext context) async {
    if (await TrackingReliability.isIgnoringBatteryOptimizations() || !context.mounted) return;
    final allow = await _ask(
      context,
      icon: Icons.battery_saver_rounded,
      title: 'Keep your route recording',
      message: 'Your phone may pause Avenza in the background to save battery, which leaves gaps in your '
          'route and lowers your travel distance. Allow Avenza to run in the background during your field day.',
      action: 'Allow',
    );
    if (allow) await TrackingReliability.requestIgnoreBatteryOptimizations();
  }

  /// Asked once per install: the vendor screen has no API to read back from.
  static Future<void> _ensureAutoStart(BuildContext context) async {
    final brand = await TrackingReliability.manufacturer();
    if (!TrackingReliability.needsAutoStartHelp(brand)) return;
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool(_autoStartPromptedKey) == true || !context.mounted) return;
    await prefs.setBool(_autoStartPromptedKey, true);
    if (!context.mounted) return;
    final open = await _ask(
      context,
      icon: Icons.rocket_launch_outlined,
      title: 'One more phone setting',
      message: 'On this phone, switch on Auto-start (sometimes called "Allow background activity") for Avenza, '
          'so your route keeps recording even after you close the app.',
      action: 'Open settings',
    );
    if (open) await TrackingReliability.openAutoStartSettings();
  }

  static Future<bool> _ask(
    BuildContext context, {
    required IconData icon,
    required String title,
    required String message,
    required String action,
  }) async {
    final result = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        icon: Icon(icon),
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not now')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(action)),
        ],
      ),
    );
    return result == true;
  }
}
