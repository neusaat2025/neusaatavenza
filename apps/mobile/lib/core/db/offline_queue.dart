import '../diagnostics/mobile_diagnostics.dart';
import 'dart:convert';
import 'dart:async';
import 'dart:math';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import 'package:workmanager/workmanager.dart';

import '../api/dio_client.dart';
import '../location/location_integrity_service.dart';
import 'app_database.dart';
import '../../features/auth/auth_notifier.dart';

class QueuedOp {
  const QueuedOp({
    required this.id,
    required this.op,
    required this.endpoint,
    required this.method,
    required this.payload,
    required this.retryCount,
    required this.createdAt,
    required this.status,
    this.lastError,
  });

  final String id;
  final String op;
  final String endpoint;
  final String method;
  final Map<String, dynamic> payload;
  final int retryCount;
  final String status;
  final String? lastError;
  final DateTime createdAt;

  static QueuedOp fromRow(Map<String, dynamic> row) => QueuedOp(
        id: row['id'] as String,
        op: row['op'] as String,
        endpoint: row['endpoint'] as String,
        method: row['method'] as String,
        payload: Map<String, dynamic>.from(jsonDecode(row['payload'] as String) as Map),
        retryCount: (row['retry_count'] as int?) ?? 0,
        status: (row['status'] as String?) ?? 'pending',
        lastError: row['last_error'] as String?,
        createdAt: DateTime.fromMillisecondsSinceEpoch((row['created_at'] as int?) ?? 0),
      );
}

class OfflineQueue {
  OfflineQueue({required this.db, required this.dio, this.ownerKey,
    this.isCurrent, this.vpnActive = MockLocationDetector.isVpnActive});
  final String? ownerKey;
  final bool Function()? isCurrent;
  String get _scope => ownerKey == null ? '1 = 1' : 'owner_key = ?';
  List<Object?> get _args => ownerKey == null ? [] : [ownerKey];

  final AppDatabase db;
  final Dio dio;
  final Future<bool> Function() vpnActive;
  final _uuid = const Uuid();
  static final changes = StreamController<void>.broadcast();
  Future<int>? _processing;

  Future<String> enqueue({
    required String op,
    required String endpoint,
    required String method,
    required Map<String, dynamic> payload,
    String? module,
    String? entityType,
    String? entityId,
    String? baseVersion,
    String origin = 'user',
    String? agentRunId,
    DateTime? confirmedAt,
    String? submissionKey,
    String? dependsOn,
    Duration initialDelay = Duration.zero,
    bool notify = true,
  }) async {
    final id = submissionKey ?? _uuid.v4();
    await db.db.insert('offline_queue', {
      'id': id,
      'owner_key': ownerKey,
      'depends_on': dependsOn,
      'op': op,
      'endpoint': endpoint,
      'method': method,
      'payload': jsonEncode(payload),
      'retry_count': 0,
      'last_error': null,
      'created_at': DateTime.now().millisecondsSinceEpoch,
      'next_attempt_at': DateTime.now().millisecondsSinceEpoch + initialDelay.inMilliseconds,
      'status': 'pending',
      'module': module,
      'entity_type': entityType,
      'entity_id': entityId,
      'base_version': baseVersion,
      'origin': origin,
      'agent_run_id': agentRunId,
      'confirmed_at': confirmedAt?.millisecondsSinceEpoch,
    });
    if (notify) changes.add(null);
    unawaited(Workmanager().registerOneOffTask(
      'pharmarep.pending_mutations', 'pharmarep.field_evidence_sync',
      existingWorkPolicy: ExistingWorkPolicy.keep,
      constraints: Constraints(networkType: NetworkType.connected),
      backoffPolicy: BackoffPolicy.exponential,
      backoffPolicyDelay: const Duration(seconds: 30),
    ).catchError((Object _) {}));
    return id;
  }

  Future<int> pendingCount() => _count("status IN ('pending', 'retrying')");
  Future<int> failedCount() => _count("status IN ('failed', 'conflict', 'quarantined')");

  Future<int> _count(String where) async {
    final rows = await db.db.rawQuery('SELECT COUNT(*) AS c FROM offline_queue WHERE ($where) AND $_scope', _args);
    return (rows.first['c'] as int?) ?? 0;
  }

  Future<List<QueuedOp>> peek({int limit = 20, bool includeFailed = false}) async {
    final rows = await db.db.query(
      'offline_queue',
      where: '${includeFailed ? '1 = 1' : "status IN ('pending', 'retrying')"} AND $_scope',
      whereArgs: _args,
      orderBy: 'created_at ASC',
      limit: limit,
    );
    return rows.map(QueuedOp.fromRow).toList();
  }

  /// How many mutations travel in one request.
  ///
  /// `/mobile/sync/mutations` has always accepted an array; the drain sent one
  /// element per HTTP round trip, so a rep returning from a day offline with 50
  /// queued operations made 50 sequential requests over a network that had only
  /// just come back.
  static const int _batchSize = 20;

  Future<int> processQueue() {
    return _processing ??= _drain().whenComplete(() => _processing = null);
  }

  Future<void> networkRecovered() => db.db.update('offline_queue',
      {'next_attempt_at': 0}, where: "status = 'retrying' AND $_scope", whereArgs: _args).then((_) {});

  /// Recheck access holds after an authenticated permission refresh. The
  /// server still decides whether employment/compliance access was restored.
  Future<void> recheckAccessHolds() => db.db.update('offline_queue',
      {'status': 'retrying', 'lease_until': 0, 'next_attempt_at': 0},
      where: "status = 'quarantined' AND $_scope AND (server_payload LIKE '%HRMS_INACTIVE%' OR server_payload LIKE '%COMPLIANCE_RESTRICTED%' "
          "OR server_payload LIKE '%TENANT_INACTIVE%' OR server_payload LIKE '%EMPLOYEE_SELF_SERVICE_ONLY%')",
      whereArgs: _args).then((_) {});

  /// Answers about the account or the company, not about the queued change.
  /// Retrying them on a timer cannot help; a permission refresh rechecks them.
  static const accessHoldCodes = {
    'COMPLIANCE_RESTRICTED',
    'HRMS_INACTIVE',
    'TENANT_INACTIVE',
    'EMPLOYEE_SELF_SERVICE_ONLY',
  };

  Future<int> _drain() async {
    var processed = 0;
    while (true) {
      if (isCurrent?.call() == false) break;
      final now = DateTime.now().millisecondsSinceEpoch;
      final rows = await db.db.transaction((txn) async {
        final candidates = await txn.query(
        'offline_queue',
        where: "status IN ('pending', 'retrying') AND next_attempt_at <= ? AND lease_until <= ? AND $_scope "
            'AND (depends_on IS NULL OR NOT EXISTS (SELECT 1 FROM offline_queue parent WHERE parent.id = offline_queue.depends_on))',
        whereArgs: [now, now, ..._args],
        // `created_at` is millisecond-resolution, and two operations enqueued
        // back-to-back (a selfie and the stop action that references it) can
        // land on the same millisecond. `rowid` breaks the tie by insertion
        // order, which is the order they must replay in.
        orderBy: 'created_at ASC, rowid ASC',
        limit: _batchSize,
      );
        for (final row in candidates) {
          await txn.update('offline_queue', {'lease_until': now + 120000}, where: 'id = ?', whereArgs: [row['id']]);
        }
        return candidates;
      });
      if (rows.isEmpty) break;

      // A queued field mutation is still an action. Replaying it while a VPN
      // is active would make offline mode a bypass around the online preflight.
      // Leave the rows pending; the next sync after the VPN is off can proceed.
      final hasProtectedFieldAction = rows.any((row) {
        final endpoint = row['endpoint'] as String;
        return endpoint.startsWith('/field-days/') ||
            endpoint == '/field-days/start' ||
            endpoint == '/visits' ||
            endpoint.startsWith('/selfie/');
      });
      if (hasProtectedFieldAction && await vpnActive()) {
        await _backoffBatch(rows, 'Turn off VPN to send field evidence', now);
        break;
      }

      final mutations = <Map<String, dynamic>>[];
      for (final row in rows) {
        final endpoint = row['endpoint'] as String;
        final endpointParts = endpoint.split('/').where((part) => part.isNotEmpty).toList();
        final segment = endpointParts.isEmpty ? 'record' : endpointParts.first;
        mutations.add({
          'clientMutationId': row['id'],
          'module': (row['module'] as String?) ?? _moduleForSegment(segment),
          'entityType': (row['entity_type'] as String?) ?? segment,
          'entityId': row['entity_id'],
          'operation': (row['method'] as String).toUpperCase(),
          'endpoint': endpoint,
          'baseVersion': row['base_version'],
          'payload': jsonDecode(row['payload'] as String),
          // `.toUtc()` is load-bearing, not tidiness. `fromMillisecondsSinceEpoch`
          // returns local time, and `toIso8601String()` only appends `Z` for a
          // UTC instant — so this sent `2026-08-15T16:40:15.019`, a wall-clock
          // reading with no zone. The server's `z.string().datetime()` requires
          // one, rejected the whole envelope with a 400, and every queued
          // mutation on the device retried until it was marked failed.
          'createdAt': DateTime.fromMillisecondsSinceEpoch(row['created_at'] as int)
              .toUtc()
              .toIso8601String(),
        });
      }

      final Response<dynamic> response;
      try {
        response = await dio.post<dynamic>('/mobile/sync/mutations', data: {'mutations': mutations});
      } on DioException catch (error) {
        final body = error.response?.data;
        final code = body is Map ? (body['code'] ?? body['error'])?.toString() : null;
        if (error.response != null && accessHoldCodes.contains(code)) {
          // The account state changed after these writes were captured. Keep
          // them visible, but remove them from automatic replay. A fresh login
          // and an explicit retry are required after access is restored.
          await _quarantineBatch(rows, code!, body, now);
          break;
        }
        // A transport failure means the device cannot reach the server at all,
        // so every remaining row would fail identically — back the whole batch
        // off and stop. A *server* response, by contrast, is per-operation and
        // is handled below, where one bad row no longer blocks the rest.
        final retryAfter = error.response?.headers.value('retry-after');
        final retrySeconds = int.tryParse(retryAfter ?? '');
        DateTime? retryDate;
        if (retryAfter != null && retrySeconds == null) {
          try { retryDate = HttpDate.parse(retryAfter); } catch (_) { /* Invalid server header. */ }
        }
        final retryMs = retrySeconds != null ? retrySeconds * 1000 : retryDate == null ? 0 : max(0, retryDate.millisecondsSinceEpoch - now);
        await _backoffBatch(rows, error.message ?? 'Network error', now, minimumDelayMs: retryMs);
        break;
      }

      final data = response.data;
      final results = data is Map && data['results'] is List ? data['results'] as List : const [];

      var anyHandled = false;
      for (var i = 0; i < rows.length; i++) {
        final row = rows[i];
        final id = row['id'] as String;
        final result = results.cast<dynamic>().where((r) =>
            r is Map && r['clientMutationId'] == id).firstOrNull;
        final syncStatus = result is Map ? result['status']?.toString() : null;

        if (syncStatus == 'applied') {
          final receipt = result is Map ? result['response'] : null;
          if (receipt is Map && receipt['outcome'] == 'pending_approval') {
            await db.db.rawInsert('INSERT OR REPLACE INTO client_submission_receipts (id, payload, created_at) VALUES (?, ?, ?)',
                [id, jsonEncode(receipt), now]);
          }
          final removed = await db.db.delete('offline_queue', where: 'id = ?', whereArgs: [id]);
          if (removed > 0 && ownerKey != null) {
            final owner = ownerKey!.split(':');
            if (owner.length == 2) { MobileDiagnostics.event(
              MobileDiagnostics.deliveryMetrics('business', [row['created_at'] as int]),
              identity: {'tenant': owner[0], 'user': owner[1]}); }
          }
          processed++;
          anyHandled = true;
        } else if (syncStatus == 'conflict' || syncStatus == 'rejected' || syncStatus == 'blocked') {
          // Terminal for this row, but the rest of the batch carries on — a
          // single rejected operation used to stall everything behind it.
          await _retainFailure(row, result, conflict: syncStatus == 'conflict', now: now);
          anyHandled = true;
        } else {
          await _backoffBatch([row], 'Sync service unavailable', now);
        }
      }

      // Nothing moved and nothing was retired: the server answered but gave us
      // no usable verdict for any row. Stop rather than spin.
      if (!anyHandled) break;
    }
    return processed;
  }

  /// Temporary failures remain durable until acknowledged or explicitly rejected.
  Future<void> _backoffBatch(
      List<Map<String, Object?>> rows, String error, int now, {int minimumDelayMs = 0}) async {
    final batch = db.db.batch();
    for (final row in rows) {
      final retries = (row['retry_count'] as int?) ?? 0;
      final next = retries + 1;
      {
        final delaySeconds = min(900, 15 * (1 << retries.clamp(0, 6).toInt())) + Random().nextInt(15);
        batch.update(
          'offline_queue',
          {
            'retry_count': next,
            'last_error': error,
            'status': 'retrying',
            'lease_until': 0,
            'last_attempt_at': now,
            'next_attempt_at': now + max(minimumDelayMs, Duration(seconds: delaySeconds).inMilliseconds),
          },
          where: 'id = ?',
          whereArgs: [row['id']],
        );
      }
    }
    await batch.commit(noResult: true);
  }

  Future<void> _retainFailure(Map<String, dynamic> row, dynamic serverData, {required bool conflict, required int now}) async {
    final id = row['id'] as String;
    final error = _errorText(serverData);
    final serverPayload = serverData == null ? null : jsonEncode(serverData);
    await db.db.update(
      'offline_queue',
      {'status': conflict ? 'conflict' : 'failed', 'last_error': error, 'server_payload': serverPayload, 'last_attempt_at': now, 'lease_until': 0},
      where: 'id = ?',
      whereArgs: [id],
    );
    if (conflict) {
      await db.db.insert('sync_conflicts', {
        'id': id,
        'queue_id': id,
        'module': row['module'],
        'entity_type': row['entity_type'],
        'entity_id': row['entity_id'],
        'local_payload': row['payload'],
        'server_payload': serverPayload,
        'reason': error,
        'status': 'open',
        'created_at': now,
      });
    }
  }

  Future<void> _quarantineBatch(
      List<Map<String, Object?>> rows, String code, dynamic serverData, int now) async {
    final batch = db.db.batch();
    final message = serverData is Map && serverData['message'] != null
        ? serverData['message'].toString()
        : code == 'HRMS_INACTIVE'
            ? 'Your employee record is inactive. Ask HR to restore it. This change was not replayed.'
            : 'Your account is under compliance restriction. This change was not replayed.';
    final payload = serverData == null ? null : jsonEncode(serverData);
    for (final row in rows) {
      batch.update(
        'offline_queue',
        {
          'status': 'quarantined',
          'last_error': message,
          'server_payload': payload,
          'last_attempt_at': now,
        },
        where: 'id = ?',
        whereArgs: [row['id']],
      );
    }
    await batch.commit(noResult: true);
  }

  Future<void> retry(String id) async {
    await db.db.update(
      'offline_queue',
      {'status': 'pending', 'retry_count': 0, 'next_attempt_at': 0, 'last_error': null},
      where: 'id = ?',
      whereArgs: [id],
    );
  }

  Future<void> discard(String id) async {
    await db.db.delete('sync_conflicts', where: 'queue_id = ?', whereArgs: [id]);
    await db.db.delete('offline_queue', where: 'id = ?', whereArgs: [id]);
  }

  static String _errorText(dynamic data) {
    if (data is Map && data['message'] != null) return data['message'].toString();
    if (data is Map && data['error'] != null) return data['error'].toString();
    return data?.toString() ?? 'Request rejected';
  }

  static String _moduleForSegment(String segment) => const {
        'announcements': 'dashboard', 'dashboard': 'dashboard', 'tracking': 'live', 'doctors': 'doctors',
        'chemists': 'chemists', 'stockists': 'stockists', 'farms': 'farms', 'tour-plan': 'tour_plan',
        'daily-plan': 'daily_plan', 'coverage': 'coverage', 'visits': 'visits', 'dcr': 'dcr',
        'samples': 'samples', 'expenses': 'expenses', 'rcpa': 'rcpa', 'routes': 'routes',
        'detailing': 'detailing', 'events': 'events', 'orders': 'orders', 'secondary-orders': 'secondary_orders',
        'schemes': 'schemes', 'elearning': 'elearning', 'inventory': 'inventory', 'batches': 'batches',
        'territories': 'territories', 'org': 'org', 'team': 'team', 'admin': 'users',
        'integrity': 'compliance', 'account-integrity': 'compliance', 'leaderboard': 'leaderboard',
        'analytics': 'analytics', 'ai': 'insights', 'predictions': 'insights',
        'reports': 'reports', 'field-days': 'live', 'selfie': 'live',
      }[segment] ?? segment;
}

final offlineQueueProvider = FutureProvider<OfflineQueue>((ref) async {
  final database = await ref.watch(appDatabaseProvider.future);
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  final key = user == null ? 'signed-out' : '${user.tenantId}:${user.id}';
  // Legacy rows survived only while the original session was signed in.
  if (user != null) await database.db.update('offline_queue', {'owner_key': key}, where: 'owner_key IS NULL');
  return OfflineQueue(db: database, dio: ref.watch(apiClientProvider), ownerKey: key,
    isCurrent: () {
      final current = ref.read(authNotifierProvider).valueOrNull?.user;
      return current != null && '${current.tenantId}:${current.id}' == key;
    });
});
