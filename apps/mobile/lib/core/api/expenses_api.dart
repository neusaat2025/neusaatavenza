import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'json_num.dart';

/// The lifecycle states the API models.
enum ExpenseStatus { pending, approved, rejected, withdrawn }

enum ExpenseScope { mine, assigned, team }

extension ExpenseStatusX on ExpenseStatus {
  String get wire => name;
  String get label => switch (this) {
        ExpenseStatus.pending => 'Pending',
        ExpenseStatus.approved => 'Approved',
        ExpenseStatus.rejected => 'Rejected',
        ExpenseStatus.withdrawn => 'Withdrawn',
      };

  static ExpenseStatus fromWire(String? v) => switch (v) {
        'approved' => ExpenseStatus.approved,
        'rejected' => ExpenseStatus.rejected,
        'withdrawn' => ExpenseStatus.withdrawn,
        _ => ExpenseStatus.pending,
      };
}

class Expense {
  const Expense({
    required this.id,
    required this.amount,
    required this.category,
    required this.date,
    required this.status,
    this.repId,
    this.repName,
    this.visitId,
    this.dcrId,
    this.notes,
    this.approverComment,
    this.doctorName,
    this.city,
    this.receiptUrl,
    this.isAllowance = false,
    this.distanceKm,
    this.ratePerKm,
    this.submittedAt,
    this.revision = 1,
    this.withdrawalReason,
    this.currentApproverId,
    this.approvalVersion=0,this.approvalStage=0,this.approvalRoute,this.approvalHistory=const [],this.payrollStatus,this.payment,
  });

  final String id;
  final double amount;
  final String category;
  final DateTime date;
  final ExpenseStatus status;
  final String? repId;
  final String? repName;
  final String? visitId;
  final String? dcrId;
  final String? notes;
  final String? approverComment;
  final String? doctorName;
  final String? city;
  final String? receiptUrl;

  /// Travel claims derived from the designation rate card rather than typed.
  final bool isAllowance;
  final double? distanceKm;
  final double? ratePerKm;

  final DateTime? submittedAt;
  final int revision;
  final String? withdrawalReason;
  final String? currentApproverId;
  final int approvalVersion,approvalStage;
  final Map<String,dynamic>? approvalRoute;
  final List<dynamic> approvalHistory;
  final Map<String,dynamic>? payrollStatus;

  /// How an approved expense is paid on the built-in payroll (null elsewhere).
  final Map<String,dynamic>? payment;
  String? get paymentLabel => payment?['label'] as String?;
  bool get paymentHeld => payment?['state'] == 'held';

  bool get needsInformation => status == ExpenseStatus.rejected && approvalHistory.isNotEmpty && approvalHistory.last['action']=='information_requested';

  bool get hasReceipt => (receiptUrl ?? '').isNotEmpty;

  /// Only a pending claim can be edited (by its owner) or decided (by a
  /// manager) — the API answers 409 or filters it out otherwise.
  bool get isPending => status == ExpenseStatus.pending;

  /// A PDF receipt needs a different viewer to an image one.
  bool get receiptIsPdf => (receiptUrl ?? '').toLowerCase().endsWith('.pdf');

  factory Expense.fromJson(Map<String, dynamic> j) => Expense(
        id: (j['id'] ?? '').toString(),
        amount: jsonDoubleOrNull(j['amount']) ?? 0,
        category: (j['category'] as String?) ?? 'misc',
        date: DateTime.tryParse((j['date'] ?? j['submittedAt'] ?? '').toString())?.toLocal() ??
            DateTime.now(),
        status: ExpenseStatusX.fromWire(j['status'] as String?),
        repId: j['repId'] as String?,
        repName: j['repName'] as String?,
        visitId: j['visitId'] as String?,
        dcrId: j['dcrId'] as String?,
        notes: j['notes'] as String?,
        approverComment: j['approverComment'] as String?,
        doctorName: j['doctorName'] as String?,
        city: j['city'] as String?,
        receiptUrl: j['receiptUrl'] as String?,
        isAllowance: j['isAllowance'] == true,
        distanceKm: (j['distanceKm'] as num?)?.toDouble(),
        ratePerKm: (j['ratePerKm'] as num?)?.toDouble(),
        submittedAt: DateTime.tryParse((j['submittedAt'] ?? '').toString())?.toLocal(),
        revision: (j['approvalRevision'] as num?)?.toInt() ?? 1,
        withdrawalReason: j['withdrawalReason'] as String?,
        currentApproverId: j['currentApproverId'] as String?,
        approvalVersion:(j['approvalVersion'] as num?)?.toInt()??0,approvalStage:(j['approvalStage'] as num?)?.toInt()??0,approvalRoute:j['approvalRoute'] as Map<String,dynamic>?,approvalHistory:(j['approvalHistory'] as List?)??const [],payrollStatus:j['payrollStatus'] as Map<String,dynamic>?,
        payment: j['payment'] as Map<String,dynamic>?,
      );
}

/// One designation's travel rate card.
class AllowanceRate {
  const AllowanceRate({
    required this.id,
    required this.designation,
    required this.perKmRate,
    required this.dailyAllowance,
    required this.isActive,
  });

  final String id;
  final String designation;
  final double perKmRate;
  final double dailyAllowance;
  final bool isActive;

  /// What the server will compute for a trip.
  ///
  /// The daily allowance is always added: `computeAllowance` takes an
  /// `includeDailyAllowance` flag that defaults to true, and the expenses
  /// route never passes it.
  double estimateFor(double km) => km * perKmRate + dailyAllowance;

  factory AllowanceRate.fromJson(Map<String, dynamic> j) => AllowanceRate(
        id: (j['id'] ?? '').toString(),
        designation: (j['designation'] as String?) ?? '',
        perKmRate: (j['perKmRate'] as num?)?.toDouble() ?? 0,
        dailyAllowance: (j['dailyAllowance'] as num?)?.toDouble() ?? 0,
        isActive: j['isActive'] != false,
      );
}

class ExpensePage {
  const ExpensePage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
  });

  final List<Expense> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;

  static const empty = ExpensePage(items: [], page: 1, total: 0, totalPages: 1);
}

class ExpensesApi {
  ExpensesApi(this._dio);
  final Dio _dio;
  final Map<String,Map<String,int>> _tokens={};
  Expense _remember(Map<String,dynamic> j){final e=Expense.fromJson(j);_tokens[e.id]={'expectedRevision':e.revision,'expectedApprovalVersion':e.approvalVersion};return e;}

  /// The API caps a single claim at ₹1,00,000.
  static const maxClaimAmount = 100000.0;

  /// Receipts must be one of these and under 5 MB — the upload route rejects
  /// anything else before it reaches storage.
  static const receiptExtensions = ['jpg', 'jpeg', 'png', 'pdf'];
  static const maxReceiptBytes = 5 * 1024 * 1024;

  Future<ExpensePage> list({
    ExpenseScope scope = ExpenseScope.team,
    ExpenseStatus? status,
    String? mrId,
    String? doctorId,
    DateTime? from,
    DateTime? to,
    int page = 1,
    int limit = 20,
  }) async {
    final r = await _dio.get<dynamic>('/expenses', queryParameters: {
      'page': page,
      'limit': limit,
      'scope': scope.name,
      if (status != null) 'status': status.wire,
      if (mrId != null) 'mrId': mrId,
      if (doctorId != null) 'doctorId': doctorId,
      if (from != null) 'from': from.toUtc().toIso8601String(),
      if (to != null) 'to': to.toUtc().toIso8601String(),
    });
    final data = r.data;
    if (data is! Map) return ExpensePage.empty;
    final raw = data['items'];
    return ExpensePage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(_remember).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? page,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }

  Future<Expense?> byId(String id) async {
    final r = await _dio.get<dynamic>('/expenses/$id');
    if (r.data is Map<String, dynamic>) {
      return _remember(r.data as Map<String, dynamic>);
    }
    return null;
  }

  /// Create a claim.
  ///
  /// For travel, pass [isAllowance] with [distanceKm] and omit [amount]: the
  /// API derives the payable amount from the rep's designation rate card
  /// (per-km rate + daily allowance).
  Future<Expense?> create({
    double? amount,
    required String category,
    required DateTime date,
    String? notes,
    String? visitId,
    String? receiptUrl,
    bool isAllowance = false,
    double? distanceKm,
  }) async {
    final r = await _dio.post<dynamic>('/expenses', data: {
      if (amount != null) 'amount': amount,
      'category': category,
      'date': date.toUtc().toIso8601String(),
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      if (visitId != null) 'visitId': visitId,
      if (receiptUrl != null) 'receiptUrl': receiptUrl,
      if (isAllowance) 'isAllowance': true,
      if (distanceKm != null) 'distanceKm': distanceKm,
    });
    if (r.data is Map<String, dynamic>) {
      return _remember(r.data as Map<String, dynamic>);
    }
    return null;
  }

  /// Edit an own pending claim (409 once it has been decided).
  Future<Expense?> edit(
    String id, {
    String? category,
    double? amount,
    DateTime? date,
    String? notes,
    String? receiptUrl,
    bool resubmit = false,
    int? expectedRevision,
  }) async {
    final r = await _dio.patch<dynamic>('/expenses/$id', data: {
      if (resubmit) 'resubmit': true,
      if (expectedRevision != null) 'expectedRevision': expectedRevision,
      if (category != null) 'category': category,
      if (amount != null) 'amount': amount,
      if (date != null) 'date': date.toUtc().toIso8601String(),
      if (notes != null) 'notes': notes,
      if (receiptUrl != null) 'receiptUrl': receiptUrl,
    });
    if (r.data is Map<String, dynamic>) {
      return _remember(r.data as Map<String, dynamic>);
    }
    return null;
  }

  /// Uploads a receipt and returns the stored URL.
  ///
  /// This used to call `GET /expenses/receipt-upload-url` for a presigned S3
  /// PUT — a route that does not exist. The 404 propagated out of the submit
  /// handler, so **attaching a receipt made the whole claim fail**: a rep who
  /// photographed a bill could not file the expense at all. Storage is only
  /// reachable on the internal network, so the API takes the file itself.
  Future<String> uploadReceipt(File file) async {
    final name = file.path.split(Platform.pathSeparator).last;
    final form = FormData.fromMap({
      'file': await MultipartFile.fromFile(file.path, filename: name),
    });
    final r = await _dio.post<dynamic>('/expenses/receipt-upload', data: form);
    return (r.data is Map ? r.data['receiptUrl']?.toString() : null) ?? '';
  }

  /// Receipt bytes, fetched through the authenticated client — the file route
  /// is auth-gated and scoped to the owning rep, so a plain URL will not load.
  Future<Uint8List> receiptBytes(String expenseId) async {
    final r = await _dio.get<List<int>>(
      '/expenses/$expenseId/receipt',
      options: Options(responseType: ResponseType.bytes),
    );
    return Uint8List.fromList(r.data ?? const []);
  }

  // ── manager decisions ────────────────────────────────────────────────────

  Future<void> approve(String id, {String? comment}) async {
    await _dio.patch<dynamic>('/expenses/$id/approve', data: {
      ...?_tokens[id],
      if (comment != null && comment.isNotEmpty) 'comment': comment,
    });
  }

  Future<void> reject(String id, {String? comment}) async {
    await _dio.patch<dynamic>('/expenses/$id/reject', data: {
      ...?_tokens[id],
      if (comment != null && comment.isNotEmpty) 'comment': comment,
    });
  }

  Future<void> requestInformation(String id, {required String comment}) async {
    await _dio.patch<dynamic>('/expenses/$id/request-information', data: {...?_tokens[id], 'comment': comment});
  }

  Future<void> withdraw(String id, {required int revision, required String reason}) async {
    await _dio.patch<dynamic>('/expenses/$id/withdraw', data: {
      'expectedRevision': revision, 'reason': reason,
    });
  }

  /// Bulk decisions affect pending claims only; the API returns how many it
  /// actually changed. Capped at 50 ids per request.
  Future<int> bulkApprove(List<String> ids, {String? comment}) =>
      _bulk('/expenses/bulk-approve', ids, comment);

  Future<int> bulkReject(List<String> ids, {String? comment}) =>
      _bulk('/expenses/bulk-reject', ids, comment);

  Future<int> _bulk(String path, List<String> ids, String? comment) async {
    final r = await _dio.patch<dynamic>(path, data: {
      'ids': ids,
      'tokens':{for(final id in ids) if(_tokens[id]!=null) id:_tokens[id]},
      if (comment != null && comment.isNotEmpty) 'comment': comment,
    });
    return (r.data is Map ? (r.data['count'] as num?)?.toInt() : null) ?? 0;
  }

  // ── allowance rate cards ─────────────────────────────────────────────────

  Future<List<AllowanceRate>> allowanceRates() async {
    final r = await _dio.get<dynamic>('/expenses/allowance-rates');
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(AllowanceRate.fromJson).toList();
  }

  Future<void> saveAllowanceRate({
    required String designation,
    required double perKmRate,
    required double dailyAllowance,
    bool isActive = true,
  }) async {
    await _dio.put<dynamic>('/expenses/allowance-rates', data: {
      'designation': designation,
      'perKmRate': perKmRate,
      'dailyAllowance': dailyAllowance,
      'isActive': isActive,
    });
  }
}

final expensesApiProvider =
    Provider<ExpensesApi>((ref) => ExpensesApi(ref.watch(apiClientProvider)));

typedef ExpenseQuery = ({
  ExpenseScope scope,
  ExpenseStatus? status,
  String? mrId,
  String? doctorId,
  DateTime? from,
  DateTime? to,
  int page,
});

const kExpenseQuery = (
  scope: ExpenseScope.mine,
  status: null,
  mrId: null,
  doctorId: null,
  from: null,
  to: null,
  page: 1,
) as ExpenseQuery;

final expensesPageProvider = FutureProvider.family<ExpensePage, ExpenseQuery>(
  (ref, q) => ref.watch(expensesApiProvider).list(
        scope: q.scope,
        status: q.status,
        mrId: q.mrId,
        doctorId: q.doctorId,
        from: q.from,
        to: q.to,
        page: q.page,
      ),
);

/// Unfiltered first page, for screens that just want recent claims.
final expensesListProvider = FutureProvider<List<Expense>>(
  (ref) async => (await ref.watch(expensesPageProvider(kExpenseQuery).future)).items,
);

/// Count awaiting a decision, for the queue badge.
final pendingExpenseCountProvider = FutureProvider<int>((ref) async {
  final page = await ref
      .watch(expensesApiProvider)
      .list(
        scope: ExpenseScope.assigned,
        status: ExpenseStatus.pending,
        limit: 1,
      );
  return page.total;
});

final allowanceRatesProvider =
    FutureProvider<List<AllowanceRate>>((ref) => ref.watch(expensesApiProvider).allowanceRates());

final expenseReceiptProvider = FutureProvider.family<Uint8List, String>(
  (ref, id) => ref.watch(expensesApiProvider).receiptBytes(id),
);
