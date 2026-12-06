import '../diagnostics/connection_diagnostics.dart';
import '../diagnostics/mobile_diagnostics.dart';
import 'dart:async';
import 'package:dio/dio.dart';
import 'package:uuid/uuid.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/token_storage.dart';
import '../db/app_database.dart';
import '../config/app_config.dart';
import 'api_failure.dart';
import 'auth_interceptor.dart';
import 'rate_limit_interceptor.dart';
import 'session_health.dart';

final tokenStorageProvider = Provider<TokenStorage>((_) => TokenStorage());

class AuthSignal {
  Future<void> Function()? onLogout;
  Future<void> Function()? onForbidden;
}
final authSignalProvider = Provider<AuthSignal>((_) => AuthSignal());

/// Strips `Content-Type` from any request that has no body.
///
/// `contentType` on [BaseOptions] is applied to *every* request: Dio's
/// `RequestOptions.headers` setter writes `_defaultContentType`
/// unconditionally, while `_transformData` returns null for a null body. So a
/// bodyless `delete('/org/$id')` went out as `Content-Type: application/json`
/// with no body and no `Content-Length`.
///
/// Fastify parses bodies for DELETE, PATCH and POST — but not GET, which is why
/// every read worked and every delete failed — and its JSON parser rejects that
/// combination with `FST_ERR_CTP_EMPTY_JSON_BODY`. Testers saw it as
/// **"Body cannot be empty when content type is set to application/json"**
/// across Org Chart, Stockists, Farms, Daily Plan, RCPA, Samples, Events,
/// Orders, Schemes and Batches deletes, and on tour-plan submit/withdraw and
/// DCR submit, which are bodyless PATCHes.
///
/// The web client has always done this correctly — `apiClient.ts` sets the
/// header only when a body exists. That asymmetry is what established the
/// backend contract was fine and the defect was on this side.
///
/// Its own interceptor rather than a line inside the timing one, so a test can
/// install the exact object production uses instead of a reimplementation.
Interceptor bodylessContentTypeInterceptor() => InterceptorsWrapper(
      onRequest: (options, handler) {
        options.headers['x-client-approval-version'] = '1';
        if (options.method != 'GET') options.headers.putIfAbsent('idempotency-key', () => const Uuid().v4());
        if (options.data == null) {
          options.headers.remove(Headers.contentTypeHeader);
        }
        handler.next(options);
      },
    );

final apiClientProvider = Provider<Dio>((ref) {
  final storage = ref.watch(tokenStorageProvider);
  final signal = ref.watch(authSignalProvider);
  final health = ref.read(sessionHealthProvider.notifier);

  final dio = Dio(BaseOptions(
    baseUrl: AppConfig.apiBaseUrl,
    connectTimeout: const Duration(seconds: 15),
    receiveTimeout: const Duration(seconds: 30),
    sendTimeout: const Duration(seconds: 30),
    contentType: 'application/json',
    responseType: ResponseType.json,
    validateStatus: (status) => status != null && status >= 200 && status < 300,
  ));

  final diagnostics = ConnectionDiagnostics(currentGeneration: storage.generation);
  dio.interceptors.add(diagnostics.completion);
  dio.interceptors.add(bodylessContentTypeInterceptor());

  dio.interceptors.add(InterceptorsWrapper(
    onRequest: (options, handler) {
      options.extra['__started_at'] = DateTime.now();
      handler.next(options);
    },
    onResponse: (response, handler) {
      health.success();
      response.requestOptions.extra['__received_at'] = DateTime.now();
      handler.next(response);
    },
    onError: (error, handler) {
      final failure = ApiFailure.from(error);
      if (error.response?.statusCode != 401) {
        health.failure(failure);
      }
      handler.next(error);
    },
  ));

  // Before AuthInterceptor: a 429 is about pacing, not credentials, and must
  // not be mistaken for a session problem or trigger a token refresh.
  dio.interceptors.add(RateLimitInterceptor(
    retryRequest: (options) => dio.fetch<dynamic>(options),
  ));

  dio.interceptors.add(AuthInterceptor(
    readSnapshot: storage.snapshot,
    // Guarded, because this runs on *every* outgoing request.
    //
    // `flutter_secure_storage` throws on Android when the keystore key has been
    // invalidated by a device restore or an OS upgrade. Unguarded, that
    // exception was raised inside `onRequest`, so every call failed with a
    // StateError rather than a transport or auth error — nothing in the app
    // knows how to present that, and the retry/refresh path never ran.
    //
    // Returning null instead sends the request unauthenticated, which the API
    // answers with a 401 and the interceptor already knows how to handle.
    readAccessToken: () async {
      try {
        return await storage.readAccess();
      } catch (error) {
        if (kDebugMode) debugPrint('Access token unreadable: $error');
        return null;
      }
    },
    refresh: () => withRefreshLease(ref, storage, () async {
      MobileDiagnostics.event({'refreshCount':1});
      final stamp = await storage.credentialStamp();
      // Same guard: an unreadable store means there is no refresh token to
      // present, which is a rejected refresh rather than a crash.
      String? refreshToken;
      try {
        refreshToken = await storage.readRefresh();
      } catch (_) {
        return const RefreshOutcome.rejected();
      }
      if (refreshToken == null || refreshToken.isEmpty) {
        return const RefreshOutcome.rejected();
      }
      try {
        final refreshClient = Dio(BaseOptions(
          baseUrl: AppConfig.apiBaseUrl,
          connectTimeout: const Duration(seconds: 15),
          receiveTimeout: const Duration(seconds: 30),
          sendTimeout: const Duration(seconds: 30),
        ));
        final refreshDiagnostics = ConnectionDiagnostics(currentGeneration: storage.generation);
        refreshClient.interceptors.addAll([refreshDiagnostics.completion, refreshDiagnostics.start]);
        final response = await refreshClient.post<dynamic>(
          '/auth/refresh',
          data: {'refreshToken': refreshToken},
          options: Options(extra: {'__session_generation': stamp.substring(0,stamp.lastIndexOf(':'))}),
        );
        final data = response.data;
        if (data is Map && data['accessToken'] is String) {
          final access = data['accessToken'] as String;
          final nextRefresh = (data['refreshToken'] as String?) ?? refreshToken;
          // A login/logout in another engine must not be overwritten by an
          // older refresh response.
          if (await storage.readRefresh() != refreshToken) {
            final current = await storage.readAccess();
            return current == null ? const RefreshOutcome.unavailable() : RefreshOutcome.success(current);
          }
          if (!await storage.rotate(stamp, access: access, refresh: nextRefresh)) {
            return const RefreshOutcome.unavailable();
          }
          return RefreshOutcome.success(access);
        }
        return const RefreshOutcome.rejected();
      } on DioException catch (error) {
        final status = error.response?.statusCode;
        if (await storage.readRefresh() != refreshToken) {
          final current = await storage.readAccess();
          return current == null ? const RefreshOutcome.unavailable() : RefreshOutcome.success(current);
        }
        if (status == 400 || status == 401 || status == 403) {
          return const RefreshOutcome.rejected();
        }
        return const RefreshOutcome.unavailable();
      }
    }),
    retryRequest: (options) => dio.fetch<dynamic>(options),
    readSessionGeneration: storage.generation,
    readCredentialStamp: storage.credentialStamp,
    onSessionRejected: (stamp) async {
      if (!await storage.clearIfCurrent(stamp)) return;
      health.failure(const ApiFailure(ApiFailureKind.authentication,
        'Your session expired. Please sign in again.', statusCode: 401));
      final callback = signal.onLogout;
      if (callback != null) await callback();
    },
    onAuthFailed: () async {
      // No originating credential stamp means there is no authority to clear
      // whichever session may now occupy this device.
    },
    onForbidden: () async {
      final callback = signal.onForbidden;
      if (callback != null) await callback();
    },
  ));

  dio.interceptors.add(diagnostics.start);
  dio.interceptors.add(InterceptorsWrapper(
    onResponse: (response, handler) {
      if (response.requestOptions.path.endsWith('/checkout')) unawaited(MobileDiagnostics.upload(storage,checkout:true));
      _debugRequest(response.requestOptions, response.statusCode,
        requestId: response.headers.value('x-request-id'));
      handler.next(response);
    },
    onError: (error, handler) {
      _debugRequest(error.requestOptions, error.response?.statusCode,
        requestId: ApiFailure.from(error).requestId);
      handler.next(error);
    },
  ));
  return dio;
});

/// Foreground and WorkManager engines share the rotating refresh token. A
/// short database lease coordinates them without holding a SQL transaction
/// across the network request or blocking local saves.
Future<RefreshOutcome> withRefreshLease(Ref ref, TokenStorage storage,
    Future<RefreshOutcome> Function() refresh) async {
  final timing = Stopwatch()..start();
  try {
    final db = await ref.read(appDatabaseProvider.future);
    final owner = const Uuid().v4();
    final access = await storage.readAccess();
    for (var attempt = 0; attempt < 40; attempt++) {
      final now = DateTime.now().millisecondsSinceEpoch;
      final acquired = await db.db.transaction((txn) async {
        await txn.rawDelete('DELETE FROM auth_refresh_lease WHERE expires_at <= ?', [now]);
        await txn.rawInsert('INSERT OR IGNORE INTO auth_refresh_lease (id, owner, expires_at) VALUES (1, ?, ?)', [owner, now + 90000]);
        final rows = await txn.rawQuery('SELECT owner FROM auth_refresh_lease WHERE id = 1');
        return rows.first['owner'] == owner;
      });
      if (acquired) {
        try {
          final current = await storage.readAccess();
          if (current != null && current != access) return RefreshOutcome.success(current);
          return await refresh();
        } finally {
          await db.db.rawDelete('DELETE FROM auth_refresh_lease WHERE owner = ?', [owner]);
        }
      }
      final current = await storage.readAccess();
      if (current != null && current != access) return RefreshOutcome.success(current);
      await Future<void>.delayed(const Duration(milliseconds: 250));
    }
  } catch (_) { /* A temporary storage/lease failure must not revoke a session. */ }
  finally { if (kDebugMode) debugPrint('[Auth] refresh coordination ${timing.elapsedMilliseconds}ms'); }
  return const RefreshOutcome.unavailable();
}

void _debugRequest(RequestOptions options, int? statusCode, {String? requestId}) {
  if (kReleaseMode) return;
  final started = options.extra['__started_at'];
  final elapsed = started is DateTime
      ? DateTime.now().difference(started).inMilliseconds
      : null;
  final transport = options.extra['__transport_at'];
  final received = options.extra['__received_at'];
  final networkMs = transport is DateTime
      ? (received is DateTime ? received : DateTime.now()).difference(transport).inMilliseconds
      : null;
  debugPrint(
    '[API] ${options.method} ${options.uri.path} '
    '${statusCode ?? 'ERR'} ${elapsed == null ? '' : '${elapsed}ms '}'
    'authMs=${options.extra['__auth_ms']} transportAndDecodeMs=$networkMs validationMs=${options.extra['__auth_validation_ms']} '
    '${requestId == null ? '' : 'requestId=$requestId'}',
  );
}
