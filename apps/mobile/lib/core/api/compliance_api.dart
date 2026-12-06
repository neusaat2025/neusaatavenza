import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Human-readable names for integrity flags.
///
/// Copy convention carried over from web: this surface never says "fraud" or
/// "cheat" — it is framed as *location verification*. Reps also never see
/// their own score.
const complianceFlagLabels = <String, String>{
  'mock_location': 'Mock location',
  'mock_package_installed': 'Mock-GPS app present',
  'dev_mode_enabled': 'Developer options on',
  'gps_stale': 'Stale GPS',
  'gps_very_stale': 'Very stale GPS',
  'poor_accuracy': 'Low accuracy',
  'geofence_soft': 'Outside 300m',
  'geofence_hard': 'Outside 1.5km',
  'geofence_extreme': 'Outside 5km',
  'speed_implausible': 'Implausible speed',
  'in_motion': 'In motion',
  'low_movement_variance': 'Low movement variance',
  'ip_country_mismatch': 'IP country mismatch',
  'cell_country_mismatch': 'Cell country mismatch',
  'duplicate_location': 'Duplicate location',
};

String humaniseComplianceFlag(String flag) =>
    complianceFlagLabels[flag] ?? flag.replaceAll('_', ' ');

/// Severity band for an integrity score, matching web's `scoreToneClass`
/// thresholds exactly: ≥81 danger, ≥61 warning, ≥31 neutral, else success.
enum ComplianceScoreTone { danger, warning, neutral, success }

ComplianceScoreTone complianceScoreTone(int score) {
  if (score >= 81) return ComplianceScoreTone.danger;
  if (score >= 61) return ComplianceScoreTone.warning;
  if (score >= 31) return ComplianceScoreTone.neutral;
  return ComplianceScoreTone.success;
}

/// The three list filters web offers.
enum ComplianceStatusFilter {
  open('open', 'Open'),
  cleared('cleared', 'Cleared'),
  all('all', 'All');

  const ComplianceStatusFilter(this.wire, this.label);
  final String wire;
  final String label;
}

class ComplianceItem {
  const ComplianceItem({
    required this.id,
    required this.visitId,
    required this.fraudScore,
    required this.flags,
    required this.repName,
    required this.doctorName,
    required this.visitDate,
    this.clearedAt,
  });

  /// This is the `VisitIntegrity` id, not the visit's — the clear and trail
  /// endpoints both key off it.
  final String id;
  final String visitId;
  final int fraudScore;
  final List<String> flags;
  final String repName;
  final String doctorName;
  final DateTime visitDate;
  final DateTime? clearedAt;

  bool get isCleared => clearedAt != null;
  ComplianceScoreTone get tone => complianceScoreTone(fraudScore);

  factory ComplianceItem.fromJson(Map<String, dynamic> j) => ComplianceItem(
        id: j['id'].toString(),
        visitId: (j['visitId'] ?? '').toString(),
        fraudScore: (j['fraudScore'] as num?)?.toInt() ?? 0,
        flags: (j['flags'] as List? ?? const []).map((f) => f.toString()).toList(),
        repName: (j['repName'] ?? '—').toString(),
        doctorName: (j['doctorName'] ?? '—').toString(),
        visitDate: DateTime.tryParse(j['visitDate']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
        clearedAt: j['clearedAt'] == null ? null : DateTime.tryParse(j['clearedAt'].toString())?.toLocal(),
      );
}

class ComplianceFlagCount {
  const ComplianceFlagCount({required this.flag, required this.count});
  final String flag;
  final int count;
}

class ComplianceSummary {
  const ComplianceSummary({
    required this.totalFlagged,
    required this.totalOpen,
    required this.totalCleared,
    required this.topFlags,
  });

  final int totalFlagged;
  final int totalOpen;
  final int totalCleared;
  final List<ComplianceFlagCount> topFlags;

  factory ComplianceSummary.fromJson(Map<String, dynamic> j) => ComplianceSummary(
        totalFlagged: (j['totalFlagged'] as num?)?.toInt() ?? 0,
        totalOpen: (j['totalOpen'] as num?)?.toInt() ?? 0,
        totalCleared: (j['totalCleared'] as num?)?.toInt() ?? 0,
        topFlags: (j['topFlags'] as List? ?? const [])
            .whereType<Map>()
            .map((row) => ComplianceFlagCount(
                  flag: (row['flag'] ?? '').toString(),
                  count: (row['count'] as num?)?.toInt() ?? 0,
                ))
            .toList(),
      );
}

class ComplianceTrailPoint {
  const ComplianceTrailPoint({
    required this.lat,
    required this.lng,
    required this.accuracy,
    required this.timestamp,
    this.speed,
  });

  final double lat;
  final double lng;
  final double accuracy;
  final double? speed;
  final DateTime timestamp;

  factory ComplianceTrailPoint.fromJson(Map<String, dynamic> j) => ComplianceTrailPoint(
        lat: (j['lat'] as num?)?.toDouble() ?? 0,
        lng: (j['lng'] as num?)?.toDouble() ?? 0,
        accuracy: (j['accuracy'] as num?)?.toDouble() ?? 0,
        speed: (j['speed'] as num?)?.toDouble(),
        timestamp: DateTime.tryParse(j['timestamp']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
      );
}

class ComplianceTrail {
  const ComplianceTrail({
    required this.visitId,
    required this.fraudScore,
    required this.flags,
    required this.doctorName,
    required this.trail,
    this.checkInLat,
    this.checkInLng,
    this.doctorLat,
    this.doctorLng,
  });

  final String visitId;
  final int fraudScore;
  final List<String> flags;
  final String doctorName;
  final double? checkInLat;
  final double? checkInLng;
  final double? doctorLat;
  final double? doctorLng;
  final List<ComplianceTrailPoint> trail;

  bool get hasCheckIn => checkInLat != null && checkInLng != null;
  bool get hasDoctor => doctorLat != null && doctorLng != null;

  factory ComplianceTrail.fromJson(Map<String, dynamic> j) {
    final checkIn = j['checkIn'] as Map<String, dynamic>?;
    final doctor = j['doctor'] as Map<String, dynamic>?;
    return ComplianceTrail(
      visitId: (j['visitId'] ?? '').toString(),
      fraudScore: (j['fraudScore'] as num?)?.toInt() ?? 0,
      flags: (j['flags'] as List? ?? const []).map((f) => f.toString()).toList(),
      doctorName: (doctor?['name'] ?? '—').toString(),
      checkInLat: (checkIn?['lat'] as num?)?.toDouble(),
      checkInLng: (checkIn?['lng'] as num?)?.toDouble(),
      doctorLat: (doctor?['lat'] as num?)?.toDouble(),
      doctorLng: (doctor?['lng'] as num?)?.toDouble(),
      trail: (j['trail'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => ComplianceTrailPoint.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
    );
  }
}

class ComplianceApi {
  ComplianceApi(this._dio);
  final Dio _dio;

  Future<List<ComplianceItem>> list(ComplianceStatusFilter status) async {
    final r = await _dio.get<dynamic>('/fraud/visits', queryParameters: {
      'status': status.wire,
      'limit': 100,
    });
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((row) => ComplianceItem.fromJson(Map<String, dynamic>.from(row))).toList();
  }

  Future<ComplianceSummary> summary() async {
    final r = await _dio.get<dynamic>('/fraud/summary');
    if (r.data is! Map) {
      return const ComplianceSummary(totalFlagged: 0, totalOpen: 0, totalCleared: 0, topFlags: []);
    }
    return ComplianceSummary.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  Future<ComplianceTrail> trail(String integrityId) async {
    final r = await _dio.get<dynamic>('/fraud/visit/$integrityId/trail');
    return ComplianceTrail.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Marks the flagged visit as reviewed. The API requires a reason of at
  /// least 3 characters, same as web's prompt guard.
  Future<bool> clear(String integrityId, String reason) async {
    final r = await _dio.post<dynamic>('/fraud/visit/$integrityId/clear', data: {'reason': reason});
    return (r.statusCode ?? 0) < 300;
  }
}

final complianceApiProvider = Provider<ComplianceApi>((ref) => ComplianceApi(ref.watch(apiClientProvider)));

final complianceItemsProvider =
    FutureProvider.family<List<ComplianceItem>, ComplianceStatusFilter>(
  (ref, status) => ref.watch(complianceApiProvider).list(status),
);

final complianceSummaryProvider =
    FutureProvider<ComplianceSummary>((ref) => ref.watch(complianceApiProvider).summary());

final complianceTrailProvider =
    FutureProvider.family<ComplianceTrail, String>((ref, id) => ref.watch(complianceApiProvider).trail(id));
