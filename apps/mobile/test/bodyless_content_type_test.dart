// The single defect behind most of the tester's Functional Testing sheet.
//
// `apiClientProvider` sets `contentType: 'application/json'` on BaseOptions,
// which Dio applies to every request regardless of whether one has a body. A
// bodyless `delete('/org/$id')` therefore went out as
// `Content-Type: application/json` with no body — and Fastify parses bodies for
// DELETE/PATCH/POST, so its JSON parser rejected it with
// FST_ERR_CTP_EMPTY_JSON_BODY. Testers saw:
//
//   "Body cannot be empty when content type is set to application/json"
//
// on Org Chart, Stockist, Farm, Daily Plan, RCPA, Samples, Events, Orders,
// Schemes and Batch deletes, plus tour-plan submit/withdraw and DCR submit
// (bodyless PATCHes). GET was unaffected because Fastify does not parse a body
// for it, which is why reads worked and only writes failed.
//
// These tests install the exact interceptor production installs.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';

/// Captures the options Dio was about to send, then returns an empty 200.
class _CapturingAdapter implements HttpClientAdapter {
  RequestOptions? captured;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<List<int>>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    captured = options;
    return ResponseBody.fromString('{"ok":true}', 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late _CapturingAdapter adapter;
  late Dio dio;

  setUp(() {
    adapter = _CapturingAdapter();
    // The same BaseOptions the app uses — the header is only a problem
    // *because* it is declared globally here.
    dio = Dio(BaseOptions(
      baseUrl: 'https://example.test',
      contentType: 'application/json',
    ));
    dio.httpClientAdapter = adapter;
    dio.interceptors.add(bodylessContentTypeInterceptor());
  });

  String? sentContentType() =>
      adapter.captured?.headers[Headers.contentTypeHeader]?.toString();

  group('requests with no body', () {
    test('DELETE does not claim to carry JSON', () async {
      await dio.delete<dynamic>('/org/abc');
      expect(sentContentType(), isNull,
          reason: 'this header with no body is what Fastify rejects');
    });

    test('PATCH does not either — tour-plan submit and DCR submit are bodyless',
        () async {
      await dio.patch<dynamic>('/tour-plan/abc/submit');
      expect(sentContentType(), isNull);
    });

    test('POST does not either — logout sends nothing', () async {
      await dio.post<dynamic>('/auth/logout');
      expect(sentContentType(), isNull);
    });

    test('GET is left alone as well', () async {
      // Harmless either way, since Fastify does not parse a GET body — but a
      // header describing a body that does not exist is wrong regardless.
      await dio.get<dynamic>('/doctors');
      expect(sentContentType(), isNull);
    });
  });

  group('requests that do have a body', () {
    test('POST still declares JSON', () async {
      await dio.post<dynamic>('/doctors', data: {'name': 'Dr Rao'});
      expect(sentContentType(), contains('application/json'),
          reason: 'stripping this would break every create in the app');
    });

    test('PATCH still declares JSON', () async {
      await dio.patch<dynamic>('/doctors/abc', data: {'name': 'Dr Rao'});
      expect(sentContentType(), contains('application/json'));
    });

    test('DELETE with a body still declares JSON', () async {
      // No endpoint needs this today, but the rule is "no body, no header" —
      // not "DELETE never has a header".
      await dio.delete<dynamic>('/things', data: {'ids': <String>['a']});
      expect(sentContentType(), contains('application/json'));
    });

    test('an empty map is a body, and keeps the header', () async {
      // `{}` serialises to "{}", which Fastify parses happily. Only *null*
      // means there is nothing to describe.
      await dio.post<dynamic>('/things', data: <String, dynamic>{});
      expect(sentContentType(), contains('application/json'));
    });
  });

  test('a caller that sets its own content type is not overridden', () async {
    await dio.post<dynamic>(
      '/upload',
      data: 'raw',
      options: Options(contentType: 'text/plain'),
    );
    expect(sentContentType(), contains('text/plain'));
  });
}
