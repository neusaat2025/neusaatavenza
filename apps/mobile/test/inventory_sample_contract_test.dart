import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/batches_api.dart';
import 'package:pharmarep_mobile/core/api/products_api.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';

class _FakeAdapter implements HttpClientAdapter {
  _FakeAdapter(this.respond);
  final Future<ResponseBody> Function(RequestOptions options) respond;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream,
          Future<void>? cancelFuture) =>
      respond(options);

  @override
  void close({bool force = false}) {}
}

Dio _dio(List<RequestOptions> calls, String response) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
    calls.add(options);
    handler.next(options);
  }));
  dio.httpClientAdapter = _FakeAdapter((_) async => ResponseBody.fromString(
        response,
        200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
      ));
  return dio;
}

void main() {
  test('batch receipt sends stock class, GRN metadata and an idempotency key', () async {
    final calls = <RequestOptions>[];
    final api = BatchesApi(_dio(calls, jsonEncode({
      'id': 'b1',
      'batchNo': 'B100',
      'productId': 'p1',
      'expiryDate': '2028-01-01T00:00:00.000Z',
      'quantity': 25,
      'availableQty': 25,
      'status': 'active',
      'daysLeft': 400,
      'stockClass': 'free_sample',
    })));

    await api.create(
      productId: 'p1',
      batchNo: 'b100',
      expiryDate: DateTime.utc(2028),
      quantity: 25,
      stockClass: 'free_sample',
      receiptReference: ' GRN-1 ',
      supplier: 'Supplier A',
      receiptNotes: 'Opening sample lot',
    );

    final body = calls.single.data as Map;
    expect(body['batchNo'], 'B100');
    expect(body['stockClass'], 'free_sample');
    expect(body['receiptReference'], 'GRN-1');
    expect(body['supplier'], 'Supplier A');
    expect(body['receiptNotes'], 'Opening sample lot');
    expect((body['mutationId'] as String).length, greaterThanOrEqualTo(8));
  });

  test('free-sample batch filter reaches the server', () async {
    final calls = <RequestOptions>[];
    await BatchesApi(_dio(calls, '{"items":[],"total":0,"totalPages":1}')).list(
      const BatchFilters(
        productId: 'p1',
        status: BatchStatus.active,
        stockClass: 'free_sample',
        inStockOnly: true,
      ),
    );

    expect(calls.single.queryParameters['stockClass'], 'free_sample');
    expect(calls.single.queryParameters['status'], 'active');
    expect(calls.single.queryParameters['inStockOnly'], 'true');
  });

  test('sample adjustment identifies its physical batch and mutation', () async {
    final calls = <RequestOptions>[];
    await SamplesApi(_dio(calls, '{"ok":true}')).adjust(
      productId: 'p1',
      batchId: 'b1',
      delta: -2,
      reason: 'Physical count',
    );

    final body = calls.single.data as Map;
    expect(body['productId'], 'p1');
    expect(body['batchId'], 'b1');
    expect(body['delta'], -2);
    expect((body['mutationId'] as String).length, greaterThanOrEqualTo(8));
  });

  test('Product Master retains sample-control and valuation fields', () {
    final product = ManagedProduct.fromJson({
      'id': 'p1',
      'name': 'CardioMax',
      'category': 'Cardiology',
      'mrp': 300,
      'purchaseRate': 180,
      'packSize': 10,
      'reorderThreshold': 40,
      'stock': 20,
      'samplePackSize': 2,
      'maxSamplePacksPerIssue': 4,
      'maxSamplePacksRollingYear': 10,
      'sampleUnitValue': 8.5,
      'sampleValuationBasis': 'configured_sample_value',
      'sampleRestricted': true,
    });

    expect(product.purchaseRate, 180);
    expect(product.samplePackSize, 2);
    expect(product.maxSamplePacksPerIssue, 4);
    expect(product.maxSamplePacksRollingYear, 10);
    expect(product.sampleUnitValue, 8.5);
    expect(product.sampleValuationBasis, 'configured_sample_value');
    expect(product.sampleRestricted, isTrue);
  });
}
