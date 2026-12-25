// The explain action is declared on a module's presentation spec and rendered
// by OperationalModuleScreen. Both halves were unit-tested separately — the
// opt-in map, and the facts builders — but the glue between them was not, and
// the glue is where the two claims that matter actually live:
//
//   * a module that did not opt in shows no AI affordance at all, and
//   * a module that opted in still hides the action when its rows carry no
//     figures, rather than offering a button that opens a sheet only to say it
//     has nothing to explain.
//
// These drive the real screen through its network path. The local cache is
// deliberately unavailable, which is the documented degraded start: `_load`
// falls through to the API rather than failing.
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/db/entity_cache.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/modules/operational_module_screen.dart';

import 'support/memory_token_storage.dart';

class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.body);
  final String body;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<List<int>>? requestStream,
    Future<void>? cancelFuture,
  ) async =>
      ResponseBody.fromString(body, 200, headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      });

  @override
  void close({bool force = false}) {}
}

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this._state);
  final AuthState _state;

  @override
  Future<AuthState> build() async => _state;
}

class _AiPermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => PermissionState(
        loaded: true,
        aiEnabled: true,
        aiPolicyVersion: 1,
        aiLeaseExpiresAt: DateTime.utc(2100),
        permissions: const {'ai_agent': AccessLevel.full},
      );
}

void main() {
  const user = AppUser(
    id: 'u1',
    name: 'Test Rep',
    email: 't@example.com',
    role: 'mr',
    tenantId: 't1',
  );

  Future<void> pumpModule(WidgetTester tester, String path, String body) async {
    // The screen checks the session generation before it loads anything.
    FlutterSecureStorage.setMockInitialValues({});
    final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
    dio.httpClientAdapter = _StubAdapter(body);

    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(() => _FakeAuth(const AuthState(user: user))),
      permissionsProvider.overrideWith(_AiPermissions.new),
      // No local cache: the screen's documented degraded start, which leaves
      // the network as the only source of rows.
      entityCacheProvider.overrideWith((ref) => throw StateError('no cache in test')),
      apiClientProvider.overrideWithValue(dio),
      tokenStorageProvider.overrideWithValue(memoryTokenStorage()),
    ]);
    addTearDown(container.dispose);

    // Resolve auth *before* the screen mounts. `_load` runs un-awaited from
    // initState and reads `authNotifierProvider.value?.user?.tenantId`
    // synchronously; with an async `build()` still pending that read is null,
    // the screen takes its "session is still loading" path, and no fetch ever
    // happens. In the real app auth is long since settled by the time a module
    // route is pushed.
    await container.read(authNotifierProvider.future);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: AppTheme.light(),
          home: OperationalModuleScreen(module: AppModules.byPath(path)!),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
  }

  // `/leaderboard` — rows under `rankings`.
  //
  // This used to exercise `/analytics`, which was removed. The module was only
  // ever the example here; what is under test is the affordance itself — that
  // it appears when a module opts in and has figures, and stays away when it
  // does not. Leaderboard opts in the same way, so the guarantees are unchanged.
  const leaderboardBody = '{"rankings":[{"id":"r1","name":"Ramesh K",'
      '"territory":"Chennai South","score":42,"rank":1,"badges":[]}]}';

  testWidgets('an opted-in module offers the action once its figures load', (tester) async {
    await pumpModule(tester, '/leaderboard', leaderboardBody);

    expect(find.textContaining('Explain'), findsOneWidget);
  });

  testWidgets('the same module hides the action when the payload is empty', (tester) async {
    // The specific failure guarded: an empty period still renders the module,
    // and an "Explain" button there opens a sheet that can only apologise.
    await pumpModule(tester, '/leaderboard', '{"rankings":[]}');

    expect(find.textContaining('Explain'), findsNothing);
  });

  testWidgets('a module that did not opt in never shows an AI affordance', (tester) async {
    // Predictions deliberately has no explain spec: the worker discards the
    // drivers behind its score, so an explanation would only paraphrase a
    // canned recommendation.
    await pumpModule(tester, '/predictions',
        '{"items":[{"id":"v1","doctorName":"Dr Anita Rao","mrName":"Ramesh K",'
        '"score":72,"reason":"Strong conversion history.","bestTime":"This week",'
        '"weekOf":"2026-W33"}],"total":1,"page":1,"totalPages":1}');

    expect(find.textContaining('Explain'), findsNothing);
  });

  testWidgets('the leaderboard reads its rows from the rankings key', (tester) async {
    // Both halves of the dead-entry fix at once: `rankings` is not a default
    // item key, so without the contract's explicit list the screen renders an
    // empty list and the action stays hidden.
    await pumpModule(tester, '/leaderboard',
        '{"period":"month","metric":"visits","rankings":['
        '{"id":"r1","name":"Ramesh K","territory":"North","score":142,"rank":1,"badges":[]},'
        '{"id":"r2","name":"Priya N","territory":"South","score":118,"rank":2,"badges":[]}]}');

    expect(find.text('Ramesh K'), findsWidgets, reason: 'rows must actually decode');
    expect(find.textContaining('Explain'), findsOneWidget);
  });
}
