import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Which chip a rep is listed under. Mirrors `presenceGroup` in
/// apps/api/src/routes/tracking.ts: the field day first, then how recently a
/// good fix arrived (under 5 min online, under 30 min away).
enum RepPresence { online, away, offline, onBreak }

extension RepPresenceX on RepPresence {
  String get label => switch (this) {
        RepPresence.online => 'Online',
        RepPresence.away => 'Away',
        RepPresence.offline => 'Offline',
        RepPresence.onBreak => 'On break',
      };

  /// The legacy `status` field: fix age only.
  static RepPresence fromWire(String? v) => switch (v) {
        'online' => RepPresence.online,
        'away' => RepPresence.away,
        _ => RepPresence.offline,
      };

  /// The `presence` field, which knows about breaks and weak GPS.
  static RepPresence fromPresence(String v) => switch (v) {
        'online' || 'weak_gps' => RepPresence.online,
        'away' => RepPresence.away,
        'on_break' => RepPresence.onBreak,
        _ => RepPresence.offline,
      };
}

class TrackedTerritory {
  const TrackedTerritory({required this.id, required this.name});
  final String id;
  final String name;

  factory TrackedTerritory.fromJson(Map<String, dynamic> j) => TrackedTerritory(
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? '—',
      );
}

/// The field-day context the live payload carries alongside the position.
class LiveFieldDay {
  const LiveFieldDay({
    required this.id,
    required this.status,
    required this.trackingHealth,
    required this.completedStops,
    required this.plannedStops,
    required this.openAlerts,
    required this.requiresReview,
    this.checkedIn = false,
    this.sessionCount = 1,
    this.workedMinutes = 0,
    this.startedAt,
    this.effectiveCheckoutAt,
    this.nextStop,
    this.firstAlertId,
    this.captureState = 'unknown',
    this.uploadState = 'unknown',
    this.pendingPoints = 0,
    this.clientLastCapturedAt,
    this.lastAcknowledgedSequence = 0,
  });

  final String id;
  final String status;
  final String trackingHealth;
  final int completedStops;
  final int plannedStops;
  final int openAlerts;
  final bool requiresReview;

  /// Whether a check-in is open *right now*. `status` alone cannot say: a
  /// `paused` day is checked out but still resumable.
  final bool checkedIn;

  /// How many times the rep has checked in today.
  final int sessionCount;

  /// Minutes actually worked, summed across check-ins.
  final int workedMinutes;
  final DateTime? startedAt;
  final DateTime? effectiveCheckoutAt;
  final String? nextStop;
  final String? firstAlertId;
  final String captureState;
  final String uploadState;
  final int pendingPoints;
  final DateTime? clientLastCapturedAt;
  final int lastAcknowledgedSequence;

  bool get isActive => status == 'active';

  /// Checked out, but the day is still open — the rep can come back.
  bool get isPaused => status == 'paused';

  /// "on break" rather than "paused": the distinction a manager deciding
  /// whether to call someone actually needs.
  String get statusLabel => isActive
      ? 'Field day active'
      : isPaused
          ? 'On break'
          : status.replaceAll('_', ' ');

  factory LiveFieldDay.fromJson(Map<String, dynamic> j) => LiveFieldDay(
        id: (j['id'] ?? '').toString(),
        status: (j['status'] as String?) ?? 'unknown',
        trackingHealth: (j['trackingHealth'] as String?) ?? 'unknown',
        completedStops: (j['completedStops'] as num?)?.toInt() ?? 0,
        plannedStops: (j['plannedStops'] as num?)?.toInt() ?? 0,
        openAlerts: (j['openAlerts'] is List) ? (j['openAlerts'] as List).length : 0,
        requiresReview: j['requiresReview'] == true,
        checkedIn: j['checkedIn'] == true,
        sessionCount: (j['sessionCount'] as num?)?.toInt() ?? 1,
        workedMinutes: (j['workedMinutes'] as num?)?.toInt() ?? 0,
        startedAt: DateTime.tryParse((j['startedAt'] ?? '').toString())?.toLocal(),
        effectiveCheckoutAt:
            DateTime.tryParse((j['effectiveCheckoutAt'] ?? '').toString())?.toLocal(),
        nextStop: j['nextStop'] as String?,
        firstAlertId: j['openAlerts'] is List && (j['openAlerts'] as List).isNotEmpty
            ? ((j['openAlerts'] as List).first as Map)['id']?.toString()
            : null,
        captureState: (j['captureState'] as String?) ?? 'unknown',
        uploadState: (j['uploadState'] as String?) ?? 'unknown',
        pendingPoints: (j['pendingPoints'] as num?)?.toInt() ?? 0,
        clientLastCapturedAt: DateTime.tryParse((j['clientLastCapturedAt'] ?? '').toString())?.toLocal(),
        lastAcknowledgedSequence: (j['lastAcknowledgedSequence'] as num?)?.toInt() ?? 0,
      );
}

/// What the server says about this rep right now.
///
/// Derived server-side from the tracking *session* first and the location
/// second, so a rep who has checked out cannot read as live merely because
/// their last fix was recent — and a rep who has just checked in is visible
/// before their first fix arrives.
enum LiveState { live, recent, stale, awaitingLocation, checkedOut }

extension LiveStateX on LiveState {
  static LiveState fromWire(String? wire) => switch (wire) {
        'live' => LiveState.live,
        'recent' => LiveState.recent,
        'stale' => LiveState.stale,
        'awaiting_location' => LiveState.awaitingLocation,
        _ => LiveState.checkedOut,
      };

  /// What a manager reads on the row.
  String get label => switch (this) {
        LiveState.live => 'Live',
        LiveState.recent => 'Recently active',
        LiveState.stale => 'Stale',
        LiveState.awaitingLocation => 'Waiting for location',
        LiveState.checkedOut => 'Checked out',
      };

  /// True only for a rep who is checked in and whose fix is fresh.
  bool get isLive => this == LiveState.live;
}

class LiveRep {
  const LiveRep({
    required this.mrId,
    required this.name,
    required this.role,
    required this.lat,
    required this.lng,
    required this.lastSeen,
    required this.status,
    required this.liveState,
    required this.todayVisits,
    this.presence,
    this.territory,
    this.accuracy,
    this.speed,
    this.heading,
    this.battery,
    this.fieldDay,
  });

  final String mrId;
  final String name;
  final String role;
  /// Null until the rep's first location batch of the session lands. A rep is
  /// listed from the moment they check in, so "checked in, no fix yet" is a
  /// real state that has to be representable rather than faked.
  final double? lat;
  final double? lng;
  final DateTime? lastSeen;
  final RepPresence status;

  /// The server's finer presence ('weak_gps', 'checked_out', …), when sent.
  final String? presence;
  final LiveState liveState;
  final int todayVisits;
  final TrackedTerritory? territory;
  final double? accuracy;
  final double? speed;
  final double? heading;
  final int? battery;
  final LiveFieldDay? fieldDay;

  /// Web flags this at 20% with a low-battery icon; a rep about to lose GPS is
  /// the single most actionable thing on the screen.
  bool get batteryLow => battery != null && battery! < 20;

  /// What the status pill says. A rep on a lunch break used to read "Away",
  /// and one working indoors on weak GPS read "Away" while uploading.
  String get statusLabel => switch (presence) {
        'weak_gps' => 'Online · weak GPS',
        'checked_out' => 'Checked out',
        _ => status.label,
      };

  /// Only meaningful when actually moving — a stationary fix reports jitter.
  bool get isMoving => (speed ?? 0) > 2;

  factory LiveRep.fromJson(Map<String, dynamic> j) => LiveRep(
        mrId: (j['mrId'] ?? '').toString(),
        name: (j['name'] as String?) ?? 'Unnamed',
        role: (j['role'] as String?) ?? 'mr',
        // Deliberately not defaulted. `?? 0` put a rep with no fix on Null
        // Island, and `?? DateTime.now()` told the manager the location was
        // current when none had ever arrived.
        lat: (j['lat'] as num?)?.toDouble(),
        lng: (j['lng'] as num?)?.toDouble(),
        lastSeen: DateTime.tryParse((j['lastSeen'] ?? '').toString())?.toLocal(),
        // `presence` when the server sends it; older servers send only `status`.
        status: j['presence'] is String
            ? RepPresenceX.fromPresence(j['presence'] as String)
            : RepPresenceX.fromWire(j['status'] as String?),
        presence: j['presence'] as String?,
        liveState: LiveStateX.fromWire(j['liveState'] as String?),
        todayVisits: (j['todayVisits'] as num?)?.toInt() ?? 0,
        territory: j['territory'] is Map<String, dynamic>
            ? TrackedTerritory.fromJson(j['territory'] as Map<String, dynamic>)
            : null,
        accuracy: (j['accuracy'] as num?)?.toDouble(),
        speed: (j['speed'] as num?)?.toDouble(),
        heading: (j['heading'] as num?)?.toDouble(),
        battery: (j['battery'] as num?)?.toInt(),
        fieldDay: j['fieldDay'] is Map<String, dynamic>
            ? LiveFieldDay.fromJson(j['fieldDay'] as Map<String, dynamic>)
            : null,
      );
}

class TrackingSummary {
  const TrackingSummary({
    required this.totalMrs,
    required this.online,
    required this.away,
    required this.offline,
    required this.withLocationToday,
    this.onBreak = 0,
  });

  final int totalMrs;
  final int online;
  final int away;
  final int offline;
  final int onBreak;
  final int withLocationToday;

  static const empty = TrackingSummary(
      totalMrs: 0, online: 0, away: 0, offline: 0, withLocationToday: 0);

  factory TrackingSummary.fromJson(Map<String, dynamic> j) => TrackingSummary(
        totalMrs: (j['totalMrs'] as num?)?.toInt() ?? 0,
        online: (j['online'] as num?)?.toInt() ?? 0,
        away: (j['away'] as num?)?.toInt() ?? 0,
        offline: (j['offline'] as num?)?.toInt() ?? 0,
        onBreak: (j['onBreak'] as num?)?.toInt() ?? 0,
        withLocationToday: (j['withLocationToday'] as num?)?.toInt() ?? 0,
      );
}

/// One point on a day's route: position, capture time and speed in km/h.
class TrailPoint {
  const TrailPoint({
    required this.lat,
    required this.lng,
    required this.at,
    required this.speedKmh,
    this.accuracyM,
  });

  final double lat;
  final double lng;
  final DateTime at;
  final double speedKmh;

  /// Reported horizontal accuracy in metres. Null on a compacted track — the
  /// cleanup worker keeps only position, time and speed past 30 days.
  final double? accuracyM;

  /// Whether the rep was moving at this point rather than stationary. Matches
  /// the server's own threshold, so the map and the idle/moving split agree.
  bool get isMoving => speedKmh > 3;

  /// The wire format is a bare 4-tuple `[lat, lng, unix_seconds, speed_kmh]`,
  /// not an object.
  ///
  /// Anything that would poison the map's camera maths is dropped here rather
  /// than downstream: a NaN latitude, a coordinate outside its legal range, or
  /// a non-finite timestamp all end up in `LatLngBounds` otherwise, and
  /// flutter_map turns that into `Unsupported operation: Infinity or NaN
  /// toInt`. Returning null means the point simply never reaches the polyline.
  static TrailPoint? fromTuple(Object? raw) {
    if (raw is! List || raw.length < 3) return null;
    final lat = (raw[0] as num?)?.toDouble();
    final lng = (raw[1] as num?)?.toDouble();
    final ts = (raw[2] as num?)?.toDouble();
    if (lat == null || lng == null || ts == null) return null;
    if (!lat.isFinite || !lng.isFinite || !ts.isFinite) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    // `(0, 0)` is the shape a dropped coordinate takes, not a place any rep on
    // this product has ever been.
    if (lat == 0 && lng == 0) return null;
    final speed = raw.length > 3 ? (raw[3] as num?)?.toDouble() ?? 0 : 0.0;
    final accuracy = raw.length > 4 ? (raw[4] as num?)?.toDouble() : null;
    return TrailPoint(
      lat: lat,
      lng: lng,
      at: DateTime.fromMillisecondsSinceEpoch(ts.round() * 1000, isUtc: true).toLocal(),
      speedKmh: speed.isFinite && speed >= 0 ? speed : 0,
      accuracyM: accuracy != null && accuracy.isFinite && accuracy > 0 ? accuracy : null,
    );
  }
}

/// One check-in → check-out work session, with the route driven during it.
///
/// A day is no longer a single continuous stretch: a rep checks out for lunch
/// or a personal errand and checks back in afterwards. Each of those is its own
/// segment with its own polyline, so the gap between them is visibly a gap
/// rather than a straight line drawn across the city.
class TrailSegment {
  const TrailSegment({
    required this.id,
    required this.sequence,
    required this.status,
    required this.trail,
    required this.distanceKm,
    required this.activeMin,
    this.startedAt,
    this.endedAt,
    this.effectiveEndAt,
  });

  final String id;
  final int sequence;
  final String status;
  final List<TrailPoint> trail;
  final double distanceKm;
  final int activeMin;
  final DateTime? startedAt;
  final DateTime? endedAt;

  /// Last moment backed by trusted evidence. Preferred over [endedAt] wherever
  /// a duration is shown, so a doctored device clock cannot inflate a session.
  final DateTime? effectiveEndAt;

  bool get isOpen => status == 'active';

  factory TrailSegment.fromJson(Map<String, dynamic> j) => TrailSegment(
        id: (j['id'] ?? '').toString(),
        sequence: (j['sequence'] as num?)?.toInt() ?? 1,
        status: (j['status'] as String?) ?? 'completed',
        trail: j['trail'] is List
            ? (j['trail'] as List).map(TrailPoint.fromTuple).whereType<TrailPoint>().toList()
            : const [],
        distanceKm: (j['distanceKm'] as num?)?.toDouble() ?? 0,
        activeMin: (j['activeMin'] as num?)?.toInt() ?? 0,
        startedAt: DateTime.tryParse((j['startedAt'] ?? '').toString())?.toLocal(),
        endedAt: DateTime.tryParse((j['endedAt'] ?? '').toString())?.toLocal(),
        effectiveEndAt: DateTime.tryParse((j['effectiveEndAt'] ?? '').toString())?.toLocal(),
      );
}

class TrailVisit {
  const TrailVisit({
    required this.id,
    required this.name,
    required this.status,
    this.lat,
    this.lng,
    this.scheduledAt,
    this.arrivedAt,
    this.departedAt,
  });

  final String id;
  final String name;
  final String status;
  final double? lat;
  final double? lng;
  final DateTime? scheduledAt;
  final DateTime? arrivedAt;
  final DateTime? departedAt;

  /// Minutes spent at the stop, when both ends are known and ordered.
  int? get dwellMinutes {
    if (arrivedAt == null || departedAt == null) return null;
    final minutes = departedAt!.difference(arrivedAt!).inMinutes;
    return minutes > 0 ? minutes : null;
  }

  static DateTime? _fromUnix(Object? v) {
    final seconds = (v as num?)?.toInt();
    if (seconds == null) return null;
    return DateTime.fromMillisecondsSinceEpoch(seconds * 1000, isUtc: true).toLocal();
  }

  factory TrailVisit.fromJson(Map<String, dynamic> j) => TrailVisit(
        id: (j['id'] ?? '').toString(),
        // The field-day branch names this `doctorName` even for a chemist or
        // stockist stop, so it is a stop label rather than a doctor.
        name: (j['doctorName'] as String?) ?? '—',
        status: (j['status'] as String?) ?? 'planned',
        lat: (j['lat'] as num?)?.toDouble(),
        lng: (j['lng'] as num?)?.toDouble(),
        scheduledAt: DateTime.tryParse((j['scheduledAt'] ?? '').toString())?.toLocal(),
        arrivedAt: _fromUnix(j['arriveTs']),
        departedAt: _fromUnix(j['departTs']),
      );
}

class TrailStats {
  const TrailStats({
    required this.distanceKm,
    required this.activeMin,
    required this.pointCount,
    required this.avgSpeed,
    required this.maxSpeed,
    this.movingMin = 0,
    this.idleMin = 0,
    this.gapMin = 0,
    this.avgAccuracyM,
  });

  final double distanceKm;

  /// Time checked in, summed across every check-in of the day.
  final int activeMin;
  final int pointCount;
  final double avgSpeed;
  final double maxSpeed;

  /// How the checked-in time divides. `activeMin` says how long the rep was on
  /// the clock; these say what they were doing with it.
  final int movingMin;
  final int idleMin;

  /// Time inside the day that no fix covers — a tunnel, a dead battery, a
  /// killed service. Counted separately so it is never silently read as idle.
  final int gapMin;

  /// Mean reported horizontal accuracy. Null on a compacted track.
  final double? avgAccuracyM;

  static const empty = TrailStats(
      distanceKm: 0, activeMin: 0, pointCount: 0, avgSpeed: 0, maxSpeed: 0);

  factory TrailStats.fromJson(Map<String, dynamic> j) => TrailStats(
        distanceKm: (j['distanceKm'] as num?)?.toDouble() ?? 0,
        activeMin: (j['activeMin'] as num?)?.toInt() ?? 0,
        pointCount: (j['pointCount'] as num?)?.toInt() ?? 0,
        avgSpeed: (j['avgSpeed'] as num?)?.toDouble() ?? 0,
        maxSpeed: (j['maxSpeed'] as num?)?.toDouble() ?? 0,
        movingMin: (j['movingMin'] as num?)?.toInt() ?? 0,
        idleMin: (j['idleMin'] as num?)?.toInt() ?? 0,
        gapMin: (j['gapMin'] as num?)?.toInt() ?? 0,
        avgAccuracyM: (j['avgAccuracy'] as num?)?.toDouble(),
      );
}

class DailyTrail {
  const DailyTrail({
    required this.repId,
    required this.repName,
    required this.date,
    required this.trail,
    required this.segments,
    required this.stats,
    required this.visits,
    this.fieldDayStatus,
    this.trackingHealth,
    this.requiresReview = false,
    this.alertCount = 0,
  });

  final String repId;
  final String repName;
  final String date;

  /// Every point of the day, in order, regardless of which work session it
  /// belongs to. Kept for stats and for callers that do not care about the
  /// split; [segments] is what the map draws.
  final List<TrailPoint> trail;

  /// One entry per check-in → check-out session, in the order they happened.
  final List<TrailSegment> segments;
  final TrailStats stats;
  final List<TrailVisit> visits;
  final String? fieldDayStatus;
  final String? trackingHealth;
  final bool requiresReview;
  final int alertCount;

  bool get isEmpty => trail.isEmpty && visits.isEmpty;

  /// How many times the rep started work today.
  int get sessionCount => segments.length;

  factory DailyTrail.fromJson(Map<String, dynamic> j) {
    final mr = j['mr'];
    final fieldDay = j['fieldDay'];
    final rawTrail = j['trail'];
    final rawVisits = j['visits'];
    final rawSegments = j['segments'];
    final trail = rawTrail is List
        ? rawTrail.map(TrailPoint.fromTuple).whereType<TrailPoint>().toList()
        : <TrailPoint>[];
    final segments = rawSegments is List
        ? rawSegments
            .whereType<Map<String, dynamic>>()
            .map(TrailSegment.fromJson)
            .where((segment) => segment.trail.isNotEmpty)
            .toList()
        : <TrailSegment>[];
    return DailyTrail(
      repId: mr is Map ? (mr['id'] ?? '').toString() : '',
      repName: mr is Map ? (mr['name'] as String?) ?? '—' : '—',
      date: (j['date'] as String?) ?? '',
      trail: trail,
      // A server that predates segments — or a day recorded before the split —
      // sends only `trail`. Treat that as one continuous session so the map
      // still draws rather than going blank.
      segments: segments.isNotEmpty
          ? segments
          : trail.isEmpty
              ? const []
              : [
                  TrailSegment(
                    id: 'legacy',
                    sequence: 1,
                    status: 'completed',
                    trail: trail,
                    distanceKm: (j['stats'] is Map<String, dynamic>
                            ? ((j['stats'] as Map<String, dynamic>)['distanceKm'] as num?)
                                ?.toDouble()
                            : null) ??
                        0,
                    activeMin: (j['stats'] is Map<String, dynamic>
                            ? ((j['stats'] as Map<String, dynamic>)['activeMin'] as num?)?.toInt()
                            : null) ??
                        0,
                  ),
                ],
      stats: j['stats'] is Map<String, dynamic>
          ? TrailStats.fromJson(j['stats'] as Map<String, dynamic>)
          : TrailStats.empty,
      visits: rawVisits is List
          ? rawVisits.whereType<Map<String, dynamic>>().map(TrailVisit.fromJson).toList()
          : const [],
      fieldDayStatus: fieldDay is Map ? fieldDay['status'] as String? : null,
      trackingHealth: fieldDay is Map ? fieldDay['trackingHealth'] as String? : null,
      requiresReview: fieldDay is Map && fieldDay['requiresReview'] == true,
      alertCount:
          fieldDay is Map && fieldDay['alerts'] is List ? (fieldDay['alerts'] as List).length : 0,
    );
  }
}

class TrackingApi {
  TrackingApi(this._dio);
  final Dio _dio;

  /// Reps with a known position. A manager is scoped to their own territory
  /// server-side unless [territoryId] overrides it.
  Future<List<LiveRep>> live({String? territoryId}) async {
    final r = await _dio.get<dynamic>('/tracking/live', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
    });
    final raw = r.data is Map ? r.data['reps'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(LiveRep.fromJson).toList();
  }

  Future<TrackingSummary> summary({String? territoryId}) async {
    final r = await _dio.get<dynamic>('/tracking/summary', queryParameters: {
      if (territoryId != null) 'territoryId': territoryId,
    });
    return r.data is Map<String, dynamic>
        ? TrackingSummary.fromJson(r.data as Map<String, dynamic>)
        : TrackingSummary.empty;
  }

  /// One rep's full day: route, stats and stop timeline. [date] is
  /// `YYYY-MM-DD`; omitting it means today in IST, which is what the route
  /// defaults to.
  Future<DailyTrail> daily(String mrId, {String? date}) async {
    final r = await _dio.get<dynamic>('/tracking/daily', queryParameters: {
      'mrId': mrId,
      if (date != null) 'date': date,
    });
    return DailyTrail.fromJson(r.data as Map<String, dynamic>);
  }
}

final trackingApiProvider =
    Provider<TrackingApi>((ref) => TrackingApi(ref.watch(apiClientProvider)));

final liveRepsProvider = FutureProvider.family<List<LiveRep>, String?>(
  (ref, territoryId) => ref.watch(trackingApiProvider).live(territoryId: territoryId),
);

final trackingSummaryProvider = FutureProvider.family<TrackingSummary, String?>(
  (ref, territoryId) => ref.watch(trackingApiProvider).summary(territoryId: territoryId),
);

typedef DailyTrailQuery = ({String mrId, String? date});

final dailyTrailProvider = FutureProvider.family<DailyTrail, DailyTrailQuery>(
  (ref, q) => ref.watch(trackingApiProvider).daily(q.mrId, date: q.date),
);
