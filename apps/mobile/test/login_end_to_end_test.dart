// Tapping Sign in must get the rep into the app, on the first attempt.
//
// Reported after a release: entering a password and tapping Sign in appeared to
// do nothing, and only killing and reopening the app reached the dashboard.
// That the restart worked proves the POST and the token write both succeeded,
// so the defect is entirely in what the app does *after* `login()` returns.
//
// This drives the real `AuthNotifier`, the real `PermissionsNotifier` and the
// real router — only the HTTP adapter and the keystore are faked — because the
// suspected failure is an interaction between them that no unit test of any one
// piece can show.
import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/auth/token_storage.dart';
import 'package:pharmarep_mobile/features/auth/login_screen.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:pharmarep_mobile/shared/widgets/app_shell.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sqflite/sqflite.dart';
import 'package:pharmarep_mobile/core/db/app_database.dart';

// Permission cache maintenance is incidental to these navigation tests.
class _CacheDatabase implements Database {
  @override
  dynamic noSuchMethod(Invocation invocation) {
    if (invocation.memberName == #rawQuery || invocation.memberName == #query) {
      return Future<List<Map<String, Object?>>>.value([]);
    }
    if (invocation.memberName == #delete || invocation.memberName == #rawDelete ||
        invocation.memberName == #rawInsert || invocation.memberName == #rawUpdate) {
      return Future<int>.value(0);
    }
    return super.noSuchMethod(invocation);
  }
}

class _CacheAppDatabase implements AppDatabase {
  @override
  final Database db = _CacheDatabase();
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// In-memory keystore. `flutter_secure_storage` has no test channel by default,
/// and the real one would make this a platform test.
class _MemoryStorage extends TokenStorage {
  _MemoryStorage() : super(storage: const FlutterSecureStorage());
  final _values = <String, String>{};
  @override
  Future<SessionSnapshot> snapshot({bool force = false}) async =>
      SessionSnapshot(
          generation: 'test',
          revision: 0,
          access: _values['access'],
          refresh: _values['refresh'],
          user: _values['user']);
  @override
  Future<void> startSession(
      {required String access,
      required String refresh,
      required String user}) async {
    await saveTokens(access: access, refresh: refresh);
    await saveUser(user);
  }

  @override
  Future<void> saveTokens({required String access, required String refresh}) async {
    _values['access'] = access;
    _values['refresh'] = refresh;
  }

  @override
  Future<String?> readAccess() async => _values['access'];
  @override
  Future<String?> readRefresh() async => _values['refresh'];
  @override
  Future<void> saveUser(String json) async => _values['user'] = json;
  @override
  Future<String?> readUser() async => _values['user'];
  @override
  Future<void> clear() async => _values.clear();
}

/// Answers the two calls a sign-in makes, and records what was asked for.
class _Adapter implements HttpClientAdapter {
  _Adapter({this.rbacDelay = Duration.zero, this.brandingFails = false});
  final Duration rbacDelay;

  /// Reproduces the reported case: the very first sign-in on a fresh install,
  /// where there is no cached branding to fall back on.
  final bool brandingFails;
  final requested = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? _, Future<void>? __) async {
    requested.add(options.path);

    if (options.path.contains('/auth/login')) {
      return ResponseBody.fromString(
        jsonEncode({
          'accessToken': 'access-token',
          'refreshToken': 'refresh-token',
          'user': {
            'id': 'u1', 'name': 'Test Rep', 'email': 't@example.com',
            'role': 'mr', 'tenantId': 't1',
          },
        }),
        200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
      );
    }

    if (options.path.contains('/rbac/effective')) {
      // A real device waits on this: no cached matrix on a fresh install, so
      // it is a network round trip the signed-in user sits through.
      if (rbacDelay > Duration.zero) await Future<void>.delayed(rbacDelay);
      return ResponseBody.fromString(
        jsonEncode({
          'permissions': {
            'dashboard': 'full', 'visits': 'full', 'doctors': 'full',
          },
        }),
        200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
      );
    }

    if (options.path.contains('/branding')) {
      if (brandingFails) return ResponseBody.fromString('{}', 500);
      return ResponseBody.fromString(
        jsonEncode({'branding': {'appName': 'Neusaat Avenza'}}),
        200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
      );
    }

    // Everything else the app fires on sign-in — not what is under test, and a
    // failure here must not decide the outcome.
    return ResponseBody.fromString('{}', 200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

Future<void> _signIn(WidgetTester tester) async {
  await tester.enterText(find.byType(TextFormField).first, 't@example.com');
  await tester.enterText(find.byType(TextFormField).last, 'Demo@1234');
  await tester.tap(find.text('Sign in'));
}

/// `pumpAndSettle` cannot be used past sign-in: the permission gate's
/// `CircularProgressIndicator` never stops animating, so settling times out on
/// the very state under test.
Future<void> _pumpFrames(WidgetTester tester, {int frames = 30}) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  late _Adapter adapter;

  Widget app() => ProviderScope(
        overrides: [
          appDatabaseProvider.overrideWith((ref) async => _CacheAppDatabase()),
          tokenStorageProvider.overrideWithValue(_MemoryStorage()),
          apiClientProvider.overrideWith((ref) {
            final dio = Dio(BaseOptions(baseUrl: 'https://test.local'));
            dio.httpClientAdapter = adapter;
            return dio;
          }),
        ],
        child: const PharmaRepApp(),
      );

  setUp(() {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
  });

  testWidgets('signing in reaches the app without needing a restart', (tester) async {
    adapter = _Adapter();
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);

    await _signIn(tester);
    await _pumpFrames(tester);

    expect(find.byType(LoginScreen), findsNothing,
        reason: 'still on the login screen after a successful sign-in');
    expect(find.byType(AppShell), findsOneWidget,
        reason: 'sign-in did not reach the app shell');
  });

  testWidgets('a slow permissions call still lets the rep in', (tester) async {
    // The reported case is a real device on a field connection, where
    // /rbac/effective is not instant. If the app only works when that call
    // returns within a frame or two, it does not work.
    adapter = _Adapter(rbacDelay: const Duration(milliseconds: 600));
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await _signIn(tester);
    await _pumpFrames(tester, frames: 40);

    expect(find.byType(AppShell), findsOneWidget,
        reason: 'a slow permissions fetch stranded the rep outside the app');
  });

  testWidgets('a failing branding call does not take the app down', (tester) async {
    // Branding is a logo and a name. It must never be able to stop a rep
    // working — and it could: `AsyncError.value` rethrows, so the
    // `?? const TenantBranding()` beside it in AppShell never ran and the
    // whole shell threw instead.
    adapter = _Adapter(brandingFails: true);
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await _signIn(tester);
    await _pumpFrames(tester);

    expect(tester.takeException(), isNull,
        reason: 'a cosmetic branding failure threw out of the widget tree');
    expect(find.byType(AppShell), findsOneWidget,
        reason: 'branding failed and took the whole app shell with it');
  });

  testWidgets('the permissions matrix is actually requested on sign-in', (tester) async {
    adapter = _Adapter();
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await _signIn(tester);
    await _pumpFrames(tester);

    expect(adapter.requested, contains('/auth/login'));
    expect(
      adapter.requested.where((p) => p.contains('/rbac/effective')),
      isNotEmpty,
      reason: 'nothing fetched permissions, so the gate can never open',
    );
  });
}
