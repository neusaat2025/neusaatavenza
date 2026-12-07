import '../api/field_day_api.dart';
import '../../features/ai/inference_governor.dart';
import '../../features/ai/model_manager/device_profiler.dart';
import '../diagnostics/mobile_diagnostics.dart';
import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/auth_notifier.dart';
import '../api/api_failure.dart';
import '../api/dio_client.dart';
import '../api/session_health.dart';
import '../location/field_day_tracking_service.dart';
import '../rbac/permissions.dart';
import 'entity_cache.dart';
import 'app_database.dart';
import 'offline_queue.dart';
import '../../features/field_day/field_day_controller.dart';

enum SyncStatus { idle, syncing, queued, error, offline }

SyncStatus completedSyncStatus({required int pending, required int failed}) =>
    failed > 0
        ? SyncStatus.error
        : pending > 0
            ? SyncStatus.queued
            : SyncStatus.idle;

bool isSyncSnapshotStale(DateTime? lastSync, DateTime now,
        {Duration maxAge = const Duration(minutes: 5)}) =>
    lastSync == null || now.difference(lastSync) >= maxAge;

class SyncState {
  const SyncState({this.status = SyncStatus.idle, this.pending = 0, this.failed = 0, this.lastSync, this.error});
  final SyncStatus status;
  final int pending;
  final int failed;
  final DateTime? lastSync;
  final String? error;

  SyncState copy({SyncStatus? status, int? pending, int? failed, DateTime? lastSync, String? error, bool clearError = false}) {
    return SyncState(
      status: status ?? this.status,
      pending: pending ?? this.pending,
      failed: failed ?? this.failed,
      lastSync: lastSync ?? this.lastSync,
      error: clearError ? null : (error ?? this.error),
    );
  }
}

class SyncNotifier extends StateNotifier<SyncState> {
  SyncNotifier(this._ref) : super(const SyncState()) {
    _init();
    _ref.listen(sessionHealthProvider, (previous, next) {
      if (next.status == SessionHealthStatus.healthy &&
          (previous?.status == SessionHealthStatus.offline || previous?.status == SessionHealthStatus.serviceError) &&
          _currentSessionKey != null) {
        unawaited(_recoverNetwork());
      }
    });
  }

  final Ref _ref;
  StreamSubscription<List<ConnectivityResult>>? _sub;
  StreamSubscription<void>? _queueChanges;
  Timer? _recoveryTimer;
  Timer? _saveTimer;
  bool _running = false;
  bool _rerunRequested = false;
  bool _online = true;
  bool _connectivityReady = false;
  String? _sessionKey;
  String? _syncStartedForSessionKey;

  String? get _currentSessionKey {
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    return user == null ? null : '${user.tenantId}:${user.id}';
  }

  bool _sessionIsCurrent(String key) => _currentSessionKey == key;

  Future<void> _init() async {
    _queueChanges = OfflineQueue.changes.stream.listen((_) {
      _saveTimer?.cancel();
      _saveTimer = Timer(const Duration(milliseconds: 250), () => unawaited(sync()));
    });
    // Transport can remain Wi-Fi while a hotspot loses and regains internet.
    // Retry durable work independently of connectivity-type edges and screens.
    _recoveryTimer = Timer.periodic(const Duration(seconds: 30), (_) async {
      if (_currentSessionKey == null || _running || !_online) return;
      await _refreshPending();
      if (state.pending > 0 || state.status == SyncStatus.error) {
        await sync();
      }
    });
    _sub = Connectivity().onConnectivityChanged.listen((results) {
      MobileDiagnostics.observeConnection(results.map((r) => r.name));
      final wasOnline = _online;
      _online = results.any((r) => r != ConnectivityResult.none);
      final wasReady = _connectivityReady;
      _connectivityReady = true;
      if (!_online) {
        state = state.copy(status: SyncStatus.offline);
      } else if (wasReady && !wasOnline && _currentSessionKey != null) {
        // Only an actual offline-to-online edge is a recovery sync. The stream
        // may emit its current online value immediately during construction.
        unawaited(_recoverNetwork());
      }
    });
    final init = await Connectivity().checkConnectivity();
    MobileDiagnostics.observeConnection(init.map((r) => r.name));
    _online = init.any((r) => r != ConnectivityResult.none);
    _connectivityReady = true;
    if (_online) {
      // Authentication may still be restoring. Protected sync begins from the
      // auth listener below, never from this pre-auth connectivity probe.
      final key = _currentSessionKey;
      if (key != null && _syncStartedForSessionKey != key) unawaited(sync());
    } else {
      state = state.copy(status: SyncStatus.offline);
    }
  }

  Future<void> _recoverNetwork() async {
    try {
      final queue = await _ref.read(offlineQueueProvider.future);
      await queue.networkRecovered();
      await sync();
    } catch (_) { /* The durable recovery sweep will retry. */ }
  }

  Future<void> _refreshPending() async {
    try {
      final q = await _ref.read(offlineQueueProvider.future);
      final evidence = await _evidenceCounts();
      state = state.copy(pending: await q.pendingCount() + evidence.$1, failed: await q.failedCount() + evidence.$2);
    } catch (error) {
      if (isClosedDatabaseError(error)) {
        _ref.invalidate(appDatabaseProvider);
      }
    }
  }

  Future<(int, int)> _evidenceCounts() async {
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return (0, 0);
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.rawQuery(
      'SELECT upload_error, COUNT(*) AS total FROM field_day_points '
      'WHERE tenant_id = ? AND user_id = ? AND uploaded = 0 GROUP BY upload_error',
      [user.tenantId, user.id],
    );
    var pending = 0;
    var failed = 0;
    for (final row in rows) {
      final count = (row['total'] as num).toInt();
      if (row['upload_error'] == null) { pending += count; } else { failed += count; }
    }
    return (pending, failed);
  }

  Future<void> sync() async {
    final sessionKey = _currentSessionKey;
    if (sessionKey == null) return;
    if (!_connectivityReady) return;
    if (!_online) {
      state = state.copy(status: SyncStatus.offline);
      return;
    }
    if (_running) {
      _rerunRequested = true;
      return;
    }
    _running = true;
    _sessionKey = sessionKey;
    _syncStartedForSessionKey = sessionKey;
    state = state.copy(status: SyncStatus.syncing, clearError: true);
    try {
      final refreshSnapshot = isSyncSnapshotStale(state.lastSync, DateTime.now());
      if (refreshSnapshot) await _ref.read(permissionsProvider.notifier).refresh();
      if (!_sessionIsCurrent(sessionKey)) return;
      final q = await _ref.read(offlineQueueProvider.future);
      if (refreshSnapshot) await q.recheckAccessHolds();
      final processed = await q.processQueue();
      if (processed > 0 && _sessionIsCurrent(sessionKey)) {
        _ref.invalidate(fieldDayControllerProvider);
      }
      if (!_sessionIsCurrent(sessionKey)) return;
      if (_ref.read(permissionsProvider).valueOrNull?.isWarehouse ?? false) await _ref.read(fieldDayTrackingServiceProvider).stop(flush: false);
      if (!(_ref.read(permissionsProvider).valueOrNull?.isWarehouse ?? false)) await _ref.read(fieldDayTrackingServiceProvider).flush(businessEvent: processed > 0);
      final optionalPilot = _ref.read(fieldDayConfigProvider).valueOrNull?.stationaryPilot == true;
      final deferOptional = optionalPilot && governInference(await DeviceProfiler.profile()).allowance != InferenceAllowance.full;
      if (refreshSnapshot && !deferOptional) await _syncBootstrap();
      if (!_sessionIsCurrent(sessionKey)) return;
      final evidence = await _evidenceCounts();
      final pending = await q.pendingCount() + evidence.$1;
      final failed = await q.failedCount() + evidence.$2;
      MobileDiagnostics.event({'pendingCount':pending});
      if (pending==0 && failed==0) unawaited(MobileDiagnostics.upload(_ref.read(tokenStorageProvider)));
      state = state.copy(
        status: completedSyncStatus(pending: pending, failed: failed),
        pending: pending,
        failed: failed,
        lastSync: refreshSnapshot ? DateTime.now() : state.lastSync,
        clearError: true,
      );
    } catch (e) {
      if (!_sessionIsCurrent(sessionKey)) return;
      if (isClosedDatabaseError(e)) {
        // Recreate the cache/outbox providers on a fresh sqflite handle, then
        // retry once this run releases its lock. This also refreshes screens
        // whose entity-cache provider failed with the same closed handle.
        _ref.invalidate(appDatabaseProvider);
        _rerunRequested = true;
      }
      state = state.copy(status: SyncStatus.error, error: e.toString());
      // Re-read the queue after a failed attempt. Leaving the pre-sync counts
      // in place made the badge report a queue depth that predated the
      // failure — on an empty queue it read "0 queued" in danger red.
      await _refreshPending();
    } finally {
      _running = false;
      final rerun = _rerunRequested;
      _rerunRequested = false;
      if (rerun && _online && _currentSessionKey != null) unawaited(sync());
    }
  }

  /// Run a foreground refresh only when its last successful snapshot is stale.
  Future<void> syncIfStale({Duration maxAge = const Duration(minutes: 5)}) async {
    if (_currentSessionKey == null || !_connectivityReady || !_online) return;
    (int, int) evidence;
    try {
      evidence = await _evidenceCounts();
    } catch (error) {
      if (!isClosedDatabaseError(error)) rethrow;
      _ref.invalidate(appDatabaseProvider);
      await sync();
      return;
    }
    // Evidence is an audit outbox, not a background refresh. Never postpone it
    // behind the five-minute dashboard/cache throttle.
    if (evidence.$1 > 0) {
      await sync();
      return;
    }
    final last = state.lastSync;
    if (isSyncSnapshotStale(last, DateTime.now(), maxAge: maxAge)) await sync();
  }

  /// Called from the app's auth listener after session restoration or login.
  void authenticationChanged() {
    final key = _currentSessionKey;
    if (key == null) {
      unawaited(MobileDiagnostics.configure(null));
      _sessionKey = null;
      _syncStartedForSessionKey = null;
      _rerunRequested = false;
      state = SyncState(status: _online ? SyncStatus.idle : SyncStatus.offline);
      return;
    }
    if (_sessionKey != key) {
      _sessionKey = key;
      _syncStartedForSessionKey = null;
      state = SyncState(status: _online ? SyncStatus.idle : SyncStatus.offline);
      if (_connectivityReady && _online) unawaited(sync());
    }
  }

  Future<void> _syncBootstrap() async {
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return;
    try {
      final response = await _ref.read(apiClientProvider).get<dynamic>('/mobile/sync/bootstrap');
      final root = response.data;
      if (root is! Map) return;
      final cache = await _ref.read(entityCacheProvider.future);
      final snapshot = root['snapshot'];
      if (snapshot is Map) {
        const mappings = <String, (String, String)>{
          'doctors': ('doctors', 'doctor'),
          'products': ('products', 'product'),
          'upcomingVisits': ('visits', 'visit'),
          'pendingDcrs': ('dcr', 'dcr'),
          'territories': ('territories', 'territory'),
        };
        for (final entry in mappings.entries) {
          final values = snapshot[entry.key];
          if (values is! List) continue;
          await cache.replaceModule(
            tenantId: user.tenantId,
            module: entry.value.$1,
            entityType: entry.value.$2,
            items: values.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList(),
          );
        }
      }
      final agent = root['agent'];
      final knowledge = agent is Map ? agent['knowledge'] : null;
      final agentEnabled = agent is Map && agent['enabled'] == true;
      if (agentEnabled && knowledge is List) {
        await cache.replaceModule(
          tenantId: user.tenantId,
          module: 'ai_agent',
          entityType: 'coach_knowledge',
          items: knowledge.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList(),
        );
      } else {
        await cache.database.db.delete('entity_cache', where: 'tenant_id = ? AND module = ?', whereArgs: [user.tenantId, 'ai_agent']);
      }
    } on DioException catch (error) {
      if (!bootstrapNotApplicable(error)) rethrow;
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    _queueChanges?.cancel();
    _recoveryTimer?.cancel();
    _saveTimer?.cancel();
    super.dispose();
  }
}

/// Bootstrap refusals that mean "nothing to sync here", not a failed sync:
/// an older API without the route (404), or an office-staff account, which has
/// self-service only and no field data (403 EMPLOYEE_SELF_SERVICE_ONLY).
bool bootstrapNotApplicable(DioException error) {
  final status = error.response?.statusCode;
  if (status == 404) return true;
  return status == 403 && ApiFailure.from(error).selfServiceOnly;
}

final syncNotifierProvider = StateNotifierProvider<SyncNotifier, SyncState>((ref) => SyncNotifier(ref));
