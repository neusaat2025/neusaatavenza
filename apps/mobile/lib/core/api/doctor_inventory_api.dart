import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import '../models/product_units.dart';

class ProductSummary {
  const ProductSummary({
    this.units = const ProductUnits(),
    required this.id,
    required this.name,
    required this.category,
    required this.stock,
    this.reorderThreshold = 0,
    this.ptr,
    this.pts,
    this.mrp,
    this.gstPercent,
  });

  final String id;
  final ProductUnits units;
  final String name;
  final String category;
  final int stock;

  /// The API's own low-stock line — the same `stock <= reorderThreshold` rule
  /// the manager-facing low-stock alerts already use. Reusing it here means a
  /// product a rep is warned about while ordering is the same one that shows
  /// up on that alert, not a second threshold invented for this screen.
  final int reorderThreshold;

  bool get isLowStock => stock <= reorderThreshold;

  /// Price to retailer — the default rate for a secondary order line, and what
  /// web pre-fills when a product is chosen there. Null when unpriced.
  final double? ptr;

  /// Price to stockist — the default rate for a *primary* order line. Web
  /// prefers this over [mrp] when filling a new line's unit price.
  final double? pts;

  /// Maximum retail price, shown as a reference against the entered rate.
  final double? mrp;
  final double? gstPercent;

  factory ProductSummary.fromJson(Map<String, dynamic> j) => ProductSummary(
        units:ProductUnits.fromJson(j),
        id: j['id'] as String,
        name: j['name'] as String,
        category: (j['category'] ?? '') as String,
        stock: (j['stock'] ?? 0) as int,
        reorderThreshold: (j['reorderThreshold'] ?? 0) as int,
        ptr: (j['ptr'] as num?)?.toDouble(),
        pts: (j['pts'] as num?)?.toDouble(),
        mrp: (j['mrp'] as num?)?.toDouble(),
        gstPercent: (j['gstPercent'] as num?)?.toDouble(),
      );
}

class DoctorBalance {
  const DoctorBalance({
    this.units = const ProductUnits(),
    required this.productId,
    required this.productName,
    required this.quantity,
  });

  final String productId;
  final ProductUnits units;
  final String productName;
  final int quantity;

  factory DoctorBalance.fromJson(Map<String, dynamic> j) => DoctorBalance(
        units: ProductUnits.fromJson(j),
        productId: j['productId'] as String,
        productName: (j['productName'] ?? '') as String,
        quantity: (j['quantity'] ?? 0) as int,
      );
}

class DoctorInventoryApi {
  DoctorInventoryApi(this._dio);
  final Dio _dio;

  Future<List<ProductSummary>> getProducts({String? q}) async {
    final r = await _dio.get<dynamic>('/products', queryParameters: {
      'limit': 200,
      if (q != null && q.isNotEmpty) 'q': q,
    });
    final data = r.data;
    final list = data is Map ? (data['items'] ?? data['data'] ?? const []) : data;
    if (list is List) {
      return list.whereType<Map<String, dynamic>>().map(ProductSummary.fromJson).toList();
    }
    return const [];
  }

  Future<List<DoctorBalance>> getBalances(String doctorId) async {
    try {
      final r = await _dio.get<dynamic>('/doctor-inventory/$doctorId');
      final data = r.data;
      if (data is Map) {
        final list = data['balances'];
        if (list is List) {
          return list.whereType<Map<String, dynamic>>().map(DoctorBalance.fromJson).toList();
        }
      }
    } catch (_) {}
    return const [];
  }

  Future<bool> issue({
    required String doctorId,
    required String productId,
    required int quantity,
    String? visitId,
    String? routeId,
    String? note,
  }) async {
    try {
      final r = await _dio.post<dynamic>('/doctor-inventory/issue', data: {
        'doctorId': doctorId,
        'productId': productId,
        'quantity': quantity,
        if (visitId != null) 'visitId': visitId,
        if (routeId != null) 'routeId': routeId,
        if (note != null && note.isNotEmpty) 'note': note,
      });
      return (r.statusCode ?? 0) < 300;
    } catch (_) {
      return false;
    }
  }
}

final doctorInventoryApiProvider = Provider<DoctorInventoryApi>(
  (ref) => DoctorInventoryApi(ref.watch(apiClientProvider)),
);

final productsProvider = FutureProvider.family<List<ProductSummary>, String>(
  (ref, query) => ref.watch(doctorInventoryApiProvider).getProducts(q: query.isEmpty ? null : query),
);

final doctorBalancesProvider = FutureProvider.family<List<DoctorBalance>, String>(
  (ref, doctorId) => ref.watch(doctorInventoryApiProvider).getBalances(doctorId),
);
