// An HRMS employee has no password to change here, and must not be shown a form
// that says otherwise.
//
// Their credential lives in the HR system; the hash stored against a synced
// account in this app is an unmatchable random string. The server has always
// refused the change with a 409, but nothing told the app, so both clients
// offered the form to everyone and a synced user learned the rule by filling it
// in — after typing a "current password" no value could satisfy.
//
// The server now publishes `canChangePassword` on the login response and on
// `/users/me`. These tests cover the three ways that can go wrong in the app: the
// flag being lost on the way to disk, the flag being absent from a profile cached
// by an older build, and the tab ignoring it.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/diagnostics/mobile_diagnostics.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/profile/profile_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

import '../../support/memory_token_storage.dart';

/// Answers `/users/me` with the given user, and 409s a password change the way
/// the API does for an HRMS-governed account.
class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.user);

  final Map<String, dynamic> user;
  int passwordAttempts = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
      Future<void>? cancelFuture) async {
    if (options.path.contains('/password')) {
      passwordAttempts++;
      return ResponseBody.fromString(
        jsonEncode({
          'error': 'managed_externally',
          'message':
              'Your password is managed by the HR system. Change it there and it applies here too.',
        }),
        409,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
      );
    }
    return ResponseBody.fromString(
      jsonEncode({'user': user}),
      200,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
    );
  }

  @override
  void close({bool force = false}) {}
}

Map<String, dynamic> profile({bool? canChangePassword}) => {
      'id': 'u1',
      'email': 'rep@medigrand.test',
      'name': 'Field Rep',
      'role': 'mr',
      'tenantId': 't1',
      if (canChangePassword != null) 'canChangePassword': canChangePassword,
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  // Restoring a session configures native diagnostics. The test platform is
  // Android, so without a handler that call waits out its 2s timeout and is
  // still pending when the widget tree is torn down.
  setUp(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(MobileDiagnostics.channel, (_) async => null));

  group('AppUser', () {
    test('a profile that says the password is external is believed', () {
      final user = AppUser.fromJson(profile(canChangePassword: false));
      expect(user.canChangePassword, isFalse);
    });

    test('survives the cache round-trip', () {
      // The regression this guards: `toJson` enumerates its fields by hand, and
      // the cached user is written and read on every launch. A field missing
      // there would reset to its default each time the app restarted, so an HRMS
      // user would see the form again after every cold start.
      final external = AppUser.fromJson(profile(canChangePassword: false));
      final restored = AppUser.tryDecode(external.encode());

      expect(restored, isNotNull);
      expect(restored!.canChangePassword, isFalse);
      expect(external.encode(), contains('canChangePassword'));
    });

    test('an older cached record keeps its password controls', () {
      // Absent, not false: a profile cached before this field existed. Reading it
      // as "no local password" would take a security action away from a local
      // user who is entitled to it, so the benign direction is chosen and the
      // server's 409 corrects the other case.
      final user = AppUser.fromJson(profile());
      expect(user.canChangePassword, isTrue);
    });
  });

  group('the Security tab', () {
    Future<void> pump(WidgetTester tester, {required bool canChange}) async {
      FlutterSecureStorage.setMockInitialValues({
        'auth.access': 'access-token',
        'auth.user': jsonEncode(profile(canChangePassword: canChange)),
      });
      final dio = Dio()
        ..httpClientAdapter = _StubAdapter(profile(canChangePassword: canChange));

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(dio),
            tokenStorageProvider.overrideWithValue(memoryTokenStorage()),
          ],
          child: const MaterialApp(home: ProfileScreen()),
        ),
      );
      await tester.pumpAndSettle();
      // Straight to Security, past Profile / Preferences / AI.
      await tester.tap(find.text('Security'));
      await tester.pumpAndSettle();
    }

    testWidgets('offers the form to a local user', (tester) async {
      await pump(tester, canChange: true);

      expect(find.text('Current password'), findsOne);
      expect(find.text('New password'), findsOne);
      expect(find.widgetWithText(PrButton, 'Update password'), findsOne);
      expect(find.text('Managed by your HR system'), findsNothing);
    });

    testWidgets('withholds it from an HRMS user, and says why', (tester) async {
      await pump(tester, canChange: false);

      // Nothing to type, and nothing to press.
      expect(find.text('Current password'), findsNothing);
      expect(find.text('New password'), findsNothing);
      expect(find.text('Confirm new password'), findsNothing);
      expect(find.widgetWithText(PrButton, 'Update password'), findsNothing);

      // An empty section would read as a broken screen, so the tab answers the
      // question the person actually has.
      expect(find.text('Managed by your HR system'), findsOne);
      expect(find.textContaining('HR portal'), findsOne);
    });

    testWidgets('still lets an HRMS user sign out of the device', (tester) async {
      // Only the password is HR's. Withholding the whole tab would have taken
      // sign-out with it.
      await pump(tester, canChange: false);
      expect(find.text('Sign out of this device'), findsOne);
    });
  });

  group('a stale cached profile', () {
    test('is corrected by the server refusing the change', () async {
      // A device signed in before the flag existed opens on a cached user that
      // says the form is available. The 409 is the authoritative answer, so it is
      // written through rather than shown as a retryable error.
      FlutterSecureStorage.setMockInitialValues({
        'auth.access': 'access-token',
        // No `canChangePassword` — an older record.
        'auth.user': jsonEncode(profile()),
      });
      final tokens = memoryTokenStorage();
      final container = ProviderContainer(
        overrides: [
          apiClientProvider
              .overrideWithValue(Dio()..httpClientAdapter = _StubAdapter(profile())),
          tokenStorageProvider.overrideWithValue(tokens),
        ],
      );
      addTearDown(container.dispose);

      final opened = await container.read(authNotifierProvider.future);
      expect(opened.user?.canChangePassword, isTrue, reason: 'opens optimistic');

      await container
          .read(authNotifierProvider.notifier)
          .markPasswordManagedExternally();

      final after = container.read(authNotifierProvider).valueOrNull;
      expect(after?.user?.canChangePassword, isFalse);

      // And it survives the next launch, rather than being re-learned by another
      // failed attempt.
      final cached = AppUser.tryDecode((await tokens.snapshot(force: true)).user);
      expect(cached?.canChangePassword, isFalse);
    });
  });
}
