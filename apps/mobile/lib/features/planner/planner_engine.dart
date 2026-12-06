import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/api/daily_plan_api.dart';
import '../../core/api/dio_client.dart';

enum PlannedSlotStatus { planned, enRoute, done, skipped }

class PlannedSlot {
  PlannedSlot({
    required this.doctorId,
    required this.doctorName,
    required this.tier,
    required this.startAt,
    required this.estimatedMinutes,
    required this.travelMinutesFromPrev,
    required this.distanceKmFromPrev,
    this.specialty,
    this.clinicName,
    this.aiTip,
    this.lat,
    this.lng,
    this.daysSinceLastVisit,
    this.status = PlannedSlotStatus.planned,
    this.stopType = 'doctor',
  });

  final String doctorId;
  final String doctorName;
  final String tier;
  final DateTime startAt;
  final int estimatedMinutes;
  final int travelMinutesFromPrev;
  final double distanceKmFromPrev;
  final String? specialty;
  final String? clinicName;
  final String? aiTip;
  final double? lat;
  final double? lng;
  final int? daysSinceLastVisit;
  PlannedSlotStatus status;

  /// doctor | chemist | stockist | farm.
  ///
  /// `doctorId`/`doctorName` carry the target's id and name whatever its type.
  /// The fields keep their names because a rename reaches every call site in
  /// the planner UI; this flag is what tells them apart, and the day's plan is
  /// mostly doctors, so 'doctor' stays the default.
  final String stopType;

  PlannedSlot copyWith({
    DateTime? startAt,
    int? travelMinutesFromPrev,
    double? distanceKmFromPrev,
  }) =>
      PlannedSlot(
        doctorId: doctorId,
        doctorName: doctorName,
        tier: tier,
        startAt: startAt ?? this.startAt,
        estimatedMinutes: estimatedMinutes,
        travelMinutesFromPrev: travelMinutesFromPrev ?? this.travelMinutesFromPrev,
        distanceKmFromPrev: distanceKmFromPrev ?? this.distanceKmFromPrev,
        specialty: specialty,
        clinicName: clinicName,
        aiTip: aiTip,
        lat: lat,
        lng: lng,
        daysSinceLastVisit: daysSinceLastVisit,
        status: status,
      );
}

class DayPlan {
  DayPlan({
    required this.date,
    required this.slots,
    required this.totalKm,
    required this.totalMinutes,
  });

  final DateTime date;
  final List<PlannedSlot> slots;
  final double totalKm;
  final int totalMinutes;

  int get done => slots.where((s) => s.status == PlannedSlotStatus.done).length;
  int get skipped => slots.where((s) => s.status == PlannedSlotStatus.skipped).length;

  /// True when at least one stop has coordinates, so distance figures mean
  /// something. Without this the UI would advertise "0.0 km" as if the route
  /// were free rather than unknown.
  bool get hasRouteData => slots.any((s) => s.lat != null && s.lng != null);
}

/// Builds the day's running order only from the immutable approved field plan.
///
/// The scoring used to be re-implemented here against `/doctors`, reading
/// `lat`, `lng`, `lastVisitedAt`, `hasPendingAction` and `lastFeedback` —
/// none of which that endpoint returns (it sends `latitude`, `longitude` and
/// `lastVisitAt`). Every doctor therefore scored identically as "never
/// visited" with no coordinates, so the ranking degenerated to tier alone and
/// the "optimised route" was always 0 km of 15-minute guesses.
///
/// Non-field and missing-plan days intentionally produce an empty route.
class PlannerEngine {
  PlannerEngine(this._dio, this._api);
  final Dio _dio;
  final DailyPlanApi _api;

  /// City-average driving speed used to turn distance into a travel estimate.
  static const _avgSpeedKmh = 25.0;

  /// Assumed leg time when a stop has no coordinates to measure from.
  static const _fallbackTravelMinutes = 15;

  static const _dayStartHour = 9;

  Future<DayPlan> buildToday() async {
    final now = DateTime.now();
    final start = DateTime(now.year, now.month, now.day, _dayStartHour);
    final from = await _currentPosition();

    /**
     * The approved plan comes first.
     *
     * This used to go straight to `/planner/today`, which is a *scored slate of
     * doctors* — a suggestion built from tier and recency with no knowledge of
     * the tour plan. So a rep whose approved day was three chemists and a
     * stockist saw four unrelated doctors instead, and the header above the list
     * (which does read `/daily-plan`) described a different day from the list
     * beneath it.
     *
     * A day without an approved field revision remains empty. It must never
     * inherit a scored slate from other tenant clients.
     */
    final approved = await _approvedStops(now);
    if (approved.isEmpty) {
      return DayPlan(date: now, slots: const [], totalKm: 0, totalMinutes: 0);
    }
    return _rebuild(approved, start, from);
  }

  /// Today's approved stops as schedulable slots, in the plan's own order.
  ///
  /// Order is *not* re-flowed geographically here: `routeOrder` is the sequence
  /// the rep arranged and their manager approved, and silently resequencing an
  /// approved plan would be a different day from the one on file. Reordering
  /// stays an explicit action — the existing drag handle.
  ///
  /// Returns empty on any failure. A network blip must not substitute
  /// unrelated tenant clients for the approved day.
  Future<List<PlannedSlot>> _approvedStops(DateTime day) async {
    try {
      final date = '${day.year.toString().padLeft(4, '0')}-'
          '${day.month.toString().padLeft(2, '0')}-'
          '${day.day.toString().padLeft(2, '0')}';
      final plan = await _api.day(date);
      if (!plan.hasApprovedFieldRoute) return const [];
      return [for (final stop in plan.plannedStops) _fromPlannedStop(stop)];
    } catch (_) {
      return const [];
    }
  }

  PlannedSlot _fromPlannedStop(PlannedStop stop) => PlannedSlot(
        doctorId: stop.id,
        doctorName: stop.name,
        stopType: stop.type,
        // The plan carries no tier for non-doctors, and the slate's tier drives
        // only badge colour, so a neutral value is honest here.
        tier: 'B',
        clinicName: stop.code,
        startAt: DateTime.now(),
        estimatedMinutes: 20,
        travelMinutesFromPrev: 0,
        distanceKmFromPrev: 0,
        lat: stop.lat,
        lng: stop.lng,
        status: switch (stop.status) {
          'completed' => PlannedSlotStatus.done,
          'missed' => PlannedSlotStatus.skipped,
          'in_progress' => PlannedSlotStatus.enRoute,
          _ => PlannedSlotStatus.planned,
        },
      );

  /// Re-times an existing running order after a drag, so the clock and the
  /// travel legs stay truthful.
  DayPlan reschedule(DayPlan plan, List<PlannedSlot> ordered) {
    final start = DateTime(
        plan.date.year, plan.date.month, plan.date.day, _dayStartHour);
    return _rebuild(ordered, start, null);
  }

  Future<Position?> _currentPosition() async {
    try {
      final perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied ||
          perm == LocationPermission.deniedForever) {
        return null;
      }
      return await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.medium,
          timeLimit: Duration(seconds: 15),
        ),
      );
    } catch (_) {
      return null;
    }
  }

  /// Lays stops out on the clock from [start], adding a travel leg before each.
  DayPlan _rebuild(List<PlannedSlot> route, DateTime start, Position? from) {
    final slots = <PlannedSlot>[];
    var cursor = start;
    var totalKm = 0.0;
    var totalMin = 0;

    double? prevLat = from?.latitude;
    double? prevLng = from?.longitude;

    for (var i = 0; i < route.length; i++) {
      final s = route[i];
      var distKm = 0.0;
      var travelMin = 0;

      final fromLat = prevLat;
      final fromLng = prevLng;
      final toLat = s.lat;
      final toLng = s.lng;
      if (fromLat != null && fromLng != null && toLat != null && toLng != null) {
        distKm = _haversine(fromLat, fromLng, toLat, toLng);
        travelMin = (distKm / _avgSpeedKmh * 60).round().clamp(5, 60);
      } else if (i > 0 || from != null) {
        // Unknown leg — assume a nominal hop rather than pretending it is free.
        travelMin = _fallbackTravelMinutes;
      }
      cursor = cursor.add(Duration(minutes: travelMin));

      slots.add(s.copyWith(
        startAt: cursor,
        travelMinutesFromPrev: travelMin,
        distanceKmFromPrev: distKm,
      ));

      cursor = cursor.add(Duration(minutes: s.estimatedMinutes));
      totalKm += distKm;
      totalMin += travelMin + s.estimatedMinutes;

      if (s.lat != null && s.lng != null) {
        prevLat = s.lat;
        prevLng = s.lng;
      }
    }

    return DayPlan(
      date: start,
      slots: slots,
      totalKm: double.parse(totalKm.toStringAsFixed(1)),
      totalMinutes: totalMin,
    );
  }

  /// Persist a hand-reordered route so it survives a reload.
  Future<void> saveOrder(List<String> doctorIds) => _api.reorder(doctorIds);

  /// Record a stop the rep chose not to make, so coverage stays honest.
  Future<void> markMissed(String doctorId, String reason) => _dio.post<dynamic>(
        '/visits',
        data: {
          'doctorId': doctorId,
          'status': 'missed',
          'missedReason': reason,
          'date': DateTime.now().toIso8601String(),
        },
      );

  /// Haversine distance in km.
  double _haversine(double lat1, double lng1, double lat2, double lng2) {
    const r = 6371.0;
    final dLat = _deg(lat2 - lat1);
    final dLng = _deg(lng2 - lng1);
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(_deg(lat1)) *
            math.cos(_deg(lat2)) *
            math.sin(dLng / 2) *
            math.sin(dLng / 2);
    return 2 * r * math.asin(math.sqrt(a));
  }

  double _deg(double v) => v * (math.pi / 180);
}

final plannerEngineProvider = Provider<PlannerEngine>(
  (ref) => PlannerEngine(ref.watch(apiClientProvider), ref.watch(dailyPlanApiProvider)),
);

final todayPlanProvider =
    FutureProvider<DayPlan>((ref) => ref.watch(plannerEngineProvider).buildToday());

/// Lightweight weather snippet for the planner header.
class WeatherSnapshot {
  const WeatherSnapshot({required this.tempC, required this.code});
  final double tempC;
  final int code;

  String get summary {
    if (code <= 1) return 'Clear';
    if (code <= 3) return 'Partly cloudy';
    if (code <= 48) return 'Foggy';
    if (code <= 67) return 'Rainy';
    if (code <= 77) return 'Snowy';
    if (code <= 82) return 'Showers';
    return 'Stormy';
  }

  /// Weather worth warning a rep about before they set out.
  bool get isAdverse => code >= 51;
}

final weatherProvider = FutureProvider<WeatherSnapshot?>((ref) async {
  try {
    final perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      return null;
    }
    final pos = await Geolocator.getCurrentPosition();
    final dio = Dio();
    final r = await dio.get<dynamic>(
      'https://api.open-meteo.com/v1/forecast',
      queryParameters: {
        'latitude': pos.latitude,
        'longitude': pos.longitude,
        'current': 'temperature_2m,weathercode',
      },
    );
    final cur = (r.data as Map?)?['current'] as Map?;
    if (cur == null) return null;
    return WeatherSnapshot(
      tempC: (cur['temperature_2m'] as num).toDouble(),
      code: (cur['weathercode'] as num).toInt(),
    );
  } catch (_) {
    return null;
  }
});
