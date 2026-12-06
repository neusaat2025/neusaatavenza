import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/rate_limit_interceptor.dart';

/// Fails the first [failures] requests with [status], then succeeds.
class _FlakyAdapter implements HttpClientAdapter {
  _FlakyAdapter({required this.status, required this.failures, this.retryAfter});

  final int status;
  int failures;
  final String? retryAfter;
  int calls = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream, Future<void>? cancelFuture) async {
    calls++;
    if (failures > 0) {
      failures--;
      return ResponseBody.fromString(
        '{"error":"rate limited"}',
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
          if (retryAfter != null) 'retry-after': [retryAfter!],
        },
      );
    }
    return ResponseBody.fromString(
      '{"ok":true}',
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  Dio buildDio(_FlakyAdapter adapter, {List<Duration>? waits}) {
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
    dio.httpClientAdapter = adapter;
    dio.interceptors.add(RateLimitInterceptor(
      retryRequest: (options) => dio.fetch<dynamic>(options),
      onRetry: (wait, _) => waits?.add(wait),
    ));
    return dio;
  }

  test('a 429 on a GET is retried and succeeds', () async {
    final adapter = _FlakyAdapter(status: 429, failures: 1, retryAfter: '0');
    final dio = buildDio(adapter);

    final response = await dio.get<dynamic>('/team');

    expect(response.statusCode, 200);
    expect(adapter.calls, 2, reason: 'one failure plus one retry');
  });

  test('retry-after from the server is honoured', () async {
    final waits = <Duration>[];
    final adapter = _FlakyAdapter(status: 429, failures: 1, retryAfter: '2');
    final dio = buildDio(adapter, waits: waits);

    // The API sends retry-after in seconds via @fastify/rate-limit's addHeaders.
    await dio.get<dynamic>('/team');

    expect(waits.single, const Duration(seconds: 2));
  });

  test('gives up rather than hammering a limit into a ban', () async {
    final adapter = _FlakyAdapter(status: 429, failures: 99, retryAfter: '0');
    final dio = buildDio(adapter);

    await expectLater(
      dio.get<dynamic>('/team'),
      throwsA(isA<DioException>().having((e) => e.response?.statusCode, 'status', 429)),
    );
    // maxAttempts defaults to 2 retries, so 3 requests total and no more.
    expect(adapter.calls, 3);
  });

  test('a retry-after longer than the cap fails fast', () async {
    final adapter = _FlakyAdapter(status: 429, failures: 1, retryAfter: '45');
    final dio = buildDio(adapter);

    // Better to fall back to cached data than to hang the screen for 45s.
    await expectLater(dio.get<dynamic>('/team'), throwsA(isA<DioException>()));
    expect(adapter.calls, 1);
  });

  test('writes are never retried', () async {
    final adapter = _FlakyAdapter(status: 429, failures: 1, retryAfter: '0');
    final dio = buildDio(adapter);

    // Replaying a POST could duplicate a visit or a DCR.
    await expectLater(dio.post<dynamic>('/visits'), throwsA(isA<DioException>()));
    expect(adapter.calls, 1);
  });

  test('non-429 failures pass straight through', () async {
    final adapter = _FlakyAdapter(status: 500, failures: 1);
    final dio = buildDio(adapter);

    await expectLater(dio.get<dynamic>('/team'), throwsA(isA<DioException>()));
    expect(adapter.calls, 1, reason: 'a 500 is not a pacing problem');
  });
}
