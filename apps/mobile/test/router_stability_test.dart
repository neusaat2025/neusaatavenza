// `routerProvider` used to `ref.watch` auth/onboarding/permissions directly,
// so every change to any of them — including the routine, data-unchanged
// `permissions.refresh()` fired on *every* app-resume lifecycle event in
// main.dart — reran the whole provider and constructed a brand-new
// `GoRouter`. Handing a new `GoRouter` instance to `MaterialApp.router` tears
// down the navigator and resets to `initialLocation`, so mid-session the app
// would silently snap the user back to the dashboard from wherever they were.
//
// This pins the fix: a permissions refresh must notify the router (so
// `redirect` and role-gated route builders pick up the new state) without
// replacing the `GoRouter` instance itself.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/router/app_router.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this._state);
  final AuthState _state;

  @override
  Future<AuthState> build() async => _state;
}

class _FakePermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async =>
      PermissionState(loaded: true, updatedAt: DateTime.now());

  /// Mirrors `refresh()` producing a brand-new `PermissionState` object even
  /// when the underlying data hasn't changed — exactly what happens on every
  /// app-resume lifecycle event.
  void bump() {
    state = AsyncData(PermissionState(loaded: true, updatedAt: DateTime.now()));
  }
}

void main() {
  testWidgets(
      'the router instance survives a permissions refresh instead of being rebuilt',
      (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});

    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(() => _FakeAuth(const AuthState(
            user: AppUser(
              id: 'u1',
              name: 'Test Rep',
              email: 't@example.com',
              role: 'mr',
              tenantId: 't1',
            ),
          ))),
      permissionsProvider.overrideWith(() => _FakePermissions()),
    ]);
    addTearDown(container.dispose);

    // Let the async build()s (auth, onboarding, permissions) settle.
    for (var i = 0; i < 5; i++) {
      await tester.pump();
    }

    final router = container.read(routerProvider);
    expect(router, isA<GoRouter>());

    final permissions =
        container.read(permissionsProvider.notifier) as _FakePermissions;
    permissions.bump();
    await tester.pump();

    expect(identical(container.read(routerProvider), router), isTrue,
        reason: 'a permissions refresh must not recreate the GoRouter — that '
            'is what silently sent users back to the dashboard mid-session');
  });
}
