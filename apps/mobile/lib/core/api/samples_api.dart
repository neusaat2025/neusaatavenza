import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';
import '../models/product_units.dart';

/// One doctor/product allocation for the current month.
///
/// `GET /sample-budget/me` returns raw `SampleAllocation` rows, so the columns
/// are `allocatedUnits` / `usedUnits` and there are no joined names. The model
/// used to read `allocatedQty` / `allocated` and `usedQty` / `used` — none of
/// which the API has ever sent — so **every allocation rendered as 0 of 0**,
/// and `productName` fell through to the literal string "Product".
class SampleAllocation {
  const SampleAllocation({
    this.units = const ProductUnits(),
    required this.id,
    required this.doctorId,
    required this.productId,
    required this.allocated,
    required this.used,
    this.doctorName,
    this.productName,
    this.repName,
    this.territoryId,
    this.territoryName,
  });

  final String id;
  final ProductUnits units;
  final String doctorId;
  final String productId;
  final int allocated;
  final int used;
  final String? doctorName;
  final String? productName;
  final String? repName;
  final String? territoryId;
  final String? territoryName;

  int get balance => allocated - used;

  double get usedFraction =>
      allocated > 0 ? (used / allocated).clamp(0.0, 1.0) : 0.0;

  int get usedPercent =>
      allocated == 0 ? 0 : ((used / allocated) * 100).round();

  /// Web flags a row at 90% burn as needing action before the next cycle.
  bool get isHighBurn => allocated > 0 && used / allocated >= 0.9;

  factory SampleAllocation.fromJson(Map<String, dynamic> j) => SampleAllocation(
        units: ProductUnits.fromJson(Map<String, dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        id: (j['id'] ?? '').toString(),
        doctorId: (j['doctorId'] ?? '').toString(),
        productId: (j['productId'] ?? '').toString(),
        allocated: (j['allocatedUnits'] as num?)?.toInt() ?? 0,
        used: (j['usedUnits'] as num?)?.toInt() ?? 0,
        doctorName: j['doctorName'] as String?,
        productName: j['productName'] as String?,
        repName: j['repName'] as String?,
        territoryId: j['territoryId'] as String?,
        territoryName: j['territoryName'] as String?,
      );
}

class SamplePlanUsage {
  const SamplePlanUsage({
    this.units = const ProductUnits(),
    this.approvedLabel, this.reservedLabel, this.remainingLabel, this.givenLabel,
    required this.productId,
    required this.productName,
    required this.approvedPlanned,
    required this.upcomingReserved,
    required this.samplesGiven,
    required this.remainingApprovedPlan,
    required this.usableTerritoryBalance,
  });
  final String productId;
  final String productName;
  final ProductUnits units;
  final String? approvedLabel, reservedLabel, remainingLabel, givenLabel;
  static String? _label(dynamic rows) => rows is List ? (rows.isEmpty ? '0 units' : rows.map((r)=>r['label']).join(' · ')) : null;
  final int approvedPlanned;
  final int upcomingReserved;
  final int samplesGiven;
  final int remainingApprovedPlan;
  final int usableTerritoryBalance;

  factory SamplePlanUsage.fromJson(Map<String, dynamic> j) => SamplePlanUsage(
        units: ProductUnits.fromJson(j),
        approvedLabel: _label(j['approvedBreakdown']), reservedLabel:_label(j['reservedBreakdown']), remainingLabel:_label(j['remainingBreakdown']), givenLabel:_label(j['givenBreakdown']),
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? 'Unknown product').toString(),
        approvedPlanned: (j['approvedPlanned'] as num?)?.toInt() ?? 0,
        upcomingReserved: (j['upcomingReserved'] as num?)?.toInt() ?? 0,
        samplesGiven: (j['samplesGiven'] as num?)?.toInt() ?? 0,
        remainingApprovedPlan:
            (j['remainingApprovedPlan'] as num?)?.toInt() ?? 0,
        usableTerritoryBalance:
            (j['usableTerritoryBalance'] as num?)?.toInt() ?? 0,
      );
}

class SampleTerritoryAssignment {
  const SampleTerritoryAssignment({
    required this.id,
    required this.name,
    required this.city,
    required this.isPrimary,
  });

  final String id;
  final String name;
  final String city;
  final bool isPrimary;

  factory SampleTerritoryAssignment.fromJson(Map<String, dynamic> json) =>
      SampleTerritoryAssignment(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? 'Unnamed territory').toString(),
        city: (json['city'] ?? '').toString(),
        isPrimary: json['isPrimary'] == true,
      );
}

class SamplePlanUsageSummary {
  const SamplePlanUsageSummary({
    required this.month,
    required this.territories,
    required this.items,
  });

  final String? month;
  final List<SampleTerritoryAssignment> territories;
  final List<SamplePlanUsage> items;
}

/// One issued-sample record from the distribution history.
class SampleTransaction {
  const SampleTransaction({
    this.units = const ProductUnits(),
    required this.id,
    required this.productId,
    required this.productName,
    required this.quantity,
    required this.date,
    this.visitId,
    this.repId,
    this.repName,
    this.territory,
    this.doctorId,
    this.doctorName,
  });

  final String id;
  final String productId;
  final String productName;

  /// Read from `quantity`. The model used to read `qty`, which appears nowhere
  /// in the samples API — so every row in the history showed 0 units issued.
  final int quantity;
  final ProductUnits units;

  final DateTime date;
  final String? visitId;
  final String? repId;
  final String? repName;
  final String? territory;
  final String? doctorId;
  final String? doctorName;

  factory SampleTransaction.fromJson(Map<String, dynamic> j) =>
      SampleTransaction(
        id: (j['id'] ?? '').toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ??
                (j['product'] is Map ? j['product']['name'] : null) ??
                'Product')
            .toString(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        date: DateTime.tryParse((j['createdAt'] ?? j['date'] ?? '').toString())
                ?.toLocal() ??
            DateTime.now(),
        visitId: j['visitId'] as String?,
        repId: j['repId'] as String?,
        repName: j['repName'] as String?,
        territory: j['territory'] as String?,
        doctorId: j['doctorId'] as String?,
        doctorName: j['doctorName'] as String?,
      );
}

/// Sample stock on hand for one product.
class SampleStockItem {
  const SampleStockItem({
    this.units = const ProductUnits(),
    required this.id,
    required this.name,
    required this.category,
    required this.mrp,
    required this.packSize,
    required this.stock,
    required this.reorderThreshold,
    required this.status,
    this.imageUrl,
  });

  final String id;
  final String name;
  final String category;
  final double mrp;
  final int packSize;
  final int stock;
  final int reorderThreshold;

  /// `ok` | `low` | `critical`, computed server-side against the threshold.
  final String status;
  final ProductUnits units;
  final String? imageUrl;

  bool get isCritical => status == 'critical';
  bool get isLow => status == 'low';

  /// Web scales the bar against four times the reorder threshold, so a healthy
  /// product does not sit permanently pinned at 100%.
  double get stockFraction {
    final ceiling = (reorderThreshold * 4).clamp(1, 1 << 30);
    return (stock / ceiling).clamp(0.0, 1.0);
  }

  factory SampleStockItem.fromJson(Map<String, dynamic> j) => SampleStockItem(
        units:ProductUnits.fromJson(j),
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? '',
        category: (j['category'] as String?) ?? '',
        mrp: (j['mrp'] as num?)?.toDouble() ?? 0,
        packSize: (j['packSize'] as num?)?.toInt() ?? 1,
        stock: (j['stock'] as num?)?.toInt() ?? 0,
        reorderThreshold: (j['reorderThreshold'] as num?)?.toInt() ?? 0,
        status: (j['status'] as String?) ?? 'ok',
        imageUrl: j['imageUrl'] as String?,
      );
}

/// A page of anything the samples API paginates.
class SamplePage<T> {
  const SamplePage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
  });

  final List<T> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;
}

class SamplesApi {
  SamplesApi(this._dio);
  final Dio _dio;

  /// The API exposes `/sample-budget/me` (and an admin-only `/allocate`);
  /// plain `/sample-budget` 404s, which is why this list was always empty.
  Future<List<SampleAllocation>> getBudget() async {
    final r = await _dio.get<dynamic>('/sample-budget/me');
    final raw = r.data is Map
        ? (r.data['items'] ?? r.data['allocations'] ?? r.data['data'])
        : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(SampleAllocation.fromJson)
        .toList();
  }

  Future<SamplePlanUsageSummary> getPlanUsage() async {
    final r = await _dio.get<dynamic>('/sample-budget/plan-usage');
    return _planUsage(r.data);
  }

  static SamplePlanUsageSummary _planUsage(dynamic data) {
    final rawItems = data is Map ? data['items'] : null;
    final rawTerritories = data is Map ? data['territories'] : null;
    return SamplePlanUsageSummary(
      month: data is Map ? data['month']?.toString() : null,
      territories: rawTerritories is List
          ? rawTerritories
              .whereType<Map>()
              .map((row) => SampleTerritoryAssignment.fromJson(
                  row.cast<String, dynamic>()))
              .toList()
          : const [],
      items: rawItems is List
          ? rawItems
              .whereType<Map>()
              .map((row) =>
                  SamplePlanUsage.fromJson(row.cast<String, dynamic>()))
              .toList()
          : const [],
    );
  }

  /// Doctor allocations inside the signed-in manager's operational
  /// territories. The server applies explicit membership + Territory Head
  /// scope; this is deliberately not a reporting-subtree lookup.
  Future<List<SampleAllocation>> getTerritoryBudgets(
      {String? territoryId}) async {
    final r =
        await _dio.get<dynamic>('/sample-budget/territories', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
    });
    final raw = r.data is Map
        ? (r.data['items'] ?? r.data['allocations'] ?? r.data['data'])
        : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(SampleAllocation.fromJson)
        .toList();
  }

  /// Distribution history. A rep sees their own rows; a manager's scope is
  /// widened server-side, and `repId` narrows it back to one person.
  Future<SamplePage<SampleTransaction>> getHistory({
    String? q,
    String? productId,
    String? repId,
    DateTime? from,
    DateTime? to,
    int page = 1,
    int limit = 25,
  }) async {
    final r = await _dio.get<dynamic>('/samples/history', queryParameters: {
      'page': page,
      'limit': limit,
      if (q != null && q.isNotEmpty) 'q': q,
      if (productId != null) 'productId': productId,
      if (repId != null) 'repId': repId,
      // The API validates these as ISO-8601 date-times.
      if (from != null) 'from': from.toUtc().toIso8601String(),
      if (to != null) 'to': to.toUtc().toIso8601String(),
    });
    return _pageOf(r.data, SampleTransaction.fromJson, page);
  }

  /// Sample stock on hand, searchable by product name.
  Future<SamplePage<SampleStockItem>> inventory({
    String? search,
    int page = 1,
    int limit = 24,
  }) async {
    final r = await _dio.get<dynamic>('/samples/inventory', queryParameters: {
      'page': page,
      'limit': limit,
      if (search != null && search.isNotEmpty) 'search': search,
    });
    return _pageOf(r.data, SampleStockItem.fromJson, page);
  }

  /// Signed correction against one physical free-sample batch. The server
  /// rejects an over-large decrease and records the mutation exactly once.
  Future<void> adjust({
    required String productId,
    required String batchId,
    required int delta,
    required String reason,
  }) async {
    await _dio.post<dynamic>('/samples/adjust', data: {
      'productId': productId,
      'batchId': batchId,
      'delta': delta,
      'reason': reason,
      'mutationId': const Uuid().v4(),
    });
  }

  static SamplePage<T> _pageOf<T>(
    Object? data,
    T Function(Map<String, dynamic>) build,
    int requestedPage,
  ) {
    if (data is List) {
      final items = data.whereType<Map<String, dynamic>>().map(build).toList();
      return SamplePage(
          items: items, page: 1, total: items.length, totalPages: 1);
    }
    if (data is! Map) {
      return SamplePage(
          items: const [], page: requestedPage, total: 0, totalPages: 1);
    }
    final raw = data['items'] ?? data['data'];
    return SamplePage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(build).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? requestedPage,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }

  // No `create` here on purpose. It used to POST /samples, which does not
  // exist — the 404 was swallowed by a .catchError at the call site, so
  // samples handed out on a visit were silently discarded. POST /visits
  // already validates and persists a `samples` array, so the visit payload
  // carries them now (and they survive offline queueing as a result).

  /// Shelves this user may see. A rep gets their own territories; an admin gets
  /// every one.
  Future<List<TerritoryShelf>> stock(
      {String? territoryId, String? productId}) async {
    final r = await _dio.get<dynamic>('/samples/stock', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
      if (productId != null) 'productId': productId,
    });
    final raw = r.data;
    final items = raw is Map ? raw['items'] : null;
    if (items is! List) return const [];
    return items
        .whereType<Map>()
        .map((row) => TerritoryShelf.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  /// What this rep has planned to hand out, between two dates.
  Future<List<PlannedSample>> plans(
      {DateTime? from, DateTime? to, String? doctorId}) async {
    final r = await _dio.get<dynamic>('/samples/plans', queryParameters: {
      if (from != null) 'from': from.toUtc().toIso8601String(),
      if (to != null) 'to': to.toUtc().toIso8601String(),
      if (doctorId != null) 'doctorId': doctorId,
    });
    final raw = r.data;
    final items = raw is Map ? raw['items'] : null;
    if (items is! List) return const [];
    return items
        .whereType<Map>()
        .map((row) => PlannedSample.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  /// Set what a rep will hand to one doctor on one day.
  ///
  /// Upserted per line, and a quantity of zero removes it, so the day editor
  /// can save repeatedly without stacking duplicates. Nothing is deducted — the
  /// units stay on the shelf until the visit actually hands them over.
  ///
  /// Returns false when the rep holds several territories and none is set for
  /// the day; the caller should send them to their tour plan to choose one.
  /// The shelf a plan for [date] would draw on.
  ///
  /// Resolved server-side with the same call `PUT /samples/plans` uses, so what
  /// the planner offers is what the save accepts. Reading `GET /samples/stock`
  /// instead meant an admin was shown every territory in the tenant and then
  /// got a 409 on save.
  Future<SampleAvailability> availability(
      {required DateTime date, String? doctorId}) async {
    final r =
        await _dio.get<dynamic>('/samples/availability', queryParameters: {
      'date': date.toUtc().toIso8601String(),
      if (doctorId != null) 'doctorId': doctorId,
    });
    final raw = r.data;
    if (raw is! Map) {
      return const SampleAvailability(
        territoryId: null,
        territoryName: null,
        lines: [],
        products: [],
        message: 'Could not read your Headquarter stock.',
      );
    }
    return SampleAvailability.fromJson(Map<String, dynamic>.from(raw));
  }

  /// Master warehouse -> territory shelf. Admin only, server-side.
  ///
  /// Shelves start empty by design, so this is the only way stock reaches the
  /// field, which makes every opening balance a deliberate, auditable act.
  Future<void> transferToTerritory({
    int? unitVersion,
    required String territoryId,
    required String productId,
    String? batchId,
    required int quantity,
    String? note,
    bool overrideFefo = false,
    String? overrideReason,
  }) async {
    await _dio.post<dynamic>('/samples/transfer', data: {
      if (unitVersion != null) 'unitVersion':unitVersion,
      'territoryId': territoryId,
      'productId': productId,
      if (batchId != null && batchId.isNotEmpty) 'batchId': batchId,
      'quantity': quantity,
      if (note != null && note.isNotEmpty) 'note': note,
      'mutationId': const Uuid().v4(),
      if (overrideFefo) 'overrideFefo': true,
      if (overrideReason != null && overrideReason.isNotEmpty)
        'overrideReason': overrideReason,
    });
  }

  /// Territory shelf -> master warehouse, or written off.
  ///
  /// The correction path. Without it a transfer entered wrongly — wrong
  /// territory, wrong batch, ten times the units — could not be undone at all.
  /// [discard] true takes the units off the shelf without crediting the
  /// warehouse, for stock that is expired, damaged or lost.
  Future<void> returnFromTerritory({
    int? unitVersion,
    required String territoryId,
    required String productId,
    required String batchId,
    required int quantity,
    String? note,
    bool discard = false,
  }) async {
    await _dio.post<dynamic>('/samples/return', data: {
      if (unitVersion != null) 'unitVersion':unitVersion,
      'territoryId': territoryId,
      'productId': productId,
      'batchId': batchId,
      'quantity': quantity,
      'discard': discard,
      'mutationId': const Uuid().v4(),
      if (note != null && note.isNotEmpty) 'note': note,
    });
  }

  /// Persist a whole month of sample plans in one call.
  ///
  /// Called after the tour plan itself saves, never before: a selection only
  /// reserves stock once the day it belongs to is actually planned. The
  /// per-doctor `savePlan` wrote the moment the picker closed, so a rep who
  /// picked ten units and then abandoned the day left ten units held.
  ///
  /// Every batch the picker showed is sent, including the ones at zero, which
  /// is how removing a product deletes the line it had.
  ///
  /// Throws [SampleCapacityException] when the units were taken between the
  /// picker being opened and the plan being saved — the server holds the shelf
  /// row while it checks, so this is a real conflict and not a stale read.
  Future<void> savePlansBulk(
    List<
            ({
              String doctorId,
              DateTime date,
              List<({String productId, String batchId, int quantity})> lines
            })>
        entries,
  ) async {
    if (entries.isEmpty) return;
    try {
      await _dio.put<dynamic>('/samples/plans/bulk', data: {
        'entries': [
          for (final e in entries)
            {
              'doctorId': e.doctorId,
              'date': e.date.toUtc().toIso8601String(),
              'lines': [
                for (final l in e.lines)
                  {
                    'productId': l.productId,
                    'batchId': l.batchId,
                    'quantity': l.quantity
                  },
              ],
            },
        ],
      });
    } on DioException catch (error) {
      final body = error.response?.data;
      if (error.response?.statusCode == 409 &&
          body is Map &&
          body['error'] == 'insufficient_sample_stock') {
        throw SampleCapacityException.fromJson(Map<String, dynamic>.from(body));
      }
      rethrow;
    }
  }

  /// Persist one doctor's plan for one day, immediately.
  ///
  /// **Not for the tour-plan picker.** Writing on close is what reserved stock
  /// against days that were never planned: the picker returns a selection now,
  /// the day editor holds it, and [savePlansBulk] writes the lot once the plan
  /// itself saves. Reach for that instead.
  ///
  /// Kept for a caller that genuinely means "save this one plan now", and
  /// because the bulk route is the same logic over a list.
  Future<bool> savePlan({
    required String doctorId,
    required DateTime date,
    required List<({String productId, String batchId, int quantity})> lines,
  }) async {
    try {
      await _dio.put<dynamic>('/samples/plans', data: {
        'doctorId': doctorId,
        'date': date.toUtc().toIso8601String(),
        'lines': [
          for (final l in lines)
            {
              'productId': l.productId,
              'batchId': l.batchId,
              'quantity': l.quantity
            },
        ],
      });
      return true;
    } on DioException catch (error) {
      if (error.response?.statusCode == 409) return false;
      rethrow;
    }
  }
}

final samplesApiProvider =
    Provider<SamplesApi>((ref) => SamplesApi(ref.watch(apiClientProvider)));

final sampleBudgetProvider = FutureProvider<List<SampleAllocation>>(
  (ref) => _cachedBudget(ref, '/sample-budget/me', ref.state.hasValue, (value) => ref.state = AsyncData(value), (e, s) => ref.state = AsyncError(e, s)),
);

final samplePlanUsageProvider = FutureProvider<SamplePlanUsageSummary>(
  (ref) => cachedScreenRead(ref, preferNetwork: ref.state.hasValue, path: '/sample-budget/plan-usage', module: 'samples',
    decode: SamplesApi._planUsage, publish: (value) => ref.state = AsyncData(value),
    reject: (e, s) => ref.state = AsyncError(e, s)),
);

final territorySampleBudgetProvider = FutureProvider<List<SampleAllocation>>(
  (ref) => _cachedBudget(ref, '/sample-budget/territories', ref.state.hasValue, (value) => ref.state = AsyncData(value), (e, s) => ref.state = AsyncError(e, s)),
);

Future<List<SampleAllocation>> _cachedBudget(Ref ref, String path, bool preferNetwork,
    void Function(List<SampleAllocation>) publish, void Function(Object, StackTrace) reject) =>
  cachedScreenRead(ref, preferNetwork: preferNetwork, path: path, module: 'samples', decode: (data) {
    final raw = data is Map ? (data['items'] ?? data['allocations'] ?? data['data']) : data;
    return (raw as List).whereType<Map<String, dynamic>>().map(SampleAllocation.fromJson).toList();
  }, publish: publish, reject: reject);

typedef SampleHistoryQuery = ({String? q, int page});

final sampleHistoryProvider =
    FutureProvider.family<SamplePage<SampleTransaction>, SampleHistoryQuery>(
  (ref, x) => ref.watch(samplesApiProvider).getHistory(q: x.q, page: x.page),
);

typedef SampleInventoryQuery = ({String? search, int page});

final sampleInventoryProvider =
    FutureProvider.family<SamplePage<SampleStockItem>, SampleInventoryQuery>(
  (ref, x) => cachedScreenRead(ref, preferNetwork: ref.state.hasValue,
      path: '/samples/inventory',
      module: 'samples',
      query: {
        'page': x.page,
        'limit': 24,
        if (x.search != null && x.search!.isNotEmpty) 'search': x.search
      },
      decode: (data) =>
          SamplesApi._pageOf(data, SampleStockItem.fromJson, x.page),
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s)),
);

/// A calendar date from the server, as a local date.
///
/// Batch expiry and a planned day are dates, not instants — the API sends them
/// as midnight UTC. Parsing that whole string yields a UTC instant, and
/// `DateFormat` then prints *its* wall clock, which is how a date can display
/// as the day before in a negative-offset zone. Slicing to `YYYY-MM-DD` first
/// parses as local midnight, so no conversion can shift it. Same reasoning as
/// `_dateOnly` in `tour_plan_api.dart`.
DateTime? _calendarDate(Object? raw) {
  final s = raw?.toString() ?? '';
  if (s.length < 10) return null;
  return DateTime.tryParse(s.substring(0, 10));
}

/* ── Territory sample stock ────────────────────────────────────────────── */

/// One batch of one product standing on a territory's shelf.
/// What can be planned for one day, from the one shelf it would come off.
///
/// Distinct from [TerritoryShelf], which is "a shelf" — the stock screen lists
/// several. This is the answer to "which shelf does this plan draw on, and what
/// is on it", and [territoryId] is null when there is no answer: the planner
/// then has something specific to say instead of listing stock the plan cannot
/// use.
/// The units were taken between opening the picker and saving the plan.
///
/// Planning is first-come, first-served and the server settles it while holding
/// the shelf row, so this is a real conflict rather than a stale read: somebody
/// else has the stock. Carries what is left per batch so the screen can say so
/// instead of failing vaguely.
class SampleCapacityException implements Exception {
  const SampleCapacityException(
      {required this.message, required this.conflicts});

  final String message;
  final List<SampleCapacityConflict> conflicts;

  factory SampleCapacityException.fromJson(Map<String, dynamic> j) =>
      SampleCapacityException(
        message: j['message']?.toString() ??
            'Somebody else planned these samples first. Adjust the quantity and try again.',
        conflicts: (j['conflicts'] as List?)
                ?.whereType<Map>()
                .map((e) => SampleCapacityConflict.fromJson(
                    Map<String, dynamic>.from(e)))
                .toList() ??
            const [],
      );

  @override
  String toString() => message;
}

class SampleCapacityConflict {
  const SampleCapacityConflict({
    required this.productId,
    required this.batchId,
    required this.requested,
    required this.available,
  });

  final String productId;
  final String batchId;
  final int requested;
  final int available;

  factory SampleCapacityConflict.fromJson(Map<String, dynamic> j) =>
      SampleCapacityConflict(
        productId: j['productId']?.toString() ?? '',
        batchId: j['batchId']?.toString() ?? '',
        requested: (j['requested'] as num?)?.toInt() ?? 0,
        available: (j['available'] as num?)?.toInt() ?? 0,
      );
}

class SampleAvailability {
  const SampleAvailability({
    required this.territoryId,
    required this.territoryName,
    required this.lines,
    required this.products,
    required this.message,
  });

  final String? territoryId;
  final String? territoryName;
  final List<SampleShelfLine> lines;
  final List<SampleShelfProduct> products;

  /// Why there is no shelf, ready to show. Null when [territoryId] is set.
  final String? message;

  bool get hasTerritory => territoryId != null;

  factory SampleAvailability.fromJson(Map<String, dynamic> j) =>
      SampleAvailability(
        territoryId: j['territoryId']?.toString(),
        territoryName: j['territoryName']?.toString(),
        lines: (j['lines'] as List?)
                ?.whereType<Map>()
                .map((e) =>
                    SampleShelfLine.fromJson(Map<String, dynamic>.from(e)))
                .toList() ??
            const [],
        products: _sampleProducts(j),
        message: j['message']?.toString(),
      );
}

List<SampleShelfProduct> _sampleProducts(Map<String, dynamic> json) {
  final supplied = (json['products'] as List?)
      ?.whereType<Map>()
      .map((row) => SampleShelfProduct.fromJson(Map<String, dynamic>.from(row)))
      .toList();
  if (supplied != null && supplied.isNotEmpty) return supplied;
  final lines = (json['lines'] as List?)
          ?.whereType<Map>()
          .map(
              (row) => SampleShelfLine.fromJson(Map<String, dynamic>.from(row)))
          .toList() ??
      const <SampleShelfLine>[];
  final byProduct = <String, List<SampleShelfLine>>{};
  for (final line in lines) {
    byProduct.putIfAbsent(line.productId, () => []).add(line);
  }
  return [
    for (final entry in byProduct.entries)
      SampleShelfProduct.fromLines(entry.value),
  ]..sort((a, b) => a.productName.compareTo(b.productName));
}

class SampleShelfProduct {
  const SampleShelfProduct({
    this.units = const ProductUnits(),
    required this.productId,
    required this.productName,
    required this.onHand,
    required this.reserved,
    required this.available,
    required this.batches,
  });

  factory SampleShelfProduct.fromJson(Map<String, dynamic> json) =>
      SampleShelfProduct(
        units:ProductUnits.fromJson(json),
        productId: json['productId']?.toString() ?? '',
        productName: json['productName']?.toString() ?? '',
        onHand: (json['onHand'] as num?)?.toInt() ?? 0,
        reserved: (json['reserved'] as num?)?.toInt() ?? 0,
        available: (json['available'] as num?)?.toInt() ?? 0,
        batches: (json['batches'] as List?)
                ?.whereType<Map>()
                .map((row) =>
                    SampleShelfLine.fromJson(Map<String, dynamic>.from(row)))
                .toList() ??
            const [],
      );

  factory SampleShelfProduct.fromLines(List<SampleShelfLine> lines) =>
      SampleShelfProduct(
        units:lines.first.units,
        productId: lines.first.productId,
        productName: lines.first.productName,
        onHand: lines.fold(0, (sum, line) => sum + line.onHand),
        reserved: lines.fold(0, (sum, line) => sum + line.reserved),
        available: lines.fold(0, (sum, line) => sum + line.available),
        batches: [...lines]
          ..sort((a, b) => a.expiryDate.compareTo(b.expiryDate)),
      );

  final String productId;
  final String productName;
  final int onHand;
  final int reserved;
  final int available;
  final List<SampleShelfLine> batches;
  final ProductUnits units;
}

class SampleShelfLine {
  const SampleShelfLine({
    this.units = const ProductUnits(),
    required this.productId,
    required this.productName,
    required this.batchId,
    required this.batchNo,
    required this.expiryDate,
    required this.onHand,
    required this.reserved,
    required this.available,
  });

  factory SampleShelfLine.fromJson(Map<String, dynamic> j) => SampleShelfLine(
        units:ProductUnits.fromJson(j),
        productId: j['productId']?.toString() ?? '',
        productName: j['productName']?.toString() ?? '',
        batchId: j['batchId']?.toString() ?? '',
        batchNo: j['batchNo']?.toString() ?? '',
        expiryDate: _calendarDate(j['expiryDate']) ?? DateTime(2100),
        onHand: (j['onHand'] as num?)?.toInt() ?? 0,
        reserved: (j['reserved'] as num?)?.toInt() ?? 0,
        available: (j['available'] as num?)?.toInt() ?? 0,
      );

  final String productId;
  final String productName;
  final String batchId;
  final String batchNo;
  final DateTime expiryDate;
  final int onHand;

  /// Planned but not yet handed over. Derived server-side from plan rows, never
  /// stored, so a plan whose day passes stops counting on its own.
  final int reserved;

  /// `onHand - reserved`, floored at zero.
  final int available;

  int get daysToExpiry => expiryDate.difference(DateTime.now()).inDays;
  final ProductUnits units;
  bool get isExpired => daysToExpiry <= 0;
  bool get isNearExpiry => daysToExpiry <= 90;
}

/// A territory's whole shelf.
class TerritoryShelf {
  const TerritoryShelf({
    required this.territoryId,
    required this.territoryName,
    required this.territoryCity,
    required this.lines,
    required this.products,
    required this.totalOnHand,
    required this.totalAvailable,
  });

  factory TerritoryShelf.fromJson(Map<String, dynamic> j) => TerritoryShelf(
        territoryId: j['territoryId']?.toString() ?? '',
        territoryName: j['territoryName']?.toString(),
        territoryCity: j['territoryCity']?.toString(),
        lines: (j['lines'] as List?)
                ?.whereType<Map>()
                .map((r) =>
                    SampleShelfLine.fromJson(Map<String, dynamic>.from(r)))
                .toList() ??
            const [],
        products: _sampleProducts(j),
        totalOnHand: (j['totalOnHand'] as num?)?.toInt() ?? 0,
        totalAvailable: (j['totalAvailable'] as num?)?.toInt() ?? 0,
      );

  final String territoryId;
  final String? territoryName;
  final String? territoryCity;
  final List<SampleShelfLine> lines;
  final List<SampleShelfProduct> products;
  final int totalOnHand;
  final int totalAvailable;
}

/// One line a rep intends to hand to a doctor on a day.
class PlannedSample {
  const PlannedSample({
    this.units = const ProductUnits(),
    required this.id,
    required this.plannedDate,
    required this.plannedQty,
    required this.doctorId,
    required this.doctorName,
    required this.productId,
    required this.productName,
    required this.batchId,
    required this.batchNo,
    this.fulfilledAt,
  });

  factory PlannedSample.fromJson(Map<String, dynamic> j) => PlannedSample(
        units:ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        id: j['id']?.toString() ?? '',
        plannedDate: _calendarDate(j['plannedDate']) ?? DateTime.now(),
        plannedQty: (j['plannedQty'] as num?)?.toInt() ?? 0,
        doctorId: j['doctorId']?.toString() ?? '',
        doctorName: j['doctorName']?.toString() ?? '',
        productId: j['productId']?.toString() ?? '',
        productName: j['productName']?.toString() ?? '',
        batchId: j['batchId']?.toString() ?? '',
        batchNo: j['batchNo']?.toString() ?? '',
        fulfilledAt:
            DateTime.tryParse((j['fulfilledAt'] ?? '').toString())?.toLocal(),
      );

  final String id;
  final DateTime plannedDate;
  final ProductUnits units;
  final int plannedQty;
  final String doctorId;
  final String doctorName;
  final String productId;
  final String productName;
  final String batchId;
  final String batchNo;

  /// Set when this reservation has been consumed or deliberately released.
  /// Kept in plan history for the approved-plan view, but it must not seed a
  /// later visit on the same day a second time.
  final DateTime? fulfilledAt;
}

/// Territory shelves this user may see.
final sampleStockProvider =
    FutureProvider.family<List<TerritoryShelf>, String?>(
  (ref, territoryId) =>
      cachedScreenRead(ref, preferNetwork: ref.state.hasValue, path: '/samples/stock', module: 'samples',
        query: {if (territoryId != null) 'territoryId': territoryId},
        decode: (data) => ((data as Map)['items'] as List).whereType<Map>()
          .map((row) => TerritoryShelf.fromJson(Map<String, dynamic>.from(row))).toList(),
        publish: (value) => ref.state = AsyncData(value),
        reject: (e, s) => ref.state = AsyncError(e, s)),
);

/// A rep's planned samples across a whole month, keyed `YYYY-MM`.
///
/// The tour-plan screen edits a month at a time and needs every day's lines to
/// re-open a saved day with what was planned in it. Watching the per-day
/// provider thirty-one times would fire thirty-one requests for one screen.
final samplePlansForMonthProvider =
    FutureProvider.family<List<PlannedSample>, String>((ref, month) {
  final parts = month.split('-');
  final year = int.tryParse(parts.first) ?? DateTime.now().year;
  final m = parts.length > 1 ? int.tryParse(parts[1]) ?? 1 : 1;
  // Half-open, so the last day of the month is included and the first of the
  // next is not.
  final from = DateTime.utc(year, m, 1);
  final to = DateTime.utc(m == 12 ? year + 1 : year, m == 12 ? 1 : m + 1, 1);
  return ref.watch(samplesApiProvider).plans(from: from, to: to);
});

/// A rep's planned samples for one day.
final samplePlansProvider =
    FutureProvider.family<List<PlannedSample>, DateTime>(
  (ref, day) {
    final start = DateTime.utc(day.year, day.month, day.day);
    return ref.watch(samplesApiProvider).plans(
          from: start,
          to: start.add(const Duration(days: 1)),
        );
  },
);

typedef VisitSamplePlanKey = ({DateTime date, String doctorId});

/// Still-open planned samples for the exact doctor/day being logged.
final visitSamplePlansProvider =
    FutureProvider.family<List<PlannedSample>, VisitSamplePlanKey>(
        (ref, key) async {
  if (key.doctorId.isEmpty) return const [];
  final start = DateTime.utc(key.date.year, key.date.month, key.date.day);
  final rows = await ref.watch(samplesApiProvider).plans(
        from: start,
        to: start.add(const Duration(days: 1)),
        doctorId: key.doctorId,
      );
  return rows.where((row) => row.fulfilledAt == null).toList();
});

/// Keyed by (date, doctor): the answer differs per day, because the tour plan
/// for that date is one of the things that decides the territory.
final sampleAvailabilityProvider = FutureProvider.family<SampleAvailability,
    ({DateTime date, String? doctorId})>(
  (ref, key) => ref
      .watch(samplesApiProvider)
      .availability(date: key.date, doctorId: key.doctorId),
);
