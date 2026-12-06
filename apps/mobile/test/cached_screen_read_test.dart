import 'dart:async';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharmarep_mobile/core/api/cached_screen_read.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/api/session_health.dart';
import 'package:pharmarep_mobile/core/auth/token_storage.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';

class StablePermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(
      loaded: true,
      permissions: {'dashboard': AccessLevel.read, 'visits': AccessLevel.read});
  void republish() => state = AsyncData(PermissionState(
      loaded: true,
      permissions: {'dashboard': AccessLevel.read, 'visits': AccessLevel.read},
      updatedAt: DateTime.now()));
}

final stableScreen = FutureProvider<int>((ref) => cachedScreenRead(ref,
    path: '/dashboard/v2/overview',
    module: 'dashboard',
    stablePermissions: true,
    sharedRequestKey: 'scope1',
    decode: (raw) => (raw as Map)['value'] as int,
    publish: (value) => ref.state = AsyncData(value),
    reject: (e, s) => ref.state = AsyncError(e, s)));

class TestAuth extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(
      user: AppUser(
          id: 'u',
          tenantId: 't',
          role: 'mr',
          accessScopeRevision: 'scope1',
          email: 'test@example.test',
          name: 'Test'));
}

class TestStorage extends TokenStorage {
  String current = 'first';
  @override
  Future<SessionSnapshot> snapshot({bool force = false}) async =>
      SessionSnapshot(generation: current, revision: 0, access: 'access');
}

class Adapter implements HttpClientAdapter {
  var response = Completer<ResponseBody>();
  int calls = 0;
  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) {
    calls++;
    return response.future;
  }

  @override
  void close({bool force = false}) {}
}

final screen = FutureProvider<int>((ref) => cachedScreenRead(ref,
    path: '/test',
    preferNetwork: ref.state.hasValue,
    decode: (raw) => raw as int,
    publish: (value) => ref.state = AsyncData(value),
    reject: (e, s) => ref.state = AsyncError(e, s)));
ResponseBody body(int status, String data) =>
    ResponseBody.fromString(data, status, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType]
    });

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Adapter adapter;
  late TestStorage storage;
  late ProviderContainer container;
  setUp(() async {
    SharedPreferences.setMockInitialValues(
        {'screen.v1.t.u.mr.scope1./test.{}': '7'});
    adapter = Adapter();
    storage = TestStorage();
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test'))
      ..httpClientAdapter = adapter;
    container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(TestAuth.new),
      tokenStorageProvider.overrideWithValue(storage),
      apiClientProvider.overrideWithValue(dio),
      permissionsProvider.overrideWith(StablePermissions.new),
    ]);
    await container.read(authNotifierProvider.future);
  });
  tearDown(() => container.dispose());
  Future<void> settle() =>
      Future<void>.delayed(const Duration(milliseconds: 100));
  Future<void> waitFor(bool Function() condition) async {
    final deadline = DateTime.now().add(const Duration(seconds: 5));
    while (!condition() && DateTime.now().isBefore(deadline)) {
      await settle();
    }
    expect(condition(), true);
  }

  test(
      'cached screen renders while network is blocked, then publishes fresh data',
      () async {
    expect(await container.read(screen.future), 7);
    await settle();
    expect(adapter.calls, 1);
    adapter.response.complete(body(200, '9'));
    await waitFor(() => container.read(screen).valueOrNull == 9);
  });
  test(
      'equivalent permission refresh does not restart an active dashboard read',
      () async {
    await container.read(permissionsProvider.future);
    await (await SharedPreferences.getInstance()).setString(
        'screen.v1.t.u.mr.scope1./dashboard/v2/overview.{}.scope1',
        '{"value":7,"availableModules":["visits"]}');
    final subscription = container.listen(stableScreen, (_, __) {});
    addTearDown(subscription.close);
    expect(await container.read(stableScreen.future), 7);
    await settle();
    expect(adapter.calls, 1);
    (container.read(permissionsProvider.notifier) as StablePermissions)
        .republish();
    await settle();
    expect(adapter.calls, 1);
    expect(container.read(stableScreen).valueOrNull, 7);
    adapter.response
        .complete(body(200, '{"value":9,"availableModules":["visits"]}'));
    await waitFor(() => container.read(stableScreen).valueOrNull == 9);
  });
  test('temporary server failure preserves cached content', () async {
    expect(await container.read(screen.future), 7);
    await settle();
    adapter.response.complete(body(503, '{}'));
    await settle();
    expect(container.read(screen).requireValue, 7);
  });
  test('internet recovery refreshes cached content without manual retry',
      () async {
    expect(await container.read(screen.future), 7);
    await settle();
    adapter.response.complete(body(503, '{}'));
    await settle();
    container.read(sessionHealthProvider.notifier).reset();
    adapter.response = Completer<ResponseBody>()..complete(body(200, '11'));
    container.read(sessionHealthProvider.notifier).success();
    await waitFor(() => container.read(screen).valueOrNull == 11);
    expect(adapter.calls, 2);
  });
  test('explicit refresh awaits server instead of returning older disk data',
      () async {
    expect(await container.read(screen.future), 7);
    await settle();
    adapter.response.complete(body(200, '9'));
    await waitFor(() => container.read(screen).valueOrNull == 9);
    adapter.response = Completer<ResponseBody>();
    container.invalidate(screen);
    var completed = false;
    final fresh = container.read(screen.future).then((value) {
      completed = true;
      return value;
    });
    await settle();
    expect(completed, false);
    adapter.response.complete(body(200, '11'));
    expect(await fresh, 11);
  });
  test('permission rejection removes stale cached content', () async {
    expect(await container.read(screen.future), 7);
    await settle();
    adapter.response.complete(body(403, '{}'));
    await waitFor(() => container.read(screen).hasError);
    expect(
        (await SharedPreferences.getInstance())
            .getString('screen.v1.t.u.mr.scope1./test.{}'),
        isNull);
  });
  test('previous session response cannot publish or persist after a new login',
      () async {
    expect(await container.read(screen.future), 7);
    await settle();
    storage.current = 'next';
    adapter.response.complete(body(200, '9'));
    await waitFor(() => container.read(screen).hasError);
    expect(
        (await SharedPreferences.getInstance())
            .getString('screen.v1.t.u.mr.scope1./test.{}'),
        isNull);
  });
}
