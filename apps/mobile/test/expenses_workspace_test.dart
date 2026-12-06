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
import 'package:pharmarep_mobile/features/expenses/expenses_workspace.dart';

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(
      user: AppUser(
          id: 'employee',
          email: 'test@example.test',
          name: 'Test Employee',
          role: 'mr',
          tenantId: 'tenant'));
}

class _Permissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(
      loaded: true, permissions: {'expenses': AccessLevel.full});
}

void main() {
  final standardClaims = <Map<String, dynamic>>[];
  Future<ProviderContainer> mount(WidgetTester tester,
      {bool enabled = true, String claimState = 'draft', String? periodDiagnostic, bool failFirstDraft = false, Size size = const Size(390, 844)}) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final dio = Dio(BaseOptions(baseUrl: 'https://synthetic.invalid'));
    standardClaims.clear();
    var draftAttempts = 0;
    dio.interceptors.add(InterceptorsWrapper(onRequest: (request, handler) {
      Object data = {};
      if (request.path == '/expenses' && request.method == 'POST') {
        standardClaims.add(Map<String, dynamic>.from(request.data as Map));
        data = {
          'id': 'expense1',
          'amount': 125,
          'category': 'travel',
          'date': '2026-11-01',
          'status': 'pending'
        };
      } else if (request.path == '/travel-claims/periods') {
        data = {
          if (periodDiagnostic != null) 'diagnostic': {'message': periodDiagnostic},
          'periods': periodDiagnostic != null ? [] : [
            {
              'id': 'future',
              'start': '2099-11-26',
              'end': '2099-12-25',
              'opensOn': '2099-12-26'
            },
            {
              'id': 'period1',
              'start': '2026-09-26',
              'end': '2026-10-25',
              'opensOn': '2026-10-26'
            }
          ]
        };
      } else if (request.path == '/travel-claims' && request.method == 'POST') {
        if (failFirstDraft && draftAttempts++ == 0) {
          handler.reject(DioException(
              requestOptions: request,
              type: DioExceptionType.badResponse,
              response: Response(requestOptions: request, statusCode: 500,
                  data: {'message': 'An unexpected error occurred'})));
          return;
        }
        data = {'id': 'claim1'};
      } else if (request.path == '/travel-claims') {
        data = {'claims': []};
      } else if (request.path == '/travel-claims/claim1/quote') {
        data = {
          'version': 1, 'days': [],
          'approvalRoute': [{'stage': 'manager', 'name': 'Reporting Manager'}, {'stage': 'additional', 'name': 'Senior Manager'}, {'stage': 'final', 'name': 'Final Reviewer'}],
          'quote': {'mode': 'shadow', 'submissionEnabled': true, 'totalAmount': '10.00', 'blockers': [], 'lines': []}
        };
      } else if (request.path == '/travel-claims/claim1') {
        data = {
          'claim': {
            'id': 'claim1',
            'employeeId': 'employee',
            'state': claimState,
            'revision': 0,
            'version': 1,
            'periodSnapshot': {'start': '2026-09-26', 'end': '2026-10-25'},
            'draft': {'note': '', 'adjustments': [], 'expenses': []},
            'events': [],
            'deliveries': []
          },
          'days': []
        };
      }
      handler.resolve(
          Response(requestOptions: request, data: data, statusCode: 200));
    }));
    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(_Auth.new),
      permissionsProvider.overrideWith(_Permissions.new),
      apiClientProvider.overrideWithValue(dio),
      expensesPageProvider
          .overrideWith((ref, query) async => ExpensePage.empty),
      pendingExpenseCountProvider.overrideWith((ref) async => 0),
      travelClaimsAvailableProvider.overrideWith((ref) async => enabled),
    ]);
    addTearDown(container.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: ExpensesWorkspace()))));
    await tester.pumpAndSettle();
    return container;
  }

  testWidgets(
      'payroll tab stays selected after creating and closing a claim sheet',
      (tester) async {
    final container = await mount(tester);
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    expect(container.read(expenseWorkspaceTabProvider), 1);
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsOneWidget);
    expect(find.text('New travel claim'), findsOneWidget);
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2026-09-26 to 2026-10-25').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('2026-10-26'), findsWidgets);
    expect(find.textContaining('No expiry'), findsWidgets);
    await tester.tap(find.text('Open or create draft'));
    await tester.pumpAndSettle();
    expect(find.text('Claim notes (optional)'), findsOneWidget);
    await tester.tap(find.byType(CloseButton));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
    expect(container.read(expenseWorkspaceTabProvider), 1);
    await tester.tap(find.text('Regular expenses'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    expect(find.text('No travel claims yet.'), findsOneWidget);
    // Leaving and returning to Expenses keeps the chosen tab in this account.
    await tester.pumpWidget(UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
            theme: AppTheme.light(), home: const Scaffold(body: SizedBox()))));
    await tester.pumpAndSettle();
    await tester.pumpWidget(UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: ExpensesWorkspace()))));
    await tester.pumpAndSettle();
    expect(find.text('No travel claims yet.'), findsOneWidget);
    expect(container.read(expenseWorkspaceTabProvider), 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('upcoming periods are opt-in and clearing them resets selection', (tester) async {
    await mount(tester, size: const Size(900, 1600));
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    expect(find.textContaining('2099-11-26'), findsNothing);
    await tester.tap(find.text('2026-09-26 to 2026-10-25').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Show upcoming periods'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2099-11-26 to 2099-12-25 (Upcoming)').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('Submissions open: 2099-12-26'), findsOneWidget);
    await tester.tap(find.text('Show upcoming periods'));
    await tester.pumpAndSettle();
    expect(find.textContaining('2099-11-26'), findsNothing);
    final button = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Open or create draft'));
    expect(button.onPressed, isNull);
    expect(tester.takeException(), isNull);
  });

  testWidgets('draft opening can be retried after a server error', (tester) async {
    await mount(tester, failFirstDraft: true, size: const Size(900, 1600));
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2026-09-26 to 2026-10-25').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Open or create draft'));
    await tester.pumpAndSettle();
    expect(find.text('An unexpected error occurred'), findsOneWidget);
    await tester.tap(find.text('Open or create draft'));
    await tester.pumpAndSettle();
    expect(find.text('Claim notes (optional)'), findsOneWidget);
    expect(find.text('An unexpected error occurred'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('additional review keeps withdrawal available and shows the approval route', (tester) async {
    await mount(tester, claimState: 'additional_review', size: const Size(900, 1600));
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2026-09-26 to 2026-10-25').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Open or create draft'));
    await tester.pumpAndSettle();
    expect(find.text('Withdraw for revision'), findsOneWidget);
    await tester.tap(find.text('Review travel and HRMS rates'));
    await tester.pumpAndSettle();
    expect(find.text('Approval route'), findsOneWidget);
    expect(find.textContaining('Senior Manager'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('shows the specific period synchronization problem', (tester) async {
    await mount(tester, periodDiagnostic: 'Employee mapping is pending in HRMS.');
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    expect(find.text('Employee mapping is pending in HRMS.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('regular claim uses a sheet and protects unsaved edits',
      (tester) async {
    await mount(tester, size: const Size(900, 1200));
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsOneWidget);
    expect(find.text('New expense claim'), findsOneWidget);
    expect(find.text('Claim by distance'), findsNothing);
    expect(find.text('Distance travelled (km)'), findsNothing);
    await tester.enterText(find.byType(TextFormField).first, '125');
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    expect(find.text('Discard your changes?'), findsOneWidget);
    await tester.tap(find.text('Keep editing'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsOneWidget);
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('unavailable payroll setup is explained inside the visible tab',
      (tester) async {
    await mount(tester, enabled: false);
    await tester.tap(find.text('Travel by payroll period'));
    await tester.pumpAndSettle();
    expect(find.text('Travel claims are not enabled for this organization.'),
        findsOneWidget);
    expect(find.text('New claim'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('travel fares require evidence and general expenses submit without local rates',
      (tester) async {
    await mount(tester, size: const Size(900, 1200));
    await tester.tap(find.text('New claim'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, '125');
    await tester.ensureVisible(find.text('Submit expense'));
    await tester.tap(find.text('Submit expense'));
    await tester.pumpAndSettle();
    expect(standardClaims, isEmpty);
    expect(find.textContaining('Attach the travel bill'),findsWidgets);
    await tester.ensureVisible(find.byType(DropdownButtonFormField<String>));
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Meals').last);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Submit expense'));
    await tester.tap(find.text('Submit expense'));
    await tester.pumpAndSettle();
    expect(standardClaims, hasLength(1));
    expect(standardClaims.single['amount'], 125);
    expect(standardClaims.single['category'], 'meals');
    expect(standardClaims.single.containsKey('isAllowance'), isFalse);
    expect(standardClaims.single.containsKey('distanceKm'), isFalse);
    expect(find.byType(BottomSheet), findsNothing);
  });
}
