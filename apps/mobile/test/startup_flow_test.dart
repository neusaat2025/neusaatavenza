// Startup used to open on the Login screen and then jump to the Dashboard a
// few seconds later. Cause: `initialLocation` was /dashboard while
// `authNotifierProvider` was still an unresolved AsyncValue, so the router's
// `auth.value?.isAuthenticated ?? false` read as *false* and redirected an
// already-signed-in user to /login — then bounced them to /dashboard once
// `/auth/me` returned. Two navigations the user should never have seen.
//
// The fix is a /splash route held until bootstrap genuinely completes, with
// the destination decided only afterwards. These tests pin that decision
// table, and specifically that the splash is driven by completion rather than
// by any timer — a pumped clock with no work finishing must not advance it.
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

/// Auth that never resolves — stands in for a slow `/auth/me` round trip.
class _HangingAuth extends AuthNotifier {
  @override
  Future<AuthState> build() => Completer<AuthState>().future;
}

class _FakePermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async =>
      PermissionState(loaded: true, permissions: const {'dashboard': AccessLevel.full}, updatedAt: DateTime.now());
}

/// Permissions that never resolve — the matrix request still in flight.
class _HangingPermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() => Completer<PermissionState>().future;
}

const _signedIn = AuthState(
  user: AppUser(
    id: 'u1',
    name: 'Test Rep',
    email: 't@example.com',
    role: 'mr',
    tenantId: 't1',
  ),
);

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
  /// Pumps the app and lets the provider graph settle without using
  /// `pumpAndSettle`, which would hang forever on the splash's looping sheen
  /// animation.
  Future<void> boot(WidgetTester tester, List<Override> overrides) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    await tester.pumpWidget(ProviderScope(overrides: overrides, child: const PharmaRepApp()));
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 60));
    }
  }

  testWidgets('shows the splash while the session is still being restored', (tester) async {
    await boot(tester, [
      authNotifierProvider.overrideWith(_HangingAuth.new),
      permissionsProvider.overrideWith(_FakePermissions.new),
    ]);

    expect(find.byType(SplashScreen), findsOneWidget);
    // Crucially NOT the login screen: that is the exact flicker being fixed.
    expect(find.text('Sign in'), findsNothing);
  });

  testWidgets('stays on the splash no matter how much time passes with work outstanding', (tester) async {
    await boot(tester, [
      authNotifierProvider.overrideWith(_HangingAuth.new),
      permissionsProvider.overrideWith(_FakePermissions.new),
    ]);

    // Ten seconds of wall clock with nothing completing. A timer-driven splash
    // would have moved on by now; a completion-driven one must not.
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 500));
    }
    expect(find.byType(SplashScreen), findsOneWidget);
  });

  testWidgets('holds the splash for a signed-in user until permissions land', (tester) async {
    // Permissions decide which modules exist and can redirect the landing
    // route, so releasing the splash first would just swap one loading screen
    // for another inside the shell.
    await boot(tester, [
      authNotifierProvider.overrideWith(() => _FakeAuth(_signedIn)),
      permissionsProvider.overrideWith(_HangingPermissions.new),
    ]);

    expect(find.byType(SplashScreen), findsOneWidget);
  });

  testWidgets('leaves the splash once a signed-in session and permissions resolve', (tester) async {
    await boot(tester, [
      authNotifierProvider.overrideWith(() => _FakeAuth(_signedIn)),
      permissionsProvider.overrideWith(_FakePermissions.new),
    ]);

    expect(find.byType(SplashScreen), findsNothing,
        reason: 'bootstrap finished, so the splash must hand off');
    await _unmount(tester);
  });

  testWidgets('leaves the splash for an unauthenticated user without waiting on permissions', (tester) async {
    // An unauthenticated user has no matrix to load — `permissionsProvider`
    // returns an empty state immediately — so gating on it would strand them.
    await boot(tester, [
      authNotifierProvider.overrideWith(() => _FakeAuth(const AuthState())),
      permissionsProvider.overrideWith(_HangingPermissions.new),
    ]);

    expect(find.byType(SplashScreen), findsNothing);
  });

  testWidgets('the splash starts no navigation of its own', (tester) async {
    // The widget is passive by design: the router owns the decision. If the
    // splash ever grew its own timer this would start failing intermittently.
    await tester.pumpWidget(const MaterialApp(home: SplashScreen()));
    await tester.pump(const Duration(seconds: 5));
    expect(find.byType(SplashScreen), findsOneWidget);
  });
}
