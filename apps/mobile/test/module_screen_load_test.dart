// OperationalModuleScreen backs all 17 generic module routes, so a load path
// that never clears `_loading` strands a large part of the app on a spinner
// with no way to retry. Three paths did exactly that: a null tenant returned
// early, and the entityCacheProvider / readModule awaits sat outside the guard,
// so a sqflite failure escaped an un-awaited initState call.
//
// These tests drive the screen through each of those paths and assert the
// spinner always goes away.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/db/entity_cache.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/modules/operational_module_screen.dart';

import 'support/memory_token_storage.dart';

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this._state);
  final AuthState _state;

  @override
  Future<AuthState> build() async => _state;
}

void main() {
  final team = AppModules.byPath('/team')!;

  Future<void> pump(WidgetTester tester, List<Override> overrides) async {
    // The screen reads the session generation first; give it storage that
    // works under `flutter test`, so each case reaches the path it is about.
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          tokenStorageProvider.overrideWithValue(memoryTokenStorage()),
          ...overrides,
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: OperationalModuleScreen(module: team),
        ),
      ),
    );
    // Let initState's un-awaited _load() settle.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
  }

  testWidgets('clears the spinner when the tenant is not available', (tester) async {
    await pump(tester, [
      authNotifierProvider.overrideWith(() => _FakeAuth(const AuthState())),
      entityCacheProvider.overrideWith((ref) => throw StateError('unused')),
    ]);

    expect(find.byType(CircularProgressIndicator), findsNothing,
        reason: 'a missing tenant used to leave _loading true forever');
    expect(find.textContaining('session', findRichText: true), findsWidgets,
        reason: 'the user must be told why, and offered a retry');
  });

  testWidgets('clears the spinner when the local cache cannot be opened', (tester) async {
    await pump(tester, [
      authNotifierProvider.overrideWith(
        () => _FakeAuth(const AuthState(user: AppUser(
          id: 'u1',
          name: 'Test Rep',
          email: 't@example.com',
          role: 'mr',
          tenantId: 't1',
        ))),
      ),
      // sqflite failing to open used to throw out of an un-awaited initState
      // call, so nothing ever cleared _loading.
      entityCacheProvider.overrideWith((ref) => throw StateError('sqflite unavailable')),
    ]);

    expect(find.byType(CircularProgressIndicator), findsNothing);
  });
}
