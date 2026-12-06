import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import '../models/product_units.dart';
import 'order_draft_writer.dart';
import 'json_num.dart';

/// The five statuses web's Orders page actually surfaces.
///
/// The API's `OrderStatus` enum has eight values (draft, submitted, confirmed,
/// billed, dispatched, in_transit, delivered, cancelled) and its status
/// machine allows every one of them, but web deliberately only exposes these
/// five as buttons/tabs — `NEXT_STATUS` skips submitted/billed/in_transit as
/// intermediate stops the machine still permits jumping over (draft →
/// confirmed, confirmed → dispatched, dispatched → delivered are each direct,
/// valid transitions). Mobile mirrors that same simplification rather than the
/// full enum, since "match web" here means matching web's own scope — unlike
/// secondary orders, where mobile's 4 tabs were a regression against web's own
/// 7.
enum OrderStatus {
  draft('draft', 'Draft'),
  submitted('submitted', 'Submitted'),
  confirmed('confirmed', 'Confirmed'),
  billed('billed', 'Billed'),
  dispatched('dispatched', 'Dispatched'),
  inTransit('in_transit', 'In transit'),
  delivered('delivered', 'Delivered'),
  cancelled('cancelled', 'Cancelled');

  const OrderStatus(this.wire, this.label);
  final String wire;
  final String label;

  static OrderStatus fromWire(String? value) => OrderStatus.values.firstWhere(
        (s) => s.wire == value,
        orElse: () => OrderStatus.draft,
      );
}

/// Matches web's `NEXT_STATUS`. Terminal states (delivered, cancelled) and
/// intermediate ones outside this simplified set map to nothing.
const orderNextStatus = <OrderStatus, OrderStatus>{
  OrderStatus.draft: OrderStatus.confirmed,
};

enum PaymentStatus {
  unpaid('Unpaid'),
  partial('Partial'),
  paid('Paid');

  const PaymentStatus(this.label);
  final String label;
}

enum PaymentMode {
  cash('cash', 'Cash'),
  cheque('cheque', 'Cheque'),
  dd('dd', 'DD'),
  rtgs('rtgs', 'RTGS'),
  neft('neft', 'NEFT'),
  upi('upi', 'UPI'),
  creditNote('credit_note', 'Credit Note');

  const PaymentMode(this.wire, this.label);
  final String wire;
  final String label;

  /// Web asks for a reference number on every mode except cash — a cash
  /// payment has nothing to reference.
  bool get needsReference => this != PaymentMode.cash;

  static PaymentMode fromWire(String? value) => PaymentMode.values.firstWhere(
        (m) => m.wire == value,
        orElse: () => PaymentMode.cash,
      );
}

class OrderLineItem {
  const OrderLineItem({
    this.units = const ProductUnits(),
    required this.productId,
    required this.productName,
    required this.quantity,
    required this.unitPrice,
    this.productCategory,
    this.freeQty = 0,
    this.discount = 0,
    this.schemeDiscount = 0,
    this.gstPercent,
    this.cgst,
    this.sgst,
  });

  final String productId;
  final ProductUnits units;
  final String productName;
  final String? productCategory;
  final int quantity;
  final double unitPrice;
  final int freeQty;
  final double discount;
  final double schemeDiscount;
  final double? gstPercent;
  final double? cgst;
  final double? sgst;

  /// Pre-GST line value, matching the API's `quantity * unitPrice * (1 -
  /// discount/100)`.
  double get lineTotal =>
      quantity * unitPrice * (1 - (discount + schemeDiscount) / 100);

  static double _num(dynamic v) => (v as num?)?.toDouble() ?? 0;
  static double? _numOrNull(dynamic v) => (v as num?)?.toDouble();

  factory OrderLineItem.fromJson(Map<String, dynamic> j) {
    final product = j['product'] as Map<String, dynamic>?;
    return OrderLineItem(
      units:ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
      productId: (j['productId'] ?? product?['id'] ?? '').toString(),
      productName: (product?['name'] ?? 'Product').toString(),
      productCategory: product?['category']?.toString(),
      quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      unitPrice: _num(j['unitPrice']),
      freeQty: (j['freeQty'] as num?)?.toInt() ?? 0,
      discount: _num(j['discount']),
      schemeDiscount: _num(j['schemeDiscount']),
      gstPercent: _numOrNull(j['gstPercent']),
      cgst: _numOrNull(j['cgst']),
      sgst: _numOrNull(j['sgst']),
    );
  }

  /// `OrderItemInput` on the API — server-computed fields (pts, gstPercent,
  /// cgst, sgst) are derived from the product and rejected if echoed back.
  Map<String, dynamic> toJson() => {
        'productId': productId,
        'unitVersion':units.version,
        'unitSnapshot':units.toJson(),
        'quantity': quantity,
        'freeQty': freeQty,
        'unitPrice': unitPrice,
        'discount': discount,
      };
}

class OrderPaymentEntry {
  const OrderPaymentEntry({
    required this.id,
    required this.amount,
    required this.appliedAmount,
    required this.creditAmount,
    required this.source,
    required this.mode,
    required this.collectionDate,
    this.reference,
    this.proofAvailable = false,
  });

  final String id;
  final double amount;
  final double appliedAmount;
  final double creditAmount;
  final String source;
  final PaymentMode mode;
  final DateTime collectionDate;
  final String? reference;
  final bool proofAvailable;

  factory OrderPaymentEntry.fromJson(Map<String, dynamic> json) =>
      OrderPaymentEntry(
        id: json['id']?.toString() ?? '',
        amount: jsonDoubleOrNull(json['amount']) ?? 0,
        appliedAmount: jsonDoubleOrNull(json['appliedAmount']) ??
            jsonDoubleOrNull(json['amount']) ??
            0,
        creditAmount: jsonDoubleOrNull(json['creditAmount']) ?? 0,
        source: json['source']?.toString() ?? 'collection',
        mode: PaymentMode.fromWire(json['mode']?.toString()),
        collectionDate:
            DateTime.tryParse(json['collectionDate']?.toString() ?? '')
                    ?.toLocal() ??
                DateTime.fromMillisecondsSinceEpoch(0),
        reference: json['reference']?.toString(),
        proofAvailable: json['proofAvailable'] == true,
      );
}

class Order {
  const Order({
    required this.id,
    required this.orderNumber,
    this.version = 0,
    required this.stockistId,
    required this.stockistName,
    required this.status,
    required this.orderDate,
    required this.items,
    this.stockistCity,
    this.stockistPhone,
    this.lastSharedAt,
    this.lastSharedStatus,
    this.lastSharedVia,
    this.needsShare = false,
    this.deliveryDate,
    this.invoiceNo,
    this.notes,
    this.cancelReason,
    this.repName,
    this.taxableValue,
    this.totalGst,
    this.totalValueWithGst,
    this.paidAmount = 0,
    this.stockistCreditBalance = 0,
    this.payments = const [],
    this.paymentMode,
    this.paymentDate,
    this.paymentRef,
    this.sourceVisitId,
    this.reservationExpiresAt,
    this.schemeId,
    this.schemeVersion,
    this.schemeName,
    this.schemePayableSavings = 0,
    this.schemeFreeGoodsValue = 0,
    this.approvalStatus = 'draft',
    this.fulfilmentStatus = 'not_ready',
    this.workflowPhase,
    this.workflowStage,
    this.workflowHolderName,
    this.workflowReason,
    this.allowedActions = const [],
    double? totalValue,
  }) : _totalValue = totalValue;

  final String id;
  final String orderNumber;
  final int version;
  final String stockistId;
  final String stockistName;
  final String? stockistCity;

  /// Where a share is sent. Null means the stockist has no number on
  /// file, which is worth showing on the card rather than discovering at
  /// the moment of trying to share.
  final String? stockistPhone;

  /// When the customer was last told, and the status they were told.
  final DateTime? lastSharedAt;
  final OrderStatus? lastSharedStatus;

  /// `manual` (the rep sent it) or `auto` (the WhatsApp API did).
  final String? lastSharedVia;

  /// The server's answer to "does the customer know the current status?".
  /// Derived there so both clients ask it the same way.
  final bool needsShare;
  final OrderStatus status;
  final DateTime orderDate;
  final DateTime? deliveryDate;
  final List<OrderLineItem> items;
  final String? invoiceNo;
  final String? notes;
  final String? cancelReason;
  final String? repName;
  final double? taxableValue;
  final double? totalGst;
  final double? totalValueWithGst;
  final double paidAmount;
  final double stockistCreditBalance;
  final List<OrderPaymentEntry> payments;
  final PaymentMode? paymentMode;
  final DateTime? paymentDate;
  final String? paymentRef;
  final String? sourceVisitId;
  final DateTime? reservationExpiresAt;
  final String? schemeId;
  final int? schemeVersion;
  final String? schemeName;
  final double schemePayableSavings;
  final double schemeFreeGoodsValue;
  final String approvalStatus;
  final String fulfilmentStatus;
  final String? workflowPhase;
  final String? workflowStage;
  final String? workflowHolderName;
  final String? workflowReason;
  final List<String> allowedActions;
  final double? _totalValue;

  /// Pre-GST total. Falls back to summing lines for a locally-built draft.
  double get totalValue =>
      _totalValue ?? items.fold(0, (s, i) => s + i.lineTotal);

  /// What is actually owed — the figure every screen should show, matching
  /// web's `order.totalValueWithGst ?? order.totalValue`.
  double get grandTotal => totalValueWithGst ?? totalValue;

  double get outstanding => (grandTotal - paidAmount).clamp(0, double.infinity);

  PaymentStatus get paymentStatus {
    if (paidAmount <= 0) return PaymentStatus.unpaid;
    if (paidAmount >= grandTotal - 0.01) return PaymentStatus.paid;
    return PaymentStatus.partial;
  }

  /// Shareable at all. A draft has nothing to tell a customer about, and
  /// without a number there is nowhere to send it.
  bool get canShare => !isDraft && (stockistPhone ?? '').isNotEmpty;

  /// Owed an update: the customer does not know the current status, and
  /// there is something to say.
  bool get awaitingShare => needsShare && !isDraft;

  bool get isDraft => status == OrderStatus.draft;
  bool get isCancellable =>
      status != OrderStatus.delivered && status != OrderStatus.cancelled;
  String get workflowLabel {
    if (approvalStatus == 'pending')
      return 'Waiting for order confirmation approval';
    if (approvalStatus == 'admin_resolution')
      return 'Admin resolution required';
    if (approvalStatus == 'returned') return 'Returned for changes';
    if (approvalStatus == 'rejected') return 'Rejected';
    if (approvalStatus == 'approved') {
      return switch (fulfilmentStatus) {
        'waiting_for_stock' => 'Approved · Waiting for warehouse',
        'allocated' => 'Approved · Stock allocated',
        'partially_dispatched' => 'Partially dispatched',
        'dispatched' => 'Dispatched',
        'in_transit' => 'In transit',
        'partially_delivered' => 'Partially delivered',
        'delivered' => 'Delivered',
        'discrepancy' => 'Delivery discrepancy',
        _ => 'Approved · Awaiting warehouse',
      };
    }
    return status.label;
  }

  factory Order.fromJson(Map<String, dynamic> j) {
    final stockist = j['stockist'] as Map<String, dynamic>?;
    final workflow = j['workflow'] is Map
        ? Map<String, dynamic>.from(j['workflow'] as Map)
        : const <String, dynamic>{};
    final holder = workflow['holder'] is Map
        ? Map<String, dynamic>.from(workflow['holder'] as Map)
        : const <String, dynamic>{};
    final schemeBenefit = j['schemeBenefit'] is Map
        ? Map<String, dynamic>.from(j['schemeBenefit'] as Map)
        : const <String, dynamic>{};
    DateTime? date(dynamic v) =>
        v == null ? null : DateTime.tryParse(v.toString())?.toLocal();

    return Order(
      id: j['id'].toString(),
      orderNumber: (j['orderNumber'] ??
              'ORD-${j['id'].toString().substring(j['id'].toString().length > 8 ? j['id'].toString().length - 8 : 0).toUpperCase()}')
          .toString(),
      version: (j['version'] as num?)?.toInt() ?? 0,
      stockistId: (j['stockistId'] ?? stockist?['id'] ?? '').toString(),
      stockistName: (stockist?['name'] ?? 'Stockist').toString(),
      stockistCity: stockist?['city']?.toString(),
      // `phone2` is the fallback the stockist record already carries.
      stockistPhone: (stockist?['phone'] ?? stockist?['phone2'])?.toString(),
      lastSharedAt: date(j['lastSharedAt']),
      lastSharedStatus: j['lastSharedStatus'] == null
          ? null
          : OrderStatus.fromWire(j['lastSharedStatus'].toString()),
      lastSharedVia: j['lastSharedVia']?.toString(),
      // Defaults to false against an API that predates the field, so an
      // older server does not light up every card as needing a share.
      needsShare: j['needsShare'] == true,
      status: OrderStatus.fromWire(j['status']?.toString()),
      orderDate: date(j['orderDate']) ?? DateTime.now(),
      deliveryDate: date(j['deliveryDate']),
      items: (j['items'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => OrderLineItem.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
      invoiceNo: j['invoiceNo']?.toString(),
      notes: j['notes']?.toString(),
      cancelReason: j['cancelReason']?.toString(),
      repName: j['repName']?.toString(),
      totalValue: (j['totalValue'] as num?)?.toDouble(),
      taxableValue: (j['taxableValue'] as num?)?.toDouble(),
      totalGst: (j['totalGst'] as num?)?.toDouble(),
      totalValueWithGst: (j['totalValueWithGst'] as num?)?.toDouble(),
      paidAmount: (j['paidAmount'] as num?)?.toDouble() ?? 0,
      stockistCreditBalance: (j['stockistCreditBalance'] as num?)?.toDouble() ??
          (stockist?['creditBalance'] as num?)?.toDouble() ??
          0,
      payments: (j['payments'] as List? ?? const [])
          .whereType<Map>()
          .map((payment) =>
              OrderPaymentEntry.fromJson(Map<String, dynamic>.from(payment)))
          .toList(),
      paymentMode: j['paymentMode'] == null
          ? null
          : PaymentMode.fromWire(j['paymentMode'].toString()),
      paymentDate: date(j['paymentDate']),
      paymentRef: j['paymentRef']?.toString(),
      sourceVisitId: j['sourceVisitId']?.toString(),
      reservationExpiresAt: date(j['reservationExpiresAt']),
      schemeId: j['schemeId']?.toString(),
      schemeVersion: (j['schemeVersion'] as num?)?.toInt(),
      schemeName: (j['scheme'] as Map?)?['name']?.toString(),
      schemePayableSavings:
          (schemeBenefit['payableSavings'] as num?)?.toDouble() ?? 0,
      schemeFreeGoodsValue:
          (schemeBenefit['freeGoodsValue'] as num?)?.toDouble() ?? 0,
      approvalStatus: j['approvalStatus']?.toString() ?? 'draft',
      fulfilmentStatus: j['fulfilmentStatus']?.toString() ?? 'not_ready',
      workflowPhase: workflow['phase']?.toString(),
      workflowStage: workflow['stage']?.toString(),
      workflowHolderName: holder['name']?.toString(),
      workflowReason: workflow['reason']?.toString(),
      allowedActions: (j['allowedActions'] as List? ?? const [])
          .map((action) => action.toString())
          .toList(),
    );
  }
}

class OrderStatusCount {
  const OrderStatusCount(
      {required this.status, required this.count, required this.value});
  final OrderStatus status;
  final int count;
  final double value;
}

class OrderSummary {
  const OrderSummary({
    required this.totalOrders,
    required this.monthOrders,
    required this.totalValue,
    required this.totalOutstanding,
    required this.statusBreakdown,
  });

  final int totalOrders;
  final int monthOrders;
  final double totalValue;
  final double totalOutstanding;
  final List<OrderStatusCount> statusBreakdown;

  factory OrderSummary.fromJson(Map<String, dynamic> j) => OrderSummary(
        totalOrders: (j['totalOrders'] as num?)?.toInt() ?? 0,
        monthOrders: (j['monthOrders'] as num?)?.toInt() ?? 0,
        totalValue: (j['totalValue'] as num?)?.toDouble() ?? 0,
        totalOutstanding: (j['totalOutstanding'] as num?)?.toDouble() ?? 0,
        statusBreakdown: (j['statusBreakdown'] as List? ?? const [])
            .whereType<Map>()
            .map((row) => OrderStatusCount(
                  status: OrderStatus.fromWire(row['status']?.toString()),
                  count: (row['count'] as num?)?.toInt() ?? 0,
                  value: (row['value'] as num?)?.toDouble() ?? 0,
                ))
            .toList(),
      );
}

class OrderPage {
  const OrderPage(
      {required this.items, required this.total, required this.totalPages});
  final List<Order> items;
  final int total;
  final int totalPages;
}

class OrdersApi {
  OrdersApi(this._dio, [this._draftWriter]);
  final OrderDraftWriter? _draftWriter;
  final Dio _dio;

  static String _dateOnly(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  /// Records that the customer was told where their order stands.
  ///
  /// Called after the rep confirms they sent the message, never on opening the
  /// share sheet: a deep link reports only that WhatsApp opened, so marking on
  /// open would log messages that were never sent.
  Future<Order> markShared(String id) async {
    final r = await _dio.post<dynamic>('/orders/$id/mark-shared');
    return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Every order still owed a status update, across pages.
  ///
  /// The catch-up run used to see only the page on screen, so a rep with four
  /// pages of orders would "update all" and leave three pages untouched with no
  /// indication anything had been missed.
  ///
  /// Capped rather than unbounded: this exists to fire messages, and a single
  /// tap that walks ten thousand rows to open a hundred WhatsApp chats is not a
  /// feature. The cap is returned alongside so the caller can say plainly that
  /// more remain rather than pretending the run was complete.
  Future<({List<Order> orders, bool truncated})> pendingShare({
    OrderStatus? status,
    String? stockistId,
    String? repId,
    DateTime? from,
    DateTime? to,
    String? q,
    int maxOrders = 200,
  }) async {
    const perPage = 100;
    final collected = <Order>[];
    var page = 1;
    var totalPages = 1;

    while (page <= totalPages && collected.length < maxOrders) {
      final result = await list(
        status: status,
        stockistId: stockistId,
        repId: repId,
        from: from,
        to: to,
        q: q,
        needsShare: true,
        page: page,
        limit: perPage,
      );
      collected.addAll(result.items);
      totalPages = result.totalPages;
      page++;
    }

    final truncated = collected.length > maxOrders;
    return (
      orders: truncated ? collected.sublist(0, maxOrders) : collected,
      truncated: truncated || page <= totalPages,
    );
  }

  Future<OrderPage> list({
    OrderStatus? status,
    String? stockistId,
    String? repId,
    DateTime? from,
    DateTime? to,
    String? q,
    bool needsShare = false,
    PaymentStatus? paymentStatus,
    int page = 1,
    int limit = 50,
  }) async {
    final r = await _dio.get<dynamic>('/orders', queryParameters: {
      if (needsShare) 'needsShare': true,
      if (paymentStatus != null) 'paymentStatus': paymentStatus.name,
      if (status != null) 'status': status.wire,
      if (stockistId != null && stockistId.isNotEmpty) 'stockistId': stockistId,
      if (repId != null && repId.isNotEmpty) 'repId': repId,
      if (from != null) 'from': _dateOnly(from),
      if (to != null) 'to': _dateOnly(to),
      if (q != null && q.isNotEmpty) 'q': q,
      'page': page,
      'limit': limit,
    });
    final data = r.data;
    if (data is! Map)
      return const OrderPage(items: [], total: 0, totalPages: 1);
    final raw = data['items'];
    return OrderPage(
      items: raw is List
          ? raw
              .whereType<Map>()
              .map((row) => Order.fromJson(Map<String, dynamic>.from(row)))
              .toList()
          : const [],
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }

  Future<OrderSummary> summary() async {
    final r = await _dio.get<dynamic>('/orders/summary');
    if (r.data is Map)
      return OrderSummary.fromJson(Map<String, dynamic>.from(r.data as Map));
    return const OrderSummary(
        totalOrders: 0,
        monthOrders: 0,
        totalValue: 0,
        totalOutstanding: 0,
        statusBreakdown: []);
  }

  Future<Order?> byId(String id) async {
    final r = await _dio.get<dynamic>('/orders/$id');
    if (r.data is! Map) return null;
    return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Renews an active draft hold or atomically releases and rebuilds an
  /// expired one from the currently usable FEFO batches.
  Future<Order> refreshDraftReservation(Order order) async {
    final r = await _dio
        .post<dynamic>('/orders/${order.id}/reservations/refresh', data: {
      'version': order.version,
      'mutationId':
          'draft-refresh:${order.id}:${DateTime.now().microsecondsSinceEpoch}',
    });
    return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  Future<Order?> create({
    required String stockistId,
    required List<OrderLineItem> items,
    String? sourceVisitId,
    DateTime? orderDate,
    String? notes,
    String schemeMode = 'best',
    String? schemeId,
  }) async {
    final data = <String, dynamic>{
      'stockistId': stockistId,
      'items': items.map((i) => i.toJson()).toList(),
      if (sourceVisitId != null && sourceVisitId.isNotEmpty)
        'sourceVisitId': sourceVisitId,
      if (orderDate != null) 'orderDate': orderDate.toIso8601String(),
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      'schemeMode': schemeMode,
      if (schemeMode == 'specific' && schemeId != null && schemeId.isNotEmpty) 'schemeId': schemeId,
    };
    final r = _draftWriter == null
        ? await _dio.post<dynamic>('/orders', data: data)
        : await _draftWriter.save('/orders', data, create: true);
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Amend a draft's lines. `PATCH /:id` — draft-only, enforced server-side.
  Future<Order?> update(
    String id, {
    required List<OrderLineItem> items,
    DateTime? orderDate,
    String? notes,
    String schemeMode = 'best',
    String? schemeId,
  }) async {
    final data = <String, dynamic>{
      'items': items.map((i) => i.toJson()).toList(),
      if (orderDate != null) 'orderDate': orderDate.toIso8601String(),
      if (notes != null) 'notes': notes,
      'schemeMode': schemeMode,
      if (schemeMode == 'specific' && schemeId != null && schemeId.isNotEmpty) 'schemeId': schemeId,
    };
    final r = _draftWriter == null
        ? await _dio.patch<dynamic>('/orders/$id', data: data)
        : await _draftWriter.save('/orders/$id', data, create: false);
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Advance an order.
  ///
  /// [otp] is the code the customer read back, required by the server when the
  /// tenant gates orders leaving draft. Errors are deliberately *not* swallowed
  /// into a false here: a 428 asking for that code has to reach the caller so the
  /// confirmation sheet can open, and a 422 rejecting one has to carry the
  /// server's message and attempt count.
  Future<bool> updateStatus(
    String id,
    OrderStatus status, {
    String? invoiceNo,
    String? cancelReason,
    String? notes,
    String? otp,
  }) async {
    final r = await _dio.patch<dynamic>('/orders/$id/status', data: {
      'status': status.wire,
      if (invoiceNo != null && invoiceNo.isNotEmpty) 'invoiceNo': invoiceNo,
      if (cancelReason != null && cancelReason.isNotEmpty)
        'cancelReason': cancelReason,
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      if (otp != null && otp.isNotEmpty) 'otp': otp,
    });
    return (r.statusCode ?? 0) < 300;
  }

  /// Executes a server-authoritative workflow action.  This is deliberately
  /// separate from the legacy commercial-status endpoint so a pending order
  /// cannot be made cancelled (or approved) by forging a status value.
  Future<Order> workflowAction(
    Order order,
    String action, {
    String? reason,
  }) async {
    final r = await _dio.post<dynamic>(
      '/orders/${order.id}/actions/$action',
      data: {
        'version': order.version,
        'mutationId':
            '$action:${order.id}:${DateTime.now().microsecondsSinceEpoch}',
        if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
      },
    );
    return Order.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Manager/admin only, server-side — `requireRole(["admin","super_admin",
  /// "manager"])`. Called only from UI already gated the same way.
  Future<bool> recordPayment(
    String id, {
    required double amount,
    required PaymentMode mode,
    required DateTime date,
    String? ref,
    String? proofKey,
  }) async {
    final mutationId = 'payment:$id:${DateTime.now().microsecondsSinceEpoch}';
    final r = await _dio.post<dynamic>('/orders/$id/payment', data: {
      'amount': amount,
      'mode': mode.wire,
      'date': _dateOnly(date),
      if (ref != null && ref.isNotEmpty) 'ref': ref,
      if (proofKey != null && proofKey.isNotEmpty) 'proofKey': proofKey,
      'mutationId': mutationId,
    });
    return (r.statusCode ?? 0) < 300;
  }

  Future<bool> delete(String id) async {
    final r = await _dio.delete<dynamic>('/orders/$id');
    return (r.statusCode ?? 0) < 300;
  }
}

final ordersApiProvider = Provider<OrdersApi>((ref) => OrdersApi(
    ref.watch(apiClientProvider), ref.watch(orderDraftWriterProvider)));

final orderSummaryProvider = FutureProvider<OrderSummary>(
  (ref) => ref.watch(ordersApiProvider).summary(),
);

/// Filter set an order list query is keyed on, so changing any of them
/// re-fetches — mirroring web's `queryKey` array.
class OrderFilters {
  const OrderFilters({
    this.status,
    this.stockistId,
    this.repId,
    this.from,
    this.to,
    this.q,
    this.needsShare = false,
    this.paymentStatus,
    this.page = 1,
  });

  final OrderStatus? status;
  final String? stockistId;
  final String? repId;
  final DateTime? from;
  final DateTime? to;
  final String? q;

  /// Narrow to orders whose customer has not been told the current status.
  final bool needsShare;

  /// Derived server-side from what has been paid against the order total. It
  /// used to be filtered on the client, which searched only the loaded page.
  final PaymentStatus? paymentStatus;

  final int page;

  OrderFilters copyWith({
    OrderStatus? Function()? status,
    String? Function()? stockistId,
    String? Function()? repId,
    DateTime? Function()? from,
    DateTime? Function()? to,
    String? Function()? q,
    bool? needsShare,
    PaymentStatus? Function()? paymentStatus,
    int? page,
  }) {
    return OrderFilters(
      status: status == null ? this.status : status(),
      stockistId: stockistId == null ? this.stockistId : stockistId(),
      repId: repId == null ? this.repId : repId(),
      from: from == null ? this.from : from(),
      to: to == null ? this.to : to(),
      q: q == null ? this.q : q(),
      needsShare: needsShare ?? this.needsShare,
      paymentStatus:
          paymentStatus == null ? this.paymentStatus : paymentStatus(),
      page: page ?? this.page,
    );
  }

  bool get isEmpty =>
      status == null &&
      stockistId == null &&
      repId == null &&
      from == null &&
      to == null &&
      (q == null || q!.isEmpty) && !needsShare &&
      paymentStatus == null;

  @override
  bool operator ==(Object other) =>
      other is OrderFilters &&
      other.status == status &&
      other.stockistId == stockistId &&
      other.repId == repId &&
      other.from == from &&
      other.to == to &&
      other.q == q &&
      other.needsShare == needsShare &&
      other.paymentStatus == paymentStatus &&
      other.page == page;

  @override
  int get hashCode => Object.hash(
      status, stockistId, repId, from, to, q, needsShare, paymentStatus, page);
}

final orderListProvider = FutureProvider.family<OrderPage, OrderFilters>(
  (ref, filters) => ref.watch(ordersApiProvider).list(
        status: filters.status,
        stockistId: filters.stockistId,
        repId: filters.repId,
        from: filters.from,
        to: filters.to,
        q: filters.q,
        needsShare: filters.needsShare,
        paymentStatus: filters.paymentStatus,
        page: filters.page,
      ),
);
