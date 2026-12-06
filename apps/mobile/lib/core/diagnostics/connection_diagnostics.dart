import 'dart:async';
import 'dart:io';
import 'package:dio/dio.dart';
import 'mobile_diagnostics.dart';

typedef DiagnosticSink = void Function(Map<String, num> values,
    {Map<String, dynamic>? identity,
    String? feature,
    String? network,
    String? requestId,
    String? code});

/// Two hooks bracket existing interceptors. Each attempt finishes before retry
/// interceptors consume its response. Nothing is awaited by a business request.
class ConnectionDiagnostics {
  ConnectionDiagnostics(
      {required this.currentGeneration,
      DiagnosticSink? sink,
      bool Function()? enabled})
      : _sink = sink ?? MobileDiagnostics.event,
        _enabled = enabled ?? (() => MobileDiagnostics.enabled);
  final Future<String> Function() currentGeneration;
  final DiagnosticSink _sink;
  final bool Function() _enabled;
  static const _attemptKey = '__connection_diagnostic_attempt';
  static const _sentKey = '__connection_diagnostic_sent';
  static const _ownerKey = '__connection_diagnostic_owner';

  Interceptor get completion => InterceptorsWrapper(
        onRequest: (options, handler) {
          if (_enabled()) {
            options.extra['__diagnostic_preparation'] = Stopwatch()..start();
          }
          handler.next(options);
        },
        onResponse: (response, handler) {
          try {
            _finish(response.requestOptions, response: response);
          } catch (_) {}
          handler.next(response);
        },
        onError: (error, handler) {
          try {
            _finish(error.requestOptions,
                response: error.response, error: error);
          } catch (_) {}
          handler.next(error);
        },
      );

  Interceptor get start => InterceptorsWrapper(onRequest: (options, handler) {
        try {
          if (_enabled() && !options.path.contains('/diagnostics/')) {
            options.extra.putIfAbsent(_ownerKey, () => MobileDiagnostics.owner);
            options.extra[_attemptKey] = _Attempt(
              owner: Map<String, dynamic>.from(options.extra[_ownerKey] as Map),
              generation: options.extra['__session_generation'] as String?,
              network: MobileDiagnostics.connectionType,
              retry: options.extra[_sentKey] == true,
              preparationMs: (options.extra.remove('__diagnostic_preparation')
                      as Stopwatch?)
                  ?.elapsedMilliseconds,
            );
            options.extra[_sentKey] = true;
          }
        } catch (_) {/* Observability never blocks delivery. */}
        handler.next(options);
      });

  void _finish(RequestOptions options,
      {Response<dynamic>? response, DioException? error}) {
    final attempt = options.extra.remove(_attemptKey) as _Attempt?;
    if (attempt == null || error?.type == DioExceptionType.cancel) return;
    final ms = attempt.clock.elapsedMilliseconds;
    final values = requestMetrics(ms,
        status: response?.statusCode,
        error: error,
        retry: attempt.retry,
        preparationMs: attempt.preparationMs);
    final sent = int.tryParse(
        options.headers[Headers.contentLengthHeader]?.toString() ?? '');
    final bytes = int.tryParse(response?.headers.value('content-length') ?? '');
    if (sent != null && sent >= 0) values['requestBytes'] = sent;
    if (bytes != null && bytes >= 0) values['responseBytes'] = bytes;
    var segments = Uri.tryParse(options.path)?.pathSegments ?? const <String>[];
    if (segments.length >= 2 && segments[0]=='api' && segments[1]=='v1') {
      segments = segments.skip(2).toList();
    }
    final segment = segments.firstOrNull;
    const features = {
      'auth',
      'field-days',
      'visits',
      'doctors',
      'tour-plan',
      'dashboard',
      'orders',
      'samples',
      'mobile'
    };
    final requestId = response?.headers.value('x-request-id');
    final code = error != null && error.type != DioExceptionType.badResponse
        ? transportCode(error)
        : (response?.statusCode ?? 0) >= 400
            ? 'http'
            : 'slow';
    // The shared coordinator checks its non-secret version marker. This runs
    // separately from request completion and never touches credentials itself.
    unawaited(() async {
      try {
        if (attempt.generation != null &&
            await currentGeneration() != attempt.generation) {
          return;
        }
        _sink(values,
            identity: attempt.owner,
            feature: features.contains(segment) ? segment : 'other',
            network: attempt.network,
            requestId: ms >= 1000 || error != null ? requestId : null,
            code: code);
      } catch (_) {/* Diagnostics cannot affect requests or authentication. */}
    }());
  }

  static String transportCode(DioException error) => switch (error.type) {
        DioExceptionType.connectionTimeout => 'connect_timeout',
        DioExceptionType.sendTimeout => 'send_timeout',
        DioExceptionType.receiveTimeout => 'receive_timeout',
        DioExceptionType.badCertificate => 'tls',
        _
            when error.error is HandshakeException ||
                error.error is TlsException =>
          'tls',
        DioExceptionType.connectionError => 'connection',
        _ => 'transport_unknown',
      };

  static Map<String, num> requestMetrics(int ms,
      {int? status,
      DioException? error,
      bool retry = false,
      int? preparationMs}) {
    // Headers may have arrived before a body-read timeout. A partial 200 is
    // still a failed transport attempt, just like the native upload path.
    if (error != null && error.type != DioExceptionType.badResponse) {
      status = null;
    }
    final result = <String, num>{
      'httpCount': 1,
      'connectionMeasured': 1,
      'httpMs': ms,
      'httpExecutionMs': ms,
      'executionCount': 1,
      if (retry) 'httpRetry': 1,
      if (ms >= 1000) 'httpSlow': 1,
      if (ms < 250)
        'httpLt250': 1
      else if (ms < 1000)
        'httpLt1000': 1
      else if (ms < 5000)
        'httpLt5000': 1
      else
        'httpGe5000': 1,
      if (ms < 250)
        'executionLt250': 1
      else if (ms < 1000)
        'executionLt1000': 1
      else if (ms < 5000)
        'executionLt5000': 1
      else
        'executionGe5000': 1,
    };
    if (preparationMs != null) {
      result.addAll({
        'httpPreparationMs': preparationMs,
        'preparationCount': 1,
        if (preparationMs < 50)
          'preparationLt50': 1
        else if (preparationMs < 250)
          'preparationLt250': 1
        else
          'preparationGe250': 1
      });
    }
    result['authClassificationMeasured'] = 1;
    if (status == 401) result['httpUnauthorized'] = 1;
    if (status == 403) result['httpForbidden'] = 1;
    if (status != null) {
      result[status < 400
          ? 'httpSuccess'
          : status == 401 || status == 403
              ? 'httpAuth'
              : status == 429
                  ? 'httpRateLimited'
                  : status >= 500
                      ? 'httpServerError'
                      : 'httpClientError'] = 1;
      if (status >= 400) result['httpError'] = 1;
      if (status < 400 && ms >= 1000) result['httpSlowSuccess'] = 1;
    } else {
      const metrics = {
        'connect_timeout': 'connectTimeout',
        'send_timeout': 'sendTimeout',
        'receive_timeout': 'receiveTimeout',
        'connection': 'connectionFailure',
        'tls': 'tlsFailure',
        'transport_unknown': 'transportUnknown'
      };
      result.addAll({
        'httpError': 1,
        'transportFailure': 1,
        metrics[error == null ? 'transport_unknown' : transportCode(error)]!: 1
      });
    }
    return result;
  }
}

class _Attempt {
  _Attempt(
      {required this.owner,
      required this.generation,
      required this.network,
      required this.retry,
      this.preparationMs});
  final Map<String, dynamic> owner;
  final String? generation;
  final String network;
  final bool retry;
  final int? preparationMs;
  final clock = Stopwatch()..start();
}
