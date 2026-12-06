import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

class TerritoryManager {
  const TerritoryManager({required this.id, required this.name});
  final String id;
  final String name;
}

class TerritoryOrgUnit {
  const TerritoryOrgUnit({required this.id, required this.name, required this.type});
  final String id;
  final String name;
  final String type;
}

class TerritoryRep {
  const TerritoryRep({required this.id, required this.name, required this.isPrimary, this.lastCheckInAt});
  final String id;
  final String name;
  final bool isPrimary;
  final DateTime? lastCheckInAt;

  factory TerritoryRep.fromJson(Map<String, dynamic> j) => TerritoryRep(
        id: j['id']?.toString() ?? '',
        name: j['name']?.toString() ?? '',
        isPrimary: j['isPrimary'] as bool? ?? false,
        lastCheckInAt: j['lastCheckInAt'] == null ? null : DateTime.tryParse(j['lastCheckInAt'].toString())?.toLocal(),
      );
}

/// A territory as a form needs it: just enough to choose one.
///
/// Separate from [Territory] because that carries a manager, an org unit, the
/// assigned reps and two aggregates the API computes per row. A picker needs a
/// name and a city, and asking for the rest makes opening a form wait on work
/// nobody is going to look at.
class AssignableTerritory {
  const AssignableTerritory({required this.id, required this.name, required this.city});

  final String id;
  final String name;
  final String city;

  factory AssignableTerritory.fromJson(Map<String, dynamic> j) => AssignableTerritory(
        id: j['id']?.toString() ?? '',
        name: j['name']?.toString() ?? '',
        city: j['city']?.toString() ?? '',
      );
}

class OperationalTerritory extends AssignableTerritory {
  const OperationalTerritory({
    required super.id,
    required super.name,
    required super.city,
    required this.isPrimary,
    required this.isHead,
    required this.assignmentType,
    this.latitude,
    this.longitude,
  });

  final bool isPrimary;
  final bool isHead;
  final String assignmentType;
  final double? latitude;
  final double? longitude;

  factory OperationalTerritory.fromJson(Map<String, dynamic> json) => OperationalTerritory(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        city: (json['city'] ?? '').toString(),
        isPrimary: json['isPrimary'] == true,
        isHead: json['isHead'] == true,
        assignmentType: (json['assignmentType'] ?? 'secondary').toString(),
        latitude: (json['latitude'] as num?)?.toDouble(),
        longitude: (json['longitude'] as num?)?.toDouble(),
      );
}
class Territory {
  const Territory({
    required this.id,
    required this.name,
    required this.city,
    required this.reps,
    required this.activeDoctors,
    required this.monthVisits,
    this.manager,
    this.orgUnit,
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters,
    this.address,
    this.source = 'manual',
    this.isActive = true,
    this.readiness = 'ready',
    this.state,
    this.district,
    this.headSource,
    this.headResolution,
  });

  final String id;
  final String name;
  final String city;
  final TerritoryManager? manager;
  final TerritoryOrgUnit? orgUnit;
  final List<TerritoryRep> reps;
  final double? latitude;
  final double? longitude;
  final int? geofenceRadiusMeters;
  final String? address;
  final String source;
  final bool isActive;
  final String readiness;
  final String? state;
  final String? district;
  final String? headSource;
  final String? headResolution;
  final int activeDoctors;
  final int monthVisits;

  bool get hasLocation => latitude != null && longitude != null;

  /// Web's fallback when the API's `address` is null but a location exists:
  /// the literal string `"{city} territory"`, used to seed the edit form.
  String get addressOrFallback => (address == null || address!.isEmpty) ? '$city Headquarter' : address!;

  /// Primary rep first, matching web's display sort in the assigned-reps list.
  List<TerritoryRep> get repsSortedByPrimary =>
      [...reps]..sort((a, b) => (b.isPrimary ? 1 : 0).compareTo(a.isPrimary ? 1 : 0));

  factory Territory.fromJson(Map<String, dynamic> j) {
    final manager = j['manager'] as Map<String, dynamic>?;
    final orgUnit = j['orgUnit'] as Map<String, dynamic>?;
    return Territory(
      id: j['id'].toString(),
      name: (j['name'] ?? '').toString(),
      city: (j['city'] ?? '').toString(),
      manager: manager == null ? null : TerritoryManager(id: manager['id'].toString(), name: manager['name'].toString()),
      orgUnit: orgUnit == null
          ? null
          : TerritoryOrgUnit(id: orgUnit['id'].toString(), name: orgUnit['name'].toString(), type: orgUnit['type'].toString()),
      reps: (j['reps'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => TerritoryRep.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
      latitude: (j['latitude'] as num?)?.toDouble(),
      longitude: (j['longitude'] as num?)?.toDouble(),
      geofenceRadiusMeters: (j['geofenceRadiusMeters'] as num?)?.toInt(),
      address: j['address']?.toString(),
      source: j['source']?.toString() ?? 'manual',
      isActive: j['isActive'] as bool? ?? true,
      readiness: j['readiness']?.toString() ?? 'ready',
      state: j['state']?.toString(),
      district: j['district']?.toString(),
      headSource: j['headSource']?.toString(),
      headResolution: j['headResolution']?.toString(),
      activeDoctors: (j['activeDoctors'] as num?)?.toInt() ?? 0,
      monthVisits: (j['monthVisits'] as num?)?.toInt() ?? 0,
    );
  }
}

/// What still references a territory, and therefore what deleting detaches.
class TerritoryUsage {
  const TerritoryUsage({
    required this.assignedReps,
    required this.legacyReps,
    required this.tourPlanDays,
    required this.total,
    this.message,
  });

  factory TerritoryUsage.fromJson(Map<String, dynamic> json) => TerritoryUsage(
        assignedReps: (json['assignedReps'] as num?)?.toInt() ?? 0,
        legacyReps: (json['legacyReps'] as num?)?.toInt() ?? 0,
        tourPlanDays: (json['tourPlanDays'] as num?)?.toInt() ?? 0,
        total: (json['total'] as num?)?.toInt() ?? 0,
      );

  /// Reps assigned through the join table. Removed with the territory.
  final int assignedReps;

  /// Reps still held by the legacy single-territory column. Unassigned.
  final int legacyReps;

  /// Tour plan days that would lose their territory.
  final int tourPlanDays;

  final int total;

  /// The server's own sentence, so web and mobile word the warning the same.
  final String? message;

  int get reps => assignedReps + legacyReps;
  bool get isEmpty => total == 0;

  TerritoryUsage withMessage(String? text) => TerritoryUsage(
        assignedReps: assignedReps,
        legacyReps: legacyReps,
        tourPlanDays: tourPlanDays,
        total: total,
        message: text,
      );
}

class TerritoriesApi {
  TerritoriesApi(this._dio);
  final Dio _dio;

  /// The API returns a bare array, not `{items: [...]}`.
  Future<List<Territory>> list() async {
    final r = await _dio.get<dynamic>('/territories');
    final raw = r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((row) => Territory.fromJson(Map<String, dynamic>.from(row))).toList();
  }

  Future<Territory?> create({
    required String name,
    required String city,
    required double latitude,
    required double longitude,
    required int geofenceRadiusMeters,
    required String address,
    String? managerId,
    String? orgUnitId,
  }) async {
    final r = await _dio.post<dynamic>('/territories', data: {
      'name': name,
      'city': city,
      'latitude': latitude,
      'longitude': longitude,
      'geofenceRadiusMeters': geofenceRadiusMeters,
      'address': address,
      if (managerId != null && managerId.isNotEmpty) 'managerId': managerId,
      if (orgUnitId != null) 'orgUnitId': orgUnitId,
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Territory.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Always sends the full geofence — the API's `PUT` schema requires it,
  /// matching web's `updateTerritory` (never `PATCH`, which is reserved for a
  /// finer-grained update no screen actually calls).
  Future<Territory?> update(
    String id, {
    required String name,
    required String city,
    required double latitude,
    required double longitude,
    required int geofenceRadiusMeters,
    required String address,
    String? managerId,
    String? orgUnitId,
  }) async {
    final r = await _dio.put<dynamic>('/territories/$id', data: {
      'name': name,
      'city': city,
      'latitude': latitude,
      'longitude': longitude,
      'geofenceRadiusMeters': geofenceRadiusMeters,
      'address': address,
      'managerId': managerId,
      if (orgUnitId != null) 'orgUnitId': orgUnitId,
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Territory.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Bulk-replaces every rep assignment for the territory. At most one entry
  /// may be primary — the API 400s otherwise, so callers should enforce that
  /// client-side before calling (web does; so does the mobile form).
  Future<bool> setAssignments(String id, List<({String repId, bool isPrimary})> assignments) async {
    final r = await _dio.put<dynamic>('/territories/$id/assignments', data: {
      'assignments': [for (final a in assignments) {'repId': a.repId, 'isPrimary': a.isPrimary}],
    });
    return (r.statusCode ?? 0) < 300;
  }

  /// Counts of everything still pointing at a territory.
  ///
  /// Asked before offering the delete, so the confirmation can say what would
  /// be detached rather than discovering it afterwards.
  Future<TerritoryUsage?> usage(String id) async {
    final r = await _dio.get<dynamic>('/territories/$id/usage');
    final raw = r.data;
    if (raw is! Map) return null;
    return TerritoryUsage.fromJson(Map<String, dynamic>.from(raw));
  }

  /// The territories this user may file a record under.
  ///
  /// Scoped by the API to the caller: a rep is only offered territories they
  /// hold, so the form never invites a choice the write then refuses.
  Future<List<AssignableTerritory>> assignable() async {
    final r = await _dio.get<dynamic>('/territories/assignable');
    final raw = r.data;
    final rows = raw is Map ? raw['territories'] : raw;
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((e) => AssignableTerritory.fromJson(Map<String, dynamic>.from(e)))
        .where((t) => t.id.isNotEmpty)
        .toList();
  }

  Future<List<OperationalTerritory>> operational() async {
    final response = await _dio.get<dynamic>('/territories/operational');
    final raw = response.data is Map ? response.data['territories'] : response.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => OperationalTerritory.fromJson(Map<String, dynamic>.from(row)))
        .where((territory) => territory.id.isNotEmpty)
        .toList();
  }

  /// Delete a territory.
  ///
  /// The API refuses with 409 while reps or tour plan days still reference it,
  /// and returns the counts. That refusal is deliberate: the schema cascades
  /// rep assignments and nulls the territory off tour plan days on its own, so
  /// the 409 is the only chance anyone gets to see what goes with it. Pass
  /// [force] once the user has been shown that and said yes.
  ///
  /// Returns null when the delete succeeded; a [TerritoryUsage] when it was
  /// refused and the caller needs to confirm.
  Future<TerritoryUsage?> delete(String id, {bool force = false}) async {
    try {
      await _dio.delete<dynamic>('/territories/$id', queryParameters: force ? {'force': 'true'} : null);
      return null;
    } on DioException catch (error) {
      final body = error.response?.data;
      if (error.response?.statusCode == 409 && body is Map && body['usage'] is Map) {
        return TerritoryUsage.fromJson(Map<String, dynamic>.from(body['usage'] as Map))
            .withMessage(body['message']?.toString());
      }
      rethrow;
    }
  }
}

final territoriesApiProvider = Provider<TerritoriesApi>((ref) => TerritoriesApi(ref.watch(apiClientProvider)));

final territoriesListProvider = FutureProvider<List<Territory>>((ref) => ref.watch(territoriesApiProvider).list());

/// Cached for the session: the list changes when an admin edits the territory
/// master, which is rare, and every entity form reads it.
final assignableTerritoriesProvider = FutureProvider<List<AssignableTerritory>>(
  (ref) => ref.watch(territoriesApiProvider).assignable(),
);

final operationalTerritoriesProvider = FutureProvider<List<OperationalTerritory>>(
  (ref) => ref.watch(territoriesApiProvider).operational(),
);
