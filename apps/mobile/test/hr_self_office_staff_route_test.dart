// Office staff on the phone reach their own self-service screens from their
// home screen, and nothing field-side: the router sends anything else back.
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/router/app_router.dart';
import 'package:pharmarep_mobile/features/access/account_hold_screen.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/hr_self/my_leave_screen.dart';
import 'package:pharmarep_mobile/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async =>
      const AuthState(user: AppUser(id: 'u1', name: 'Neha Shah', email: 'n@example.com', role: 'employee', tenantId: 't1'));
}

class _Perms extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => PermissionState(
        loaded: true,
        updatedAt: DateTime.now(),
        role: 'employee',
        subscriptionStatus: 'active',
        // The API grants dashboard read to everyone; office staff still must
        // not land on the field dashboard.
        permissions: const {'dashboard': AccessLevel.read, 'hr_my_leave': AccessLevel.write},
      );
  @override
  Future<void> refresh() async {}
}

/// Every request answers an empty leave year, so screens settle.
class _Server implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? stream, Future<void>? cancel) async => ResponseBody.fromString(
      jsonEncode(o.path == '/hr-my-leave'
          ? {'today': '2026-12-05', 'year': 2026, 'balances': [], 'requests': [], 'holidays': []}
          : {'items': [], 'compOffs': []}),
      200,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  @override
  void close({bool force = false}) {}
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 30; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  testWidgets('office staff open My Leave from their home, and the dashboard sends them back', (tester) async {
    SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
    tester.view.physicalSize = const Size(400, 860); // a phone: menu button and drawer
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authNotifierProvider.overrideWith(_Auth.new),
        permissionsProvider.overrideWith(_Perms.new),
        apiClientProvider.overrideWithValue(Dio()..httpClientAdapter = _Server()),
      ],
      child: const PharmaRepApp(),
    ));
    await _settle(tester);
    expect(find.byType(OfficeStaffScreen), findsOneWidget);

    await tester.tap(find.text('My Leave'));
    await _settle(tester);
    expect(find.byType(MyLeaveScreen), findsOneWidget);

    // The menu holds only their own self-service, not the field dashboard.
    await tester.tap(find.byTooltip('Navigation menu'));
    await _settle(tester);
    expect(find.text('Dashboard'), findsNothing);
    expect(find.text('My Leave'), findsWidgets);
    await tester.tapAt(const Offset(390, 400)); // close the drawer
    await _settle(tester);

    final router = GoRouter.of(tester.element(find.byType(MyLeaveScreen)));
    router.go(AppRoutes.dashboard);
    await _settle(tester);
    expect(find.byType(OfficeStaffScreen), findsOneWidget);

    router.go('/my-payslips'); // not in this plan
    await _settle(tester);
    expect(find.byType(OfficeStaffScreen), findsOneWidget);
    expect(GoRouter.of(tester.element(find.byType(OfficeStaffScreen))).state.matchedLocation, AppRoutes.officeStaff);
  });
}
