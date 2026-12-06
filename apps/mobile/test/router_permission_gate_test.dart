// The ShellRoute's loading gate (`_PermissionGate` in app_router.dart) is a
// plain closure baked into the route builder — it only reruns when GoRouter
// itself decides to re-invoke it, via `_RouterRefreshNotifier` bridging
// `permissionsProvider` changes into `refreshListenable`. That indirection
// takes more than a couple of frames to converge (auth resolving triggers
// permissions to rebuild, which triggers the listener, which triggers
// GoRouter's redirect+rebuild pass), so this pins that it *does* eventually
// converge rather than needing a "real" router refresh (e.g. another
// permissions poke) to kick it loose.
//
// An earlier attempt fixed the apparent staleness by wrapping the gate in a
// `Consumer`/`ref.watch`, rebuilding it independently of GoRouter's own
// pipeline. That broke `GoRouterState.of()` inside `AppShell` — go_router
// resolves state through a `Page`/`ModalRoute` registry that only gets
// updated by GoRouter's own rebuild pass, and a Consumer-driven rebuild can
// run out of step with it. Do not reintroduce that pattern here.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/splash/splash_screen.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this._state);
  final AuthState _state;

  @override
  Future<AuthState> build() async => _state;
}

class _DelayedPermissions extends PermissionsNotifier {
  _DelayedPermissions(this._completer);
  final Completer<PermissionState> _completer;

  @override
  Future<PermissionState> build() => _completer.future;
}

void main() {
  testWidgets(
      'the dashboard loading gate clears once permissions resolve, without needing a router refresh',
      (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    final completer = Completer<PermissionState>();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => _FakeAuth(const AuthState(
                user: AppUser(
                  id: 'u1',
                  name: 'Test Rep',
                  email: 't@example.com',
                  role: 'mr',
                  tenantId: 't1',
                ),
              ))),
          permissionsProvider.overrideWith(() => _DelayedPermissions(completer)),
        ],
        child: const PharmaRepApp(),
      ),
    );

    // Let auth/onboarding settle; permissions is deliberately left pending.
    for (var i = 0; i < 6; i++) {
      await tester.pump();
    }

    // The holding screen is now the branded splash rather than the shell's
    // bare spinner: startup waits for the permission matrix *before* building
    // the shell, so a signed-in user no longer lands on the dashboard only to
    // watch a second loading state resolve inside it.
    expect(find.byType(SplashScreen), findsOneWidget,
        reason: 'still waiting on permissions — the splash should hold');

    completer.complete(PermissionState(loaded: true, updatedAt: DateTime.now()));
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }

    // The original point of this test, unchanged: resolution alone must be
    // enough. Nothing here pokes the router, so if convergence depended on a
    // later refresh happening to fire, this would still be on the splash.
    expect(find.byType(SplashScreen), findsNothing,
        reason: 'permissions resolved — startup must converge on its own, not '
            'depend on a router refresh happening to run afterward');
    expect(find.byType(CircularProgressIndicator), findsNothing,
        reason: 'and it must not swap the splash for another spinner');
  });
}
