import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/warehouse/warehouse_screen.dart';

class _Auth extends AuthNotifier {
  @override Future<AuthState> build() async => const AuthState(user: AppUser(id: 'store', tenantId: 't1', email: 'store@example.invalid', name: 'Store', role: 'mr'));
}
class _Adapter implements HttpClientAdapter {
  int status = 200;
  @override Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream, Future<void>? cancel) async => ResponseBody.fromString(jsonEncode(status != 200 ? {'error': 'Unavailable'} : {
    'generatedAt': '2026-09-18T03:00:00Z', 'cards': [{'key': 'waiting', 'label': 'Waiting for stock / allocation', 'count': 2, 'href': '/stock-requests?view=fulfilment'}], 'recentMovements': [],
  }), status, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  @override void close({bool force = false}) {}
}
void main() {
  test('warehouse navigation separates operational and personal modules', () {
    const permissions = PermissionState(loaded: true, workspace: 'warehouse', fulfilStock: true, permissions: {
      'notices': AccessLevel.read, 'warehouse': AccessLevel.full, 'order_fulfilment': AccessLevel.full, 'warehouse_reports': AccessLevel.full, 'inventory': AccessLevel.full, 'samples': AccessLevel.full, 'stock_requests': AccessLevel.full, 'products': AccessLevel.full, 'batches': AccessLevel.full, 'dashboard': AccessLevel.read,
    });
    final navigation = AppModules.forWorkspace(permissions.isWarehouse, permissions.can);
    expect(navigation.map((m) => m.path).toList(), ['/notices', '/warehouse', '/order-fulfilment', '/inventory', '/samples', '/stock-requests', '/batches', '/warehouse-reports']);
    expect(navigation.where((m) => m.path == '/warehouse').single.group, ModuleGroup.inventory);
    expect(navigation.any((m) => m.path == '/expenses' || m.path == '/payroll-status'), false);
    expect(permissions.can('doctors'), false);
    expect(permissions.can('tour_plan'), false);
    expect(permissions.can('reports'), false);
  });
  for (final status in [503, 403]) {
    testWidgets('warehouse cache handles HTTP $status without restoring revoked access', (tester) async {
      SharedPreferences.setMockInitialValues({'warehouse_dashboard_t1_store': jsonEncode({
        'cards': [{'label': 'Cached stock queue', 'count': 9, 'href': '/stock-requests'}],
        'recentMovements': [],
      })});
      final dio = Dio()..httpClientAdapter = (_Adapter()..status = status);
      final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(dio), authNotifierProvider.overrideWith(_Auth.new)]);
      addTearDown(container.dispose);
      await container.read(authNotifierProvider.future);
      await tester.pumpWidget(UncontrolledProviderScope(container: container, child: const MaterialApp(home: WarehouseScreen())));
      await tester.pumpAndSettle();
      expect(find.text('Cached stock queue'), status == 503 ? findsOneWidget : findsNothing);
      if (status == 403) {
        expect(find.text('Warehouse access is no longer available.'), findsOneWidget);
        expect((await SharedPreferences.getInstance()).containsKey('warehouse_dashboard_t1_store'), false);
      }
    });
  }
  for (final width in [360.0, 390.0, 840.0]) {
    testWidgets('warehouse header/cards fit $width with enlarged text and dark theme', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final dio = Dio()..httpClientAdapter = _Adapter();
      final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(dio), authNotifierProvider.overrideWith(_Auth.new)]);
      addTearDown(container.dispose);
      await container.read(authNotifierProvider.future);
      tester.view.physicalSize = Size(width, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(UncontrolledProviderScope(container: container, child: MaterialApp(theme: ThemeData.dark(), builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.4)), child: child!), home: const WarehouseScreen())));
      await tester.pumpAndSettle();
      expect(find.textContaining('Store'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Waiting for stock / allocation'), 240, scrollable: find.byType(Scrollable).first);
      expect(find.text('Waiting for stock / allocation'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
