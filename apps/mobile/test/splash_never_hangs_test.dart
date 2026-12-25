// The splash must always release.
//
// Reported as "on some mobiles the Neusaat Avenza screen keeps loading from the
// beginning" — a permanent spinner on a subset of devices, cured only by
// reinstalling. Three independent causes, all with the same shape: the router
// treats a bootstrap input as unresolved, and `SplashScreen` is deliberately
// passive — it starts no work and owns no timers — so nothing on that screen
// can ever move the app forward.
//
//   1. `authNotifierProvider` in an error state left `!auth.hasValue` true,
//      and there was no `hasError` escape (unlike permissions, which had one).
//      `flutter_secure_storage` throws on Android when the keystore key has
//      been invalidated by a restore or an OS upgrade — a device-specific
//      failure, which is exactly why only *some* handsets were affected.
//   2. `OnboardingController._load()` ran fire-and-forget with no try/catch,
//      so a `SharedPreferences` failure left the status at `unknown` forever.
//   3. Auth's own storage reads were unguarded, which is what put (1) into an
//      error state in the first place.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/auth/token_storage.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/auth/login_screen.dart';
import 'package:pharmarep_mobile/features/splash/splash_screen.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A keystore that throws, the way a restored or upgraded Android device does.
class _BrokenStorage extends TokenStorage {
  _BrokenStorage() : super();

  // Restore reads everything through one snapshot now, so that is where an
  // invalidated key surfaces first.
  @override
  Future<SessionSnapshot> snapshot({bool force = false}) async =>
      throw StateError('keystore key invalidated');
  @override
  Future<String?> readAccess() async =>
      throw StateError('keystore key invalidated');
  @override
  Future<String?> readUser() async =>
      throw StateError('keystore key invalidated');
  @override
  Future<void> clear() async => throw StateError('still unreadable');
}

/// Auth stuck in an error state, whatever put it there.
class _FailingAuth extends AuthNotifier {
  @override
  Future<AuthState> build() async => throw StateError('session restore failed');
}

class _EmptyPermissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState();
}

/// `pumpAndSettle` never settles on the splash — its sheen animation repeats
/// forever — so the wait is driven in fixed frames instead.
Future<void> _pumpFrames(WidgetTester tester, {int frames = 25}) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  testWidgets('an unreadable keystore does not strand the app on the splash',
      (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          tokenStorageProvider.overrideWithValue(_BrokenStorage()),
          permissionsProvider.overrideWith(_EmptyPermissions.new),
        ],
        child: const PharmaRepApp(),
      ),
    );
    await _pumpFrames(tester);

    // Signed out is the correct outcome: the stored session cannot be read, so
    // the rep signs in again. Being stuck was the bug.
    expect(find.byType(SplashScreen), findsNothing,
        reason: 'the splash never released after a keystore failure');
    expect(find.byType(LoginScreen), findsOneWidget);
  });

  testWidgets('an auth provider left in an error state still reaches login',
      (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(_FailingAuth.new),
          permissionsProvider.overrideWith(_EmptyPermissions.new),
        ],
        child: const PharmaRepApp(),
      ),
    );
    await _pumpFrames(tester);

    expect(find.byType(SplashScreen), findsNothing,
        reason: 'an auth error held the splash forever');
    expect(find.byType(LoginScreen), findsOneWidget);
  });

  testWidgets('the splash still holds while bootstrap is genuinely pending',
      (tester) async {
    // The guard must not become "never wait": an unresolved session has to keep
    // the splash up, or a signed-in rep sees the login screen flash first.
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    final gate = Completer<AuthState>();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => _PendingAuth(gate)),
          permissionsProvider.overrideWith(_EmptyPermissions.new),
        ],
        child: const PharmaRepApp(),
      ),
    );
    await _pumpFrames(tester, frames: 5);

    expect(find.byType(SplashScreen), findsOneWidget,
        reason: 'the splash released before the session had resolved');

    gate.complete(const AuthState());
    await _pumpFrames(tester);
    expect(find.byType(LoginScreen), findsOneWidget);
  });
}

/// Auth that has not resolved yet — the ordinary cold-start state.
class _PendingAuth extends AuthNotifier {
  _PendingAuth(this._gate);
  final Completer<AuthState> _gate;

  @override
  Future<AuthState> build() => _gate.future;
}
