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
import 'package:pharmarep_mobile/features/expenses/travel_claims_screen.dart';
import 'package:pharmarep_mobile/features/expenses/expense_detail_sheet.dart';

class _Manager extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(user: AppUser(
    id: 'senior', name: 'Senior Manager', email: 'senior@example.test',
    role: 'manager', tenantId: 'tenant'));
}
class _NoModuleAccess extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(loaded: true);
}

void main() {
  Future<void> mount(WidgetTester tester, Widget child, Dio dio) async {
    tester.view.physicalSize = const Size(1000, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(_Manager.new),
      permissionsProvider.overrideWith(_NoModuleAccess.new),
      apiClientProvider.overrideWithValue(dio),
      travelClaimsAvailableProvider.overrideWith((ref) async => true),
    ]);
    addTearDown(container.dispose);
    await container.read(authNotifierProvider.future);
    await container.read(permissionsProvider.future);
    await tester.pumpWidget(UncontrolledProviderScope(container: container,
      child: MaterialApp(theme: AppTheme.light(), home: Scaffold(body: child))));
    await tester.pumpAndSettle();
  }

  testWidgets('named manager can approve travel without Full module access', (tester) async {
    final dio = Dio(BaseOptions(baseUrl: 'https://synthetic.invalid'));
    final writes = <Map<String, dynamic>>[];
    var state = 'additional_review';
    dio.interceptors.add(InterceptorsWrapper(onRequest: (request, handler) {
      dynamic data;
      if (request.path.endsWith('/decision')) {
        writes.add(Map<String, dynamic>.from(request.data as Map));
        state = 'final_review';
        data = {};
      } else if (request.path.endsWith('/quote')) {
        data = {'version': 1, 'days': [], 'quote': {
          'quoteHash': 'quotation', 'mode': 'shadow', 'submissionEnabled': true,
          'totalAmount': '100.00', 'blockers': [], 'lines': []}};
      } else {
        expect(request.path, '/travel-claims/claim/review');
        data = {'id': 'claim', 'employeeId': 'employee', 'state': state,
          'managerId': 'first', 'additionalApproverId': 'senior', 'finalApproverId': 'final',
          'version': 1, 'revision': 1, 'periodSnapshot': {'start': '2026-10-01', 'end': '2026-10-31'},
          'draft': {'note': '', 'adjustments': [], 'expenses': []}, 'days': [], 'events': [], 'deliveries': []};
      }
      handler.resolve(Response(requestOptions: request, statusCode: 200, data: data));
    }));
    await mount(tester, const TravelClaimsScreen(claimId: 'claim'), dio);
    expect(find.text('Request more information'), findsOneWidget);
    final quote = find.text('Review travel and HRMS rates');
    await tester.ensureVisible(quote); await tester.tap(quote); await tester.pumpAndSettle();
    final approve = find.text('Approve current stage');
    await tester.ensureVisible(approve); await tester.tap(approve); await tester.pumpAndSettle();
    expect(writes.single, containsPair('action', 'approve'));
    expect(writes.single, containsPair('expectedVersion', 1));
    expect(find.text('Approve current stage'), findsNothing);
  });

  for (final assigned in [true, false]) {
    testWidgets('general expense review controls require assignment ($assigned)', (tester) async {
      final expense = Expense.fromJson({
        'id':'expense','repId':'employee','repName':'Employee','amount':100,'category':'meals',
        'date':'2026-11-01','status':'pending','currentApproverId':assigned?'senior':'someone-else',
        'approvalRevision':1,'approvalVersion':2,'approvalStage':1,
        'approvalRoute':{'policyVersion':1,'stages':[
          {'stage':'manager','userId':'first','name':'First'},
          {'stage':'additional','userId':assigned?'senior':'someone-else','name':'Senior'},
          {'stage':'final','userId':'final','name':'Final'}]},
      });
      await mount(tester, ExpenseDetailSheet(expense: expense), Dio());
      expect(find.text('Approve'), assigned?findsOneWidget:findsNothing);
      expect(find.text('Request more information'), assigned?findsOneWidget:findsNothing);
    });
  }
}
