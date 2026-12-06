import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';

/// Mirrors the `Chemist` model in `apps/api/prisma/schema.prisma`.
///
/// The model previously carried 11 of the record's fields, so the list could
/// not show owner, email or credit terms, and — more importantly — editing a
/// chemist had nothing to pre-fill from.
class Chemist {
  const Chemist({
    required this.id,
    required this.name,
    required this.tier,
    this.ownerName,
    this.contactName,
    this.contactPerson,
    this.phone,
    this.phone2,
    this.email,
    this.address,
    this.city,
    this.district,
    this.state,
    this.pincode,
    this.territory,
    this.territoryId,
    this.orgPlacement,
    this.dlNo,
    this.gstNo,
    this.foodLicenseNo,
    this.stockistId,
    this.stockistName,
    this.creditLimit,
    this.creditDays,
    this.isActive = true,
    this.recentOrders = const [],
    this.stockOnHand = const [],
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters,
  });

  final String id;
  final String name;
  final String tier; // A, B, C
  final String? ownerName;

  /// Display-only on web too — it is carried through an edit rather than
  /// exposed as an input, so an existing value is never silently dropped.
  final String? contactName;
  final String? contactPerson;
  final String? phone;
  final String? phone2;
  final String? email;
  final String? address;
  final String? city;
  final String? district;
  final String? state;
  final String? pincode;
  final String? territory;

  /// Territory master reference. Null on rows that predate the master.
  final String? territoryId;
  final Map<String, dynamic>? orgPlacement;

  String get placementPath {
    final route = orgPlacement?['route'] is Map
        ? (orgPlacement!['route'] as Map)['name']?.toString()
        : null;
    final area = orgPlacement?['area'] is Map
        ? (orgPlacement!['area'] as Map)['name']?.toString()
        : null;
    return [territory, route, area].whereType<String>().where((v) => v.trim().isNotEmpty).join(' · ');
  }
  final String? dlNo;
  final String? gstNo;
  final String? foodLicenseNo;
  final String? stockistId;
  final String? stockistName;

  /// Money. Separate from [creditDays] — the model used to have a single
  /// `creditLimitDays` field read from a key the API never returns, so it was
  /// always null and both real values were invisible.
  final double? creditLimit;
  final int? creditDays;

  /// `DELETE /chemists/:id` is a soft delete that flips this flag.
  final bool isActive;
  final double? latitude;
  final double? longitude;
  final int? geofenceRadiusMeters;

  /// Populated only by `GET /chemists/:id`; the list endpoint does not carry
  /// them, so both are empty on a row that came from the list.
  final List<ChemistOrder> recentOrders;
  final List<ChemistStock> stockOnHand;

  factory Chemist.fromJson(Map<String, dynamic> j) {
    String? str(String key) {
      final value = j[key]?.toString();
      return (value == null || value.isEmpty) ? null : value;
    }

    return Chemist(
      id: j['id'] as String,
      name: j['name'] as String,
      tier: (j['tier'] ?? 'C') as String,
      ownerName: str('ownerName'),
      contactName: str('contactName'),
      contactPerson: str('contactPerson'),
      phone: str('phone'),
      phone2: str('phone2'),
      email: str('email'),
      address: str('address'),
      city: str('city'),
      district: str('district'),
      state: str('state'),
      pincode: str('pincode'),
      territory: str('territory'),
      territoryId: str('territoryId'),
      orgPlacement: j['orgPlacement'] is Map
          ? Map<String, dynamic>.from(j['orgPlacement'] as Map)
          : null,
      dlNo: str('dlNo'),
      gstNo: str('gstNo'),
      foodLicenseNo: str('foodLicenseNo'),
      stockistId: str('stockistId'),
      stockistName: (j['stockistName'] ?? j['stockist']?['name'])?.toString(),
      // Prisma Decimal arrives as a string over JSON.
      creditLimit: double.tryParse(j['creditLimit']?.toString() ?? ''),
      creditDays: int.tryParse(j['creditDays']?.toString() ?? ''),
      isActive: j['isActive'] as bool? ?? true,
      latitude: (j['latitude'] as num?)?.toDouble(),
      longitude: (j['longitude'] as num?)?.toDouble(),
      geofenceRadiusMeters: (j['geofenceRadiusMeters'] as num?)?.toInt(),
      recentOrders: (j['recentOrders'] as List?)
              ?.whereType<Map<String, dynamic>>()
              .map(ChemistOrder.fromJson)
              .toList() ??
          const [],
      // The endpoint calls it `inventory`; it is the shop's stock on hand.
      stockOnHand: (j['inventory'] as List?)
              ?.whereType<Map<String, dynamic>>()
              .map(ChemistStock.fromJson)
              .toList() ??
          const [],
    );
  }
}

/// One row of `recentOrders` from `GET /chemists/:id`.
///
/// The endpoint has always returned the last ten secondary orders and the
/// chemist's stock on hand; the mobile model parsed neither, so both were
/// decoded and thrown away on every detail open.
class ChemistOrder {
  const ChemistOrder({
    required this.id,
    required this.orderDate,
    required this.status,
    required this.totalValue,
    this.repName,
  });

  final String id;
  final DateTime? orderDate;
  final String status;
  final double totalValue;
  final String? repName;

  factory ChemistOrder.fromJson(Map<String, dynamic> j) => ChemistOrder(
        id: (j['id'] ?? '').toString(),
        orderDate: DateTime.tryParse((j['orderDate'] ?? '').toString())?.toLocal(),
        status: (j['status'] ?? '').toString(),
        totalValue: (j['totalValue'] as num?)?.toDouble() ?? 0,
        repName: j['repName'] as String?,
      );
}

/// One row of `inventory` from `GET /chemists/:id` — the shop's stock on hand.
class ChemistStock {
  const ChemistStock({
    required this.productId,
    required this.productName,
    required this.quantity,
    this.category,
    this.updatedAt,
  });

  final String productId;
  final String productName;
  final int quantity;
  final String? category;
  final DateTime? updatedAt;

  bool get isStockout => quantity <= 0;

  factory ChemistStock.fromJson(Map<String, dynamic> j) => ChemistStock(
        productId: (j['productId'] ?? '').toString(),
        productName: (j['productName'] ?? 'Unnamed product').toString(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        category: j['category'] as String?,
        updatedAt: DateTime.tryParse((j['updatedAt'] ?? '').toString())?.toLocal(),
      );
}

class ChemistsApi {
  ChemistsApi(this._dio);
  final Dio _dio;

  /// `GET /chemists` accepts `q`, `city`, `territory`, `stockistId`, `tier` and
  /// `isActive`; this only ever sent three of them, so the screen had no way to
  /// narrow by city, stockist or active state and filtered what it had in Dart
  /// instead. Over a `limit`-capped fetch that silently misses every chemist
  /// past the cap.
  Future<List<Chemist>> list({
    String? query,
    String? tier,
    String? city,
    String? stockistId,
    bool? isActive,
    int limit = 100,
  }) async {
    final r = await _dio.get<dynamic>('/chemists', queryParameters: {
      if (query != null && query.isNotEmpty) 'q': query,
      if (tier != null) 'tier': tier,
      if (city != null && city.isNotEmpty) 'city': city,
      if (stockistId != null && stockistId.isNotEmpty) 'stockistId': stockistId,
      // The API reads this as the literal strings "true"/"false" — it rejects a
      // bare boolean coercion, deliberately, so `?isActive=false` really does
      // return the inactive rows.
      if (isActive != null) 'isActive': isActive ? 'true' : 'false',
      'limit': limit,
    });
    final raw = r.data is Map ? (r.data['items'] ?? r.data['data']) : r.data;
    if (raw is List) {
      return raw.whereType<Map<String, dynamic>>().map(Chemist.fromJson).toList();
    }
    return const [];
  }

  Future<Chemist?> getById(String id) async {
    final r = await _dio.get<dynamic>('/chemists/$id');
    if (r.statusCode == 200 && r.data is Map<String, dynamic>) {
      return Chemist.fromJson(r.data as Map<String, dynamic>);
    }
    return null;
  }

  Future<Chemist?> create(Map<String, dynamic> data) async {
    final r = await _dio.post<dynamic>('/chemists', data: data);
    if (r.statusCode != null && r.statusCode! < 300 && r.data is Map<String, dynamic>) {
      return Chemist.fromJson(r.data as Map<String, dynamic>);
    }
    return null;
  }

  Future<bool> update(String id, Map<String, dynamic> data) async {
    final r = await _dio.patch<dynamic>('/chemists/$id', data: data);
    return (r.statusCode ?? 0) < 300;
  }

  /// Soft delete — the API flips `isActive` rather than removing the row, so
  /// order history stays intact. Restricted to admin/super_admin server-side.
  Future<bool> deactivate(String id) async {
    final r = await _dio.delete<dynamic>('/chemists/$id');
    return (r.statusCode ?? 0) < 300;
  }

  /// The inverse of [deactivate], matching web's active toggle.
  Future<bool> setActive(String id, bool isActive) =>
      update(id, {'isActive': isActive});
}

final chemistsApiProvider = Provider<ChemistsApi>((ref) => ChemistsApi(ref.watch(apiClientProvider)));

/// The whole active list, unfiltered — what the RCPA and POB pickers need.
final chemistsListProvider = FutureProvider<List<Chemist>>(
  (ref) => ref.watch(chemistsApiProvider).list(),
);

/// Server-side narrowing for the chemist list screen.
///
/// City, stockist and active state go to the API rather than being applied in
/// Dart, because the fetch is `limit`-capped and filtering the fetched page
/// would silently hide every match past the cap.
///
/// Tier is deliberately **not** here. It is a three-way facet over whatever the
/// server returned, applied client-side so the chips can keep showing live
/// counts; sending it upstream would make every count read `0` except the
/// selected one.
@immutable
class ChemistFilter {
  const ChemistFilter({this.query = '', this.city, this.stockistId, this.isActive = true});

  final String query;
  final String? city;
  final String? stockistId;
  final bool isActive;

  ChemistFilter copyWith({
    String? query,
    String? city,
    String? stockistId,
    bool? isActive,
    bool clearCity = false,
    bool clearStockist = false,
  }) =>
      ChemistFilter(
        query: query ?? this.query,
        city: clearCity ? null : (city ?? this.city),
        stockistId: clearStockist ? null : (stockistId ?? this.stockistId),
        isActive: isActive ?? this.isActive,
      );

  bool get isNarrowed => city != null || stockistId != null || !isActive;

  // Value equality is not optional for a family key: without it every rebuild
  // constructs a new key, Riverpod treats it as a new provider, and the screen
  // refetches on every frame.
  @override
  bool operator ==(Object other) =>
      other is ChemistFilter &&
      other.query == query &&
      other.city == city &&
      other.stockistId == stockistId &&
      other.isActive == isActive;

  @override
  int get hashCode => Object.hash(query, city, stockistId, isActive);
}

final chemistsFilteredProvider =
    FutureProvider.family<List<Chemist>, ChemistFilter>((ref, filter) {
  return cachedScreenRead(ref, preferNetwork: ref.state.hasValue,
      path: '/chemists',
      module: 'chemists',
      query: {
        if (filter.query.isNotEmpty) 'q': filter.query,
        if (filter.city != null && filter.city!.isNotEmpty) 'city': filter.city,
        if (filter.stockistId != null && filter.stockistId!.isNotEmpty)
          'stockistId': filter.stockistId,
        'isActive': filter.isActive.toString(),
        'limit': 100,
      },
      decode: (data) {
        final raw = data is Map ? (data['items'] ?? data['data']) : data;
        return (raw as List)
            .whereType<Map<String, dynamic>>()
            .map(Chemist.fromJson)
            .toList();
      },
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s));
});

final chemistDetailProvider = FutureProvider.family<Chemist?, String>(
  (ref, id) => ref.watch(chemistsApiProvider).getById(id),
);
