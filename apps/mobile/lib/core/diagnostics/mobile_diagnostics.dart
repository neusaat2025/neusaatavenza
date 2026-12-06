import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:io' show HttpDate;
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../auth/token_storage.dart';
import '../config/app_config.dart';

/// Best-effort diagnostics, independent of business queues and auth recovery.
class MobileDiagnostics {
  static const channel = MethodChannel('com.neusaat.avenza/diagnostics');
  static Map<String, dynamic> _owner = {};
  static bool _enabled = false, _sending = false;
  static String? _configKey;
  static bool get enabled => _enabled && supported;
  static String _connection = 'unknown';
  static Stopwatch? _connectionAge;
  static String get connectionType => _connectionAge != null &&
          _connectionAge!.elapsed < const Duration(minutes: 15)
      ? _connection
      : 'unknown';

  /// Fed by the existing connectivity subscription; never probes the network.
  static void observeConnection(Iterable<String> types) {
    final set = types.toSet();
    _connection = set.contains('wifi')
        ? 'wifi'
        : set.contains('mobile')
            ? 'cellular'
            : set.isEmpty
                ? 'unknown'
                : set.every((t) => t == 'none')
                    ? 'none'
                    : 'other';
    _connectionAge = Stopwatch()..start();
    event({'connectionObservations': 1}, network: _connection);
  }

  static Map<String, dynamic> get owner => Map.of(_owner);
  static bool get supported =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  static Future<dynamic> _call(String method, Map<String, dynamic> args) async {
    if (!supported) return null;
    try {
      return await channel
          .invokeMethod<dynamic>(method, args)
          .timeout(const Duration(seconds: 2));
    } catch (_) {
      return null;
    }
  }

  static Future<void> configure(Map<String, dynamic>? user) async {
    final policy = user?['mobileDiagnostics'] as Map?;
    final next = {'tenant': user?['tenantId'], 'user': user?['id']};
    final enabled = policy?['enabled'] == true;
    final key = jsonEncode([next, policy]);
    if (key == _configKey) return;
    _configKey = key;
    _owner = next;
    _enabled = enabled;
    await _call('configure', {
      ...next,
      'enabled': enabled,
      'timezone': policy?['timezone'] ?? 'Asia/Kolkata'
    });
    event({'foregroundMs': 0});
  }

  static void event(Map<String, num> values,
      {Map<String, dynamic>? identity,
      bool? foreground,
      String? feature,
      String? network,
      String? requestId,
      String? code}) {
    if (!_enabled) return;
    unawaited(_call('event', {
      ...(identity ?? owner),
      'values': values,
      if (foreground != null) 'foreground': foreground,
      if (feature != null) 'feature': feature,
      if (network != null) 'network': network,
      if (requestId != null) 'requestId': requestId,
      if (code != null) 'code': code
    }));
  }

  /// Persisted timestamps survive restarts. Negative/implausible wall-clock
  /// intervals are unavailable, rather than invented delivery measurements.
  static Map<String, num> deliveryMetrics(String kind, Iterable<int> savedAt,
      {int? acknowledgedAt}) {
    final now = acknowledgedAt ?? DateTime.now().millisecondsSinceEpoch;
    final values = <String, num>{};
    for (final at in savedAt) {
      final delay = now - at;
      if (at <= 0 || delay < 0 || delay > 366 * 86400000) {
        values['${kind}DelayUnavailable'] =
            (values['${kind}DelayUnavailable'] ?? 0) + 1;
        continue;
      }
      values['${kind}DeliveryCount'] =
          (values['${kind}DeliveryCount'] ?? 0) + 1;
      values['${kind}DeliveryMs'] = (values['${kind}DeliveryMs'] ?? 0) + delay;
      final maxKey = '${kind}DeliveryMaxMs';
      values[maxKey] = max(values[maxKey] ?? 0, delay);
      final bin = delay < 60000
          ? 'Lt1m'
          : delay < 900000
              ? 'Lt15m'
              : delay < 21600000
                  ? 'Lt6h'
                  : 'Ge6h';
      values['${kind}Delivery$bin'] = (values['${kind}Delivery$bin'] ?? 0) + 1;
    }
    return values;
  }

  static Future<void> upload(TokenStorage storage,
      {bool checkout = false}) async {
    if (!_enabled || !supported || _sending) return;
    _sending = true;
    final identity = owner;
    String? lease;
    var success = false;
    var retryAt = DateTime.now().millisecondsSinceEpoch + 300000;
    try {
      final snapshot = await storage.snapshot();
      final raw = snapshot.user;
      if (raw == null || snapshot.access == null) return;
      final user = jsonDecode(raw) as Map;
      if (user['id'] != identity['user'] ||
          user['tenantId'] != identity['tenant']) {
        return;
      }
      final prefs = await SharedPreferences.getInstance();
      final key =
          'diagnostics.upload.${identity['tenant']}.${identity['user']}';
      final now = DateTime.now().millisecondsSinceEpoch;
      if (now < (prefs.getInt('$key.retry') ?? 0)) return;
      if (!checkout && now - (prefs.getInt('$key.success') ?? 0) < 21600000) {
        return;
      }
      lease =
          await _call('lease', {...identity, 'checkout': checkout}) as String?;
      if (lease == null) return;
      final dio = Dio(BaseOptions(
          baseUrl: AppConfig.apiBaseUrl,
          connectTimeout: const Duration(seconds: 5),
          sendTimeout: const Duration(seconds: 5),
          receiveTimeout: const Duration(seconds: 5),
          headers: {'Authorization': 'Bearer ${snapshot.access}'}));
      try {
        for (var i = 0; i < 3; i++) {
          final raw = await _call('pending', {...identity, 'flush': i == 0});
          if (raw is! String) return;
          final batch = jsonDecode(raw) as Map<String, dynamic>;
          if ((batch['buckets'] as List).isEmpty) break;
          if (utf8.encode(raw).length > 65536 ||
              (await storage.generation()) != snapshot.generation) {
            return;
          }
          event({'uploadAttempts': 1, 'payloadBytes': utf8.encode(raw).length},
              identity: identity);
          final response = await dio
              .post<dynamic>('/mobile/diagnostics/batches', data: batch);
          final acknowledged = (response.data as Map)['acknowledged'];
          if (acknowledged is! List || acknowledged.isEmpty) return;
          if (await _call('ack', {...identity, 'acknowledged': acknowledged}) !=
              true) {
            return;
          }
        }
        success = true;
        await prefs.setInt('$key.success', now);
        await prefs.remove('$key.failures');
        await prefs.remove('$key.retry');
      } on DioException catch (e) {
        final failures = min((prefs.getInt('$key.failures') ?? 0) + 1, 8);
        final header = e.response?.headers.value('retry-after');
        final seconds = int.tryParse(header ?? '');
        int? serverRetryAt;
        if (seconds != null) {
          serverRetryAt = now + seconds * 1000;
        } else if (header != null) {
          try {
            serverRetryAt = HttpDate.parse(header).millisecondsSinceEpoch;
          } catch (_) {}
        }
        await prefs.setInt('$key.failures', failures);
        retryAt = max(
            now +
                (min(21600, 60 * pow(2, failures).toInt()) +
                        Random().nextInt(60)) *
                    1000,
            serverRetryAt ?? 0);
        await prefs.setInt('$key.retry', retryAt);
      } finally {
        dio.close(force: true);
      }
    } catch (_) {/* Never changes auth or business sync state. */} finally {
      if (lease != null) {
        await _call('release', {
          ...identity,
          'lease': lease,
          'success': success,
          'retryAt': retryAt
        });
      }
      _sending = false;
    }
  }
}
