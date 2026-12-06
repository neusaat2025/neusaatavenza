import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/core/db/sync_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/dashboard/role_dashboard_screen.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';
import 'package:pharmarep_mobile/features/dashboard/sales_dashboard.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:dio/dio.dart';

class FixedDashboardAuth extends AuthNotifier {
  FixedDashboardAuth(this.user);
  final AppUser user;
  @override
  Future<AuthState> build() async => AuthState(user: user);
}

class FixedDashboardPermissions extends PermissionsNotifier {
  FixedDashboardPermissions({this.sales = false});
  final bool sales;
  @override
  Future<PermissionState> build() async =>
      PermissionState(loaded: true, permissions: {
        'dashboard': AccessLevel.read,
        'visits': AccessLevel.read,
        'dcr': AccessLevel.read,
        if (sales) ...{
          'orders': AccessLevel.read,
          'secondary_orders': AccessLevel.read,
          'sales_targets': AccessLevel.read,
        }
      });
}

class FixedDashboardSync extends StateNotifier<SyncState>
    implements SyncNotifier {
  FixedDashboardSync() : super(const SyncState());
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  final legacy = {
    'id': 'rep',
    'tenantId': 'tenant',
    'email': 'rep@example.test',
    'name': 'Rep',
    'role': 'mr'
  };
  for (final detailedSales in [false, true]) {
    testWidgets('Sales transition renders with detailed API: $detailedSales',
        (tester) async {
      tester.view.physicalSize = const Size(800, 1280);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      SharedPreferences.setMockInitialValues({});
      final fixture = jsonDecode(
          File('../../tests/fixtures/dashboard-sales.json')
              .readAsStringSync()) as Map<String, dynamic>;
      await tester.pumpWidget(ProviderScope(
          overrides: [
            authNotifierProvider.overrideWith(() => FixedDashboardAuth(
                    AppUser.fromJson({
                  ...legacy,
                  'role': 'manager',
                  'roleDashboardEnabled': true
                }))),
            permissionsProvider
                .overrideWith(() => FixedDashboardPermissions(sales: true)),
            syncNotifierProvider.overrideWith((ref) => FixedDashboardSync()),
            apiClientProvider.overrideWithValue(Dio()
              ..interceptors.add(InterceptorsWrapper(
                  onRequest: (options, handler) => handler.resolve(Response(
                      requestOptions: options, data: {'enabled': false}))))),
            roleDashboardProvider.overrideWith((ref, args) async {
              final self = args.query.contains('self');
              if (args.kind == 'overview') {
                return {
                  'enabled': true,
                  'scope': self ? 'self' : 'team',
                  'views': ['team', 'self'],
                  'identity': {'name': 'Manager'},
                  'queues': [
                    {
                      'key': 'tour',
                      'kind': 'waiting',
                      'count': 1,
                      'label': 'Tour Plan awaiting approval',
                      'path': '/tour-plan'
                    }
                  ],
                  'actions': [],
                  'today': {
                    'completed': 0,
                    'planned': 0,
                    'workforce': [],
                    'date': '2026-10-14'
                  },
                };
              }
              return {
                'period': fixture['period'],
                'calls': {'current': 0},
                'reach': 0,
                'series': [],
                'secondaryOrders': {'current': 0, 'percent': null},
                'items': [],
                'total': 0,
                'extras': {
                  if (detailedSales && args.query.contains('sales'))
                    'sales': fixture['sales'],
                },
              };
            }),
          ],
          child: const MaterialApp(
              home: RoleDashboardScreen(fallback: Text('Legacy')))));
      await tester.pumpAndSettle();
      for (final view in ['Team', 'My work']) {
        await tester.drag(find.byType(ListView).first, const Offset(0, 4000));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.widgetWithText(ChoiceChip, view));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(ChoiceChip, view));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('View primary orders'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('View primary orders'));
        await tester.pumpAndSettle();
        expect(
            tester
                .widget<SalesDashboard>(find.byType(SalesDashboard))
                .filters['salesType'],
            'primary');
        expect(tester.takeException(), isNull);
        expect(
            find.text(view == 'Team'
                ? 'Sales performance across your team'
                : 'My sales performance'),
            findsOneWidget);
        if (!detailedSales) {
          expect(
              find.textContaining('Detailed sales are temporarily unavailable'),
              findsOneWidget);
          if (view == 'Team') {
            expect(find.text('Comparison temporarily unavailable.'),
                findsOneWidget);
            expect(find.text('Loading comparison…'), findsNothing);
          }
        }
        await tester.drag(find.byType(ListView).first, const Offset(0, 4000));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.widgetWithText(ChoiceChip, 'Overview'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(ChoiceChip, 'Overview'));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('View secondary sales'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('View secondary sales'));
        await tester.pumpAndSettle();
        expect(
            tester
                .widget<SalesDashboard>(find.byType(SalesDashboard))
                .filters['salesType'],
            'secondary');
        await tester.drag(find.byType(ListView).first, const Offset(0, 4000));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.widgetWithText(ChoiceChip, 'Overview'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(ChoiceChip, 'Overview'));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    });
  }
  test('old cached accounts keep the existing dashboard', () {
    final user = AppUser.fromJson(legacy);
    expect(user.roleDashboardEnabled, false);
    expect(user.designation, null);
  });
  test('HRMS profile and rollout state survive cache and credential updates',
      () {
    final user = AppUser.fromJson({
      ...legacy,
      'designation': 'Area Manager',
      'departmentName': 'Sales',
      'roleDashboardEnabled': true,
      'accessScopeRevision': '7'
    });
    final restored =
        AppUser.fromJson(user.copyWith(canChangePassword: false).toJson());
    expect(restored.designation, 'Area Manager');
    expect(restored.departmentName, 'Sales');
    expect(restored.roleDashboardEnabled, true);
    expect(restored.accessScopeRevision, '7');
  });
  test('unavailable data is never displayed as zero', () {
    expect(dashboardNumber(null), 'Unavailable');
    expect(dashboardNumber(0), '0');
    expect(dashboardChange(null), 'Comparison unavailable');
  });
  test('zero baselines show absolute change rather than invented growth', () {
    expect(
        dashboardChange(
            {'current': 8, 'previous': 0, 'change': 8, 'percent': null}),
        contains('+8'));
    expect(dashboardChange({'change': 8, 'percent': null}),
        contains('No previous baseline'));
    expect(dashboardChange({'change': -2, 'percent': -20}), contains('-20%'));
  });
  testWidgets(
      'disabled rollout keeps the existing screen without dashboard requests',
      (tester) async {
    var requests = 0;
    await tester.pumpWidget(ProviderScope(
        overrides: [
          authNotifierProvider
              .overrideWith(() => FixedDashboardAuth(AppUser.fromJson(legacy))),
          roleDashboardProvider.overrideWith((ref, args) async {
            requests++;
            return {};
          }),
        ],
        child: const MaterialApp(
            home: RoleDashboardScreen(fallback: Text('Existing dashboard')))));
    await tester.pumpAndSettle();
    expect(find.text('Existing dashboard'), findsOneWidget);
    expect(requests, 0);
  });
  testWidgets(
      'manager opens Team with HRMS identity and a failed chart cannot hide today',
      (tester) async {
    SharedPreferences.setMockInitialValues({});
    final requests = <String>[];
    await tester.pumpWidget(ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => FixedDashboardAuth(
                  AppUser.fromJson({
                ...legacy,
                'role': 'manager',
                'roleDashboardEnabled': true
              }))),
          syncNotifierProvider.overrideWith((ref) => FixedDashboardSync()),
          roleDashboardProvider.overrideWith((ref, args) async {
            requests.add(args.kind);
            if (args.kind != 'overview') {
              throw Exception('Temporary chart failure');
            }
            return {
              'enabled': true,
              'identity': {
                'name': 'Manager',
                'designation': 'Regional Manager',
                'departmentName': 'Sales'
              },
              'views': ['team', 'self'],
              'actions': [],
              'queues': [],
              'unavailable': [],
              'options': {},
              'generatedAt': '2026-10-30T06:00:00Z',
              'today': {
                'date': '2026-10-30',
                'completed': 3,
                'planned': 4,
                'plannedCompleted': 2,
                'additional': 1,
                'onDuty': 1,
                'total': 1,
                'workforce': []
              }
            };
          }),
        ],
        child: const MaterialApp(
            home: RoleDashboardScreen(fallback: Text('Existing dashboard')))));
    await tester.pumpAndSettle();
    expect(find.text('Regional Manager · Sales'), findsOneWidget);
    final team =
        tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Team'));
    expect(team.selected, true);
    expect(find.text('Today across your team'), findsOneWidget);
    expect(requests.where((kind) => kind == 'overview').length, 1);
    expect(requests.where((kind) => kind == 'performance').length, 1);
    expect(tester.takeException(), isNull);
  });
  testWidgets('manager switches between scoped Team and own field work',
      (tester) async {
    tester.view.physicalSize = const Size(900, 1800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    SharedPreferences.setMockInitialValues({});
    final requestedViews = <String>[];
    await tester.pumpWidget(ProviderScope(
        overrides: [
          authNotifierProvider.overrideWith(() => FixedDashboardAuth(
                  AppUser.fromJson({
                ...legacy,
                'role': 'manager',
                'roleDashboardEnabled': true
              }))),
          permissionsProvider.overrideWith(FixedDashboardPermissions.new),
          apiClientProvider.overrideWithValue(Dio()
            ..interceptors.add(InterceptorsWrapper(
                onRequest: (options, handler) => handler.resolve(Response(
                    requestOptions: options, data: {'enabled': false}))))),
          syncNotifierProvider.overrideWith((ref) => FixedDashboardSync()),
          roleDashboardProvider.overrideWith((ref, args) async {
            final self = args.query.contains('self');
            requestedViews.add('${args.kind}:${self ? 'self' : 'team'}');
            return args.kind == 'overview'
                ? {
                    'enabled': true,
                    'scope': self ? 'self' : 'team',
                    'views': ['team', 'self'],
                    'identity': {'name': 'Manager'},
                    'queues': [],
                    'actions': [],
                    'today': {
                      'completed': self ? 2 : 12,
                      'planned': 0,
                      'workforce': [],
                      'date': '2026-10-31'
                    },
                  }
                : args.kind == 'performance'
                    ? {
                        'calls': {'current': self ? 2 : 12},
                        'reach': 2,
                        'dcr': {
                          'statuses': {'draft': 1, 'submitted': 4}
                        },
                        'series': [],
                      }
                    : {'items': [], 'total': 0};
          }),
        ],
        child: const MaterialApp(
            home: RoleDashboardScreen(fallback: Text('Legacy')))));
    await tester.pumpAndSettle();
    expect(
        tester
            .widget<EmployeeDashboard>(find.byType(EmployeeDashboard))
            .leadership,
        true);
    await tester.ensureVisible(find.text('Team filters'));
    await tester.tap(find.text('Team filters'));
    await tester.pumpAndSettle();
    expect(find.text('Performance scope'), findsOneWidget);
    expect(find.text('Reporting team'), findsOneWidget);
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.widgetWithText(ChoiceChip, 'My work'));
    await tester.tap(find.widgetWithText(ChoiceChip, 'My work'));
    await tester.pumpAndSettle();
    expect(
        tester
            .widget<EmployeeDashboard>(find.byType(EmployeeDashboard))
            .leadership,
        false);
    expect(requestedViews, contains('overview:self'));
    expect(requestedViews, contains('performance:self'));
    await tester.tap(find.widgetWithText(ChoiceChip, 'Team'));
    await tester.pumpAndSettle();
    expect(
        tester
            .widget<EmployeeDashboard>(find.byType(EmployeeDashboard))
            .leadership,
        true);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
  });
}
