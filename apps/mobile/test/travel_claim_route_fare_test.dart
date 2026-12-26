import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/api/travel_claims_api.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/expenses/travel_claims_screen.dart';

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(user: AppUser(
    id: 'employee', name: 'Test Rep', email: 'rep@example.test',
    role: 'mr', tenantId: 'tenant'));
}
class _Permissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(
      loaded: true, permissions: {'expenses': AccessLevel.full});
}

Map<String, dynamic> _day(String date, [Map<String, dynamic> over = const {}]) => {
      'date': date, 'status': 'recorded', 'verifiedMetres': 38200, 'workType': 'field',
      'paidBy': 'route', 'reason': null,
      'fare': {'routeId': 'c', 'routeName': 'Chengalpattu', 'amount': '400.00', 'calls': 2},
      'routes': [
        {'routeId': 'c', 'name': 'Chengalpattu', 'calls': 2, 'amount': '400.00'},
        {'routeId': 't', 'name': 'Tambaram', 'calls': 4, 'amount': '250.00'},
      ],
      'calls': {'total': 6, 'planned': 5, 'additional': 1},
      'clientsWithoutRoute': [], 'excludedCalls': [],
      'plannedRoutesWithoutCalls': [], 'otherTravelExpenses': [], ...over,
    };

void main() {
  Future<List<Map<String, dynamic>>> mount(WidgetTester tester,
      {bool enabled = true, Map<String, dynamic> draft = const {}, String state = 'draft'}) async {
    tester.view.physicalSize = const Size(390, 6000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final writes = <Map<String, dynamic>>[];
    var saved = <String, dynamic>{'note': '', 'adjustments': [], 'expenses': [], ...draft};
    final dio = Dio(BaseOptions(baseUrl: 'https://synthetic.invalid'));
    dio.interceptors.add(InterceptorsWrapper(onRequest: (request, handler) {
      dynamic data;
      if (request.path.endsWith('/route-days')) {
        data = {'version': 1, 'routeDays': [
          _day('2026-12-01'),
          _day('2026-12-02', {'paidBy': 'km', 'reason': 'client_without_route', 'fare': null,
            'routes': [], 'calls': {'total': 1, 'planned': null, 'additional': null},
            'clientsWithoutRoute': ['Dr Nine']}),
          _day('2026-12-03', {'status': 'no_workday_evidence', 'workType': 'leave', 'paidBy': null,
            'verifiedMetres': null, 'fare': null, 'routes': [], 'calls': {'total': 0}}),
        ]};
      } else {
        if (request.method == 'PUT') {
          writes.add(Map<String, dynamic>.from(request.data as Map));
          saved = Map<String, dynamic>.from(writes.last['draft'] as Map);
        }
        data = {'claim': {'id': 'claim', 'employeeId': 'employee', 'state': state,
          'version': 1, 'revision': 0, 'periodSnapshot': {'start': '2026-12-01', 'end': '2026-12-03'},
          'draft': saved, 'events': [], 'deliveries': [],
          'revisions': [{'snapshot': {'routeDays': [_day('2026-12-01', {'fare': {'routeId': 'c', 'amount': '390.00'}})]}}]},
          'days': []};
      }
      handler.resolve(Response(requestOptions: request, statusCode: 200, data: data));
    }));
    final container = ProviderContainer(overrides: [
      authNotifierProvider.overrideWith(_Auth.new),
      permissionsProvider.overrideWith(_Permissions.new),
      apiClientProvider.overrideWithValue(dio),
      travelClaimsAvailableProvider.overrideWith((ref) async => true),
      routeFaresEnabledProvider.overrideWith((ref) async => enabled),
    ]);
    addTearDown(container.dispose);
    await container.read(authNotifierProvider.future);
    await tester.pumpWidget(UncontrolledProviderScope(container: container,
      child: MaterialApp(theme: AppTheme.light(),
        home: const TravelClaimsScreen(claimId: 'claim'))));
    await tester.pumpAndSettle();
    return writes;
  }

  testWidgets('choosing route fare fills in each day and saves the method', (tester) async {
    final writes = await mount(tester);
    expect(find.text('Travel by day'), findsNothing);
    await tester.tap(find.text('Route fare'));
    await tester.pumpAndSettle();
    expect(find.text('INR 400.00'), findsOneWidget);
    expect(find.text('Tambaram · INR 250.00'), findsOneWidget);
    expect(find.textContaining('5 planned, 1 additional'), findsOneWidget);
    expect(find.text('Paid by kilometres · Clients have no Route'), findsOneWidget);
    expect(find.text('No Route on record: Dr Nine'), findsOneWidget);
    expect(find.text('Leave'), findsOneWidget);
    await tester.tap(find.text('Save draft'));
    await tester.pumpAndSettle();
    expect((writes.single['draft'] as Map)['method'], 'route');
    expect(find.text('Travel by day'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the choice is hidden and the draft unchanged when route fares are off', (tester) async {
    final writes = await mount(tester, enabled: false);
    expect(find.text('Route fare'), findsNothing);
    await tester.enterText(find.byType(TextFormField).first, 'Note');
    await tester.pump();
    await tester.tap(find.text('Save draft'));
    await tester.pumpAndSettle();
    expect((writes.single['draft'] as Map).containsKey('method'), isFalse);
  });

  testWidgets('a route claim can move back to kilometres after the setting is turned off', (tester) async {
    final writes = await mount(tester, enabled: false, draft: {'method': 'route'});
    expect(find.textContaining('Route fares are switched off'), findsOneWidget);
    await tester.tap(find.text('Travelled km'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save draft'));
    await tester.pumpAndSettle();
    expect((writes.single['draft'] as Map)['method'], 'km');
  });

  testWidgets('an approved claim shows the fares it was approved with', (tester) async {
    await mount(tester, draft: {'method': 'route'}, state: 'approved');
    expect(find.text('INR 390.00'), findsOneWidget);
    expect(find.text('INR 400.00'), findsNothing);
  });
}
