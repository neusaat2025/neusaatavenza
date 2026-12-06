// `accompaniedById` was writable by the API and rendered on the web visit
// detail as "Joint working", but settable by nobody — no client exposed it.
// The blocker was the colleague list: a rep holds `team: none` and
// `users: none` in the default RBAC matrix, so neither /team nor /admin/users
// is available to the people who need to record who came along.
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';

class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.body);
  final String body;
  String? requestedPath;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream, Future<void>? cancelFuture) async {
    requestedPath = options.path;
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

ProviderContainer _containerWith(_StubAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.httpClientAdapter = adapter;
  return ProviderContainer(overrides: [apiClientProvider.overrideWithValue(dio)]);
}

void main() {
  test('reads colleagues from the endpoint reps can actually call', () async {
    final adapter = _StubAdapter(
      '{"items":[{"id":"u1","name":"Anita Rao","role":"manager"},'
      '{"id":"u2","name":"Vikram Shah","role":"mr"}]}',
    );
    final container = _containerWith(adapter);
    addTearDown(container.dispose);

    final colleagues = await container.read(colleaguesProvider.future);

    // Not /team or /admin/users — both are `none` for an mr.
    expect(adapter.requestedPath, '/users/colleagues');
    expect(colleagues, hasLength(2));
    expect(colleagues.first.name, 'Anita Rao');
    expect(colleagues.first.role, 'manager');
  });

  test('drops rows with no id rather than offering an unselectable name', () async {
    final adapter = _StubAdapter('{"items":[{"name":"Ghost"},{"id":"u1","name":"Real"}]}');
    final container = _containerWith(adapter);
    addTearDown(container.dispose);

    final colleagues = await container.read(colleaguesProvider.future);
    expect(colleagues.map((c) => c.name).toList(), ['Real']);
  });

  test('tolerates a bare array as well as an items envelope', () async {
    final adapter = _StubAdapter('[{"id":"u1","name":"Anita","role":"manager"}]');
    final container = _containerWith(adapter);
    addTearDown(container.dispose);

    expect(await container.read(colleaguesProvider.future), hasLength(1));
  });

  test('names a colleague even when the payload omits one', () async {
    final adapter = _StubAdapter('{"items":[{"id":"u1"}]}');
    final container = _containerWith(adapter);
    addTearDown(container.dispose);

    final colleagues = await container.read(colleaguesProvider.future);
    expect(colleagues.single.name, 'Unnamed');
  });
}
