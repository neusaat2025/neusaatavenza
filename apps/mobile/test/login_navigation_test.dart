// Signing in must land you somewhere, on the first attempt.
//
// Reported after a release: entering a password and tapping Sign in appeared to
// do nothing — no spinner, no navigation — and only killing and reopening the
// app reached the dashboard. That the restart worked proves the network call
// and the token write both succeeded; the failure is entirely in what happens
// to the app *after* `login()` returns true.
//
// The suspect is the interaction between three things that all fire off the
// same auth-state change:
//   1. `PermissionsNotifier.build()` does `ref.watch(authNotifierProvider)`, so
//      signing in rebuilds it and it goes back to loading.
//   2. The router's `redirect` treats "authed but permissions not resolved" as
//      `bootstrapping` and sends you to /splash from anywhere that is not
//      already /splash — including /login.
//   3. `LoginScreen._submit` only calls `context.go` when still `mounted`.
//
// If (2) fires before (3), the login screen is gone and the explicit navigation
// never runs — leaving the user parked whatever (2) decided.
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/auth/login_screen.dart';
import 'package:pharmarep_mobile/features/splash/splash_screen.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _user = AppUser(
  id: 'u1',
  name: 'Test Rep',
  email: 't@example.com',
  role: 'mr',
  tenantId: 't1',
);

/// Starts signed out, and goes authenticated when [signIn] is called — the same
/// single state write the real `login()` performs on success.
class _LoginableAuth extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState();

  void signIn() => state = const AsyncData(AuthState(user: _user));
}

/// Rebuilds on every auth change, exactly as the real one does, and stays
/// pending until released — standing in for the `/rbac/effective` round trip a
/// freshly-signed-in user has to wait for.
class _PendingOnAuthChange extends PermissionsNotifier {
  _PendingOnAuthChange(this.gate);
  final Completer<PermissionState> gate;

  @override
  Future<PermissionState> build() async {
    final user = ref.watch(authNotifierProvider).value?.user;
    if (user == null) return const PermissionState();
    return gate.future;
  }
}

/// Unmounts the app and runs whatever was left queued.
///
/// Once signed in, the shell's screens start real requests; under
/// `flutter test` they fail at once, and Dio delivers the failure through a
/// zero-length timer per interceptor. Those are still queued when the body ends, which the
/// binding reports as a leak, though nothing is actually left running.
Future<void> _unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  // Each interceptor hands the failure on through another such timer.
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  testWidgets('signing in does not strand the user on the splash', (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    final gate = Completer<PermissionState>();
    final auth = _LoginableAuth();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => auth),
          permissionsProvider.overrideWith(() => _PendingOnAuthChange(gate)),
        ],
        child: const PharmaRepApp(),
      ),
    );
    await tester.pumpAndSettle();

    // Signed out, permissions resolved-but-empty: the login screen.
    expect(find.byType(LoginScreen), findsOneWidget);

    // Sign in. Permissions is deliberately left pending, which is the real
    // state of a fresh device: no cached matrix, so `/rbac/effective` is a
    // network round trip the user is now waiting on.
    auth.signIn();
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }

    // The bug: the redirect reads "authed, permissions unresolved" as
    // bootstrapping and bounces to /splash — a passive screen that starts no
    // work of its own, so nothing on it can move the user forward.
    expect(
      find.byType(SplashScreen),
      findsNothing,
      reason: 'signing in bounced back to the splash while permissions loaded',
    );
  });

  testWidgets('and still reaches the app once permissions arrive', (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    final gate = Completer<PermissionState>();
    final auth = _LoginableAuth();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => auth),
          permissionsProvider.overrideWith(() => _PendingOnAuthChange(gate)),
        ],
        child: const PharmaRepApp(),
      ),
    );
    await tester.pumpAndSettle();

    auth.signIn();
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    gate.complete(const PermissionState(
      permissions: {'dashboard': AccessLevel.full},
      loaded: true,
    ));
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }

    expect(find.byType(LoginScreen), findsNothing);
    expect(find.byType(SplashScreen), findsNothing);
    await _unmount(tester);
  });
}
