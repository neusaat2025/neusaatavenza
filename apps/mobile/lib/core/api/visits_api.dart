import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';
import '../models/product_units.dart';
import 'json_num.dart';

/// A sample handed over during a visit.
class VisitSample {
  const VisitSample({required this.id, required this.productName, required this.quantity, this.category, this.units = const ProductUnits()});
  final String id;
  final String productName;
  final int quantity;
  final ProductUnits units;
  final String? category;

  factory VisitSample.fromJson(Map<String, dynamic> j) {
    final product = j['product'];
    return VisitSample(
      id: (j['id'] ?? '').toString(),
      productName: (product is Map ? product['name'] : null)?.toString() ?? 'Product',
      category: (product is Map ? product['category'] : null)?.toString(),
      quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
    );
  }
}

/// An expense claimed against a visit.
class VisitExpense {
  const VisitExpense({required this.id, required this.category, required this.amount});
  final String id;
  final String category;
  final double amount;

  factory VisitExpense.fromJson(Map<String, dynamic> j) => VisitExpense(
        id: (j['id'] ?? '').toString(),
        category: (j['category'] as String?) ?? 'other',
        amount: jsonDoubleOrNull(j['amount']) ?? 0,
      );
}

/// The DCR generated from a completed visit.
class VisitDcr {
  const VisitDcr({required this.id, required this.status, this.date});
  final String id;
  final String status;
  final DateTime? date;

  factory VisitDcr.fromJson(Map<String, dynamic> j) => VisitDcr(
        id: (j['id'] ?? '').toString(),
        status: (j['status'] as String?) ?? 'draft',
        date: DateTime.tryParse((j['date'] ?? '').toString())?.toLocal(),
      );
}

class Visit {
  const Visit({
    required this.id,
    required this.doctorId,
    required this.doctorName,
    this.targetCode,
    required this.scheduledAt,
    required this.status,
    this.visitType = 'doctor',
    this.specialty,
    this.city,
    this.repId,
    this.repName,
    this.repEmail,
    this.accompaniedById,
    this.accompaniedByName,
    this.completedAt,
    this.feedbackScore,
    this.missedReason,
    this.notes,
    this.latitude,
    this.longitude,
    this.samples = const [],
    this.expenses = const [],
    this.dcr,
  });

  final String id;
  final String doctorId;
  final String doctorName;

  /// The client's own code (`MGCH000001`) — how reps recognise them, and what
  /// disambiguates two clients sharing a name.
  final String? targetCode;

  /// When the visit is (or was) due. Read from `scheduledAt`.
  ///
  /// This used to read `json['date']`, falling back to `json['createdAt']`.
  /// Neither exists on the Visit model, and the list endpoint returns neither —
  /// so the whole chain collapsed to `DateTime.now()` and **every row in the
  /// list showed the current date and time**.
  final DateTime scheduledAt;

  final String status;
  final String visitType;
  final String? specialty;
  final String? city;
  final String? repId;
  final String? repName;
  final String? repEmail;
  final String? accompaniedById;
  final String? accompaniedByName;
  final DateTime? completedAt;
  final int? feedbackScore;
  final String? missedReason;
  final String? notes;

  // Read from `latitude`/`longitude`. The model previously read `lat`/`lng`,
  // which the API never sends, so coordinates were always null and the map on
  // the detail screen could never render.
  final double? latitude;
  final double? longitude;

  final List<VisitSample> samples;
  final List<VisitExpense> expenses;
  final VisitDcr? dcr;

  bool get hasLocation => latitude != null && longitude != null;

  /// Only a planned visit still in the future can be edited or deleted —
  /// the API answers 409 `only_planned` / `visit_past` otherwise.
  bool get isEditable => status == 'planned' && scheduledAt.isAfter(DateTime.now());

  double get expenseTotal => expenses.fold(0, (sum, e) => sum + e.amount);

  /// Handles both shapes the API returns: the flat list row, and the nested
  /// detail record with `doctor`/`rep`/`samples` relations included.
  factory Visit.fromJson(Map<String, dynamic> json) {
    Map<String, dynamic>? nested(String key) {
      final value = json[key];
      return value is Map ? Map<String, dynamic>.from(value) : null;
    }

    // Detail includes all four; only one is ever set.
    final target = nested('doctor') ?? nested('chemist') ?? nested('stockist') ?? nested('farm');
    final rep = nested('rep');
    final accompanied = nested('accompaniedBy');

    List<T> listOf<T>(String key, T Function(Map<String, dynamic>) build) {
      final raw = json[key];
      if (raw is! List) return const [];
      return raw.whereType<Map>().map((m) => build(Map<String, dynamic>.from(m))).toList();
    }

    return Visit(
      id: (json['id'] ?? '').toString(),
      visitType: (json['targetType'] as String?) ?? (json['visitType'] as String?) ?? 'doctor',
      doctorId: (json['doctorId'] ??
              json['chemistId'] ??
              json['stockistId'] ??
              json['farmId'] ??
              target?['id'] ??
              '')
          .toString(),
      // `targetName` first: `doctorName` carries whichever entity the visit
      // points at, which is why every call read as a doctor visit.
      doctorName: (json['targetName'] as String?) ??
          (target?['name'] as String?) ??
          (json['doctorName'] as String?) ??
          'Unnamed',
      targetCode: (json['targetCode'] as String?) ?? target?['code'] as String?,
      specialty: (target?['specialty'] as String?) ?? (json['specialty'] as String?),
      city: (target?['city'] as String?) ?? (json['city'] as String?),
      scheduledAt: DateTime.tryParse((json['scheduledAt'] ?? '').toString())?.toLocal() ??
          DateTime.tryParse((json['createdAt'] ?? '').toString())?.toLocal() ??
          DateTime.now(),
      completedAt: DateTime.tryParse((json['completedAt'] ?? '').toString())?.toLocal(),
      status: (json['status'] as String?) ?? 'planned',
      repId: (json['repId'] ?? rep?['id'])?.toString(),
      repName: (rep?['name'] as String?) ?? (json['repName'] as String?),
      repEmail: rep?['email'] as String?,
      accompaniedById: (json['accompaniedById'] ?? accompanied?['id'])?.toString(),
      accompaniedByName:
          (accompanied?['name'] as String?) ?? (json['accompaniedByName'] as String?),
      feedbackScore: (json['feedbackScore'] as num?)?.toInt(),
      missedReason: json['missedReason'] as String?,
      notes: json['notes'] as String?,
      latitude: (json['latitude'] as num?)?.toDouble(),
      longitude: (json['longitude'] as num?)?.toDouble(),
      samples: listOf('samples', VisitSample.fromJson),
      expenses: listOf('expenses', VisitExpense.fromJson),
      dcr: nested('dcr') == null ? null : VisitDcr.fromJson(nested('dcr')!),
    );
  }
}

class Doctor {
  final String? qualification;
  const Doctor({
    this.qualification,
    required this.id,
    required this.name,
    this.specialty,
    this.city,
    this.tier,
    this.hospital,
    this.territory,
    this.territoryId,
    this.orgPlacement,
    this.phone,
    this.lastVisitAt,
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters,
  });
  final String id;
  final String name;
  final String? specialty;
  final String? city;
  final String? tier;
  final String? hospital;
  final String? territory;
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
  /// The API's `doctorListItem` has always returned this; the model just never
  /// read it, so the list could not offer a call action.
  final String? phone;
  final DateTime? lastVisitAt;
  final double? latitude;
  final double? longitude;
  final int? geofenceRadiusMeters;

  factory Doctor.fromJson(Map<String, dynamic> j) => Doctor(
        id: j['id'] as String,
        name: j['name'] as String,
        specialty: j['specialty'] as String?,
        qualification: j['qualification'] as String?,
        city: j['city'] as String?,
        tier: j['tier'] as String?,
        hospital: j['hospital'] as String?,
        territory: (j['headquarter'] is Map
                ? (j['headquarter'] as Map)['name']
                : j['territory'])
            ?.toString(),
        territoryId: (j['headquarter'] is Map
                ? (j['headquarter'] as Map)['id']
                : j['territoryId'])
            ?.toString(),
        orgPlacement: j['orgPlacement'] is Map
            ? Map<String, dynamic>.from(j['orgPlacement'] as Map)
            : null,
        phone: j['phone'] as String?,
        lastVisitAt: j['lastVisitAt'] != null ? DateTime.tryParse(j['lastVisitAt'] as String)?.toLocal() : null,
        latitude: (j['latitude'] as num?)?.toDouble(),
        longitude: (j['longitude'] as num?)?.toDouble(),
        geofenceRadiusMeters: (j['geofenceRadiusMeters'] as num?)?.toInt(),
      );
}

/// One server page of visits, with the paging metadata the list needs.
/// Per-status counts for the whole filtered set, grouped server-side.
///
/// Counted over the same `where` as the rows, so the summary and the list
/// cannot disagree — a count taken from the loaded page would describe 20 rows
/// while being labelled the total.
class VisitSummary {
  const VisitSummary({
    this.total = 0, this.planned = 0, this.inProgress = 0,
    this.completed = 0, this.missed = 0,
  });

  final int total;
  final int planned;
  final int inProgress;
  final int completed;
  final int missed;

  factory VisitSummary.fromJson(Map<String, dynamic> j) => VisitSummary(
        total: (j['total'] as num?)?.toInt() ?? 0,
        planned: (j['planned'] as num?)?.toInt() ?? 0,
        inProgress: (j['in_progress'] as num?)?.toInt() ?? 0,
        completed: (j['completed'] as num?)?.toInt() ?? 0,
        missed: (j['missed'] as num?)?.toInt() ?? 0,
      );
}

class VisitPage {
  const VisitPage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
    this.summary,
  });

  final VisitSummary? summary;

  final List<Visit> items;
  final int page;

  /// Total matching the server-side filters, across all pages.
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;
}

class VisitsApi {
  VisitsApi(this._dio);
  final Dio _dio;

  /// One page of visits, with every filter applied server-side.
  ///
  /// Only `from`/`to` used to reach the database; status, entity type, city and
  /// search were filtered over whatever page happened to be loaded, so they
  /// searched 20 rows of a much larger set and reported the rest as absent.
  Future<VisitPage> list({
    int page = 1,
    int limit = 20,
    DateTime? from,
    DateTime? to,
    String? doctorId,
    String? mrId,
    String? status,
    String? visitType,
    String? entityId,
    String? city,
    String? q,
  }) async {
    final r = await _dio.get<dynamic>('/visits', queryParameters: {
      'page': page,
      'limit': limit,
      if (from != null) 'from': from.toIso8601String(),
      if (to != null) 'to': to.toIso8601String(),
      if (doctorId != null) 'doctorId': doctorId,
      if (mrId != null) 'mrId': mrId,
      if (status != null && status.isNotEmpty) 'status': status,
      if (visitType != null && visitType.isNotEmpty) 'visitType': visitType,
      if (entityId != null && entityId.isNotEmpty) 'entityId': entityId,
      if (city != null && city.isNotEmpty) 'city': city,
      if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
    });
    final data = r.data;
    if (data is Map) {
      final raw = data['items'];
      return VisitPage(
        items: raw is List
            ? raw.whereType<Map<String, dynamic>>().map(Visit.fromJson).toList()
            : const [],
        page: (data['page'] as num?)?.toInt() ?? page,
        total: (data['total'] as num?)?.toInt() ?? 0,
        totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
        summary: data['summary'] is Map<String, dynamic>
            ? VisitSummary.fromJson(data['summary'] as Map<String, dynamic>)
            : null,
      );
    }
    if (data is List) {
      final items = data.whereType<Map<String, dynamic>>().map(Visit.fromJson).toList();
      return VisitPage(items: items, page: 1, total: items.length, totalPages: 1);
    }
    return const VisitPage(items: [], page: 1, total: 0, totalPages: 1);
  }

  Future<Visit?> getById(String id) async {
    final r = await _dio.get<dynamic>('/visits/$id');
    if (r.statusCode == 200 && r.data is Map<String, dynamic>) {
      return Visit.fromJson(r.data as Map<String, dynamic>);
    }
    return null;
  }

  /// Reschedule or re-target a planned visit.
  ///
  /// The API accepts only these three fields, and rejects the call with 409
  /// unless the visit is still `planned` and in the future.
  Future<Visit> update(
    String id, {
    String? doctorId,
    DateTime? scheduledAt,
    String? notes,
  }) async {
    final r = await _dio.patch<dynamic>('/visits/$id', data: {
      if (doctorId != null) 'doctorId': doctorId,
      if (scheduledAt != null) 'scheduledAt': scheduledAt.toIso8601String(),
      // Sent even when empty so a note can be cleared — the API models it as
      // nullable, unlike the other two.
      if (notes != null) 'notes': notes.isEmpty ? null : notes,
    });
    return Visit.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Remove a planned future visit (409 in any other state).
  Future<void> delete(String id) => _dio.delete<dynamic>('/visits/$id');

  /// Search the doctor directory.
  ///
  /// The query parameter is `search`. This sent `q`, which `ListQuery` in
  /// apps/api/src/routes/doctors.ts does not declare — Zod dropped it and the
  /// route answered with the unfiltered first `limit` doctors. Every doctor
  /// search box in the app (directory, visit edit, RCPA, tour-plan day editor,
  /// detailing, expense filters, event invites) returned the same list no
  /// matter what was typed.
  Future<List<Doctor>> listDoctors({String? query, int limit = 100}) async {
    final r = await _dio.get<dynamic>('/clients/options', queryParameters: {
      'type': 'doctor', 'scope': 'operational',
      if (query != null && query.isNotEmpty) 'search': query,
      'limit': limit,
    });
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is List) {
      return raw.whereType<Map<String, dynamic>>().map(Doctor.fromJson).toList();
    }
    return const [];
  }
}

final visitsApiProvider = Provider<VisitsApi>((ref) => VisitsApi(ref.watch(apiClientProvider)));

/// Server-side slice of the visit list — every filter, not just the dates.
///
/// This carried only `page`/`from`/`to`, and the screen filtered the loaded
/// page for the rest. A record is used so the provider family keys on the whole
/// filter set: change any one of these and Riverpod refetches, which is what
/// makes the filters reach the database instead of an in-memory list.
typedef VisitListQuery = ({
  int page,
  DateTime? from,
  DateTime? to,
  String status,
  String visitType,
  String city,
  String q,
});

const kVisitListQuery = (
  page: 1, from: null, to: null,
  status: '', visitType: '', city: '', q: '',
);

final visitsPageProvider = FutureProvider.family<VisitPage, VisitListQuery>(
  (ref, q) => ref.watch(visitsApiProvider).list(
        page: q.page,
        from: q.from,
        to: q.to,
        status: q.status,
        visitType: q.visitType,
        city: q.city,
        q: q.q,
      ),
);

/// Unfiltered first page — used where a screen just needs "recent visits"
/// without the list screen's filter state.
final visitsListProvider = FutureProvider<List<Visit>>(
  (ref) async =>
      (await ref.watch(visitsPageProvider(kVisitListQuery).future)).items,
);

final doctorsQueryProvider =
    FutureProvider.family<List<Doctor>, String>((ref, q) {
  return cachedScreenRead(ref, preferNetwork: ref.state.hasValue,
      path: '/clients/options',
      query: {
        'type': 'doctor',
        'scope': 'operational',
        if (q.isNotEmpty) 'search': q,
        'limit': 100
      },
      decode: (data) {
        final raw = data is Map ? data['items'] : data;
        return (raw as List)
            .whereType<Map<String, dynamic>>()
            .map(Doctor.fromJson)
            .toList();
      },
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s));
});

class DoctorDirectoryPage {
  const DoctorDirectoryPage(this.items, this.counts);
  final List<Doctor> items;
  final Map<String,int> counts;
}
final doctorDirectoryProvider = FutureProvider.family<DoctorDirectoryPage,String>((ref, key) {
  return cachedScreenRead(ref, preferNetwork: ref.state.hasValue, path:'/doctors', allPages:true,
    query:{...Map<String,dynamic>.from(jsonDecode(key) as Map),'limit':100},
    decode:(data) {
      final map = Map<String,dynamic>.from(data as Map);
      return DoctorDirectoryPage((map['items'] as List).whereType<Map<String,dynamic>>().map(Doctor.fromJson).toList(),
        Map<String,dynamic>.from(map['categoryCounts'] as Map? ?? {}).map((key,value)=>MapEntry(key,(value as num).toInt())));
    },
    publish:(value)=>ref.state=AsyncData(value),reject:(e,s)=>ref.state=AsyncError(e,s));
});

/// A teammate who can be recorded as accompanying a visit (joint working).
class Colleague {
  const Colleague({required this.id, required this.name, required this.role, this.relationship, this.depth = 0});

  factory Colleague.fromJson(Map<String, dynamic> json) => Colleague(
        id: json['id']?.toString() ?? '',
        name: json['name']?.toString() ?? 'Unnamed',
        role: json['role']?.toString() ?? '',
        relationship: json['relationship']?.toString(),
        depth: (json['depth'] as num?)?.toInt() ?? 0,
      );

  final String id;
  final String name;
  final String role;
  final String? relationship;
  final int depth;
}

/// Colleagues for the joint-working picker.
///
/// Uses `/users/colleagues` rather than `/team` or `/admin/users`: a rep holds
/// `team: none` and `users: none` in the default RBAC matrix, so those are not
/// available to the very people who need to record who accompanied them.
final colleaguesProvider = FutureProvider<List<Colleague>>((ref) async {
  final r = await ref.watch(apiClientProvider).get<dynamic>('/users/colleagues');
  final raw = r.data is Map ? r.data['items'] : r.data;
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((row) => Colleague.fromJson(Map<String, dynamic>.from(row)))
      .where((c) => c.id.isNotEmpty)
      .toList();
});

/// The four things a visit can be logged against.
///
/// `POST /visits` has always accepted all four (`visitType` plus the matching
/// id), and web offers all four — but mobile could only log doctor visits, so
/// a rep standing in a chemist's shop had no way to record being there.
enum VisitTargetType { doctor, chemist, stockist, farm }

extension VisitTargetTypeX on VisitTargetType {
  String get wire => name;
  /// Request field the API expects for this type, e.g. `chemistId`.
  String get idField => '${name}Id';
  String get label => switch (this) {
    VisitTargetType.doctor => 'Doctor',
    VisitTargetType.chemist => 'Chemist',
    VisitTargetType.stockist => 'Stockist',
    VisitTargetType.farm => 'Farm',
  };
  String get endpoint => switch (this) {
    VisitTargetType.doctor => '/doctors',
    VisitTargetType.chemist => '/chemists',
    VisitTargetType.stockist => '/stockists',
    VisitTargetType.farm => '/farms',
  };
}

/// A uniform view over the four entity types so the picker and payload code
/// don't need a branch per type.
class VisitTarget {
  const VisitTarget({
    required this.type,
    required this.id,
    required this.name,
    this.subtitle,
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters,
    this.tier,
  });

  factory VisitTarget.fromJson(VisitTargetType type, Map<String, dynamic> json) {
    String? str(String key) {
      final value = json[key]?.toString();
      return (value == null || value.trim().isEmpty) ? null : value;
    }

    // Each entity names its secondary line differently; take the first that
    // has a value rather than showing an empty subtitle.
    final primary = [str('specialty'), str('ownerName'), str('contactPerson'), str('city')]
        .whereType<String>()
        .firstOrNull;
    final headquarter = json['headquarter'] is Map
        ? (json['headquarter'] as Map)['name']?.toString()
        : str('territory');
    final placement = json['orgPlacement'];
    final route = placement is Map && placement['route'] is Map
        ? (placement['route'] as Map)['name']?.toString()
        : null;
    final area = placement is Map && placement['area'] is Map
        ? (placement['area'] as Map)['name']?.toString()
        : null;
    final placementPath = (headquarter ?? '').isEmpty
        ? null
        : [headquarter, route, area].whereType<String>().where((v) => v.trim().isNotEmpty).join(' · ');
    final parts = [primary, placementPath].whereType<String>().toList();

    return VisitTarget(
      type: type,
      id: json['id']?.toString() ?? '',
      name: str('name') ?? str('firmName') ?? str('farmName') ?? 'Unnamed',
      subtitle: parts.isEmpty ? null : parts.join(' · '),
      latitude: (json['latitude'] as num?)?.toDouble(),
      longitude: (json['longitude'] as num?)?.toDouble(),
      geofenceRadiusMeters: (json['geofenceRadiusMeters'] as num?)?.toInt(),
      tier: str('tier'),
    );
  }

  final VisitTargetType type;
  final String id;
  final String name;
  final String? subtitle;
  final double? latitude;
  final double? longitude;
  final int? geofenceRadiusMeters;
  final String? tier;
}

class VisitTargetQuery {
  const VisitTargetQuery(this.type, this.query, {this.territoryId});
  final VisitTargetType type;
  final String query;
  final String? territoryId;

  @override
  bool operator ==(Object other) =>
      other is VisitTargetQuery && other.type == type && other.query == query && other.territoryId == territoryId;

  @override
  int get hashCode => Object.hash(type, query, territoryId);
}

final visitTargetsProvider =
    FutureProvider.family<List<VisitTarget>, VisitTargetQuery>((ref, arg) async {
  final dio = ref.watch(apiClientProvider);
  final r = await dio.get<dynamic>(
      arg.territoryId == null ? '/clients/options' : '/tour-plan/options', queryParameters: {
    if (arg.territoryId == null) 'scope': 'operational',
    if (arg.territoryId == null) 'type': arg.type.wire,
    if (arg.territoryId != null) 'territoryId': arg.territoryId,
    if (arg.territoryId != null) 'type': arg.type.wire,
    if (arg.query.isNotEmpty) 'q': arg.query,
    'limit': 100,
  });
  final raw = r.data is Map ? (r.data['items'] ?? r.data['rows'] ?? r.data['data']) : r.data;
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((row) => VisitTarget.fromJson(arg.type, Map<String, dynamic>.from(row)))
      .where((target) => target.id.isNotEmpty)
      .toList();
});
