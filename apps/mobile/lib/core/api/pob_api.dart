import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'order_draft_writer.dart';
import '../models/product_units.dart';

/// One line on a secondary order.
///
/// The wire field is `quantity`, not `qty`. This model used to send and read
/// `qty`, which meant two independent failures: creates were rejected by the
/// API's `z.number().int().positive()` on the missing `quantity`, and every
/// line read back from the API parsed as quantity 0, so saved orders rendered
/// as "0 × ₹x" with a ₹0 total.
class PobLineItem {
  const PobLineItem({
    required this.productId,
    required this.productName,
    required this.quantity,
    required this.ptr,
    this.discount = 0,
    this.freeQty = 0,
    this.schemeDiscount = 0,
    this.gstPercent,
    this.cgst,
    this.sgst,
    this.units = const ProductUnits(),
  });

  final String productId;
  final String productName;
  final int quantity;
  final ProductUnits units;
  final double ptr;
  final double discount;

  /// Bonus units supplied free, excluded from the line value. Web has always
  /// captured this; mobile dropped it, so scheme-driven free goods were lost.
  final int freeQty;

  /// Extra discount the server applied from the chosen scheme. Read-only —
  /// the API computes it, so it is never sent back.
  final double schemeDiscount;

  final double? gstPercent;
  final double? cgst;
  final double? sgst;

  /// Matches the API's `quantity * ptr * (1 - (discount + schemeDiscount)/100)`.
  double get lineTotal =>
      quantity * ptr * (1 - (discount + schemeDiscount) / 100);

  /// GST on this line, when the server has computed it.
  double get lineGst => (cgst ?? 0) + (sgst ?? 0);

  static double _num(dynamic v) => (v as num?)?.toDouble() ?? 0;
  static double? _numOrNull(dynamic v) => (v as num?)?.toDouble();

  factory PobLineItem.fromJson(Map<String, dynamic> j) => PobLineItem(
        // `product` is the nested object the API returns; `productId` is what
        // this app sends, so both shapes are accepted.
        productId: (j['productId'] ?? j['product']?['id'] ?? '').toString(),
        productName:
            (j['productName'] ?? j['product']?['name'] ?? 'Product').toString(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        ptr: _num(j['ptr']),
        discount: _num(j['discount']),
        freeQty: (j['freeQty'] as num?)?.toInt() ?? 0,
        schemeDiscount: _num(j['schemeDiscount']),
        gstPercent: _numOrNull(j['gstPercent']),
        cgst: _numOrNull(j['cgst']),
        sgst: _numOrNull(j['sgst']),
      );

  /// Only the fields `ItemInput` accepts. `schemeDiscount` and the GST columns
  /// are server-computed and rejected as unknown keys if echoed back.
  Map<String, dynamic> toJson() => {
        'productId': productId,
        'quantity': quantity,
        'unitVersion':units.version,
        'unitSnapshot':units.toJson(),
        'ptr': ptr,
        'discount': discount,
        'freeQty': freeQty,
      };
}

class PobOrder {
  const PobOrder({
    this.allowedActions = const [],
    this.customerType = 'chemist',
    this.customLines = const [],
    this.documentAvailable = false,
    this.stockistPhone,
    required this.id,
    required this.orderNumber,
    required this.chemistId,
    required this.chemistName,
    required this.status,
    required this.orderDate,
    required this.items,
    this.chemistCity,
    this.chemistTier,
    this.stockistId,
    this.stockistName,
    this.schemeId,
    this.schemeName,
    this.schemeVersion,
    this.schemePayableSavings = 0,
    this.schemeFreeGoodsValue = 0,
    this.notes,
    this.invoiceNo,
    this.cancelReason,
    this.deliveryDate,
    this.repName,
    this.totalValue,
    this.totalGst,
    this.chemistPhone,
    this.lastSharedAt,
    this.lastSharedStatus,
    this.lastSharedVia,
    this.needsShare = false,
  });

  final String id;
  final String orderNumber;
  final String customerType;
  final List<String> allowedActions;
  final List<Map<String, dynamic>> customLines;
  final bool documentAvailable;
  final String? stockistPhone;
  final String chemistId;
  final String chemistName;
  final String? chemistCity;
  final String? chemistTier;
  final String status;
  final DateTime orderDate;
  final List<PobLineItem> items;
  final String? stockistId;
  final String? stockistName;
  final String? schemeId;
  final String? schemeName;
  final int? schemeVersion;
  final double schemePayableSavings;
  final double schemeFreeGoodsValue;
  final String? notes;
  final String? invoiceNo;
  final String? cancelReason;
  final DateTime? deliveryDate;
  final String? repName;

  /// Server-computed order value. Falls back to summing the lines when absent
  /// so a locally-built order still displays a total.
  final double? totalValue;
  final double? totalGst;

  double get total => totalValue ?? items.fold(0, (s, i) => s + i.lineTotal);

  /// Where a status update would be sent. Null when the chemist has no number
  /// on file, which is worth saying on the card rather than at the moment the
  /// rep taps share in front of the customer.
  final String? chemistPhone;

  final DateTime? lastSharedAt;
  final String? lastSharedStatus;

  /// `manual` or `auto` — a message the rep sent from their own phone versus
  /// one the WhatsApp Cloud API sent on their behalf.
  final String? lastSharedVia;

  /// Server-derived: does the chemist know this order's *current* status?
  final bool needsShare;

  /// Draft is the only status the API lets you edit or delete.
  bool get isDraft => status.toLowerCase() == 'draft';

  /// A share can only go somewhere if there is a number and something to say.
  bool get canShare => !isDraft && (chemistPhone ?? '').isNotEmpty;

  /// Owed an update. Drafts are excluded server-side too, so the banner's
  /// count and the rows behind "Show only these" describe one set.
  bool get awaitingShare => needsShare && !isDraft;

  factory PobOrder.fromJson(Map<String, dynamic> j) {
    // The API returns the chemist and stockist as nested objects and has no
    // top-level `chemistId`. Reading `j['chemistId'] as String` threw a null
    // cast on every real record, so the whole list failed to load.
    final chemist = j['chemist'] as Map<String, dynamic>?;
    final stockist = j['stockist'] as Map<String, dynamic>?;
    final scheme = j['scheme'] as Map<String, dynamic>?;
    final schemeBenefit = j['schemeBenefit'] is Map
        ? Map<String, dynamic>.from(j['schemeBenefit'] as Map)
        : const <String, dynamic>{};

    DateTime? parseDate(dynamic v) =>
        v == null ? null : DateTime.tryParse(v.toString())?.toLocal();

    return PobOrder(
      allowedActions: (j['allowedActions'] as List? ?? const [])
          .map((v) => v.toString())
          .toList(),
      customerType: j['customerType']?.toString() ?? 'chemist',
      customLines: (j['customLines'] as List? ?? [])
          .whereType<Map>()
          .map((v) => Map<String, dynamic>.from(v))
          .toList(),
      documentAvailable: j['documentAvailable'] == true,
      stockistPhone: stockist?['phone']?.toString(),
      id: j['id'].toString(),
      orderNumber: (j['orderNumber'] ??
              'SO-${j['id'].toString().substring(j['id'].toString().length > 8 ? j['id'].toString().length - 8 : 0).toUpperCase()}')
          .toString(),
      chemistId: (j['customerId'] ?? j['chemistId'] ?? chemist?['id'] ?? '')
          .toString(),
      chemistName:
          (j['chemistName'] ?? chemist?['name'] ?? 'Chemist').toString(),
      chemistCity: chemist?['city']?.toString(),
      chemistTier: chemist?['tier']?.toString(),
      status: (j['status'] ?? 'draft').toString(),
      // `orderDate` is the business date; `date` never existed on this
      // endpoint, so this silently fell back to the creation timestamp.
      orderDate: parseDate(j['orderDate']) ??
          parseDate(j['createdAt']) ??
          DateTime.now(),
      deliveryDate: parseDate(j['deliveryDate']),
      items: (j['items'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => PobLineItem.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
      stockistId: (j['stockistId'] ?? stockist?['id'])?.toString(),
      stockistName: (j['stockistName'] ?? stockist?['name'])?.toString(),
      schemeId: (j['schemeId'] ?? scheme?['id'])?.toString(),
      schemeName: scheme?['name']?.toString(),
      schemeVersion: (j['schemeVersion'] as num?)?.toInt(),
      schemePayableSavings:
          (schemeBenefit['payableSavings'] as num?)?.toDouble() ?? 0,
      schemeFreeGoodsValue:
          (schemeBenefit['freeGoodsValue'] as num?)?.toDouble() ?? 0,
      notes: j['notes']?.toString(),
      invoiceNo: j['invoiceNo']?.toString(),
      cancelReason: j['cancelReason']?.toString(),
      repName: j['repName']?.toString(),
      totalValue: (j['totalValue'] as num?)?.toDouble(),
      totalGst: (j['totalGst'] as num?)?.toDouble(),
      chemistPhone: (j['chemistPhone'] ?? chemist?['phone'])?.toString(),
      lastSharedAt: parseDate(j['lastSharedAt']),
      lastSharedStatus: j['lastSharedStatus']?.toString(),
      lastSharedVia: j['lastSharedVia']?.toString(),
      needsShare: j['needsShare'] == true,
    );
  }
}

/// Every status the API's `SecondaryOrderStatus` enum defines.
///
/// The screen used to offer four tabs (All/Draft/Booked/Delivered), so an
/// order in any other state was invisible outside "All".
const pobStatuses = <String>[
  'draft',
  'submitted',
  'booked',
  'invoiced',
  'billed',
  'dispatched',
  'in_transit',
  'delivered',
  'returned',
  'cancelled',
];

/// The single forward move offered for a status, mirroring web's `STATUS_NEXT`.
/// Every one of these is permitted by the API's own status machine.
const pobNextStatus = <String, String>{
  'draft': 'booked',
  'submitted': 'booked',
};

/// Statuses web still offers a cancel action on.
const pobCancellable = <String>['draft', 'booked', 'invoiced'];

/// One page of secondary orders, carrying the totals the server already
/// computes.
///
/// The screen used to fetch a hard-capped 50 rows and then filter them in Dart
/// across ten status tabs — so an order past the cap was invisible in every
/// tab, "All" included, and no count on the screen described more than those
/// 50. Paging has to be real for any of those numbers to mean anything.
class PobPage {
  const PobPage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
  });

  final List<PobOrder> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;

  factory PobPage.fromJson(Map<String, dynamic> j) {
    final raw = j['items'] ?? j['data'];
    return PobPage(
      items: raw is List
          ? raw
              .whereType<Map>()
              .map((row) => PobOrder.fromJson(Map<String, dynamic>.from(row)))
              .toList()
          : const [],
      page: (j['page'] as num?)?.toInt() ?? 1,
      total: (j['total'] as num?)?.toInt() ?? 0,
      totalPages: (j['totalPages'] as num?)?.toInt() ?? 1,
    );
  }
}

/// The header figures, scoped by the API exactly as the list is.
class PobSummary {
  const PobSummary({
    required this.totalOrders,
    required this.monthOrders,
    required this.totalMonthValue,
    required this.totalValue,
    required this.pendingBooking,
    required this.statusCount,
    required this.statusValue,
  });

  final int totalOrders;
  final int monthOrders;
  final double totalMonthValue;
  final double totalValue;
  final int pendingBooking;
  final Map<String, int> statusCount;
  final Map<String, double> statusValue;

  int countOf(String status) => statusCount[status] ?? 0;
  double valueOf(String status) => statusValue[status] ?? 0;

  factory PobSummary.fromJson(Map<String, dynamic> j) {
    Map<String, int> counts(dynamic v) => v is Map
        ? {
            for (final e in v.entries)
              e.key.toString(): (e.value as num?)?.toInt() ?? 0
          }
        : const {};
    Map<String, double> values(dynamic v) => v is Map
        ? {
            for (final e in v.entries)
              e.key.toString(): (e.value as num?)?.toDouble() ?? 0
          }
        : const {};
    return PobSummary(
      totalOrders: (j['totalOrders'] as num?)?.toInt() ?? 0,
      monthOrders: (j['monthOrders'] as num?)?.toInt() ?? 0,
      totalMonthValue: (j['totalMonthValue'] as num?)?.toDouble() ?? 0,
      totalValue: (j['totalValue'] as num?)?.toDouble() ?? 0,
      pendingBooking: (j['pendingBooking'] as num?)?.toInt() ?? 0,
      statusCount: counts(j['statusBreakdown']),
      statusValue: values(j['statusValue']),
    );
  }
}

/// Everything narrowing the list, in one value.
///
/// A record-like class rather than loose arguments because it is the provider
/// key: equality decides whether changing a filter refetches, so every field
/// that narrows the query has to take part in `==` and `hashCode`. A field
/// left out of those is a filter that silently does nothing.
class PobFilters {
  const PobFilters({
    this.customerType,
    this.status,
    this.chemistId,
    this.stockistId,
    this.repId,
    this.from,
    this.to,
    this.q,
    this.needsShare = false,
    this.page = 1,
  });

  final String? status;
  final String? customerType;
  final String? chemistId;
  final String? stockistId;
  final String? repId;
  final DateTime? from;
  final DateTime? to;
  final String? q;
  final bool needsShare;
  final int page;

  bool get isEmpty =>
      customerType == null &&
      status == null &&
      chemistId == null &&
      stockistId == null &&
      repId == null &&
      from == null &&
      to == null &&
      (q == null || q!.isEmpty) &&
      !needsShare;

  /// Nullable fields take a closure so "leave unchanged" and "set to null" are
  /// distinguishable — passing `null` directly can only mean the former.
  PobFilters copyWith({
    String? Function()? customerType,
    String? Function()? status,
    String? Function()? chemistId,
    String? Function()? stockistId,
    String? Function()? repId,
    DateTime? Function()? from,
    DateTime? Function()? to,
    String? Function()? q,
    bool? needsShare,
    int? page,
  }) =>
      PobFilters(
        customerType: customerType == null ? this.customerType : customerType(),
        status: status == null ? this.status : status(),
        chemistId: chemistId == null ? this.chemistId : chemistId(),
        stockistId: stockistId == null ? this.stockistId : stockistId(),
        repId: repId == null ? this.repId : repId(),
        from: from == null ? this.from : from(),
        to: to == null ? this.to : to(),
        q: q == null ? this.q : q(),
        needsShare: needsShare ?? this.needsShare,
        page: page ?? this.page,
      );

  @override
  bool operator ==(Object other) =>
      other is PobFilters &&
      other.customerType == customerType &&
      other.status == status &&
      other.chemistId == chemistId &&
      other.stockistId == stockistId &&
      other.repId == repId &&
      other.from == from &&
      other.to == to &&
      other.q == q &&
      other.needsShare == needsShare &&
      other.page == page;

  @override
  int get hashCode => Object.hash(customerType, status, chemistId, stockistId,
      repId, from, to, q, needsShare, page);
}

class PobApi {
  PobApi(this._dio, [this._draftWriter]);
  final OrderDraftWriter? _draftWriter;
  final Dio _dio;

  Future<PobPage> list(PobFilters filters, {int limit = 20}) async {
    String? day(DateTime? d) =>
        d == null ? null : DateTime(d.year, d.month, d.day).toIso8601String();

    final r = await _dio.get<dynamic>('/secondary-orders', queryParameters: {
      if (filters.customerType != null) 'customerType': filters.customerType,
      if (filters.status != null) 'status': filters.status,
      if (filters.chemistId != null) 'chemistId': filters.chemistId,
      if (filters.stockistId != null) 'stockistId': filters.stockistId,
      if (filters.repId != null) 'repId': filters.repId,
      if (filters.from != null) 'from': day(filters.from),
      if (filters.to != null) 'to': day(filters.to),
      if (filters.q != null && filters.q!.isNotEmpty) 'q': filters.q,
      if (filters.needsShare) 'needsShare': true,
      'page': filters.page,
      'limit': limit,
    });
    if (r.data is Map)
      return PobPage.fromJson(Map<String, dynamic>.from(r.data as Map));
    return const PobPage(items: [], page: 1, total: 0, totalPages: 1);
  }

  Future<PobSummary> summary() async {
    final r = await _dio.get<dynamic>('/secondary-orders/summary');
    if (r.data is Map)
      return PobSummary.fromJson(Map<String, dynamic>.from(r.data as Map));
    return const PobSummary(
      totalOrders: 0,
      monthOrders: 0,
      totalMonthValue: 0,
      totalValue: 0,
      pendingBooking: 0,
      statusCount: {},
      statusValue: {},
    );
  }

  /// Everything still owed a status update, across pages.
  ///
  /// Capped, because one tap that opens a hundred WhatsApp chats is not a
  /// feature. `truncated` lets the caller say so rather than stopping quietly
  /// and letting the rep believe the run was complete.
  Future<({List<PobOrder> orders, bool truncated})> pendingShare(
    PobFilters filters, {
    int cap = 200,
  }) async {
    final collected = <PobOrder>[];
    var page = 1;
    var truncated = false;
    while (true) {
      final result = await list(
        filters.copyWith(needsShare: true, page: page),
        limit: 100,
      );
      collected.addAll(result.items);
      if (collected.length >= cap) {
        truncated = result.page < result.totalPages || collected.length > cap;
        return (orders: collected.take(cap).toList(), truncated: truncated);
      }
      if (page >= result.totalPages || result.items.isEmpty) break;
      page++;
    }
    return (orders: collected, truncated: truncated);
  }

  /// Records that the chemist was told — only after the rep confirms sending.
  Future<bool> markShared(String id) async {
    final r = await _dio.post<dynamic>('/secondary-orders/$id/mark-shared');
    return (r.statusCode ?? 0) < 300;
  }

  Future<PobOrder?> getById(String id) async {
    final r = await _dio.get<dynamic>('/secondary-orders/$id');
    if (r.statusCode == 200 && r.data is Map) {
      return PobOrder.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<PobOrder?> create({
    String? replacesOrderId,
    String? sourceVisitId,
    required String chemistId,
    String customerType = 'chemist',
    List<Map<String, dynamic>> customLines = const [],
    required List<PobLineItem> items,
    String? stockistId,
    String schemeMode = 'best',
    String? schemeId,
    String? notes,
    DateTime? orderDate,
    DateTime? deliveryDate,
  }) {
    return _write(
      path: '/secondary-orders',
      replacesOrderId: replacesOrderId,
      sourceVisitId: sourceVisitId,
      isCreate: true,
      chemistId: chemistId,
      customerType: customerType,
      customLines: customLines,
      items: items,
      stockistId: stockistId,
      schemeMode: schemeMode,
      schemeId: schemeId,
      notes: notes,
      orderDate: orderDate,
      deliveryDate: deliveryDate,
    );
  }

  /// Amend a draft.
  ///
  /// `PATCH /secondary-orders/:id` validates with the *same* schema as create,
  /// so `chemistId` and a non-empty `items` are mandatory. This used to send
  /// `{notes}` alone, which the API rejected with a 400 every time — the
  /// "Edit notes" action could never have worked.
  Future<PobOrder?> update(
    String id, {
    required String chemistId,
    String customerType = 'chemist',
    List<Map<String, dynamic>> customLines = const [],
    required List<PobLineItem> items,
    String? stockistId,
    String schemeMode = 'best',
    String? schemeId,
    String? notes,
    DateTime? orderDate,
    DateTime? deliveryDate,
  }) {
    return _write(
      path: '/secondary-orders/$id',
      isCreate: false,
      chemistId: chemistId,
      customerType: customerType,
      customLines: customLines,
      items: items,
      stockistId: stockistId,
      schemeMode: schemeMode,
      schemeId: schemeId,
      notes: notes,
      orderDate: orderDate,
      deliveryDate: deliveryDate,
    );
  }

  Future<PobOrder?> _write({
    String? replacesOrderId,
    String? sourceVisitId,
    required String path,
    required bool isCreate,
    required String chemistId,
    String customerType = 'chemist',
    List<Map<String, dynamic>> customLines = const [],
    required List<PobLineItem> items,
    String? stockistId,
    String schemeMode = 'best',
    String? schemeId,
    String? notes,
    DateTime? orderDate,
    DateTime? deliveryDate,
  }) async {
    final data = <String, dynamic>{
      if (replacesOrderId != null) 'replacesOrderId': replacesOrderId,
      if (sourceVisitId != null && sourceVisitId.isNotEmpty)
        'sourceVisitId': sourceVisitId,
      'customerId': chemistId,
      'customerType': customerType,
      'customLines': customLines,
      'items': items.map((i) => i.toJson()).toList(),
      if (stockistId != null && stockistId.isNotEmpty) 'stockistId': stockistId,
      'schemeMode': schemeMode,
      if (schemeMode == 'specific' && schemeId != null && schemeId.isNotEmpty) 'schemeId': schemeId,
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      if (orderDate != null) 'orderDate': orderDate.toIso8601String(),
      if (deliveryDate != null) 'deliveryDate': deliveryDate.toIso8601String(),
    };
    final r = _draftWriter != null
        ? await _draftWriter.save(path, data, create: isCreate)
        : isCreate
            ? await _dio.post<dynamic>(path, data: data)
            : await _dio.patch<dynamic>(path, data: data);
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return PobOrder.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Advance the workflow. `cancelReason` is required by the API when moving
  /// to `cancelled`, and `invoiceNo` is accepted when billing.
  /// Advance an order. [otp] is the code the chemist read back, when the tenant
  /// requires one to leave draft — see `orders_api.dart` for why errors here are
  /// left to propagate.
  Future<bool> updateStatus(
    String id,
    String status, {
    String? cancelReason,
    String? invoiceNo,
    String? notes,
    String? otp,
  }) async {
    final r = await _dio.patch<dynamic>('/secondary-orders/$id/status', data: {
      'status': status,
      if (cancelReason != null && cancelReason.isNotEmpty)
        'cancelReason': cancelReason,
      if (invoiceNo != null && invoiceNo.isNotEmpty) 'invoiceNo': invoiceNo,
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      if (otp != null && otp.isNotEmpty) 'otp': otp,
    });
    return (r.statusCode ?? 0) < 300;
  }

  /// Hard-delete a draft. Distinct from cancelling: cancelling keeps the record
  /// with a reason, which is what the workflow expects for a booked order.
  Future<bool> delete(String id) async {
    final r = await _dio.delete<dynamic>('/secondary-orders/$id');
    return (r.statusCode ?? 0) < 300;
  }
}

final pobApiProvider = Provider<PobApi>((ref) =>
    PobApi(ref.watch(apiClientProvider), ref.watch(orderDraftWriterProvider)));

/// Keyed on the filters, so changing one refetches from the server rather than
/// re-filtering a page that was already fetched.
final pobListProvider = FutureProvider.family<PobPage, PobFilters>(
  (ref, filters) => ref.watch(pobApiProvider).list(filters),
);

final pobSummaryProvider = FutureProvider<PobSummary>(
  (ref) => ref.watch(pobApiProvider).summary(),
);

final pobDetailProvider = FutureProvider.family<PobOrder?, String>(
  (ref, id) => ref.watch(pobApiProvider).getById(id),
);
