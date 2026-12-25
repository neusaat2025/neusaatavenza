import 'dart:io';
import 'package:dio/dio.dart';
import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import '../../features/auth/auth_notifier.dart';
import 'package:collection/collection.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

class FieldDayStopModel {
  const FieldDayStopModel({
    required this.id,
    required this.name,
    required this.order,
    required this.status,
    required this.entityType,
    this.entityId,
    this.sourceStopId,
    this.lat,
    this.lng,
    this.distanceFromStopM,
    this.accuracyMeters,
    this.geofenceMeters = 300,
    this.deviationReason,
    this.pendingSync = false,
  });

  final String id;
  final String name;
  final int order;
  final String status;
  final String entityType;
  final String? entityId;

  /// Stable identity retained by older Field Day snapshots even when the
  /// additive `entityId` column was not populated yet. Tour-plan checkpoints
  /// use `<entityType>:<entityId>` here.
  final String? sourceStopId;
  final double? lat;
  final double? lng;
  final double? distanceFromStopM;
  final double? accuracyMeters;
  final int geofenceMeters;
  final String? deviationReason;
  final bool pendingSync;

  bool get isFinished => status == 'completed' || status == 'skipped';

  factory FieldDayStopModel.fromJson(Map<String, dynamic> json) =>
      FieldDayStopModel(
        id: json['id']?.toString() ?? '',
        name: json['name']?.toString() ?? 'Stop',
        order: (json['order'] as num?)?.toInt() ?? 0,
        status: json['status']?.toString() ?? 'planned',
        entityType: json['entityType']?.toString() ?? 'doctor',
        entityId: json['entityId']?.toString(),
        sourceStopId: json['sourceStopId']?.toString(),
        lat: (json['plannedLat'] as num?)?.toDouble(),
        lng: (json['plannedLng'] as num?)?.toDouble(),
        distanceFromStopM: (json['distanceFromStopM'] as num?)?.toDouble(),
        accuracyMeters: (json['accuracy'] as num?)?.toDouble(),
        geofenceMeters: (json['geofenceMeters'] as num?)?.toInt() ?? 300,
        deviationReason: json['deviationReason']?.toString(),
        pendingSync: json['pendingSync'] == true,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'order': order,
        'status': status,
        'entityType': entityType,
        'entityId': entityId,
        'sourceStopId': sourceStopId,
        'plannedLat': lat,
        'plannedLng': lng,
        'distanceFromStopM': distanceFromStopM,
        'accuracy': accuracyMeters,
        'geofenceMeters': geofenceMeters,
        'deviationReason': deviationReason,
        'pendingSync': pendingSync,
      };
}

/// One check-in → check-out period inside a field day.
///
/// A day is no longer a single stretch of work: a rep checks out for lunch and
/// checks back in afterwards. Each of those is a segment with its own route,
/// distance and duration, and only the last one can be open.
class FieldDaySegmentModel {
  const FieldDaySegmentModel({
    required this.id,
    required this.sequence,
    required this.status,
    required this.startedAt,
    required this.distanceKm,
    this.endedAt,
    this.effectiveEndAt,
  });

  final String id;
  final int sequence;
  final String status;
  final DateTime startedAt;
  final DateTime? endedAt;
  final DateTime? effectiveEndAt;
  final double distanceKm;

  bool get isOpen => status == 'active';

  /// How long this check-in has lasted. Counts up while it is still open.
  Duration worked([DateTime? now]) {
    final end = effectiveEndAt ??
        endedAt ??
        (isOpen ? (now ?? DateTime.now()) : startedAt);
    final span = end.difference(startedAt);
    return span.isNegative ? Duration.zero : span;
  }

  factory FieldDaySegmentModel.fromJson(Map<String, dynamic> json) =>
      FieldDaySegmentModel(
        id: json['id']?.toString() ?? '',
        sequence: (json['sequence'] as num?)?.toInt() ?? 1,
        status: json['status']?.toString() ?? 'completed',
        startedAt:
            DateTime.tryParse(json['startedAt']?.toString() ?? '')?.toLocal() ??
                DateTime.now(),
        endedAt:
            DateTime.tryParse(json['endedAt']?.toString() ?? '')?.toLocal(),
        effectiveEndAt:
            DateTime.tryParse(json['effectiveEndAt']?.toString() ?? '')
                ?.toLocal(),
        distanceKm: (json['distanceKm'] as num?)?.toDouble() ?? 0,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'sequence': sequence,
        'status': status,
        'startedAt': startedAt.toUtc().toIso8601String(),
        'endedAt': endedAt?.toUtc().toIso8601String(),
        'effectiveEndAt': effectiveEndAt?.toUtc().toIso8601String(),
        'distanceKm': distanceKm,
      };
}

class FieldDaySessionModel {
  const FieldDaySessionModel({
    required this.id,
    required this.status,
    required this.startedAt,
    required this.stops,
    required this.lastSequence,
    required this.trackingHealth,
    required this.requiresReview,
    this.segments = const [],
    this.endedAt,
    this.effectiveCheckoutAt,
    this.autoCloseReason,
    this.distanceKm = 0,
    this.transportPolicy,
    this.evidenceUploadToken,
    this.evidenceUploadExpiresAt,
  });

  final String id;
  final String status;
  final DateTime startedAt;
  final DateTime? endedAt;
  final DateTime? effectiveCheckoutAt;
  final String? autoCloseReason;
  final List<FieldDayStopModel> stops;

  /// Every check-in of the day, oldest first.
  final List<FieldDaySegmentModel> segments;
  final int lastSequence;
  final String trackingHealth;
  final bool requiresReview;
  final double distanceKm;
  final Map<String, dynamic>? transportPolicy;
  final String? evidenceUploadToken;
  final DateTime? evidenceUploadExpiresAt;

  /// Tracking is running right now.
  bool get active => status == 'active';

  /// Checked out, but the day is still open — another check-in resumes it.
  /// Distinct from a terminal day: `paused` is the ordinary state between a
  /// lunch break and the afternoon round.
  bool get paused => status == 'paused';

  /// The rep can start (or resume) work. False only once the day has been
  /// closed at the local-day boundary.
  bool get resumable =>
      !active && status != 'auto_closed' && status != 'completed_pending_sync';

  /// The open check-in, if there is one.
  FieldDaySegmentModel? get openSegment {
    for (final segment in segments.reversed) {
      if (segment.isOpen) return segment;
    }
    return null;
  }

  /// Time actually worked, summed across check-ins — so a two-hour lunch
  /// between them is genuinely excluded rather than billed as work.
  Duration workedToday([DateTime? now]) {
    if (segments.isEmpty) {
      final end = effectiveCheckoutAt ??
          endedAt ??
          (active ? (now ?? DateTime.now()) : startedAt);
      final span = end.difference(startedAt);
      return span.isNegative ? Duration.zero : span;
    }
    var total = Duration.zero;
    for (final segment in segments) {
      total += segment.worked(now);
    }
    return total;
  }

  /// How many times the rep has checked in today.
  int get sessionCount => segments.isEmpty ? 1 : segments.length;

  int get completedStops =>
      stops.where((stop) => stop.status == 'completed').length;
  FieldDayStopModel? get nextStop {
    for (final stop in stops) {
      if (!stop.isFinished) return stop;
    }
    return null;
  }

  factory FieldDaySessionModel.fromJson(Map<String, dynamic> json) =>
      FieldDaySessionModel(
        id: json['id']?.toString() ?? '',
        status: json['status']?.toString() ?? 'active',
        startedAt:
            DateTime.tryParse(json['startedAt']?.toString() ?? '')?.toLocal() ??
                DateTime.now(),
        endedAt:
            DateTime.tryParse(json['endedAt']?.toString() ?? '')?.toLocal(),
        effectiveCheckoutAt:
            DateTime.tryParse(json['effectiveCheckoutAt']?.toString() ?? '')
                ?.toLocal(),
        autoCloseReason: json['autoCloseReason']?.toString(),
        stops: ((json['stops'] as List?) ?? const [])
            .whereType<Map>()
            .map((item) =>
                FieldDayStopModel.fromJson(Map<String, dynamic>.from(item)))
            .toList(),
        segments: ((json['segments'] as List?) ?? const [])
            .whereType<Map>()
            .map((item) =>
                FieldDaySegmentModel.fromJson(Map<String, dynamic>.from(item)))
            .toList(),
        lastSequence: (json['lastSequence'] as num?)?.toInt() ?? 0,
        trackingHealth: json['trackingHealth']?.toString() ?? 'healthy',
        requiresReview: json['requiresReview'] == true,
        distanceKm: (json['distanceKm'] as num?)?.toDouble() ?? 0,
        transportPolicy: json['transportPolicy'] is Map ? Map<String, dynamic>.from(json['transportPolicy'] as Map) : null,
        evidenceUploadToken: json['evidenceUploadToken']?.toString(),
        evidenceUploadExpiresAt: DateTime.tryParse(
          json['evidenceUploadExpiresAt']?.toString() ?? '',
        )?.toUtc(),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'status': status,
        'startedAt': startedAt.toUtc().toIso8601String(),
        'endedAt': endedAt?.toUtc().toIso8601String(),
        'effectiveCheckoutAt': effectiveCheckoutAt?.toUtc().toIso8601String(),
        'autoCloseReason': autoCloseReason,
        'stops': stops.map((stop) => stop.toJson()).toList(),
        'segments': segments.map((segment) => segment.toJson()).toList(),
        'lastSequence': lastSequence,
        'trackingHealth': trackingHealth,
        'requiresReview': requiresReview,
        'distanceKm': distanceKm,
        'transportPolicy': transportPolicy,
        'evidenceUploadToken': evidenceUploadToken,
        'evidenceUploadExpiresAt': evidenceUploadExpiresAt?.toIso8601String(),
      };
}

/// Tenant-level field-day settings, served by `GET /field-days/config`.
///
/// The endpoint has always existed and the client never called it, so
/// `requireEndSelfie` was advertised by the server and silently ignored — a
/// tenant switching it on would have had every checkout rejected.
class FieldDayTrackingPolicy {
  const FieldDayTrackingPolicy({
    this.movingIntervalSeconds = 30,
    this.stationaryIntervalSeconds = 120,
    this.uploadIntervalSeconds = 60,
    this.nativeUploadIntervalSeconds = 120,
    this.maxBatchSize = 100,
    this.trustedAccuracyMeters = 100,
  });

  final int movingIntervalSeconds;
  final int stationaryIntervalSeconds;
  final int uploadIntervalSeconds;
  final int nativeUploadIntervalSeconds;
  final int maxBatchSize;
  final double trustedAccuracyMeters;

  Map<String, dynamic> toJson() => {
    'movingIntervalSeconds': movingIntervalSeconds,
    'stationaryIntervalSeconds': stationaryIntervalSeconds,
    'uploadIntervalSeconds': uploadIntervalSeconds,
    'nativeUploadIntervalSeconds': nativeUploadIntervalSeconds,
    'maxBatchSize': maxBatchSize,
    'trustedAccuracyMeters': trustedAccuracyMeters,
  };

  static int _interval(dynamic value, int fallback) =>
      value is num && value.isFinite && value == value.toInt() && value >= 30 && value <= 240
          ? value.toInt() : fallback;

  factory FieldDayTrackingPolicy.fromJson(Map<String, dynamic> json) {
    final moving = _interval(json['movingIntervalSeconds'], 30);
    final stationary = _interval(json['stationaryIntervalSeconds'], 120);
    return FieldDayTrackingPolicy(
      movingIntervalSeconds: moving,
      stationaryIntervalSeconds: stationary < moving ? moving : stationary,
      uploadIntervalSeconds: _interval(json['uploadIntervalSeconds'] ?? json['flushIntervalSeconds'], 60),
      nativeUploadIntervalSeconds: _interval(json['nativeUploadIntervalSeconds'], 120),
      maxBatchSize: (json['maxBatchSize'] as num?)?.toInt() ?? 100,
      trustedAccuracyMeters: (json['trustedAccuracyMeters'] as num?)?.toDouble() ?? 100,
    );
  }
}

/// The company's rules for client pins and check-ins
/// (API: services/client-location-policy.ts), worked out for this user.
class ClientLocationRules {
  const ClientLocationRules({
    this.radiusEditable = true,
    this.defaultRadius = const {'doctor': 100, 'chemist': 100, 'stockist': 200, 'farm': 100},
    this.blockOutside = false,
    this.blockMaxAccuracy = 50,
  });

  /// False where only managers and admins may set a client's radius.
  final bool radiusEditable;
  final Map<String, int> defaultRadius;
  /// True where a check-in outside the client's radius is refused.
  final bool blockOutside;
  /// Under [blockOutside], a reading less precise than this cannot check in.
  final int blockMaxAccuracy;

  int defaultFor(String kind) => defaultRadius[kind] ?? (kind == 'stockist' ? 200 : 100);

  factory ClientLocationRules.fromJson(Map<String, dynamic> j) {
    final radii = j['defaultRadius'] is Map ? Map<String, dynamic>.from(j['defaultRadius'] as Map) : const <String, dynamic>{};
    const fallback = ClientLocationRules();
    return ClientLocationRules(
      radiusEditable: j['radiusEditable'] != false,
      defaultRadius: {
        for (final kind in const ['doctor', 'chemist', 'stockist', 'farm'])
          kind: (radii[kind] as num?)?.toInt() ?? fallback.defaultFor(kind),
      },
      blockOutside: j['outsideRadius'] == 'block',
      blockMaxAccuracy: (j['blockMaxAccuracy'] as num?)?.toInt() ?? 50,
    );
  }

  Map<String, dynamic> toJson() => {
        'radiusEditable': radiusEditable,
        'defaultRadius': defaultRadius,
        'outsideRadius': blockOutside ? 'block' : 'warn',
        'blockMaxAccuracy': blockMaxAccuracy,
      };
}

class FieldDayConfig {
  const FieldDayConfig({
    this.clientLocation = const ClientLocationRules(),
    this.enabled = true,
    this.requireEndSelfie = false,
    this.simplifiedStops = false,
    this.adaptiveCapture = false,
    this.managerPollSeconds = 30,
    this.transportPolicy,
    this.policy = const FieldDayTrackingPolicy(),
  });

  final bool enabled;
  final bool requireEndSelfie;
  final bool simplifiedStops;
  final bool adaptiveCapture;
  final int managerPollSeconds;
  final Map<String, dynamic>? transportPolicy;
  bool get batchedTransport => transportPolicy?['version'] == 1 && transportPolicy?['mode'] == 'batch_15m';
  bool get stationaryPilot => batchedTransport && transportPolicy?['stationaryPilot'] == true;
  final FieldDayTrackingPolicy policy;
  final ClientLocationRules clientLocation;

  factory FieldDayConfig.fromJson(Map<String, dynamic> j) => FieldDayConfig(
        clientLocation: j['clientLocation'] is Map
            ? ClientLocationRules.fromJson(Map<String, dynamic>.from(j['clientLocation'] as Map))
            : const ClientLocationRules(),
        // Absent means enabled: the server's own default is
        // `fieldDayTrackingEnabled !== false`.
        enabled: j['enabled'] != false,
        requireEndSelfie: j['requireEndSelfie'] == true,
        simplifiedStops: j['simplifiedStops'] == true,
        adaptiveCapture: j['adaptiveCapture'] == true,
        managerPollSeconds: j['managerPollSeconds'] == 300 ? 300 : 30,
        transportPolicy: j['transportPolicy'] is Map ? Map<String, dynamic>.from(j['transportPolicy'] as Map) : null,
        policy: j['policy'] is Map
            ? FieldDayTrackingPolicy.fromJson(
                Map<String, dynamic>.from(j['policy'] as Map))
            : const FieldDayTrackingPolicy(),
      );
}

class FieldDayApi {
  FieldDayApi(this._dio);
  final Dio _dio;

  Future<FieldDayConfig> config() async {
    final response = await _dio.get<dynamic>('/field-days/config', queryParameters: {if (Platform.isAndroid) 'transportCapability': 'field_transport_v1'});
    final data = response.data;
    return data is Map<String, dynamic>
        ? FieldDayConfig.fromJson(data)
        : const FieldDayConfig();
  }

  Future<String?> evidenceCredential(String sessionId) async {
    final response = await _dio.get<dynamic>('/field-days/$sessionId/evidence-credential');
    return response.data is Map ? response.data['evidenceUploadToken'] as String? : null;
  }

  Future<FieldDaySessionModel?> today() async {
    final response = await _dio.get<dynamic>('/field-days/today');
    final data = response.data;
    if (data is! Map || data['session'] == null) return null;
    return FieldDaySessionModel.fromJson(
        Map<String, dynamic>.from(data['session'] as Map));
  }

  Future<FieldDaySessionModel> start(Map<String, dynamic> payload) async {
    final response =
        await _dio.post<dynamic>('/field-days/start', data: {...payload, if (Platform.isAndroid) 'transportCapability': 'field_transport_v1'});
    return _session(response);
  }

  Future<int> heartbeat(
      String sessionId, List<Map<String, dynamic>> points) async {
    final response = await _dio.post<dynamic>(
        '/field-days/$sessionId/heartbeats',
        data: {'points': points});
    final data = response.data;
    return data is Map ? (data['acceptedSequence'] as num?)?.toInt() ?? 0 : 0;
  }

  Future<Map<String, dynamic>> uploadEvidence(
      String sessionId, List<Map<String, dynamic>> points,
      {Map<String, dynamic>? diagnostics}) async {
    final response = await _dio.post<dynamic>('/field-days/$sessionId/evidence',
        data: {'points': points, if (diagnostics != null) 'diagnostics': diagnostics});
    if (response.data is! Map) {
      throw StateError('Missing evidence acknowledgement');
    }
    return Map<String, dynamic>.from(response.data as Map);
  }

  Future<FieldDaySessionModel> checkout(
      String sessionId, Map<String, dynamic> payload) async {
    final response = await _dio.post<dynamic>('/field-days/$sessionId/checkout',
        data: payload);
    return _session(response);
  }

  Future<void> stopAction(String sessionId, String stopId, String action,
      Map<String, dynamic> payload) async {
    await _dio.post<dynamic>('/field-days/$sessionId/stops/$stopId/$action',
        data: payload);
  }

  Future<FieldDayStopModel> addUnplannedStop(
      String sessionId, Map<String, dynamic> payload) async {
    final response = await _dio
        .post<dynamic>('/field-days/$sessionId/stops/unplanned', data: payload);
    final data = response.data;
    if (data is! Map || data['stop'] is! Map) {
      throw StateError('Malformed field-day stop response');
    }
    return FieldDayStopModel.fromJson(
        Map<String, dynamic>.from(data['stop'] as Map));
  }

  Future<List<ManagerFieldDayModel>> managerLive({String? territoryId}) async {
    final response =
        await _dio.get<dynamic>('/field-days/manager/live', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
    });
    final data = response.data;
    if (data is! Map || data['sessions'] is! List) return const [];
    return (data['sessions'] as List)
        .whereType<Map>()
        .map((item) =>
            ManagerFieldDayModel.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<List<FieldDayAlertModel>> managerAlerts({String? territoryId}) async {
    final response = await _dio
        .get<dynamic>('/field-days/manager/alerts/open', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
    });
    final data = response.data;
    if (data is! Map || data['alerts'] is! List) return const [];
    return (data['alerts'] as List)
        .whereType<Map>()
        .map((item) =>
            FieldDayAlertModel.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<Map<String, dynamic>> managerSession(String id) async {
    final response = await _dio.get<dynamic>('/field-days/manager/$id');
    final data = response.data;
    if (data is! Map || data['session'] is! Map) {
      throw StateError('Malformed field-day detail');
    }
    return Map<String, dynamic>.from(data['session'] as Map);
  }

  Future<void> acknowledgeAlert(String id) async {
    await _dio.patch<dynamic>('/field-days/manager/alerts/$id/acknowledge');
  }

  Future<void> resolveAlert(String id, String resolution) async {
    await _dio.patch<dynamic>('/field-days/manager/alerts/$id/resolve',
        data: {'resolution': resolution});
  }

  FieldDaySessionModel _session(Response<dynamic> response) {
    final data = response.data;
    if (data is! Map || data['session'] is! Map) {
      throw StateError('Malformed field-day response');
    }
    return FieldDaySessionModel.fromJson(
        Map<String, dynamic>.from(data['session'] as Map));
  }
}

class ManagerFieldDayModel {
  const ManagerFieldDayModel(
      {required this.id,
      required this.mrId,
      required this.name,
      required this.startedAt,
      required this.status,
      required this.stops,
      required this.alertCount,
      required this.trackingHealth,
      required this.requiresReview,
      required this.distanceKm,
      this.territoryName,
      this.lat,
      this.lng,
      this.lastSeen});
  final String id;
  final String mrId;
  final String name;
  final DateTime startedAt;
  final String status;
  final List<FieldDayStopModel> stops;
  final int alertCount;
  final String trackingHealth;
  final bool requiresReview;
  final double distanceKm;
  final String? territoryName;
  final double? lat;
  final double? lng;
  final DateTime? lastSeen;

  int get completedStops =>
      stops.where((stop) => stop.status == 'completed').length;

  factory ManagerFieldDayModel.fromJson(Map<String, dynamic> json) {
    final mr = json['mr'] is Map
        ? Map<String, dynamic>.from(json['mr'] as Map)
        : const <String, dynamic>{};
    final points = (json['points'] as List?) ?? const [];
    final point = points.whereType<Map>().firstOrNull;
    return ManagerFieldDayModel(
      id: json['id']?.toString() ?? '',
      mrId: json['mrId']?.toString() ?? '',
      name: mr['name']?.toString() ?? 'Representative',
      startedAt:
          DateTime.tryParse(json['startedAt']?.toString() ?? '')?.toLocal() ??
              DateTime.now(),
      status: json['status']?.toString() ?? 'active',
      stops: ((json['stops'] as List?) ?? const [])
          .whereType<Map>()
          .map((item) =>
              FieldDayStopModel.fromJson(Map<String, dynamic>.from(item)))
          .toList(),
      alertCount: ((json['alerts'] as List?) ?? const []).length,
      trackingHealth: json['trackingHealth']?.toString() ?? 'unknown',
      requiresReview: json['requiresReview'] == true,
      distanceKm: (json['distanceKm'] as num?)?.toDouble() ?? 0,
      territoryName: mr['territory'] is Map
          ? (mr['territory'] as Map)['name']?.toString()
          : null,
      lat: (point?['lat'] as num?)?.toDouble(),
      lng: (point?['lng'] as num?)?.toDouble(),
      lastSeen:
          DateTime.tryParse(point?['capturedAt']?.toString() ?? '')?.toLocal(),
    );
  }
}

class FieldDayAlertModel {
  const FieldDayAlertModel(
      {required this.id,
      required this.sessionId,
      required this.title,
      required this.body,
      required this.type,
      required this.severity,
      required this.status,
      required this.createdAt,
      required this.repName,
      this.territoryName,
      this.evidence = const {}});
  final String id;
  final String sessionId;
  final String title;
  final String body;
  final String type;
  final String severity;
  final String status;
  final DateTime createdAt;
  final String repName;
  final String? territoryName;
  final Map<String, dynamic> evidence;

  factory FieldDayAlertModel.fromJson(Map<String, dynamic> json) {
    final mr = json['mr'] is Map
        ? Map<String, dynamic>.from(json['mr'] as Map)
        : const <String, dynamic>{};
    final territory = mr['territory'] is Map
        ? Map<String, dynamic>.from(mr['territory'] as Map)
        : const <String, dynamic>{};
    return FieldDayAlertModel(
      id: json['id']?.toString() ?? '',
      sessionId: json['sessionId']?.toString() ?? '',
      title: json['title']?.toString() ?? 'Field Day alert',
      body: json['body']?.toString() ?? '',
      type: json['type']?.toString() ?? 'alert',
      severity: json['severity']?.toString() ?? 'warning',
      status: json['status']?.toString() ?? 'open',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '')?.toLocal() ??
          DateTime.now(),
      repName: mr['name']?.toString() ?? 'Representative',
      territoryName: territory['name']?.toString(),
      evidence: json['evidence'] is Map
          ? Map<String, dynamic>.from(json['evidence'] as Map)
          : const {},
    );
  }
}

final fieldDayApiProvider =
    Provider<FieldDayApi>((ref) => FieldDayApi(ref.watch(apiClientProvider)));

/// Tenant field-day settings. Kept alive because it changes rarely and the
/// checkout path needs it synchronously; a failed fetch falls back to the
/// permissive default rather than blocking a rep from finishing their day.
final fieldDayConfigProvider = FutureProvider<FieldDayConfig>((ref) async {
  ref.keepAlive();
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  final key = user == null ? null : 'field-config:${user.tenantId}:${user.id}';
  final prefs = await SharedPreferences.getInstance();
  try {
    final config = await ref.watch(fieldDayApiProvider).config();
    if (key != null) {
      await prefs.setString(key, jsonEncode({
      'enabled': config.enabled, 'requireEndSelfie': config.requireEndSelfie,
      'simplifiedStops': config.simplifiedStops,
      'adaptiveCapture': config.adaptiveCapture,
      'managerPollSeconds': config.managerPollSeconds,
      'transportPolicy': config.transportPolicy,
      'policy': config.policy.toJson(),
      'clientLocation': config.clientLocation.toJson(),
      }));
    }
    return config;
  } catch (_) {
    final cached = key == null ? null : prefs.getString(key);
    if (cached != null) return FieldDayConfig.fromJson(Map<String, dynamic>.from(jsonDecode(cached) as Map));
    return const FieldDayConfig();
  }
});

final managerFieldDaysProvider =
    FutureProvider.family<List<ManagerFieldDayModel>, String?>(
  (ref, territoryId) =>
      ref.watch(fieldDayApiProvider).managerLive(territoryId: territoryId),
);
final managerFieldDayAlertsProvider =
    FutureProvider.family<List<FieldDayAlertModel>, String?>(
  (ref, territoryId) =>
      ref.watch(fieldDayApiProvider).managerAlerts(territoryId: territoryId),
);
final managerFieldDayDetailProvider =
    FutureProvider.family<Map<String, dynamic>, String>(
  (ref, id) => ref.watch(fieldDayApiProvider).managerSession(id),
);
