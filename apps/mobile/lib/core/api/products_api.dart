import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';
import '../models/product_units.dart';

/// A product with every field the Inventory Hub's Add/Edit forms manage.
///
/// Distinct from `ProductSummary` in `doctor_inventory_api.dart`, which is
/// the lightweight shape order/scheme pickers use — this one carries
/// `reorderThreshold`, `hsnCode` and `packSize` too, which only the product
/// management forms need.
class ManagedProduct {
  const ManagedProduct({
    this.units = const ProductUnits(),
    required this.id,
    required this.name,
    required this.category,
    required this.mrp,
    required this.packSize,
    required this.reorderThreshold,
    required this.stock,
    this.purchaseRate,
    this.pts,
    this.ptr,
    this.hsnCode,
    this.gstPercent,
    this.samplePackSize = 1,
    this.maxSamplePacksPerIssue = 3,
    this.maxSamplePacksRollingYear = 12,
    this.sampleUnitValue,
    this.sampleValuationBasis,
    this.sampleRestricted = false,
  });

  final String id;
  final ProductUnits units;
  final String name;
  final String category;
  final double mrp;
  final double? purchaseRate;
  final double? pts;
  final double? ptr;
  final String? hsnCode;
  final double? gstPercent;
  final int packSize;
  final int reorderThreshold;
  final int stock;
  final int samplePackSize;
  final int maxSamplePacksPerIssue;
  final int maxSamplePacksRollingYear;
  final double? sampleUnitValue;
  final String? sampleValuationBasis;
  final bool sampleRestricted;

  factory ManagedProduct.fromJson(Map<String, dynamic> j) => ManagedProduct(
        units:ProductUnits.fromJson(j),
        id: j['id'].toString(),
        name: (j['name'] ?? '').toString(),
        category: (j['category'] ?? '').toString(),
        mrp: (j['mrp'] as num?)?.toDouble() ?? 0,
        purchaseRate: (j['purchaseRate'] as num?)?.toDouble(),
        pts: (j['pts'] as num?)?.toDouble(),
        ptr: (j['ptr'] as num?)?.toDouble(),
        hsnCode: j['hsnCode']?.toString(),
        gstPercent: (j['gstPercent'] as num?)?.toDouble(),
        packSize: (j['packSize'] as num?)?.toInt() ?? 1,
        reorderThreshold: (j['reorderThreshold'] as num?)?.toInt() ?? 50,
        stock: (j['stock'] as num?)?.toInt() ?? 0,
        samplePackSize: (j['samplePackSize'] as num?)?.toInt() ?? 1,
        maxSamplePacksPerIssue: (j['maxSamplePacksPerIssue'] as num?)?.toInt() ?? 3,
        maxSamplePacksRollingYear: (j['maxSamplePacksRollingYear'] as num?)?.toInt() ?? 12,
        sampleUnitValue: (j['sampleUnitValue'] as num?)?.toDouble(),
        sampleValuationBasis: j['sampleValuationBasis']?.toString(),
        sampleRestricted: j['sampleRestricted'] == true,
      );
}

/// The five GST slabs web's product form offers — `GST_RATES` on web.
const gstRates = <double>[0, 5, 12, 18, 28];

class ProductsApi {
  ProductsApi(this._dio);
  final Dio _dio;
  Future<Map<String,dynamic>> unitCatalogue() async => Map<String,dynamic>.from((await _dio.get<dynamic>('/products/unit-catalogue')).data as Map);
  Future<void> addUnitCatalogueEntry({required String kind, required String singular, required String plural}) async {
    await _dio.post<dynamic>('/products/unit-catalogue', data: {'kind': kind, 'singular': singular, 'plural': plural});
  }

  Future<List<ManagedProduct>> list() async {
    final r = await _dio.get<dynamic>('/products', queryParameters: {'limit': 500});
    final raw = r.data is Map ? (r.data['items'] ?? r.data['data']) : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => ManagedProduct.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Map<String, dynamic> _body({
    ProductUnits? units,
    required String name,
    required String category,
    required double mrp,
    double? purchaseRate,
    double? pts,
    double? ptr,
    String? hsnCode,
    double? gstPercent,
    int? packSize,
    int? reorderThreshold,
    int? samplePackSize,
    int? maxSamplePacksPerIssue,
    int? maxSamplePacksRollingYear,
    double? sampleUnitValue,
    String? sampleValuationBasis,
    bool? sampleRestricted,
  }) =>
      {
        if (units != null) ...units.toJson(),
        'name': name,
        'category': category,
        'mrp': mrp,
        'purchaseRate': purchaseRate,
        'pts': pts,
        'ptr': ptr,
        'hsnCode': hsnCode == null || hsnCode.isEmpty ? null : hsnCode,
        'gstPercent': gstPercent,
        if (packSize != null) 'packSize': packSize,
        if (reorderThreshold != null) 'reorderThreshold': reorderThreshold,
        if (samplePackSize != null) 'samplePackSize': samplePackSize,
        if (maxSamplePacksPerIssue != null) 'maxSamplePacksPerIssue': maxSamplePacksPerIssue,
        if (maxSamplePacksRollingYear != null) 'maxSamplePacksRollingYear': maxSamplePacksRollingYear,
        'sampleUnitValue': sampleUnitValue,
        'sampleValuationBasis': sampleValuationBasis == null || sampleValuationBasis.isEmpty ? null : sampleValuationBasis,
        if (sampleRestricted != null) 'sampleRestricted': sampleRestricted,
      };

  /// Product Master changes catalogue and sample-control fields only. Physical
  /// stock is always received through a GRN/batch receipt.
  Future<ManagedProduct?> create({
    ProductUnits? units,
    required String name,
    required String category,
    required double mrp,
    double? purchaseRate,
    double? pts,
    double? ptr,
    String? hsnCode,
    double? gstPercent,
    int packSize = 1,
    int reorderThreshold = 50,
    int samplePackSize = 1,
    int maxSamplePacksPerIssue = 3,
    int maxSamplePacksRollingYear = 12,
    double? sampleUnitValue,
    String sampleValuationBasis = 'purchase_rate',
    bool sampleRestricted = false,
  }) async {
    final r = await _dio.post<dynamic>(
      '/products',
      data: _body(
        units:units,
        name: name, category: category, mrp: mrp, purchaseRate: purchaseRate, pts: pts, ptr: ptr,
        hsnCode: hsnCode, gstPercent: gstPercent, packSize: packSize,
        reorderThreshold: reorderThreshold,
        samplePackSize: samplePackSize, maxSamplePacksPerIssue: maxSamplePacksPerIssue,
        maxSamplePacksRollingYear: maxSamplePacksRollingYear, sampleUnitValue: sampleUnitValue,
        sampleValuationBasis: sampleValuationBasis, sampleRestricted: sampleRestricted,
      ),
    );
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return ManagedProduct.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<ManagedProduct?> update(
    String id, {
    ProductUnits? units,
    required String name,
    required String category,
    required double mrp,
    double? purchaseRate,
    double? pts,
    double? ptr,
    String? hsnCode,
    double? gstPercent,
    int? packSize,
    int? reorderThreshold,
    int? samplePackSize,
    int? maxSamplePacksPerIssue,
    int? maxSamplePacksRollingYear,
    double? sampleUnitValue,
    String? sampleValuationBasis,
    bool? sampleRestricted,
  }) async {
    final r = await _dio.patch<dynamic>(
      '/products/$id',
      data: _body(
        units:units,
        name: name, category: category, mrp: mrp, purchaseRate: purchaseRate, pts: pts, ptr: ptr,
        hsnCode: hsnCode, gstPercent: gstPercent, packSize: packSize,
        reorderThreshold: reorderThreshold,
        samplePackSize: samplePackSize, maxSamplePacksPerIssue: maxSamplePacksPerIssue,
        maxSamplePacksRollingYear: maxSamplePacksRollingYear, sampleUnitValue: sampleUnitValue,
        sampleValuationBasis: sampleValuationBasis, sampleRestricted: sampleRestricted,
      ),
    );
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return ManagedProduct.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// The API blocks this with a 422 (not a hard failure) when the product is
  /// referenced by orders, samples, or batches — the message names what's
  /// linked, which callers should surface verbatim.
  Future<bool> delete(String id) async {
    final r = await _dio.delete<dynamic>('/products/$id');
    return (r.statusCode ?? 0) < 300;
  }
}

final productsApiProvider =
    Provider<ProductsApi>((ref) => ProductsApi(ref.watch(apiClientProvider)));

final managedProductsProvider = FutureProvider<List<ManagedProduct>>(
  (ref) => cachedScreenRead(ref, preferNetwork: ref.state.hasValue,
      path: '/products',
      query: {'limit': 500},
      decode: (data) {
        final raw = data is Map ? (data['items'] ?? data['data']) : data;
        return (raw as List)
            .whereType<Map>()
            .map((row) =>
                ManagedProduct.fromJson(Map<String, dynamic>.from(row)))
            .toList();
      },
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s)),
);
