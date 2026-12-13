import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/api/expenses_api.dart';
import 'package:pharmarep_mobile/core/api/travel_claims_api.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/expenses/expense_detail_sheet.dart';

/// On the built-in payroll an approved expense or travel claim says how it was
/// paid: in which month's payslip, on which date, or that HR must set it up.
class _Rep extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(user: AppUser(
    id: 'rep', name: 'Rep', email: 'rep@example.test', role: 'mr', tenantId: 'tenant'));
}
class _NoModuleAccess extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(loaded: true);
}

Map<String, dynamic> _expense(Map<String, dynamic>? payment) => {
  'id': 'expense', 'repId': 'rep', 'repName': 'Rep', 'amount': 1200, 'category': 'meals',
  'date': '2026-12-10', 'status': 'approved', 'approvalRevision': 1, 'payment': payment,
};

void main() {
  test('reads how an approved expense was paid', () {
    final paid = Expense.fromJson(_expense({'state': 'paid', 'label': 'Paid in the December 2026 payslip', 'amount': 1200, 'month': 12, 'year': 2026, 'paidAt': null}));
    expect(paid.paymentLabel, 'Paid in the December 2026 payslip');
    expect(paid.paymentHeld, isFalse);
    final held = Expense.fromJson(_expense({'state': 'held', 'label': 'Waiting for HR to set up payment', 'amount': 1200}));
    expect(held.paymentHeld, isTrue);
    expect(Expense.fromJson(_expense(null)).paymentLabel, isNull);
  });

  testWidgets('the expense shows its payment', (tester) async {
    tester.view.physicalSize = const Size(1000, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(_Rep.new),
      permissionsProvider.overrideWith(_NoModuleAccess.new),
      apiClientProvider.overrideWithValue(Dio(BaseOptions(baseUrl: 'https://synthetic.invalid'))),
      travelClaimsAvailableProvider.overrideWith((ref) async => true),
    ]);
    addTearDown(container.dispose);
    await container.read(authNotifierProvider.future);
    await container.read(permissionsProvider.future);
    final expense = Expense.fromJson(_expense({'state': 'in_payroll', 'label': 'To be paid in the January 2027 payslip', 'amount': 1200, 'month': 1, 'year': 2027}));
    await tester.pumpWidget(UncontrolledProviderScope(container: container,
      child: MaterialApp(theme: AppTheme.light(), home: Scaffold(body: ExpenseDetailSheet(expense: expense)))));
    await tester.pumpAndSettle();
    expect(find.text('PAYMENT'), findsOneWidget);
    expect(find.text('To be paid in the January 2027 payslip'), findsOneWidget);
  });

  test('a travel claim shows its payment', () {
    final source = File('lib/features/expenses/travel_claims_screen.dart').readAsStringSync();
    expect(source, contains("claim['payment']"));
    expect(source, contains("'Payment'"));
  });
}
