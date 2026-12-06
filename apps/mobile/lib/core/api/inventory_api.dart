import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import 'dio_client.dart';
import '../models/product_units.dart';

/// A batch as nested under a company-stock product row (`/inventory/company`).
///
/// Distinct from the full `Batch` in `batches_api.dart` — this is the
/// abbreviated shape the company endpoint embeds (no manufactured date,
/// quantity, or timestamps), used only for the expandable breakdown under
/// each product card.
class CompanyBatchSummary {
  const CompanyBatchSummary({
    required this.id,
    required this.batchNo,
    required this.availableQty,
    required this.expiryDate,
    required this.status,
    required this.daysLeft,
  });

  final String id;
  final String batchNo;
  final int availableQty;
  final DateTime expiryDate;
  final String status;
  final int daysLeft;

  /// Web's `ExpiryBadge`-equivalent tiering for the expanded batch table:
  /// expired (≤0), critical (≤30), warning (≤90), else good.
  String get tier {
    if (daysLeft <= 0) return 'expired';
    if (daysLeft <= 30) return 'critical';
    if (daysLeft <= 90) return 'warning';
    return 'good';
  }

  factory CompanyBatchSummary.fromJson(Map<String, dynamic> j) => CompanyBatchSummary(
        id: j['id'].toString(),
        batchNo: (j['batchNo'] ?? '').toString(),
        availableQty: (j['availableQty'] as num?)?.toInt() ?? 0,
        expiryDate: DateTime.tryParse(j['expiryDate']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
        status: (j['status'] ?? 'active').toString(),
        daysLeft: (j['daysLeft'] as num?)?.toInt() ?? 0,
      );
}

/// One row of `/inventory/company` — a product plus its active batches.
class CompanyStockItem {
  const CompanyStockItem({
    this.units = const ProductUnits(),
    required this.id,
    required this.name,
    required this.category,
    required this.stock,
    required this.reorderThreshold,
    required this.mrp,
    required this.packSize,
    required this.batches,
    this.pts,
    this.ptr,
    this.hsnCode,
    this.gstPercent,
  });

  final String id;
  final String name;
  final String category;
  final int stock;
  final int reorderThreshold;
  final double mrp;
  final double? pts;
  final double? ptr;
  final String? hsnCode;
  final double? gstPercent;
  final int packSize;
  final List<CompanyBatchSummary> batches;
  final ProductUnits units;

  /// Web: `isCritical = stock <= reorderThreshold * 0.5`.
  bool get isCritical => stock <= reorderThreshold * 0.5;

  /// Web: `isLow = stock <= reorderThreshold` (critical implies low).
  bool get isLow => stock <= reorderThreshold;

  /// Any batch within 90 days — drives the "Near expiry" badge on the card.
  bool get hasNearExpiryBatch => batches.any((b) => b.daysLeft <= 90);

  /// Web: `min(100, stock / (reorderThreshold * 3) * 100)`.
  double get stockBarPercent {
    if (reorderThreshold <= 0) return 100;
    return (stock / (reorderThreshold * 3) * 100).clamp(0, 100);
  }

  /// Web: `stock * (pts ?? mrp)`.
  double get stockValue => stock * (pts ?? mrp);

  factory CompanyStockItem.fromJson(Map<String, dynamic> j) => CompanyStockItem(
        units:ProductUnits.fromJson(j),
        id: j['id'].toString(),
        name: (j['name'] ?? '').toString(),
        category: (j['category'] ?? '').toString(),
        stock: (j['stock'] as num?)?.toInt() ?? 0,
        reorderThreshold: (j['reorderThreshold'] as num?)?.toInt() ?? 0,
        mrp: (j['mrp'] as num?)?.toDouble() ?? 0,
        pts: (j['pts'] as num?)?.toDouble(),
        ptr: (j['ptr'] as num?)?.toDouble(),
        hsnCode: j['hsnCode']?.toString(),
        gstPercent: (j['gstPercent'] as num?)?.toDouble(),
        packSize: (j['packSize'] as num?)?.toInt() ?? 1,
        batches: (j['batches'] as List? ?? const [])
            .whereType<Map>()
            .map((row) => CompanyBatchSummary.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
      );
}

/// `ADJUST_REASONS` on web — the fixed reason list for a stock adjustment.
const stockAdjustReasons = <String>[
  'Physical count correction',
  'Damage / spoilage',
  'Transfer to another godown',
  'Sample issue to field',
  'Expiry write-off',
  'Supplier short-shipment correction',
  'Other',
];

class StockistInventoryItem {
  const StockistInventoryItem({
    this.units = const ProductUnits(),
    required this.id,
    required this.stockistId,
    required this.stockistName,
    required this.productId,
    required this.productName,
    required this.quantity,
    this.stockistCity,
    this.productCategory,
    this.batchNo,
    this.batchExpiry,
  });

  final String id;
  final ProductUnits units;
  final String stockistId;
  final String stockistName;
  final String? stockistCity;
  final String productId;
  final String productName;
  final String? productCategory;
  final String? batchNo;
  final DateTime? batchExpiry;
  final int quantity;

  factory StockistInventoryItem.fromJson(Map<String, dynamic> j) => StockistInventoryItem(
        units:ProductUnits.fromJson(j),
        id: j['id'].toString(),
        stockistId: (j['stockistId'] ?? '').toString(),
        stockistName: (j['stockistName'] ?? '').toString(),
        stockistCity: j['stockistCity']?.toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? '').toString(),
        productCategory: j['productCategory']?.toString(),
        batchNo: j['batchNo']?.toString(),
        batchExpiry: j['batchExpiry'] == null ? null : DateTime.tryParse(j['batchExpiry'].toString())?.toLocal(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      );
}

class ChemistInventoryItem {
  const ChemistInventoryItem({
    this.units = const ProductUnits(),
    required this.id,
    required this.chemistId,
    required this.chemistName,
    required this.productId,
    required this.productName,
    required this.quantity,
    required this.updatedAt,
    this.chemistCity,
    this.note,
  });

  final String id;
  final ProductUnits units;
  final String chemistId;
  final String chemistName;
  final String? chemistCity;
  final String productId;
  final String productName;
  final int quantity;
  final String? note;
  final DateTime updatedAt;

  bool get isStockout => quantity == 0;

  factory ChemistInventoryItem.fromJson(Map<String, dynamic> j) => ChemistInventoryItem(
        units:ProductUnits.fromJson(j),
        id: j['id'].toString(),
        chemistId: (j['chemistId'] ?? '').toString(),
        chemistName: (j['chemistName'] ?? '').toString(),
        chemistCity: j['chemistCity']?.toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? '').toString(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        note: j['note']?.toString(),
        updatedAt: DateTime.tryParse(j['updatedAt']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
      );
}

/// `severity` here is server-computed (unlike Batches' client-computed
/// `ExpiryBadge`) — critical ≤30d, warning ≤90d, info beyond that up to the
/// query's `days` window.
class ExpiryBatchItem {
  const ExpiryBatchItem({
    this.units = const ProductUnits(),
    required this.id,
    required this.batchNo,
    required this.productId,
    required this.productName,
    required this.expiryDate,
    required this.daysLeft,
    required this.severity,
    required this.availableQty,
    required this.status,
    this.productCategory,
  });

  final String id;
  final ProductUnits units;
  final String batchNo;
  final String productId;
  final String productName;
  final String? productCategory;
  final DateTime expiryDate;
  final int daysLeft;
  final String severity;
  final int availableQty;
  final String status;

  factory ExpiryBatchItem.fromJson(Map<String, dynamic> j) => ExpiryBatchItem(
        units:ProductUnits.fromJson(j),
        id: j['id'].toString(),
        batchNo: (j['batchNo'] ?? '').toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? '').toString(),
        productCategory: j['productCategory']?.toString(),
        expiryDate: DateTime.tryParse(j['expiryDate']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
        daysLeft: (j['daysLeft'] as num?)?.toInt() ?? 0,
        severity: (j['severity'] ?? 'info').toString(),
        availableQty: (j['availableQty'] as num?)?.toInt() ?? 0,
        status: (j['status'] ?? 'active').toString(),
      );
}

/// Threshold pills web offers on the Expiry tab: 30/60/90/180 days.
const expiryWindowOptions = <int>[30, 60, 90, 180];

class GapItem {
  const GapItem({
    required this.productId,
    required this.productName,
    required this.primarySales,
    required this.secondarySales,
    required this.gap,
    required this.trend,
    this.category,
  });

  final String productId;
  final String productName;
  final String? category;
  final double primarySales;
  final double secondarySales;
  final double gap;

  /// `loading` (channel-loaded, positive gap), `stockout_risk` (negative
  /// gap), or `balanced` — computed server-side from the same thresholds web
  /// documents (`gap > primary*0.15` / `gap < -primary*0.1`).
  final String trend;

  factory GapItem.fromJson(Map<String, dynamic> j) => GapItem(
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? '').toString(),
        category: j['category']?.toString(),
        primarySales: (j['primarySales'] as num?)?.toDouble() ?? 0,
        secondarySales: (j['secondarySales'] as num?)?.toDouble() ?? 0,
        gap: (j['gap'] as num?)?.toDouble() ?? 0,
        trend: (j['trend'] ?? 'balanced').toString(),
      );
}

class InventoryApi {
  InventoryApi(this._dio);
  final Dio _dio;

  Future<List<CompanyStockItem>> company() async {
    final r = await _dio.get<dynamic>('/inventory/company');
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => CompanyStockItem.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  /// Records a GRN. Existing `batchNo` for the product increments; a new one
  /// is created — the API upserts, the client doesn't need to know which.
  Future<bool> receiveGrn({
    required String productId,
    int? unitVersion,
    required String batchNo,
    required DateTime expiryDate,
    required int quantity,
    DateTime? manufacturedDate,
    required String stockClass,
    required String receiptReference,
    String? supplier,
    String? notes,
  }) async {
    final r = await _dio.post<dynamic>('/inventory/company/receive', data: {
      'productId': productId,
      if (unitVersion != null) 'unitVersion': unitVersion,
      // Uppercased to match web's `.trim().toUpperCase()`.
      'batchNo': batchNo.trim().toUpperCase(),
      'expiryDate': expiryDate.toIso8601String(),
      'quantity': quantity,
      'stockClass': stockClass,
      'receiptReference': receiptReference.trim(),
      if (supplier != null && supplier.trim().isNotEmpty) 'supplier': supplier.trim(),
      if (notes != null && notes.trim().isNotEmpty) 'notes': notes.trim(),
      if (manufacturedDate != null) 'manufacturedDate': manufacturedDate.toIso8601String(),
      'mutationId': const Uuid().v4(),
    });
    return (r.statusCode ?? 0) < 300;
  }

  /// Signed adjustment. `delta` must be non-zero — negative removes stock,
  /// and the API 422s if that would go below zero.
  Future<bool> adjustStock({
    int? unitVersion,
    required String productId,
    required String batchId,
    required int delta,
    required String reason,
  }) async {
    final r = await _dio.post<dynamic>('/inventory/company/adjust', data: {
      if (unitVersion != null) 'unitVersion': unitVersion,
      'productId': productId,
      'batchId': batchId,
      'delta': delta,
      'reason': reason,
      'mutationId': const Uuid().v4(),
    });
    return (r.statusCode ?? 0) < 300;
  }

  Future<List<StockistInventoryItem>> stockist({String? q, String? stockistId}) async {
    final r = await _dio.get<dynamic>('/inventory/stockist', queryParameters: {
      if (q != null && q.isNotEmpty) 'q': q,
      if (stockistId != null && stockistId.isNotEmpty) 'stockistId': stockistId,
    });
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => StockistInventoryItem.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Future<List<ChemistInventoryItem>> chemist() async {
    final r = await _dio.get<dynamic>('/inventory/chemist');
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => ChemistInventoryItem.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Future<bool> updateChemistQuantity({
    int? unitVersion,
    required String chemistId,
    required String productId,
    required int quantity,
    String? note,
  }) async {
    final r = await _dio.patch<dynamic>(
      '/inventory/chemist/$chemistId/product/$productId',
      data: {'quantity': quantity, if (unitVersion != null) 'unitVersion': unitVersion, if (note != null) 'note': note},
    );
    return (r.statusCode ?? 0) < 300;
  }

  Future<List<ExpiryBatchItem>> expiry(int days) async {
    final r = await _dio.get<dynamic>('/inventory/expiry', queryParameters: {'days': days});
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => ExpiryBatchItem.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  /// [month] as `YYYY-MM`; null uses the API's current-month default.
  Future<List<GapItem>> gap({String? month}) async {
    final r = await _dio.get<dynamic>('/inventory/gap', queryParameters: {
      if (month != null) 'month': month,
    });
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => GapItem.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }
}

final inventoryApiProvider = Provider<InventoryApi>((ref) => InventoryApi(ref.watch(apiClientProvider)));

final companyStockProvider = FutureProvider<List<CompanyStockItem>>(
  (ref) => ref.watch(inventoryApiProvider).company(),
);

class StockistInventoryFilter {
  const StockistInventoryFilter({this.q, this.stockistId});
  final String? q;
  final String? stockistId;

  @override
  bool operator ==(Object other) =>
      other is StockistInventoryFilter && other.q == q && other.stockistId == stockistId;
  @override
  int get hashCode => Object.hash(q, stockistId);
}

final stockistInventoryProvider = FutureProvider.family<List<StockistInventoryItem>, StockistInventoryFilter>(
  (ref, filter) => ref.watch(inventoryApiProvider).stockist(q: filter.q, stockistId: filter.stockistId),
);

final chemistInventoryProvider = FutureProvider<List<ChemistInventoryItem>>(
  (ref) => ref.watch(inventoryApiProvider).chemist(),
);

final expiryTrackerProvider = FutureProvider.family<List<ExpiryBatchItem>, int>(
  (ref, days) => ref.watch(inventoryApiProvider).expiry(days),
);

final gapAnalyticsProvider = FutureProvider.family<List<GapItem>, String?>(
  (ref, month) => ref.watch(inventoryApiProvider).gap(month: month),
);
