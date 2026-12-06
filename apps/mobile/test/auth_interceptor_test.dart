import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/auth_interceptor.dart';

class _CallbackAdapter implements HttpClientAdapter {
  _CallbackAdapter(this.callback);

  final FutureOr<ResponseBody> Function(RequestOptions options) callback;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async => callback(options);

  @override
  void close({bool force = false}) {}
}

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
    );

Dio _client({
  required Future<RefreshOutcome> Function() refresh,
  required FutureOr<ResponseBody> Function(RequestOptions) response,
  Future<String?> Function()? readAccessToken,
  Future<void> Function()? onAuthFailed,
  Future<void> Function()? onForbidden,
  Future<String> Function()? readSessionGeneration,
}) {
  final dio = Dio(BaseOptions(
    baseUrl: 'https://api.example.test/api/v1',
    validateStatus: (status) => status != null && status >= 200 && status < 300,
  ));
  dio.httpClientAdapter = _CallbackAdapter(response);
  dio.interceptors.add(AuthInterceptor(
    readAccessToken: readAccessToken ?? () async => 'old-token',
    refresh: refresh,
    retryRequest: (options) => dio.fetch<dynamic>(options),
    onAuthFailed: onAuthFailed ?? () async {},
    onForbidden: onForbidden ?? () async {},
    readSessionGeneration: readSessionGeneration,
    readCredentialStamp: readSessionGeneration,
  ));
  return dio;
}

void main() {
  test('temporary session storage failure completes the request without logging out', () async {
    var logouts = 0;
    final dio = _client(readSessionGeneration: () async => throw StateError('keystore busy'),
      refresh: () async => const RefreshOutcome.unavailable(),
      onAuthFailed: () async { logouts++; }, response: (_) => _json(200, {}));
    await expectLater(dio.get<dynamic>('/users/me'), throwsA(isA<DioException>()));
    expect(logouts, 0);
  });
  test('a successful old-session response is cancelled after account switching', () async {
    var generation = 'first-login';
    final entered = Completer<void>();
    final release = Completer<void>();
    final dio = _client(readSessionGeneration: () async => generation,
      refresh: () async => const RefreshOutcome.unavailable(),
      response: (_) async { entered.complete(); await release.future; return _json(200, {'user': 'old'}); });
    final request = dio.get<dynamic>('/users/me');
    final expectation = expectLater(request, throwsA(isA<DioException>()));
    await entered.future; generation = 'second-login'; release.complete(); await expectation;
  });
  test('delayed replay rejection cannot log out a subsequent login of the same employee', () async {
    var generation = 'login-1';
    var token = 'old-token';
    var logouts = 0;
    final entered = Completer<void>();
    final release = Completer<void>();
    final dio = _client(readSessionGeneration: () async => generation,
      readAccessToken: () async => token,
      refresh: () async { token = 'rotated'; return RefreshOutcome.success(token); },
      onAuthFailed: () async { logouts++; },
      response: (request) async {
        if (request.extra['__retried'] == true) { entered.complete(); await release.future; }
        return _json(401, {'error': 'Unauthorized'});
      });
    final request = dio.get<dynamic>('/users/me');
    final expectation = expectLater(request, throwsA(isA<DioException>()));
    await entered.future;
    generation = 'login-2'; token = 'new-login';
    release.complete(); await expectation;
    expect(logouts, 0);
  });
  test('a delayed old-token 401 reuses the refreshed token without another rotation', () async {
    var token = 'old-token';
    var refreshes = 0;
    final release = Completer<void>();
    final entered = Completer<void>();
    final dio = _client(readAccessToken: () async => token, refresh: () async {
      refreshes++;
      token = 'new-token';
      return RefreshOutcome.success(token);
    }, response: (options) async {
      if (options.headers['Authorization'] == 'Bearer new-token') return _json(200, {'ok': true});
      if (options.path == '/slow') { entered.complete(); await release.future; }
      return _json(401, {'error': 'Unauthorized'});
    });
    final slow = dio.get<dynamic>('/slow');
    await entered.future;
    await dio.get<dynamic>('/fast');
    release.complete();
    expect((await slow).statusCode, 200);
    expect(refreshes, 1);
  });
  test('concurrent 401 responses share one refresh and replay with new token', () async {
    var refreshCount = 0;
    var accessToken = 'old-token';
    final dio = _client(
      readAccessToken: () async => accessToken,
      refresh: () async {
        refreshCount++;
        await Future<void>.delayed(const Duration(milliseconds: 20));
        accessToken = 'new-token';
        return const RefreshOutcome.success('new-token');
      },
      response: (options) {
        final token = options.headers['Authorization'];
        return token == 'Bearer new-token'
            ? _json(200, {'ok': true})
            : _json(401, {'error': 'Unauthorized'});
      },
    );

    final responses = await Future.wait([
      dio.get<dynamic>('/dashboard/summary'),
      dio.get<dynamic>('/doctors'),
    ]);

    expect(refreshCount, 1);
    expect(responses.every((response) => response.statusCode == 200), isTrue);
  });

  test('rejected refresh clears the authenticated session', () async {
    var logoutCount = 0;
    final dio = _client(
      refresh: () async => const RefreshOutcome.rejected(),
      response: (_) => _json(401, {'error': 'Unauthorized'}),
      onAuthFailed: () async => logoutCount++,
    );

    await expectLater(dio.get<dynamic>('/dashboard/summary'), throwsA(isA<DioException>()));
    expect(logoutCount, 1);
  });

  test('unavailable refresh keeps the cached session', () async {
    var logoutCount = 0;
    final dio = _client(
      refresh: () async => const RefreshOutcome.unavailable(),
      response: (_) => _json(401, {'error': 'Unauthorized'}),
      onAuthFailed: () async => logoutCount++,
    );

    try {
      await dio.get<dynamic>('/dashboard/summary');
      fail('request should fail while offline');
    } on DioException catch (error) {
      expect(error.type, DioExceptionType.connectionError);
    }
    expect(logoutCount, 0);
  });

  test('403 refreshes permissions once without refreshing the token', () async {
    var forbiddenCount = 0;
    var refreshCount = 0;
    final dio = _client(
      refresh: () async {
        refreshCount++;
        return const RefreshOutcome.success('new-token');
      },
      response: (_) => _json(403, {'error': 'Forbidden'}),
      onForbidden: () async => forbiddenCount++,
    );

    await expectLater(dio.get<dynamic>('/reports/audit'), throwsA(isA<DioException>()));
    expect(forbiddenCount, 1);
    expect(refreshCount, 0);
  });
}
