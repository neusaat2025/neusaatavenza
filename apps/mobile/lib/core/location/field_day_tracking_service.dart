import '../diagnostics/mobile_diagnostics.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:sqflite/sqflite.dart';
import 'package:uuid/uuid.dart';

import '../api/field_day_api.dart';
import '../config/app_config.dart';
import '../db/app_database.dart';
import '../rbac/permissions.dart';
import '../../features/auth/auth_notifier.dart';
import 'tracking_reliability.dart';

/// The latest device fix used by the active field-day tracker.
///
/// Route maps consume this instead of opening a second GPS stream. The
/// timestamp and accuracy on [Position] let the UI distinguish a live fix from
/// a stale last-known location.
final currentFieldPositionProvider = StateProvider<Position?>((ref) => null);

enum FieldTrackingHealth {
  stopped,
  starting,
  live,
  uploadDelayed,
  poorAccuracy,
  locationStopped,
  permissionRequired,
}

enum FieldCaptureState {
  stopped,
  starting,
  recording,
  weakGps,
  stalled,
  permissionRequired,
}

enum FieldUploadState { synced, pending, offline, retrying, rejected }

class FieldTrackingHealthState {
  const FieldTrackingHealthState({
    this.captureState = FieldCaptureState.stopped,
    this.uploadState = FieldUploadState.synced,
    this.lastCapturedAt,
    this.lastUploadedAt,
    this.accuracyMeters,
    this.pendingPoints = 0,
    this.rejectedPoints = 0,
    this.networkAvailable = true,
    this.locationServiceEnabled = true,
    this.lastError,
  });

  final FieldCaptureState captureState;
  final FieldUploadState uploadState;
  final DateTime? lastCapturedAt;
  final DateTime? lastUploadedAt;
  final double? accuracyMeters;
  final int pendingPoints;
  final int rejectedPoints;
  final bool networkAvailable;
  final bool locationServiceEnabled;
  final String? lastError;

  /// Compatibility projection for widgets outside the field-day status strip.
  /// New UI must read capture and upload independently.
  FieldTrackingHealth get health {
    if (captureState == FieldCaptureState.permissionRequired) return FieldTrackingHealth.permissionRequired;
    if (captureState == FieldCaptureState.stalled) return FieldTrackingHealth.locationStopped;
    if (captureState == FieldCaptureState.starting) return FieldTrackingHealth.starting;
    if (captureState == FieldCaptureState.weakGps) return FieldTrackingHealth.poorAccuracy;
    if (uploadState == FieldUploadState.offline || uploadState == FieldUploadState.retrying || (uploadState == FieldUploadState.pending && !waitingForScheduledUpload)) {
      return FieldTrackingHealth.uploadDelayed;
    }
    if (captureState == FieldCaptureState.recording) return FieldTrackingHealth.live;
    return FieldTrackingHealth.stopped;
  }

  bool get waitingForScheduledUpload => uploadState == FieldUploadState.pending &&
      networkAvailable && lastError == null && rejectedPoints == 0;

  bool get healthy => captureState == FieldCaptureState.recording &&
      (uploadState == FieldUploadState.synced || waitingForScheduledUpload);
}

/// How often the backup fix runs when the GPS stream has gone quiet.
///
/// It used to tick every `stationaryIntervalSeconds` (120 s) and skip whenever
/// the last fix was under 120 s old, so a still phone sent a point every
/// 120–240 s. The server's v1 travel rule called anything over 180 s a gap and
/// dropped the distance after it. Ticking every 60 s and fixing once 75 s have
/// passed keeps the worst case near 155 s, under the 300 s rule with margin.
const kWatchdogTick = Duration(seconds: 60);
const kWatchdogStaleAfter = Duration(seconds: 75);

/// Whether the backup timer should take a fix now.
bool watchdogShouldCapture(DateTime? lastCapturedAt, DateTime now) =>
    lastCapturedAt == null || now.difference(lastCapturedAt) >= kWatchdogStaleAfter;

final fieldTrackingHealthProvider =
    StateProvider<FieldTrackingHealthState>((ref) =>
        const FieldTrackingHealthState());

class FieldDayTrackingService {
  FieldDayTrackingService(this._ref) {
    TrackingReliability.setNativeLocationCallback(_onNativeLocation);
  }
  static const _uuid = Uuid();
  final Ref _ref;

  StreamSubscription<Position>? _subscription;
  bool _nativeRunning = false;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySubscription;
  Timer? _flushTimer;
  Timer? _watchdogTimer;
  Timer? _retryTimer;
  String? _sessionId;
  String? _segmentId;
  String? _evidenceToken;
  int _sequence = 0;
  bool _flushing = false;
  DateTime? _lastCapturedAt;
  DateTime? _lastUploadedAt;
  int _consecutiveUploadFailures = 0;
  int _watchdogMisses = 0;
  int _lastAcknowledgedSequence = 0;
  DateTime? _segmentStartedAt;
  DateTime? _configCheckedAt;
  DateTime? _credentialsCheckedAt;
  bool _adoptedTransport = false;
  bool _batchedTransport = false;
  bool _stationaryPilot = false;
  FieldDayTrackingPolicy _policy = const FieldDayTrackingPolicy();
  String _serviceRunId = _uuid.v4();

  bool get running => _nativeRunning || _subscription != null;

  void _publish({
    FieldCaptureState? captureState,
    FieldUploadState? uploadState,
    DateTime? capturedAt,
    DateTime? uploadedAt,
    double? accuracy,
    int? pending,
    int? rejected,
    bool? networkAvailable,
    bool? locationServiceEnabled,
    String? error,
    bool clearError = false,
  }) {
    final previous = _ref.read(fieldTrackingHealthProvider);
    _ref.read(fieldTrackingHealthProvider.notifier).state =
        FieldTrackingHealthState(
      captureState: captureState ?? previous.captureState,
      uploadState: uploadState ?? previous.uploadState,
      lastCapturedAt: capturedAt ?? previous.lastCapturedAt,
      lastUploadedAt: uploadedAt ?? previous.lastUploadedAt,
      accuracyMeters: accuracy ?? previous.accuracyMeters,
      pendingPoints: pending ?? previous.pendingPoints,
      rejectedPoints: rejected ?? previous.rejectedPoints,
      networkAvailable: networkAvailable ?? previous.networkAvailable,
      locationServiceEnabled:
          locationServiceEnabled ?? previous.locationServiceEnabled,
      lastError: clearError ? null : error ?? previous.lastError,
    );
  }

  Future<void> retry() async {
    if (_sessionId == null) return;
    if (!await ensurePermission()) return;
    if (!running) await _openPositionStream();
    await refreshCurrentPosition(captureIfRunning: true);
    await flush();
  }

  Future<void> openRequiredSettings() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      await Geolocator.openLocationSettings();
    } else {
      await Geolocator.openAppSettings();
    }
  }

  Future<Position?> refreshCurrentPosition(
      {bool captureIfRunning = false}) async {
    if (!await ensurePermission()) return null;
    try {
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.best,
          timeLimit: Duration(seconds: 20),
        ),
      );
      _ref.read(currentFieldPositionProvider.notifier).state = position;
      if (captureIfRunning && _sessionId != null && !Platform.isAndroid) {
        await _capture(position);
      }
      return position;
    } catch (error) {
      _publish(
          captureState: FieldCaptureState.stalled,
          error: 'Could not get a fresh GPS location.');
      return null;
    }
  }

  Future<bool> ensurePermission() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      _publish(
          captureState: FieldCaptureState.stalled,
          locationServiceEnabled: false,
          error: 'Location services are turned off.');
      return false;
    }
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    final allowed = permission == LocationPermission.always ||
        permission == LocationPermission.whileInUse;
    if (!allowed) {
      _publish(
          captureState: FieldCaptureState.permissionRequired,
          error: 'Location permission is required.');
    }
    return allowed;
  }

  Future<void> start(String sessionId,
      {int initialSequence = 0, String? segmentId, String? evidenceToken, DateTime? segmentStartedAt, Map<String, dynamic>? transportPolicy}) async {
    _segmentStartedAt = segmentStartedAt;
    _adoptedTransport = transportPolicy?['mode'] == 'batch_15m';
    await _refreshTransportPolicy();
    if (_sessionId == sessionId && _segmentId == segmentId && running) {
      final tokenChanged = evidenceToken != null && evidenceToken != _evidenceToken;
      _evidenceToken = evidenceToken ?? _evidenceToken;
      if (Platform.isAndroid && _segmentId != null && (tokenChanged || _adoptedTransport)) {
        await _openPositionStream();
      }
      // `FieldDayController.refresh()` calls start again whenever the app
      // returns to the foreground. Recheck the scheduler without advancing its
      // persisted routine deadline.
      unawaited(flush(businessEvent: false));
      return;
    }
    await stop(flush: false);
    if (!await ensurePermission()) {
      throw StateError(
          'Location permission is required for an active field day.');
    }
    _sessionId = sessionId;
    _segmentId = segmentId;
    _evidenceToken = evidenceToken;
    _policy = (await _ref.read(fieldDayConfigProvider.future)).policy;
    _serviceRunId = _uuid.v4();
    _publish(
        captureState: FieldCaptureState.starting,
        uploadState: FieldUploadState.pending,
        locationServiceEnabled: true,
        clearError: true);
    final db = await _ref.read(appDatabaseProvider.future);
    final localMax = Sqflite.firstIntValue(await db.db.rawQuery(
          'SELECT MAX(sequence) FROM field_day_points WHERE session_id = ?',
          [sessionId],
        )) ??
        0;
    _sequence = localMax > initialSequence ? localMax : initialSequence;

    await _openPositionStream();
    _flushTimer = Timer.periodic(
        Duration(seconds: _batchedTransport ? 900 : _policy.uploadIntervalSeconds),
        (_) => unawaited(flush(businessEvent: false)));
    _watchdogTimer = Timer.periodic(kWatchdogTick, (_) {
      unawaited(_watchdogCheck());
    });
    // Keep recording if the rep swipes the app away (see MainActivity).
    unawaited(TrackingReliability.setKeepAlive(true));
    _connectivitySubscription ??=
        Connectivity().onConnectivityChanged.listen((results) {
      final available = results.any((result) => result != ConnectivityResult.none);
      if (!available) {
        _publish(
          networkAvailable: false,
          uploadState: FieldUploadState.offline,
          error: 'No internet. Your route is saved on this device.',
        );
      }
      if (available) {
        // A Wi-Fi/mobile transport is not proof that the API is reachable.
        // Keep the upload state unchanged until the authenticated request
        // succeeds; flush itself is the reachability probe.
        unawaited(flush(businessEvent: false));
      }
    });
    unawaited(refreshCurrentPosition(captureIfRunning: true));
  }

  Future<void> _refreshTransportPolicy() async {
    final now = DateTime.now();
    if (_configCheckedAt == null || now.difference(_configCheckedAt!) >= const Duration(minutes: 15)) {
      _configCheckedAt = now;
      _ref.invalidate(fieldDayConfigProvider);
    }
    final config = await _ref.read(fieldDayConfigProvider.future);
    _batchedTransport = _adoptedTransport && config.batchedTransport;
    _stationaryPilot = _batchedTransport && config.stationaryPilot;
  }

  Future<void> _watchdogCheck() async {
    if (Platform.isAndroid && _nativeRunning) return;
    if (!watchdogShouldCapture(_lastCapturedAt, DateTime.now())) return;
    if (!running) {
      await _openPositionStream();
    }
    final position = await refreshCurrentPosition(captureIfRunning: true);
    if (position != null) {
      _watchdogMisses = 0;
      return;
    }
    _watchdogMisses++;
    if (_watchdogMisses >= 2) {
      _publish(
        captureState: FieldCaptureState.stalled,
        error:
            'Android stopped location updates. Check Location and allow Avenza to run without battery restrictions.',
      );
    }
  }

  Future<void> _openPositionStream() async {
    if (_sessionId == null) return;
    await _subscription?.cancel();
    if (Platform.isAndroid && _segmentId != null) {
      final user = _ref.read(authNotifierProvider).valueOrNull?.user;
      if (user == null) return;
      _nativeRunning = await TrackingReliability.startNativeTracking(
        sessionId: _sessionId!,
        segmentId: _segmentId!,
        tenantId: user.tenantId,
        userId: user.id,
        initialSequence: _sequence,
        batchedTransport: _batchedTransport,
        stationaryPilot: _stationaryPilot,
        segmentStartedAt: _segmentStartedAt,
        movingIntervalSeconds: _batchedTransport ? 30 : _policy.movingIntervalSeconds,
        stationaryIntervalSeconds: _policy.stationaryIntervalSeconds,
        nativeUploadIntervalSeconds: _policy.nativeUploadIntervalSeconds,
        apiBaseUrl: AppConfig.apiBaseUrl,
        evidenceToken: _evidenceToken,
        adaptiveCapture: _ref.read(fieldDayConfigProvider).valueOrNull?.adaptiveCapture ?? false,
      );
      if (!_nativeRunning) {
        _publish(
          captureState: FieldCaptureState.stalled,
          error: 'Android could not start reliable background location tracking.',
        );
      }
      return;
    }
    final LocationSettings settings = Platform.isAndroid
        ? AndroidSettings(
            accuracy: LocationAccuracy.high,
            distanceFilter: 15,
            intervalDuration:
                Duration(seconds: _policy.movingIntervalSeconds),
            foregroundNotificationConfig: const ForegroundNotificationConfig(
              notificationTitle: 'Avenza field day active',
              notificationText:
                  'Location is being recorded for your active field route.',
              enableWakeLock: true,
            ),
          )
        : Platform.isIOS
            ? AppleSettings(
                accuracy: LocationAccuracy.high,
                distanceFilter: 15,
                activityType: ActivityType.automotiveNavigation,
                pauseLocationUpdatesAutomatically: false,
                showBackgroundLocationIndicator: true,
                allowBackgroundLocationUpdates: true,
              )
            : const LocationSettings(
                accuracy: LocationAccuracy.high, distanceFilter: 15);
    _subscription =
        Geolocator.getPositionStream(locationSettings: settings).listen(
      (position) => unawaited(_captureSafely(position)),
      onError: (Object error) {
        _subscription = null;
        _publish(
            captureState: FieldCaptureState.stalled,
            error: 'Location updates paused. Recovery is automatic.');
      },
      onDone: () {
        _subscription = null;
        if (_sessionId != null) {
          _publish(
              captureState: FieldCaptureState.stalled,
              error: 'Location updates paused. Recovery is automatic.');
        }
      },
    );
  }

  Future<void> _onNativeLocation(Map<String, dynamic> row) async {
    final sessionId = row['sessionId']?.toString();
    final owner = _ref.read(authNotifierProvider).valueOrNull?.user;
    // The old callback is already durable in its own native session. It must
    // not replace the current employee/segment's UI fix or sequence hint.
    if (sessionId == null || sessionId != _sessionId || row['segmentId'] != _segmentId ||
        owner == null || row['tenantId'] != owner.tenantId || row['userId'] != owner.id) {
      return;
    }
    final timestamp = DateTime.fromMillisecondsSinceEpoch(
      (row['capturedAt'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch,
      isUtc: true,
    );
    if (_lastCapturedAt != null && !timestamp.isAfter(_lastCapturedAt!)) return;
    final position = Position(
      longitude: (row['longitude'] as num).toDouble(),
      latitude: (row['latitude'] as num).toDouble(),
      timestamp: timestamp,
      accuracy: (row['accuracy'] as num).toDouble(),
      altitude: 0,
      altitudeAccuracy: 0,
      heading: (row['heading'] as num?)?.toDouble() ?? 0,
      headingAccuracy: 0,
      speed: (row['speed'] as num?)?.toDouble() ?? 0,
      speedAccuracy: 0,
      isMocked: row['isMocked'] == true,
    );
    _lastCapturedAt = timestamp;
    _sequence = (_sequence > ((row['sequence'] as num?)?.toInt() ?? 0))
        ? _sequence
        : ((row['sequence'] as num?)?.toInt() ?? _sequence);
    _ref.read(currentFieldPositionProvider.notifier).state = position;
    _publish(
      captureState: position.accuracy <= _policy.trustedAccuracyMeters
          ? FieldCaptureState.recording
          : FieldCaptureState.weakGps,
      uploadState: FieldUploadState.pending,
      capturedAt: timestamp,
      accuracy: position.accuracy,
      locationServiceEnabled: true,
    );
    // The native spool is durable and its worker owns delivery. Do not move
    // rows into a competing Dart uploader on every native callback.
  }


  Future<void> _captureSafely(Position position) async {
    try {
      await _capture(position);
    } catch (error) {
      if (isClosedDatabaseError(error)) {
        _ref.invalidate(appDatabaseProvider);
        try { await _capture(position); return; } catch (_) { /* Keep the failure visible. */ }
      }
      _publish(
        captureState: FieldCaptureState.stalled,
        error: 'Location storage needs attention. Check available device storage.',
      );
    }
  }

  Future<void> _capture(Position position) async {
    _ref.read(currentFieldPositionProvider.notifier).state = position;
    final sessionId = _sessionId;
    final segmentId = _segmentId;
    if (sessionId == null) {
      return;
    }
    if (_lastCapturedAt != null &&
        !position.timestamp.isAfter(_lastCapturedAt!)) {
      return;
    }
    _lastCapturedAt = position.timestamp;
    final sequence = ++_sequence;
    final db = await _ref.read(appDatabaseProvider.future);
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    final payload = <String, dynamic>{
      'sequence': sequence,
      if (segmentId != null) 'segmentId': segmentId,
      'lat': position.latitude,
      'lng': position.longitude,
      'accuracy': position.accuracy,
      'speed': position.speed < 0 ? 0 : position.speed,
      'heading': position.heading,
      'isMocked': position.isMocked,
      'capturedAt': position.timestamp.toUtc().toIso8601String(),
    };
    await db.db.insert(
        'field_day_points',
        {
          'id': '$sessionId:$sequence',
          'session_id': sessionId,
          'sequence': sequence,
          'payload': jsonEncode(payload),
          'captured_at': position.timestamp.millisecondsSinceEpoch,
          'uploaded': 0,
          'tenant_id': user?.tenantId,
          'user_id': user?.id,
          'segment_id': segmentId,
          'service_run_id': _serviceRunId,
          'attempt_count': 0,
        },
        conflictAlgorithm: ConflictAlgorithm.ignore);
    await _refreshQueueCounts();
    _publish(
      captureState: position.accuracy <= _policy.trustedAccuracyMeters
          ? FieldCaptureState.recording
          : FieldCaptureState.weakGps,
      uploadState: FieldUploadState.pending,
      capturedAt: position.timestamp,
      accuracy: position.accuracy,
      locationServiceEnabled: true,
    );
    if (_lastUploadedAt == null || sequence % 20 == 0) {
      unawaited(flush(businessEvent: false));
    }
  }

  Future<void> _refreshQueueCounts() async {
    final db = await _ref.read(appDatabaseProvider.future);
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return;
    final pending = Sqflite.firstIntValue(await db.db.rawQuery(
          'SELECT COUNT(*) FROM field_day_points WHERE tenant_id = ? AND user_id = ? AND uploaded = 0 AND upload_error IS NULL',
          [user.tenantId, user.id],
        )) ??
        0;
    final rejected = Sqflite.firstIntValue(await db.db.rawQuery(
          'SELECT COUNT(*) FROM field_day_points WHERE tenant_id = ? AND user_id = ? AND uploaded = 0 AND upload_error IS NOT NULL',
          [user.tenantId, user.id],
        )) ??
        0;
    final native = await TrackingReliability.nativeEvidenceHealth(user.tenantId, user.id);
    final totalPending = pending + ((native['pending'] as num?)?.toInt() ?? 0);
    final totalRejected = rejected + ((native['rejected'] as num?)?.toInt() ?? 0);
    final nativeError = native['uploadError']?.toString();
    _publish(
      pending: totalPending,
      rejected: totalRejected,
      error: nativeError,
      clearError: nativeError == null && pending == 0 && totalRejected == 0,
      uploadState: totalRejected > 0
          ? FieldUploadState.rejected
          : nativeError != null
              ? FieldUploadState.retrying
          : totalPending > 0
              ? FieldUploadState.pending
              : FieldUploadState.synced,
    );
  }

  Future<void> _claimLegacyRows(AppDatabase db, String tenantId, String userId) async {
    // Builds before v14 had no owner columns. Such rows can only belong to the
    // user whose authenticated session survived the upgrade because logout
    // deleted them in those builds. Claim once, then enforce owner filtering.
    await db.db.update(
      'field_day_points',
      {'tenant_id': tenantId, 'user_id': userId},
      where: 'tenant_id IS NULL AND user_id IS NULL',
    );
  }

  Future<void> flush({bool businessEvent = true}) async {
    if (_flushing) {
      final owner = _ref.read(authNotifierProvider).valueOrNull?.user;
      if (businessEvent && Platform.isAndroid && owner != null) await TrackingReliability.uploadNativeEvidence(businessEvent: true, tenantId: owner.tenantId, userId: owner.id);
      return;
    }
    _flushing = true;
    Object? failure;
    var uploadedAny = false;
    try {
      // Persist urgent intent even offline. WorkManager itself waits for connectivity.
      final owner = _ref.read(authNotifierProvider).valueOrNull?.user;
      if (businessEvent && Platform.isAndroid && owner != null) {
        await TrackingReliability.uploadNativeEvidence(businessEvent: true, tenantId: owner.tenantId, userId: owner.id);
      }
      final network = await Connectivity().checkConnectivity();
      if (network.every((entry) => entry == ConnectivityResult.none)) {
        _publish(networkAvailable: false, uploadState: FieldUploadState.offline);
        return;
      }
      await _refreshTransportPolicy();
      if (Platform.isAndroid && owner != null && (_credentialsCheckedAt == null || DateTime.now().difference(_credentialsCheckedAt!) >= const Duration(minutes: 15))) {
        _credentialsCheckedAt = DateTime.now();
        for (final session in await TrackingReliability.evidenceCredentialSessions(owner.tenantId, owner.id)) {
          try {
            final token = await _ref.read(fieldDayApiProvider).evidenceCredential(session);
            if (token != null) await TrackingReliability.refreshEvidenceCredential(session, token, AppConfig.apiBaseUrl);
          } catch (_) { /* Preserve evidence; retry at a later authenticated opportunity. */ }
        }
      }
      if (Platform.isAndroid && owner != null) await TrackingReliability.uploadNativeEvidence(businessEvent: false, tenantId: owner.tenantId, userId: owner.id);
      final db = await _ref.read(appDatabaseProvider.future);
      final user = _ref.read(authNotifierProvider).valueOrNull?.user;
      if (user == null) return;
      await _claimLegacyRows(db, user.tenantId, user.id);
      // Recover older sessions too, including evidence saved before checkout.
      final sessions = await db.db.rawQuery(
        'SELECT DISTINCT session_id FROM field_day_points '
        'WHERE tenant_id = ? AND user_id = ? AND uploaded = 0 AND upload_error IS NULL '
        'GROUP BY session_id ORDER BY COALESCE(MIN(last_attempt_at), 0) LIMIT 4',
        [user.tenantId, user.id],
      );
      for (final session in sessions) {
        final sessionId = session['session_id'] as String;
        final rows = await db.db.query(
          'field_day_points',
          where: 'tenant_id = ? AND user_id = ? AND session_id = ? AND uploaded = 0 AND upload_error IS NULL',
          whereArgs: [user.tenantId, user.id, sessionId],
          orderBy: 'sequence ASC',
          limit: _policy.maxBatchSize,
        );
        if (rows.isEmpty) continue;
        final points = rows
            .map((row) => Map<String, dynamic>.from(
                jsonDecode(row['payload'] as String) as Map))
            .toList();
        // Legacy evidence has no reliable segment binding. Preserve it for review;
        // do not attach it to whichever check-in happens to be open now.
        for (final point in points.where((p) => p['segmentId'] == null)) {
          await db.db.update('field_day_points',
              {'upload_error': 'legacy_segment_review_required'},
              where: 'session_id = ? AND sequence = ?',
              whereArgs: [sessionId, point['sequence']]);
        }
        final bound = points.where((p) => p['segmentId'] != null).toList();
        if (bound.isEmpty) continue;
        try {
          final attemptAt = DateTime.now().millisecondsSinceEpoch;
          await db.db.rawUpdate(
            'UPDATE field_day_points SET attempt_count = attempt_count + 1, last_attempt_at = ? '
            'WHERE tenant_id = ? AND user_id = ? AND session_id = ? AND uploaded = 0 AND upload_error IS NULL',
            [attemptAt, user.tenantId, user.id, sessionId],
          );
          final oldestPending = rows
              .map((row) => DateTime.fromMillisecondsSinceEpoch(row['captured_at'] as int, isUtc: true))
              .reduce((a, b) => a.isBefore(b) ? a : b);
          final receipt = await _ref
              .read(fieldDayApiProvider)
              .uploadEvidence(sessionId, bound, diagnostics: {
                'captureState': _captureStateWire(_ref.read(fieldTrackingHealthProvider).captureState),
                'uploadState': 'retrying',
                'highestCapturedSequence': _sequence,
                'highestAcknowledgedSequence': _lastAcknowledgedSequence,
                'pendingPoints': rows.length,
                'oldestPendingCapturedAt': oldestPending.toUtc().toIso8601String(),
                'serviceRestartCount': 0,
              });
          final sent = bound.map((p) => p['sequence']).toSet();
          final ack = (receipt['acknowledgedSequences'] as List? ?? const [])
              .where(sent.contains)
              .toList();
          final deliveredAt=<int>[];
          for (final sequence in ack) {
            final updated = await db.db.update('field_day_points', {'uploaded': 1},
                where: 'session_id = ? AND sequence = ? AND uploaded = 0',
                whereArgs: [sessionId, sequence]);
            if (updated > 0) { deliveredAt.addAll(rows.where((r) => r['sequence'] == sequence).map((r) => r['captured_at'] as int)); }
          }
          if (deliveredAt.isNotEmpty) {
            MobileDiagnostics.event(MobileDiagnostics.deliveryMetrics('evidence',deliveredAt),
              identity: {'tenant':user.tenantId,'user':user.id});
          }
          for (final rejection in (receipt['rejected'] as List? ?? const [])) {
            if (rejection is! Map || !sent.contains(rejection['sequence'])) {
              continue;
            }
            if (rejection['reason'] == 'segment_not_synced') {
              // The offline check-in mutation must reach the server first.
              // Keep the point pending and retain the retry loop.
              failure = StateError('field_day_segment_not_synced');
              continue;
            }
            await db.db.update('field_day_points',
                {'upload_error': rejection['reason'].toString()},
                where: 'session_id = ? AND sequence = ?',
                whereArgs: [sessionId, rejection['sequence']]);
          }
          if (ack.isNotEmpty) {
            uploadedAny = true;
            _lastUploadedAt = DateTime.now();
            final maxAck = ack
                .cast<num>()
                .map((v) => v.toInt())
                .reduce((a, b) => a > b ? a : b);
            if (maxAck > _lastAcknowledgedSequence) {
              _lastAcknowledgedSequence = maxAck;
            }
            await db.db.rawDelete(
                'DELETE FROM field_day_points WHERE uploaded = 1 AND session_id = ? AND sequence < ?',
                [sessionId, maxAck - 100]);
          }
          final sync = receipt['sync'];
          if (sync is Map && sync['trackingHealth'] == 'poor_accuracy') {
            _publish(captureState: FieldCaptureState.weakGps);
          }
        } on DioException catch (error) {
          final status = error.response?.statusCode;
          final permanent = status != null &&
              status >= 400 &&
              status < 500 &&
              status != 401 &&
              status != 408 &&
              status != 409 &&
              status != 429;
          if (permanent) {
            final response = error.response?.data;
            final serverReason = response is Map
                ? response['error']?.toString()
                : null;
            final reason = serverReason == null
                ? 'evidence_rejected_http_$status'
                : 'evidence_rejected_$serverReason';
            for (final point in bound) {
              await db.db.update(
                'field_day_points',
                {'upload_error': reason},
                where: 'session_id = ? AND sequence = ?',
                whereArgs: [sessionId, point['sequence']],
              );
            }
          } else {
            failure = error;
          }
        } catch (error) {
          // One failed old day must not prevent another day's evidence syncing.
          failure = error;
        }
      }
    } catch (error) {
      // Evidence remains durable and is retried on the next flush or app resume.
      failure = error;
    } finally {
      _flushing = false;
      try {
        await _refreshQueueCounts();
      } catch (_) {
        // Diagnostics must never block the durable evidence queue.
      }
    }
    if (failure != null) {
      _consecutiveUploadFailures++;
      _publish(
        uploadState: _ref.read(fieldTrackingHealthProvider).networkAvailable
            ? FieldUploadState.retrying
            : FieldUploadState.offline,
        error: 'Location uploads are delayed. Your route is saved on this device.',
      );
      _scheduleRetry();
    } else {
      _consecutiveUploadFailures = 0;
      _retryTimer?.cancel();
      _retryTimer = null;
      if (uploadedAny) {
        final current = _ref.read(fieldTrackingHealthProvider);
        _publish(
          captureState: current.captureState == FieldCaptureState.stopped
              ? FieldCaptureState.stopped
              : current.accuracyMeters != null && current.accuracyMeters! > _policy.trustedAccuracyMeters
                  ? FieldCaptureState.weakGps
                  : FieldCaptureState.recording,
          uploadState: current.pendingPoints > 0
              ? FieldUploadState.pending
              : current.rejectedPoints > 0
                  ? FieldUploadState.rejected
                  : FieldUploadState.synced,
          uploadedAt: _lastUploadedAt,
          networkAvailable: true,
          clearError: true,
        );
      }
      if (_ref.read(fieldTrackingHealthProvider).pendingPoints > 0 && !Platform.isAndroid) _scheduleRetry();
    }
  }

  static String _captureStateWire(FieldCaptureState state) => switch (state) {
    FieldCaptureState.starting => 'starting',
    FieldCaptureState.recording => 'recording',
    FieldCaptureState.weakGps => 'weak_gps',
    FieldCaptureState.stalled => 'stalled',
    FieldCaptureState.permissionRequired => 'permission_required',
    FieldCaptureState.stopped => 'stopped',
  };

  void _scheduleRetry() {
    if (_retryTimer?.isActive ?? false) return;
    final exponent = (_consecutiveUploadFailures - 1).clamp(0, 5);
    final seconds = (30 * (1 << exponent) * (1 + math.Random().nextDouble() * .2)).round();
    _retryTimer = Timer(Duration(seconds: seconds > 900 ? 900 : seconds),
        () => unawaited(flush(businessEvent: false)));
  }

  /// Stop recording.
  ///
  /// Pending evidence survives checkout. Each point retains its original segment.
  /// [discardPending] is retained for older callers but no longer discards data.
  Future<void> stop({bool flush = true, bool discardPending = false}) async {
    await _subscription?.cancel();
    _subscription = null;
    if (_nativeRunning || Platform.isAndroid) {
      await TrackingReliability.stopNativeTracking();
      _nativeRunning = false;
      await TrackingReliability.uploadNativeEvidence();
    }
    _flushTimer?.cancel();
    _flushTimer = null;
    _watchdogTimer?.cancel();
    _watchdogTimer = null;
    _sessionId = null;
    _segmentId = null;
    _evidenceToken = null;
    // Nothing to record: closing the app may end the engine again.
    unawaited(TrackingReliability.setKeepAlive(false));
    if (flush) await this.flush();
    final remaining = _ref.read(fieldTrackingHealthProvider).pendingPoints;
    if (remaining == 0) {
      _retryTimer?.cancel();
      _retryTimer = null;
    } else {
      _scheduleRetry();
    }
    final queue = _ref.read(fieldTrackingHealthProvider);
    _publish(
      captureState: FieldCaptureState.stopped,
      uploadState: queue.pendingPoints > 0
          ? FieldUploadState.pending
          : queue.rejectedPoints > 0
              ? FieldUploadState.rejected
              : FieldUploadState.synced,
    );
  }

  Future<void> dispose() async {
    await _subscription?.cancel();
    await _connectivitySubscription?.cancel();
    _flushTimer?.cancel();
    _watchdogTimer?.cancel();
    _retryTimer?.cancel();
    TrackingReliability.setNativeLocationCallback(null);
  }
}

final fieldDayTrackingServiceProvider =
    Provider<FieldDayTrackingService>((ref) {
  final service = FieldDayTrackingService(ref);
  ref.listen(permissionsProvider, (_, next) {
    if (next.valueOrNull?.isWarehouse ?? false) unawaited(service.stop(flush: false));
  });
  // Tracking belongs to the person signed in. When they sign out (or someone
  // else signs in) it stops, or the phone keeps recording whoever holds it
  // into their field day. Recorded points stay in the outbox for their next
  // sign-in, and an open day resumes then.
  ref.listen(authNotifierProvider.select((auth) => auth.valueOrNull?.user?.id), (previous, next) {
    if (previous != null && previous != next) unawaited(service.stop(flush: false));
  });
  ref.onDispose(() => unawaited(service.dispose()));
  return service;
});
