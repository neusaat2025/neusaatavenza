import 'package:dio/dio.dart';
import 'dart:convert';
import '../auth/token_storage.dart';

typedef OnAuthFailed = Future<void> Function();
typedef OnForbidden = Future<void> Function();
typedef ReadAccessToken = Future<String?> Function();
typedef RetryRequest = Future<Response<dynamic>> Function(RequestOptions options);
typedef RefreshFn = Future<RefreshOutcome> Function();

enum RefreshStatus { success, rejected, unavailable }

class RefreshOutcome {
  const RefreshOutcome._(this.status, this.accessToken);

  const RefreshOutcome.success(String accessToken)
      : this._(RefreshStatus.success, accessToken);
  const RefreshOutcome.rejected() : this._(RefreshStatus.rejected, null);
  const RefreshOutcome.unavailable() : this._(RefreshStatus.unavailable, null);

  final RefreshStatus status;
  final String? accessToken;
}
class AuthInterceptor extends Interceptor {
  AuthInterceptor({
    required this.readAccessToken,
    required this.refresh,
    required this.retryRequest,
    required this.onAuthFailed,
    required this.onForbidden,
    this.readSessionGeneration,
    this.readCredentialStamp,
    this.onSessionRejected,
    this.readSnapshot,
  });

  final ReadAccessToken readAccessToken;
  final RefreshFn refresh;
  final RetryRequest retryRequest;
  final OnAuthFailed onAuthFailed;
  final OnForbidden onForbidden;
  final Future<String> Function()? readSessionGeneration;
  final Future<String> Function()? readCredentialStamp;
  final Future<void> Function(String stamp)? onSessionRejected;
  final Future<SessionSnapshot> Function()? readSnapshot;
  Future<RefreshOutcome>? _refreshInFlight;

  String? _identity(String? authorization) {
    try {
      final token = authorization!.replaceFirst('Bearer ', '');
      final claims = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(token.split('.')[1])))) as Map;
      return '${claims['tenantId']}:${claims['sub']}';
    } catch (_) { return null; }
  }

  bool _isAuthEndpoint(String path) =>
      path.contains('/auth/login') || path.contains('/auth/refresh');

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    try {
      if (_isAuthEndpoint(options.path)) return handler.next(options);
      // Do not launch another wave of requests with a token being rotated.
      final refreshing = _refreshInFlight;
      if (refreshing != null) await refreshing;
      final preparation = Stopwatch()..start();
      final snapshot = await readSnapshot?.call();
      if (readSessionGeneration != null) {
        final generation =
            snapshot?.generation ?? await readSessionGeneration!();
        final original = options.extra['__session_generation'];
        if (original != null && original != generation) {
          return handler.reject(DioException(
              requestOptions: options,
              type: DioExceptionType.cancel,
              error: 'Session changed'));
        }
        options.extra['__session_generation'] = generation;
        options.extra['__credential_stamp'] =
            snapshot?.stamp ?? await readCredentialStamp!();
      }
      final token =
          snapshot != null ? snapshot.access : await readAccessToken();
      if (snapshot == null &&
          readSessionGeneration != null &&
          options.extra['__session_generation'] !=
              await readSessionGeneration!()) {
        return handler.reject(DioException(
            requestOptions: options,
            type: DioExceptionType.cancel,
            error: 'Session changed'));
      }
      if (token != null && token.isNotEmpty) {
        final identity = _identity('Bearer $token');
        final original = options.extra['__auth_identity'];
        if (original != null && identity != original) {
          return handler.reject(DioException(
              requestOptions: options,
              type: DioExceptionType.cancel,
              error: 'Account changed before request delivery'));
        }
        if (identity != null) options.extra['__auth_identity'] = identity;
        options.headers['Authorization'] = 'Bearer $token';
      }
      options.extra['__auth_ms'] = preparation.elapsedMilliseconds;
      options.extra['__transport_at'] = DateTime.now();
      handler.next(options);
    } catch (_) {
      handler.reject(DioException(
          requestOptions: options,
          type: DioExceptionType.connectionError,
          error: 'Session storage temporarily unavailable'));
    }
  }

  @override
  Future<void> onResponse(Response<dynamic> response, ResponseInterceptorHandler handler) async {
    try {
    final validation = Stopwatch()..start();
    final generation = response.requestOptions.extra['__session_generation'];
    if (readSessionGeneration != null && generation != null &&
        generation != await readSessionGeneration!()) {
      return handler.reject(DioException(requestOptions: response.requestOptions,
        type: DioExceptionType.cancel, error: 'Session changed'));
    }
    response.requestOptions.extra['__auth_validation_ms'] = validation.elapsedMilliseconds;
    handler.next(response);
    } catch (_) {
      handler.reject(DioException(requestOptions: response.requestOptions,
        type: DioExceptionType.connectionError, error: 'Session storage temporarily unavailable'));
    }
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    try {
    final status = err.response?.statusCode;
    final request = err.requestOptions;
    if (readSessionGeneration != null && request.extra['__session_generation'] != null &&
        request.extra['__session_generation'] != await readSessionGeneration!()) {
      return handler.reject(DioException(requestOptions: request,
        type: DioExceptionType.cancel, error: 'Session changed'));
    }

    if (status == 403) {
      final refreshed = request.extra['__rbac_refreshed'] == true;
      if (!refreshed && !request.path.contains('/rbac/effective')) {
        request.extra['__rbac_refreshed'] = true;
        await onForbidden();
      }
      return handler.next(err);
    }

    if (status != 401 || _isAuthEndpoint(request.path)) {
      return handler.next(err);
    }

    final latest = await readAccessToken();
    final sent = request.headers['Authorization'];
    if (_identity(sent?.toString()) != null && _identity('Bearer $latest') != _identity(sent?.toString())) {
      return handler.next(err);
    }
    if (request.extra['__retried'] == true) {
      // A newer rotation may have completed while this replay was travelling.
      // Its rejection cannot invalidate the newer credentials.
      if (sent == 'Bearer $latest') await _rejectSession(request);
      return handler.next(err);
    }
    final newerCredential = readCredentialStamp != null &&
        request.extra['__credential_stamp'] != await readCredentialStamp!();
    final outcome = latest != null && latest.isNotEmpty && (sent != 'Bearer $latest' || newerCredential)
        ? RefreshOutcome.success(latest)
        : await _refreshOnce();
    if (outcome.status == RefreshStatus.success) {
      request.extra['__retried'] = true;
      request.headers['Authorization'] = 'Bearer ${outcome.accessToken}';
      try {
        return handler.resolve(await retryRequest(request));
      } on DioException catch (retryError) {
        return handler.reject(retryError);
      }
    }

    if (outcome.status == RefreshStatus.rejected) {
      await _rejectSession(request);
      return handler.next(err);
    }

    handler.reject(DioException(
      requestOptions: request,
      type: DioExceptionType.connectionError,
      error: 'Unable to refresh the session while offline',
    ));
    } catch (_) {
      handler.reject(DioException(requestOptions: err.requestOptions,
        type: DioExceptionType.connectionError, error: 'Session recovery temporarily unavailable'));
    }
  }

  Future<void> _rejectSession(RequestOptions request) async {
    final stamp = request.extra['__credential_stamp'];
    if (onSessionRejected != null && stamp is String) {
      await onSessionRejected!(stamp);
    } else {
      await onAuthFailed();
    }
  }

  Future<RefreshOutcome> _refreshOnce() async {
    final active = _refreshInFlight;
    if (active != null) return active;
    final next = refresh();
    _refreshInFlight = next;
    try {
      return await next;
    } finally {
      if (identical(_refreshInFlight, next)) _refreshInFlight = null;
    }
  }
}
