import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import 'dio_client.dart';
import '../models/product_units.dart';

/// The four states `BatchStatus` defines.
enum BatchStatus {
  active('active', 'Active'),
  quarantine('quarantine', 'Quarantine'),
  expired('expired', 'Expired'),
  recalled('recalled', 'Recalled');

  const BatchStatus(this.wire, this.label);
  final String wire;
  final String label;

  static BatchStatus fromWire(String? value) => BatchStatus.values.firstWhere(
        (s) => s.wire == value,
        orElse: () => BatchStatus.active,
      );
}

/// `RECALL_REASONS` on web — required when a batch transitions into
/// `recalled`.
const recallReasons = <String>[
  'Quality defect / contamination',
  'Labelling error',
  'Principal / manufacturer recall notice',
  'Regulatory authority order',
  'Adverse event report',
  'Other',
];

class Batch {
  const Batch({
    this.units = const ProductUnits(),
    required this.id,
    required this.batchNo,
    required this.productId,
    required this.expiryDate,
    required this.quantity,
    required this.availableQty,
    required this.status,
    required this.daysLeft,
    this.stockClass = 'saleable',
    this.receiptReference,
    this.supplier,
    this.receiptNotes,
    this.reservedQty = 0,
    this.physicalOnHand = 0,
    this.usableAvailable = 0,
    this.heldQty = 0,
    this.productName,
    this.productCategory,
    this.manufacturedDate,
    this.fefoPosition,
    this.useFirst = false,
  });

  final String id;
  final ProductUnits units;
  final String batchNo;
  final String productId;
  final String? productName;
  final String? productCategory;
  final DateTime? manufacturedDate;
  final DateTime expiryDate;
  final int quantity;
  final int availableQty;
  final BatchStatus status;

  /// Server-computed at read time (`Math.ceil((expiryDate - now) / 86.4e6)`).
  /// Client-computed values below (`isPastActive`, `daysLeftNow`) recompute
  /// from `expiryDate` because a batch fetched hours ago can drift stale.
  final int daysLeft;
  final int? fefoPosition;
  final bool useFirst;
  final String stockClass;
  final String? receiptReference;
  final String? supplier;
  final String? receiptNotes;
  final int reservedQty;
  final int physicalOnHand;
  final int usableAvailable;
  final int heldQty;

  int get daysLeftNow {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final expiry = DateTime(expiryDate.year, expiryDate.month, expiryDate.day);
    return expiry.difference(today).inDays;
  }

  /// Web's `ExpiryBadge` tiering — distinct thresholds from the Company tab's
  /// batch table: expired ≤0, danger ≤30, warning-bold ≤90, warning ≤180,
  /// muted beyond.
  String get expiryTier {
    final d = daysLeftNow;
    if (d < 0) return 'expired';
    if (d <= 30) return 'danger';
    if (d <= 90) return 'warning-bold';
    if (d <= 180) return 'warning';
    return 'muted';
  }

  /// Web's `isPastActive` — the batch has expired but nobody updated its
  /// status, which the edit form calls out as a warning.
  bool get isPastActive => daysLeftNow < 0 && status == BatchStatus.active;

  factory Batch.fromJson(Map<String, dynamic> j) => Batch(
        units: ProductUnits.fromJson(j),
        id: j['id'].toString(),
        batchNo: (j['batchNo'] ?? '').toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: j['productName']?.toString(),
        productCategory: j['productCategory']?.toString(),
        manufacturedDate: j['manufacturedDate'] == null
            ? null
            : DateTime.tryParse(j['manufacturedDate'].toString())?.toLocal(),
        expiryDate: DateTime.tryParse(j['expiryDate']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        availableQty: (j['availableQty'] as num?)?.toInt() ?? 0,
        status: BatchStatus.fromWire(j['status']?.toString()),
        daysLeft: (j['daysLeft'] as num?)?.toInt() ?? 0,
        fefoPosition: (j['fefoPosition'] as num?)?.toInt(),
        useFirst: j['useFirst'] == true,
        stockClass: (j['stockClass'] ?? 'saleable').toString(),
        receiptReference: j['receiptReference']?.toString(),
        supplier: j['supplier']?.toString(),
        receiptNotes: j['receiptNotes']?.toString(),
        reservedQty: (j['reservedQty'] as num?)?.toInt() ?? 0,
        physicalOnHand: (j['physicalOnHand'] as num?)?.toInt() ?? ((j['availableQty'] as num?)?.toInt() ?? 0),
        usableAvailable: (j['usableAvailable'] as num?)?.toInt() ?? ((j['availableQty'] as num?)?.toInt() ?? 0),
        heldQty: (j['heldQty'] as num?)?.toInt() ?? 0,
      );
}

class BatchPage {
  const BatchPage({required this.items, required this.total, required this.totalPages});
  final List<Batch> items;
  final int total;
  final int totalPages;
}

class InventoryExceptionEntry {
  const InventoryExceptionEntry({
    required this.id,
    required this.type,
    required this.severity,
    required this.productName,
    required this.batchNo,
    required this.availableQty,
    required this.expiryDate,
    this.referenceType,
    this.referenceId,
  });

  final String id;
  final String type;
  final String severity;
  final String productName;
  final String batchNo;
  final int availableQty;
  final DateTime? expiryDate;
  final String? referenceType;
  final String? referenceId;

  bool get canReallocate =>
      referenceId != null && (referenceType == 'primary_order' || referenceType == 'stock_request');

  factory InventoryExceptionEntry.fromJson(Map<String, dynamic> j) {
    final product = j['product'] is Map ? Map<String, dynamic>.from(j['product'] as Map) : const <String, dynamic>{};
    final batch = j['batch'] is Map ? Map<String, dynamic>.from(j['batch'] as Map) : const <String, dynamic>{};
    return InventoryExceptionEntry(
      id: j['id'].toString(),
      type: (j['type'] ?? 'inventory_exception').toString(),
      severity: (j['severity'] ?? 'warning').toString(),
      productName: (product['name'] ?? 'Product').toString(),
      batchNo: (batch['batchNo'] ?? 'Unknown batch').toString(),
      availableQty: (batch['availableQty'] as num?)?.toInt() ?? 0,
      expiryDate: DateTime.tryParse(batch['expiryDate']?.toString() ?? '')?.toLocal(),
      referenceType: j['referenceType']?.toString(),
      referenceId: j['referenceId']?.toString(),
    );
  }
}

class InventoryExceptionPage {
  const InventoryExceptionPage({required this.items, required this.total});
  final List<InventoryExceptionEntry> items;
  final int total;
}

class BatchFilters {
  const BatchFilters({this.productId, this.status, this.stockClass, this.inStockOnly = false, this.expiringWithinDays, this.page = 1});
  final String? productId;
  final BatchStatus? status;
  final String? stockClass;
  final bool inStockOnly;
  final int? expiringWithinDays;
  final int page;

  BatchFilters copyWith({
    String? Function()? productId,
    BatchStatus? Function()? status,
    String? Function()? stockClass,
    bool? inStockOnly,
    int? Function()? expiringWithinDays,
    int? page,
  }) =>
      BatchFilters(
        productId: productId == null ? this.productId : productId(),
        status: status == null ? this.status : status(),
        stockClass: stockClass == null ? this.stockClass : stockClass(),
        inStockOnly: inStockOnly ?? this.inStockOnly,
        expiringWithinDays: expiringWithinDays == null ? this.expiringWithinDays : expiringWithinDays(),
        page: page ?? this.page,
      );

  @override
  bool operator ==(Object other) =>
      other is BatchFilters &&
      other.productId == productId &&
      other.status == status &&
      other.stockClass == stockClass &&
      other.inStockOnly == inStockOnly &&
      other.expiringWithinDays == expiringWithinDays &&
      other.page == page;
  @override
  int get hashCode => Object.hash(productId, status, stockClass, inStockOnly, expiringWithinDays, page);
}

class BatchesApi {
  BatchesApi(this._dio);
  final Dio _dio;

  Future<BatchPage> list(BatchFilters filters) async {
    final r = await _dio.get<dynamic>('/batches', queryParameters: {
      if (filters.productId != null && filters.productId!.isNotEmpty) 'productId': filters.productId,
      if (filters.status != null) 'status': filters.status!.wire,
      if (filters.stockClass != null) 'stockClass': filters.stockClass,
      if (filters.inStockOnly) 'inStockOnly': 'true',
      if (filters.expiringWithinDays != null) 'expiringWithinDays': filters.expiringWithinDays,
      if (filters.expiringWithinDays != null) 'inStockOnly': 'true',
      'page': filters.page,
      'limit': 100,
    });
    final data = r.data;
    if (data is! Map) return const BatchPage(items: [], total: 0, totalPages: 1);
    final raw = data['items'];
    return BatchPage(
      items: raw is List
          ? raw.whereType<Map>().map((row) => Batch.fromJson(Map<String, dynamic>.from(row))).toList()
          : const [],
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }

  Future<Batch?> create({
    int? unitVersion,
    required String productId,
    required String batchNo,
    required DateTime expiryDate,
    required int quantity,
    required String stockClass,
    required String receiptReference,
    DateTime? manufacturedDate,
    String? supplier,
    String? receiptNotes,
  }) async {
    final r = await _dio.post<dynamic>('/batches', data: {
      'productId': productId,
      'batchNo': batchNo.trim().toUpperCase(),
      'expiryDate': expiryDate.toIso8601String(),
      'quantity': quantity,
      if (unitVersion != null) 'unitVersion': unitVersion,
      'stockClass': stockClass,
      'receiptReference': receiptReference.trim(),
      if (supplier != null && supplier.trim().isNotEmpty) 'supplier': supplier.trim(),
      if (receiptNotes != null && receiptNotes.trim().isNotEmpty) 'receiptNotes': receiptNotes.trim(),
      if (manufacturedDate != null) 'manufacturedDate': manufacturedDate.toIso8601String(),
      'mutationId': const Uuid().v4(),
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Batch.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Only `status` and `availableQty` are editable — the API's `UpdateBatch`
  /// schema has no other fields, matching web's `EditBatchModal`, which
  /// leaves product/batchNo/dates/quantity immutable after creation.
  Future<Batch?> update(String id, {required BatchStatus status, required String reason}) async {
    final r = await _dio.patch<dynamic>('/batches/$id', data: {
      'status': status.wire,
      'reason': reason,
      'mutationId': const Uuid().v4(),
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Batch.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<Batch?> adjust(String id, {required int delta, required String reason}) async {
    final r = await _dio.post<dynamic>('/batches/$id/adjust', data: {
      'delta': delta,
      'reason': reason,
      'mutationId': const Uuid().v4(),
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Batch.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<bool> delete(String id) async {
    final r = await _dio.delete<dynamic>('/batches/$id');
    return (r.statusCode ?? 0) < 300;
  }

  Future<InventoryExceptionPage> listExceptions() async {
    final r = await _dio.get<dynamic>('/batches/exceptions', queryParameters: const {
      'status': 'open',
      'limit': 100,
    });
    final data = r.data;
    if (data is! Map) return const InventoryExceptionPage(items: [], total: 0);
    final raw = data['items'];
    return InventoryExceptionPage(
      items: raw is List
          ? raw.whereType<Map>().map((row) => InventoryExceptionEntry.fromJson(Map<String, dynamic>.from(row))).toList()
          : const [],
      total: (data['total'] as num?)?.toInt() ?? 0,
    );
  }

  Future<void> resolveException(String id, {required String resolution, required String reason}) async {
    await _dio.post<dynamic>('/batches/exceptions/$id/resolve', data: {
      'resolution': resolution,
      'reason': reason.trim(),
      'mutationId': const Uuid().v4(),
    });
  }
}

final batchesApiProvider = Provider<BatchesApi>((ref) => BatchesApi(ref.watch(apiClientProvider)));

final batchListProvider = FutureProvider.family<BatchPage, BatchFilters>(
  (ref, filters) => ref.watch(batchesApiProvider).list(filters),
);

final inventoryExceptionsProvider = FutureProvider<InventoryExceptionPage>(
  (ref) => ref.watch(batchesApiProvider).listExceptions(),
);
