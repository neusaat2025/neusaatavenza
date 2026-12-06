import '../diagnostics/mobile_diagnostics.dart';
import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

/// Phase 6 — Location integrity payload attached to every visit submission.
///
/// CRITICAL CONTRACT:
///   * `isMocked == true` and an active VPN are hard action blocks.
///   * Every other field is collected as evidence; scoring + blocking
///     decisions are made server-side by `fraud-detection.service.ts`.
///   * Nothing in this file is shown to the rep using the words "fraud"
///     or "cheat" — UI strings live in the screens that consume this.
class LocationIntegrityPayload {
  LocationIntegrityPayload({
    required this.latitude,
    required this.longitude,
    required this.accuracy,
    required this.speed,
    required this.heading,
    required this.altitude,
    required this.capturedAt,
    required this.isMocked,
    required this.vpnActive,
    required this.vpnDetectionSupported,
    required this.rootDetected,
    required this.emulatorDetected,
    required this.gpsAgeMs,
    required this.devModeEnabled,
    required this.mockPackageInstalled,
    required this.networkCountryCode,
    required this.cellTower,
    required this.sessionId,
    required this.platform,
  });

  final double latitude;
  final double longitude;
  final double accuracy;
  final double speed;
  final double heading;
  final double altitude;
  final DateTime capturedAt;

  /// True when the OS reports the location as fake. A hard blocker.
  final bool isMocked;

  /// True when Android reports that the active network uses TRANSPORT_VPN.
  /// A hard blocker for attendance, field-day and visit actions.
  final bool vpnActive;

  /// False on platforms/builds where native VPN detection is unavailable.
  final bool vpnDetectionSupported;
  final bool rootDetected;
  final bool emulatorDetected;

  /// How stale the fix is. > 60 000 ms is considered "stale GPS" server-side.
  final int gpsAgeMs;

  /// Soft signal — developer options on by itself is not a block.
  final bool devModeEnabled;

  /// Soft signal — a well-known fake-GPS app being installed.
  final bool mockPackageInstalled;

  /// ISO 3166-1 alpha-2, lowercase. Compared against GPS country server-side.
  final String? networkCountryCode;

  /// Optional cell-tower fingerprint (mcc/mnc/cellId/lac).
  final Map<String, dynamic>? cellTower;

  /// Stable per-rep session id so the server can correlate trail samples
  /// and visit submissions from the same logical session.
  final String sessionId;

  final String platform;

  Map<String, dynamic> toJson() => {
        'latitude': latitude,
        'longitude': longitude,
        'accuracy': accuracy,
        'speed': speed,
        'heading': heading,
        'altitude': altitude,
        'capturedAt': capturedAt.toUtc().toIso8601String(),
        'isMocked': isMocked,
        'vpnActive': vpnActive,
        'vpnDetectionSupported': vpnDetectionSupported,
        'rootDetected': rootDetected,
        'emulatorDetected': emulatorDetected,
        'appAttestationAvailable': false,
        'gpsAgeMs': gpsAgeMs,
        'devModeEnabled': devModeEnabled,
        'mockPackageInstalled': mockPackageInstalled,
        'networkCountryCode': networkCountryCode,
        'cellTower': cellTower,
        'sessionId': sessionId,
        'platform': platform,
      };
}

/// Talks to the Android `LocationIntegrityPlugin` for signals Flutter
/// plugins cannot observe.
class MockLocationDetector {
  static const MethodChannel _channel =
      MethodChannel('pharmarep/location_integrity');

  static Future<bool> isVpnActive() async {
    if (!Platform.isAndroid) return false;
    try {
      return (await _channel.invokeMethod<bool>('isVpnActive')) ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  /// Aggregated native check used at visit submit time. Safe to call on iOS
  /// (returns conservative defaults — no native plugin yet).
  static Future<({bool devMode, bool mockPkg, bool vpnActive, bool vpnSupported, bool rooted, bool emulator, String? countryIso, Map<String, dynamic>? cell})> check() async {
    if (!Platform.isAndroid) {
      return (devMode: false, mockPkg: false, vpnActive: false, vpnSupported: false, rooted: false, emulator: false, countryIso: null, cell: null);
    }
    bool devMode = false;
    bool mockPkg = false;
    String? country;
    Map<String, dynamic>? cell;
    bool vpnActive = false;
    bool vpnSupported = false;
    bool rooted = false;
    bool emulator = false;
    try {
      vpnActive = await isVpnActive();
      vpnSupported = true;
    } on PlatformException {
      vpnActive = false;
      vpnSupported = false;
    } on MissingPluginException {
      vpnActive = false;
      vpnSupported = false;
    }
    try {
      rooted = (await _channel.invokeMethod<bool>('isProbablyRooted')) ?? false;
      emulator = (await _channel.invokeMethod<bool>('isProbablyEmulator')) ?? false;
    } on PlatformException {
      rooted = false;
      emulator = false;
    }
    try {
      devMode = (await _channel.invokeMethod<bool>('isDevModeEnabled')) ?? false;
    } on PlatformException {
      devMode = false;
    }
    try {
      mockPkg = (await _channel.invokeMethod<bool>('anyMockPackageInstalled')) ?? false;
    } on PlatformException {
      mockPkg = false;
    }
    try {
      country = await _channel.invokeMethod<String>('getNetworkCountryCode');
    } on PlatformException {
      country = null;
    }
    try {
      final raw = await _channel.invokeMethod<Map<dynamic, dynamic>>('getCellLocation');
      if (raw != null) {
        cell = raw.map((k, v) => MapEntry(k.toString(), v));
      }
    } on PlatformException {
      cell = null;
    }
    return (devMode: devMode, mockPkg: mockPkg, vpnActive: vpnActive, vpnSupported: vpnSupported, rooted: rooted, emulator: emulator, countryIso: country, cell: cell);
  }
}

/// Builds a [LocationIntegrityPayload] from the current GPS + native signals.
class LocationIntegrityService {
  LocationIntegrityService();

  /// Stable per-app-run session id. Regenerated on cold start.
  static final String _sessionId =
      'sess_${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}';

  String get sessionId => _sessionId;

  /// Capture a fresh fix + native signals.
  ///
  /// Returns `null` if location permission is denied — caller is expected
  /// to surface the standard permission UI; this service never blocks.
  Future<LocationIntegrityPayload?> capture({
    Duration timeout = const Duration(seconds: 20),
    Position? preferredPosition,
  }) async {
    final perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      return null;
    }
    final preferredIsFresh = preferredPosition != null &&
        DateTime.now().difference(preferredPosition.timestamp).abs() <=
            const Duration(seconds: 15) &&
        preferredPosition.accuracy > 0 &&
        preferredPosition.accuracy <= 100;
    final diagnosticIdentity=MobileDiagnostics.owner;
    final diagnosticClock=Stopwatch()..start();
    if (!preferredIsFresh) MobileDiagnostics.event({'preciseRequests':1},identity:diagnosticIdentity);
    Position pos;
    try {
    pos = preferredIsFresh
        ? preferredPosition
        : await Geolocator.getCurrentPosition(
            locationSettings: LocationSettings(
              accuracy: LocationAccuracy.best,
              timeLimit: timeout,
            ),
          );
    } finally {
      if (!preferredIsFresh) MobileDiagnostics.event({'preciseMs':diagnosticClock.elapsedMilliseconds},identity:diagnosticIdentity);
    }
    final native = await MockLocationDetector.check();
    final ageMs = DateTime.now().difference(pos.timestamp).inMilliseconds.abs();
    return LocationIntegrityPayload(
      latitude: pos.latitude,
      longitude: pos.longitude,
      accuracy: pos.accuracy,
      speed: pos.speed,
      heading: pos.heading,
      altitude: pos.altitude,
      capturedAt: pos.timestamp,
      isMocked: pos.isMocked,
      vpnActive: native.vpnActive,
      vpnDetectionSupported: native.vpnSupported,
      rootDetected: native.rooted,
      emulatorDetected: native.emulator,
      gpsAgeMs: ageMs,
      devModeEnabled: native.devMode,
      mockPackageInstalled: native.mockPkg,
      networkCountryCode: native.countryIso,
      cellTower: native.cell,
      sessionId: _sessionId,
      platform: Platform.isAndroid ? 'android' : (Platform.isIOS ? 'ios' : 'other'),
    );
  }
}

final locationIntegrityServiceProvider = Provider<LocationIntegrityService>((ref) {
  return LocationIntegrityService();
});
