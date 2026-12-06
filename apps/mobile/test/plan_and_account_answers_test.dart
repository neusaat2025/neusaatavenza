// What the phone does with the three answers about the company and the account,
// rather than about one record:
//
//   FEATURE_NOT_ENABLED         the company's plan does not include the feature
//   TENANT_INACTIVE             the company's subscription is suspended or expired
//   EMPLOYEE_SELF_SERVICE_ONLY  an office-staff account; self-service is on the web
//
// All three arrive as 403s. Before, each read "You no longer have permission",
// which sent people to their manager for something only the company admin can
// change; a paused company's queued work retried on a timer forever; and office
// staff signing in saw a grid of empty field screens.
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/api_failure.dart';
import 'package:pharmarep_mobile/core/db/offline_queue.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/access/account_hold_screen.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

ApiFailure _failure(int status, dynamic body, {String path = '/visits'}) => ApiFailure.from(
      DioException(
        requestOptions: RequestOptions(path: path),
        response: Response<dynamic>(requestOptions: RequestOptions(path: path), statusCode: status, data: body),
        type: DioExceptionType.badResponse,
      ),
    );

Map<String, dynamic> _body(String code) => {'error': code, 'code': code, 'message': 'Server text.'};

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this._state);
  final AuthState _state;
  @override
  Future<AuthState> build() async => _state;
}

class _FixedPermissions extends PermissionsNotifier {
  _FixedPermissions(this._state);
  final PermissionState _state;
  @override
  Future<PermissionState> build() async => _state;
  @override
  Future<void> refresh() async {}
}

Future<void> _pumpApp(WidgetTester tester, {required String role, required PermissionState permissions}) async {
  SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
  await tester.pumpWidget(ProviderScope(
    overrides: [
      authNotifierProvider.overrideWith(() => _FakeAuth(AuthState(
            user: AppUser(id: 'u1', name: 'Neha Shah', email: 'n@example.com', role: role, tenantId: 't1'),
          ))),
      permissionsProvider.overrideWith(() => _FixedPermissions(permissions)),
    ],
    child: const PharmaRepApp(),
  ));
  for (var i = 0; i < 30; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  group('what the person is told', () {
    test('a feature outside the plan points to the company admin, not to permissions', () {
      final f = _failure(403, _body('FEATURE_NOT_ENABLED'));
      expect(f.code, 'FEATURE_NOT_ENABLED');
      expect(f.notInPlan, isTrue);
      expect(f.userMessage, contains("company's plan"));
      expect(f.userMessage, isNot(contains('no longer have permission')));
    });

    test('a paused company says so', () {
      final f = _failure(403, _body('TENANT_INACTIVE'));
      expect(f.companyInactive, isTrue);
      expect(f.userMessage, contains('paused'));
    });

    test('office staff are sent to the web app', () {
      final f = _failure(403, _body('EMPLOYEE_SELF_SERVICE_ONLY'));
      expect(f.selfServiceOnly, isTrue);
      expect(f.userMessage, contains('web app'));
    });

    test('a paused company at sign-in is named, not "incorrect password"', () {
      final f = _failure(403, _body('TENANT_INACTIVE'), path: '/auth/login');
      expect(f.userMessage, contains('paused'));
    });

    test('an ordinary 403 keeps the old wording', () {
      final f = _failure(403, {'error': 'Forbidden'});
      expect(f.code, 'Forbidden');
      expect(f.userMessage, 'You no longer have permission to view this information.');
    });

    test('a body with no code has none', () {
      expect(_failure(403, null).code, isNull);
    });
  });

  group('the permission state', () {
    test('suspended and expired companies are inactive; active and trial are not', () {
      for (final s in ['suspended', 'expired']) {
        expect(PermissionState(loaded: true, subscriptionStatus: s).companyInactive, isTrue, reason: s);
      }
      for (final s in ['active', 'trial', null]) {
        expect(PermissionState(loaded: true, subscriptionStatus: s).companyInactive, isFalse, reason: '$s');
      }
    });

    test('office staff are employees outside the warehouse workspace', () {
      expect(const PermissionState(loaded: true, role: 'employee').officeStaff, isTrue);
      expect(const PermissionState(loaded: true, role: 'employee', workspace: 'warehouse').officeStaff, isFalse);
      expect(const PermissionState(loaded: true, role: 'mr').officeStaff, isFalse);
    });

    test('role and subscription are read from /rbac/effective and cached', () {
      final source = File('lib/core/rbac/permissions.dart').readAsStringSync();
      expect(source, contains("role: data['role']"));
      expect(source, contains("data['subscription']['status']"));
      expect(source, contains("'subscriptionStatus': value.subscriptionStatus"));
      expect(source, contains("subscriptionStatus: decoded['subscriptionStatus']"));
    });
  });

  group('the offline queue', () {
    test('holds, rather than retries, on a paused company or an office-staff account', () {
      expect(OfflineQueue.accessHoldCodes, containsAll(['TENANT_INACTIVE', 'EMPLOYEE_SELF_SERVICE_ONLY', 'HRMS_INACTIVE', 'COMPLIANCE_RESTRICTED']));
      // A plan answer is per change, and the server already keeps those rows.
      expect(OfflineQueue.accessHoldCodes, isNot(contains('FEATURE_NOT_ENABLED')));
    });

    test('a permission refresh rechecks the new holds too', () {
      final source = File('lib/core/db/offline_queue.dart').readAsStringSync();
      final recheck = source.substring(source.indexOf('Future<void> recheckAccessHolds()'), source.indexOf('static const accessHoldCodes'));
      expect(recheck, contains('TENANT_INACTIVE'));
      expect(recheck, contains('EMPLOYEE_SELF_SERVICE_ONLY'));
    });

    test('reads the code field as well as error', () {
      final source = File('lib/core/db/offline_queue.dart').readAsStringSync();
      expect(source, contains("(body['code'] ?? body['error'])"));
    });
  });

  group('after sign-in', () {
    testWidgets('a paused company lands on the paused screen', (tester) async {
      await _pumpApp(tester, role: 'mr', permissions: PermissionState(loaded: true, updatedAt: DateTime.now(), role: 'mr', subscriptionStatus: 'suspended'));
      expect(find.byType(CompanyPausedScreen), findsOneWidget);
      expect(find.textContaining('on hold'), findsOneWidget);
      expect(find.text('Sign out'), findsOneWidget);
    });

    testWidgets('an expired one says it has ended', (tester) async {
      await _pumpApp(tester, role: 'manager', permissions: PermissionState(loaded: true, updatedAt: DateTime.now(), role: 'manager', subscriptionStatus: 'expired'));
      expect(find.textContaining('has ended'), findsOneWidget);
    });

    testWidgets('office staff land on the web-app screen', (tester) async {
      await _pumpApp(tester, role: 'employee', permissions: PermissionState(loaded: true, updatedAt: DateTime.now(), role: 'employee', subscriptionStatus: 'active', permissions: const {'hr_self': AccessLevel.write}));
      expect(find.byType(OfficeStaffScreen), findsOneWidget);
      expect(find.text('Hello Neha'), findsOneWidget);
      expect(find.textContaining('field teams'), findsOneWidget);
    });

    testWidgets('a field rep in an active company does not see either', (tester) async {
      // No modules, so the rep lands on the plain "Access unavailable" screen
      // rather than the dashboard, which starts timers this test cannot settle.
      await _pumpApp(tester, role: 'mr', permissions: PermissionState(loaded: true, updatedAt: DateTime.now(), role: 'mr', subscriptionStatus: 'active'));
      expect(find.byType(CompanyPausedScreen), findsNothing);
      expect(find.byType(OfficeStaffScreen), findsNothing);
      expect(find.text('Access unavailable'), findsOneWidget);
    });
  });
}
