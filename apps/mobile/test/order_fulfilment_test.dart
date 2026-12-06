import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/orders/order_fulfilment_screen.dart';

class _Permissions extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(
      loaded: true,
      workspace: 'warehouse',
      permissions: {'orders': AccessLevel.read});
}

class _Adapter implements HttpClientAdapter {
  int status = 200;
  Map<String, dynamic> get order => {
        'id': 'order-123456',
        'orderNumber': 'MG26090001',
        'version': 1,
        'stockist': {'name': 'Apex Stockist'},
        'approvalStatus': 'approved',
        'fulfilmentStatus': 'allocated',
        'status': 'confirmed',
        'workflow': {
          'phase': 'fulfilment',
          'holder': {'name': 'Warehouse Management'}
        },
        'allowedActions': ['allocate', 'release', 'dispatch'],
        'quantities': [
          {
            'lineId': 'line1',
            'name': 'Test product',
            'unitSnapshot': {
              'quantityUnit': 'bottle',
              'contentQuantity': 100,
              'contentUnit': 'ml',
              'unitVersion': 1,
            },
            'ordered': 12,
            'reserved': 8,
            'dispatched': 4,
            'delivered': 0,
            'outstanding': 12
          }
        ],
        'allocations': [],
        'batches': [],
        'shipments': [],
        'history': [],
      };
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
          Future<void>? cancel) async =>
      ResponseBody.fromString(
          jsonEncode(status != 200
              ? {'error': 'Access removed'}
              : options.path == '/orders/workflow'
                  ? {
                      'items': [order],
                      'totalPages': 1
                    }
                  : order),
          status,
          headers: {
            Headers.contentTypeHeader: [Headers.jsonContentType]
          });
  @override
  void close({bool force = false}) {}
}

void main() {
  for (final width in [360.0, 390.0, 840.0]) {
    testWidgets(
        'fulfilment respects server actions and fits $width with large text',
        (tester) async {
      tester.view.physicalSize = Size(width, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final adapter = _Adapter();
      final dio = Dio()..httpClientAdapter = adapter;
      final container = ProviderContainer(overrides: [
        apiClientProvider.overrideWithValue(dio),
        permissionsProvider.overrideWith(_Permissions.new)
      ]);
      addTearDown(container.dispose);
      await container.read(permissionsProvider.future);
      await tester.pumpWidget(UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
              theme: ThemeData.dark(),
              builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(context)
                      .copyWith(textScaler: const TextScaler.linear(1.4)),
                  child: child!),
              home: const OrderFulfilmentScreen(orderId: 'order-123456'))));
      await tester.pumpAndSettle();
      expect(find.text('Pending with Warehouse Management'), findsOneWidget);
      expect(find.text('Dispatch'), findsOneWidget);
      expect(find.text('Approve'), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.tap(find.byIcon(Icons.arrow_back));
      await tester.pumpAndSettle();
      expect(find.text('Apex Stockist'), findsOneWidget);
      expect(find.text('MG26090001'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
