import 'dart:async';
import 'dart:io';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/auth_interceptor.dart';
import 'package:pharmarep_mobile/core/api/rate_limit_interceptor.dart';
import 'package:pharmarep_mobile/core/diagnostics/connection_diagnostics.dart';
import 'package:pharmarep_mobile/core/diagnostics/mobile_diagnostics.dart';

class _Adapter implements HttpClientAdapter {
  _Adapter(this.reply);
  final Future<ResponseBody> Function(RequestOptions) reply;
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? body,
          Future<void>? cancelFuture) =>
      reply(options);
  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
      'classifies HTTP results and typed transport failures without raw errors',
      () {
    for (final (status, key) in [
      (200, 'httpSuccess'),
      (401, 'httpAuth'),
      (403, 'httpAuth'),
      (422, 'httpClientError'),
      (429, 'httpRateLimited'),
      (503, 'httpServerError')
    ]) {
      expect(ConnectionDiagnostics.requestMetrics(400, status: status)[key], 1);
    }
    for (final (type, key) in [
      (DioExceptionType.connectionTimeout, 'connectTimeout'),
      (DioExceptionType.sendTimeout, 'sendTimeout'),
      (DioExceptionType.receiveTimeout, 'receiveTimeout'),
      (DioExceptionType.badCertificate, 'tlsFailure'),
      (DioExceptionType.connectionError, 'connectionFailure'),
      (DioExceptionType.unknown, 'transportUnknown')
    ]) {
      final e = DioException(
          requestOptions: RequestOptions(),
          type: type,
          error: 'private message');
      final metrics = ConnectionDiagnostics.requestMetrics(50, error: e);
      expect(metrics[key], 1);
      expect(metrics['transportFailure'], 1);
      expect(metrics.toString(), isNot(contains('private message')));
    }
    final tls = DioException(
        requestOptions: RequestOptions(),
        error: const HandshakeException('secret'));
    expect(ConnectionDiagnostics.transportCode(tls), 'tls');
    final partial = ConnectionDiagnostics.requestMetrics(30000, status:200,
      error:DioException(requestOptions:RequestOptions(),type:DioExceptionType.receiveTimeout));
    expect(partial['receiveTimeout'],1);
    expect(partial['httpSuccess'],isNull);
    expect(
        ConnectionDiagnostics.requestMetrics(1500,
            status: 200)['httpSlowSuccess'],
        1);
  });

  test('counts 401 and 429 attempts before retry consumption exactly once',
      () async {
    final records = <Map<String, num>>[];
    const generation = 'session-a';
    final diagnostic = ConnectionDiagnostics(
        currentGeneration: () async => generation,
        enabled: () => true,
        sink: (values, {identity, feature, network, requestId, code}) =>
            records.add(values));
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
    dio.interceptors.add(diagnostic.completion);
    dio.interceptors.add(InterceptorsWrapper(onRequest: (o, h) {
      o.extra['__session_generation'] = 'session-a';
      h.next(o);
    }));
    dio.interceptors.add(RateLimitInterceptor(retryRequest: dio.fetch));
    var token = 'old';
    dio.interceptors.add(AuthInterceptor(
        readAccessToken: () async => token,
        refresh: () async {
          token = 'new';
          return RefreshOutcome.success(token);
        },
        retryRequest: dio.fetch,
        onAuthFailed: () async {},
        onForbidden: () async {}));
    dio.interceptors.add(diagnostic.start);
    final statuses = [401, 429, 200];
    var calls = 0;
    dio.httpClientAdapter = _Adapter((options) async =>
        ResponseBody.fromString('{}', statuses[calls++], headers: {
          Headers.contentTypeHeader: ['application/json'],
          'retry-after': ['0']
        }));
    expect((await dio.get<dynamic>('/orders')).statusCode, 200);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(calls, 3);
    expect(records, hasLength(3));
    expect(records.map((r) => r['httpAuth'] ?? 0).reduce((a, b) => a + b), 1);
    expect(
        records.map((r) => r['httpRateLimited'] ?? 0).reduce((a, b) => a + b),
        1);
    expect(records.map((r) => r['httpRetry'] ?? 0).reduce((a, b) => a + b), 2);
    expect(records.last['preparationCount'], 1);
  });

  test(
      'stale sessions, cancellation and preflight failures are not network failures',
      () async {
    final records = <Map<String, num>>[];
    var generation = 'a';
    final diagnostic = ConnectionDiagnostics(
        currentGeneration: () async => generation,
        enabled: () => true,
        sink: (v, {identity, feature, network, requestId, code}) =>
            records.add(v));
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
    dio.interceptors.add(diagnostic.completion);
    dio.interceptors.add(InterceptorsWrapper(onRequest: (o, h) {
      o.extra['__session_generation'] = 'a';
      h.next(o);
    }));
    dio.interceptors.add(diagnostic.start);
    dio.httpClientAdapter = _Adapter((o) async {
      generation = 'b';
      throw DioException(
          requestOptions: o, type: DioExceptionType.connectionTimeout);
    });
    await expectLater(
        dio.get<dynamic>('/orders'), throwsA(isA<DioException>()));
    await Future<void>.delayed(Duration.zero);
    expect(records, isEmpty);
    generation = 'a';
    dio.httpClientAdapter = _Adapter((o) async {
      throw DioException(requestOptions: o, type: DioExceptionType.cancel);
    });
    await expectLater(
        dio.get<dynamic>('/orders'), throwsA(isA<DioException>()));
    await Future<void>.delayed(Duration.zero);
    expect(records, isEmpty);
    dio.interceptors.insert(
        1,
        InterceptorsWrapper(
            onRequest: (o, h) => h.reject(DioException(
                requestOptions: o, type: DioExceptionType.connectionError))));
    await expectLater(
        dio.get<dynamic>('/orders'), throwsA(isA<DioException>()));
    await Future<void>.delayed(Duration.zero);
    expect(records, isEmpty);
  });

  test(
      'disabled diagnostics and failing diagnostics leave successful requests usable',
      () async {
    for (final enabled in [false, true]) {
      final diagnostic = ConnectionDiagnostics(
          currentGeneration: () async =>
              throw StateError('storage unavailable'),
          enabled: () => enabled,
          sink: (v, {identity, feature, network, requestId, code}) =>
              throw StateError('collector failed'));
      final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
      dio.interceptors.addAll([diagnostic.completion, diagnostic.start]);
      dio.httpClientAdapter =
          _Adapter((o) async => ResponseBody.fromString('{}', 200));
      expect((await dio.get<dynamic>('/orders')).statusCode, 200);
      await Future<void>.delayed(Duration.zero);
    }
  });

  test(
      'connection classification and persisted acknowledgement delays are bounded',
      () {
    MobileDiagnostics.observeConnection(['wifi']);
    expect(MobileDiagnostics.connectionType, 'wifi');
    MobileDiagnostics.observeConnection(['none']);
    expect(MobileDiagnostics.connectionType, 'none');
    MobileDiagnostics.observeConnection([]);
    expect(MobileDiagnostics.connectionType, 'unknown');
    const now = 2000000000;
    final metrics = MobileDiagnostics.deliveryMetrics(
        'business', [now - 1000, now - 90000, now + 1, 0],
        acknowledgedAt: now);
    expect(metrics['businessDeliveryCount'], 2);
    expect(metrics['businessDeliveryMaxMs'], 90000);
    expect(metrics['businessDeliveryLt1m'], 1);
    expect(metrics['businessDeliveryLt15m'], 1);
    expect(metrics['businessDelayUnavailable'], 2);
  });
}
