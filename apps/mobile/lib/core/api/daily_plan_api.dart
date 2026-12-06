import 'dart:async';
import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';
import '../models/product_units.dart';
import '../../features/auth/auth_notifier.dart';
import 'json_num.dart';

/// `YYYY-MM-DD` for a local calendar date.
String dayKey(DateTime d) =>
    '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

// ── Day summary (`GET /daily-plan`) ──────────────────────────────────────
//
// Mobile never called this endpoint. The whole retrospective half of the
// module — what was planned, what actually happened, samples handed over,
// what it cost — existed only on web.

class PlannedStop {
  const PlannedStop({
    required this.type,
    required this.id,
    required this.name,
    this.code,
    this.lat,
    this.lng,
    this.status = 'planned',
    this.visitId,
    this.completedAt,
  });

  final String type; // doctor | chemist | stockist | farm
  final String id;
  final String name;
  final String? code;

  /// Where the stop is. Null when the client was never geocoded — such a stop
  /// still belongs in the day's list, it just cannot be plotted or routed.
  final double? lat;
  final double? lng;

  /// planned | in_progress | completed | missed.
  ///
  /// Server-derived by matching the stop to its `Visit` on target id. The
  /// client used to infer this by cross-matching names against the completed
  /// list, which ticks off the wrong record whenever two clients in a town
  /// share a name.
  final String status;

  /// The visit this stop produced, once one exists — so the UI can open the
  /// existing Log Visit flow for it instead of creating a second record.
  final String? visitId;
  final DateTime? completedAt;

  bool get isDone => status == 'completed';
  bool get isMissed => status == 'missed';
  bool get isPending => !isDone && !isMissed;
  bool get hasLocation => lat != null && lng != null;

  factory PlannedStop.fromJson(Map<String, dynamic> j) => PlannedStop(
        type: (j['type'] as String?) ?? 'doctor',
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? 'Unnamed',
        code: j['code'] as String?,
        lat: (j['lat'] as num?)?.toDouble(),
        lng: (j['lng'] as num?)?.toDouble(),
        status: (j['status'] as String?) ?? 'planned',
        visitId: j['visitId'] as String?,
        completedAt: DateTime.tryParse(j['completedAt']?.toString() ?? '')?.toLocal(),
      );
}

class DayVisit {
  const DayVisit({
    required this.id,
    required this.name,
    required this.visitType,
    required this.status,
    this.code,
    this.scheduledAt,
    this.completedAt,
  });

  final String id;
  final String name;
  final String visitType;
  final String status;
  final String? code;
  final DateTime? scheduledAt;
  final DateTime? completedAt;

  bool get isCompleted => status == 'completed';
  bool get isMissed => status == 'missed';

  /// `.toLocal()` on both timestamps, and it is not cosmetic.
  ///
  /// The API sends UTC (`…Z`), which `DateTime.tryParse` faithfully returns as
  /// a *UTC* instant — and `DateFormat` then prints that zone's wall clock. A
  /// visit logged at 5:15 pm IST displayed as 11:45 am, so the day appeared to
  /// have been worked in the morning and every list ordered by it was wrong by
  /// the offset.
  factory DayVisit.fromJson(Map<String, dynamic> j) => DayVisit(
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? '—',
        visitType: (j['visitType'] as String?) ?? 'doctor',
        status: (j['status'] as String?) ?? 'planned',
        code: j['code'] as String?,
        scheduledAt: DateTime.tryParse((j['scheduledAt'] ?? '').toString())?.toLocal(),
        completedAt: DateTime.tryParse((j['completedAt'] ?? '').toString())?.toLocal(),
      );
}

class SampleGiven {
  const SampleGiven({required this.product, required this.quantity, this.units = const ProductUnits()});
  final ProductUnits units;
  final String product;
  final int quantity;

  factory SampleGiven.fromJson(Map<String, dynamic> j) => SampleGiven(
        product: (j['product'] as String?) ?? 'Product',
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      );
}

class SampleAllocation {
  const SampleAllocation({
    required this.productId,
    required this.allocatedUnits,
    required this.usedUnits,
    required this.remaining,
    this.units = const ProductUnits(),
  });

  final ProductUnits units;

  final String productId;
  final int allocatedUnits;
  final int usedUnits;
  final int remaining;

  factory SampleAllocation.fromJson(Map<String, dynamic> j) => SampleAllocation(
        productId: (j['productId'] ?? '').toString(),
        allocatedUnits: (j['allocatedUnits'] as num?)?.toInt() ?? 0,
        usedUnits: (j['usedUnits'] as num?)?.toInt() ?? 0,
        remaining: (j['remaining'] as num?)?.toInt() ?? 0,
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
      );
}

class DayExpense {
  const DayExpense({
    required this.id,
    required this.category,
    required this.amount,
    required this.status,
    required this.isAllowance,
  });

  final String id;
  final String category;
  final double amount;
  final String status;
  final bool isAllowance;

  factory DayExpense.fromJson(Map<String, dynamic> j) => DayExpense(
        id: (j['id'] ?? '').toString(),
        category: (j['category'] as String?) ?? 'other',
        amount: jsonDoubleOrNull(j['amount']) ?? 0,
        status: (j['status'] as String?) ?? 'pending',
        isAllowance: j['isAllowance'] == true,
      );
}

class DayAttendance {
  const DayAttendance({
    required this.state,
    this.sessionId,
    this.checkedInAt,
    this.checkedOutAt,
    this.confirmationSummary,
    this.canCheckIn = false,
    this.canCheckOut = false,
    this.canConfirmActivity = false,
    this.reviewReasons = const [],
    this.reviewStatus,
    this.currentReviewerName,
    this.decisionComment,
  });

  final String state;
  final String? sessionId;
  final DateTime? checkedInAt;
  final DateTime? checkedOutAt;
  final String? confirmationSummary;
  final bool canCheckIn;
  final bool canCheckOut;
  final bool canConfirmActivity;
  final List<String> reviewReasons;
  final String? reviewStatus;
  final String? currentReviewerName;
  final String? decisionComment;

  factory DayAttendance.fromJson(Map<String, dynamic> j) {
    final confirmation = j['activityConfirmation'];
    final review = j['review'];
    return DayAttendance(
      state: (j['state'] as String?) ?? 'not_started',
      sessionId: j['sessionId'] as String?,
      checkedInAt: DateTime.tryParse(j['checkedInAt']?.toString() ?? '')?.toLocal(),
      checkedOutAt: DateTime.tryParse(j['checkedOutAt']?.toString() ?? '')?.toLocal(),
      confirmationSummary: confirmation is Map ? confirmation['summary']?.toString() : null,
      canCheckIn: j['canCheckIn'] == true,
      canCheckOut: j['canCheckOut'] == true,
      canConfirmActivity: j['canConfirmActivity'] == true,
      reviewReasons: (j['reviewReasons'] as List?)?.map((v) => v.toString()).toList() ?? const [],
      reviewStatus: review is Map ? review['status']?.toString() : null,
      currentReviewerName: review is Map ? review['currentReviewerName']?.toString() : null,
      decisionComment: review is Map ? review['decisionComment']?.toString() : null,
    );
  }
}

/// Visits in the order they happened.
///
/// The API returns them in no particular order, and the day read as nonsense
/// for it — 9:04, 9:26, 11:36, 10:58, 11:38 down a single list. A day's calls
/// are a sequence, so anyone scanning one is reading it as a timeline whether
/// it is sorted or not.
///
/// Sorted on the same value the row displays, so what is shown and what it is
/// ordered by can never disagree. Undated visits sink to the end rather than
/// sorting as the epoch and claiming the top of the list.
List<DayVisit> _byTime(List<DayVisit> visits) {
  final sorted = [...visits];
  sorted.sort((a, b) {
    final x = a.completedAt ?? a.scheduledAt;
    final y = b.completedAt ?? b.scheduledAt;
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return x.compareTo(y);
  });
  return sorted;
}

/// The aggregated day: what was planned against what happened.
class DailyPlan {
  const DailyPlan({
    required this.date,
    required this.repId,
    required this.plannedStops,
    required this.completedVisits,
    this.additionalVisits = const [],
    required this.completedCount,
    required this.samplesGiven,
    required this.sampleAllocations,
    required this.expenses,
    required this.totalExpense,
    this.workType,
    this.plannedActivity,
    this.completedOutcome,
    this.notes,
    this.estimatedKm,
    this.routeOrder,
    this.approvalStatus = 'missing',
    this.approvedRevisionId,
    this.attendanceRequired = false,
    this.attendance = const DayAttendance(state: 'completed'),
  });

  final String date;
  final String repId;
  final String? workType;
  final String? plannedActivity;
  final String? completedOutcome;
  final String? notes;
  final double? estimatedKm;
  final List<String>? routeOrder;
  final String approvalStatus;
  final String? approvedRevisionId;
  final bool attendanceRequired;
  final DayAttendance attendance;
  final List<PlannedStop> plannedStops;
  final List<DayVisit> completedVisits;

  /// Calls made today that were not in the approved plan.
  ///
  /// Kept apart from [completedVisits] so the day can say *which* calls were
  /// unplanned. That distinction is what an approver reads a deviation for,
  /// and without it a rep who worked entirely off-plan looks identical to one
  /// who followed it exactly.
  final List<DayVisit> additionalVisits;

  final int completedCount;
  final List<SampleGiven> samplesGiven;
  final List<SampleAllocation> sampleAllocations;
  final List<DayExpense> expenses;
  final double totalExpense;

  /// A runnable route exists only when an immutable field-day revision was
  /// approved. Non-field and missing-plan days must never receive a suggested
  /// tenant-wide route.
  bool get hasApprovedFieldRoute =>
      approvalStatus == 'approved' && workType == 'field';

  /// Ids of the calls that were not planned, for labelling rows in the list.
  Set<String> get additionalVisitIds =>
      {for (final v in additionalVisits) v.id};

  int get plannedCount => plannedStops.length;

  /// Progress counted against the *plan*, which is what "2 of 8" means to a rep.
  ///
  /// These read the stops' own status rather than the visit list.
  /// `completedCount` counts every visit logged today including unplanned ones,
  /// so using it here overstated plan progress — a rep who made three walk-in
  /// calls and no planned ones showed as three-eighths done.
  int get plannedCompletedCount => plannedStops.where((s) => s.isDone).length;

  /// Missed stops, from whichever source actually knows.
  ///
  /// Prefers the stops' own status, which the server derives by matching each
  /// stop to its visit. Falls back to the visit list when no stop reports a
  /// miss — that covers a cached payload written before per-stop status
  /// existed, where the miss is only visible on the visit. Keying purely off
  /// `plannedStops.isNotEmpty` would report zero for those, silently losing a
  /// miss the rep had already recorded.
  int get missedCount {
    final fromStops = plannedStops.where((s) => s.isMissed).length;
    return fromStops > 0 ? fromStops : completedVisits.where((v) => v.isMissed).length;
  }

  int get remainingCount => plannedStops.where((s) => s.isPending).length;

  /// The stop the rep should head to next: first still-pending, in plan order.
  /// Null once the plan is closed out.
  PlannedStop? get nextStop {
    for (final stop in plannedStops) {
      if (stop.isPending) return stop;
    }
    return null;
  }

  /// Stops that can be plotted. A client with no coordinates still belongs in
  /// the list, so this is only for the map and the route suggestion.
  List<PlannedStop> get mappableStops =>
      plannedStops.where((s) => s.hasLocation).toList(growable: false);

  /// Share of the day's plan already closed out, 0–1.
  ///
  /// Measured against planned stops when there is a plan, and against logged
  /// visits otherwise — an unplanned day still shows honest progress.
  /// Against the plan this counts *stops closed out*, not visits logged. Using
  /// `completedCount` here divided every call made today — walk-ins, and the
  /// duplicates a re-loggable stop invited — by the number planned, which is
  /// how a four-stop day reported "9/4". The clamp hid the arithmetic at 100%
  /// but not the count beside it.
  double get progress {
    if (plannedCount > 0) {
      return (plannedCompletedCount / plannedCount).clamp(0.0, 1.0);
    }
    if (completedVisits.isEmpty) return 0;
    return 1;
  }

  /// Calls logged today that closed no planned stop.
  ///
  /// Real work, and it stays visible — but counted apart, so plan adherence is
  /// not flattered by it.
  int get extraVisitCount {
    final extra = completedCount - plannedCompletedCount;
    return extra > 0 ? extra : 0;
  }

  bool get isEmpty =>
      plannedStops.isEmpty &&
      completedVisits.isEmpty &&
      expenses.isEmpty &&
      samplesGiven.isEmpty;

  factory DailyPlan.fromJson(Map<String, dynamic> j) => DailyPlan(
        date: (j['date'] as String?) ?? '',
        repId: (j['repId'] ?? '').toString(),
        workType: j['workType'] as String?,
        plannedActivity: j['plannedActivity'] as String?,
        completedOutcome: j['completedOutcome'] as String?,
        notes: j['notes'] as String?,
        estimatedKm: (j['estimatedKm'] as num?)?.toDouble(),
        routeOrder: (j['routeOrder'] as List?)?.whereType<String>().toList(),
        approvalStatus: (j['approvalStatus'] as String?) ?? 'missing',
        approvedRevisionId: j['approvedRevisionId'] as String?,
        attendanceRequired: j['attendanceRequired'] == true,
        attendance: j['attendance'] is Map<String, dynamic>
            ? DayAttendance.fromJson(j['attendance'] as Map<String, dynamic>)
            : const DayAttendance(state: 'completed'),
        plannedStops: _list(j['plannedStops'], PlannedStop.fromJson),
        completedVisits: _byTime(_list(j['completedVisits'], DayVisit.fromJson)),
        additionalVisits: _byTime(_list(j['additionalVisits'], DayVisit.fromJson)),
        completedCount: (j['completedCount'] as num?)?.toInt() ?? 0,
        samplesGiven: _list(j['samplesGiven'], SampleGiven.fromJson),
        sampleAllocations: _list(j['sampleAllocations'], SampleAllocation.fromJson),
        expenses: _list(j['expenses'], DayExpense.fromJson),
        totalExpense: (j['totalExpense'] as num?)?.toDouble() ?? 0,
      );

  static List<T> _list<T>(Object? raw, T Function(Map<String, dynamic>) build) {
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(build).toList();
  }
}

// ── Suggested slate (`GET /planner/today`) ───────────────────────────────

/// One scored stop on the suggested route.
class PlannerSlot {
  const PlannerSlot({
    required this.doctorId,
    required this.doctorName,
    required this.tier,
    required this.score,
    required this.estimatedMinutes,
    this.specialty,
    this.clinicName,
    this.city,
    this.lat,
    this.lng,
    this.daysSinceLastVisit,
  });

  final String doctorId;
  final String doctorName;
  final String tier;
  final double score;
  final int estimatedMinutes;
  final String? specialty;
  final String? clinicName;
  final String? city;
  final double? lat;
  final double? lng;
  final int? daysSinceLastVisit;

  bool get hasCoordinates => lat != null && lng != null;

  factory PlannerSlot.fromJson(Map<String, dynamic> j) => PlannerSlot(
        doctorId: (j['doctorId'] ?? '').toString(),
        doctorName: (j['doctorName'] as String?) ?? 'Doctor',
        tier: ((j['tier'] as String?) ?? 'C').toUpperCase(),
        score: (j['score'] as num?)?.toDouble() ?? 0,
        estimatedMinutes: (j['estimatedMinutes'] as num?)?.toInt() ?? 20,
        specialty: j['specialty'] as String?,
        clinicName: j['clinicName'] as String?,
        city: j['city'] as String?,
        lat: (j['lat'] as num?)?.toDouble(),
        lng: (j['lng'] as num?)?.toDouble(),
        daysSinceLastVisit: (j['daysSinceLastVisit'] as num?)?.toInt(),
      );
}

class PlannerSuggestion {
  const PlannerSuggestion({
    required this.title,
    required this.doctorId,
    this.subtitle,
  });

  final String title;
  final String doctorId;
  final String? subtitle;

  factory PlannerSuggestion.fromJson(Map<String, dynamic> j) => PlannerSuggestion(
        title: (j['title'] as String?) ?? '',
        doctorId: (j['doctorId'] ?? '').toString(),
        subtitle: j['subtitle'] as String?,
      );
}

/// A rep whose day the caller is allowed to open.
class DayRep {
  const DayRep({required this.id, required this.name});
  final String id;
  final String name;
}

class DailyPlanApi {
  DailyPlanApi(this._dio, {this.cacheOwner});
  final Dio _dio;
  final String? cacheOwner;
  final Map<String, Future<DailyPlan>> _loading = {};
  static final updates = StreamController<String>.broadcast();

  Future<DailyPlan> _loadDay(String date, String? repId) async {
    final r = await _dio.get<dynamic>('/daily-plan', queryParameters: {
      'date': date, if (repId != null) 'repId': repId,
    });
    if (cacheOwner != null) {
      final prefs = await SharedPreferences.getInstance();
      final key = 'daily-plan:$cacheOwner:${repId ?? 'self'}:$date';
      final json = jsonEncode(r.data);
      final changed = prefs.getString(key) != json;
      await prefs.setString(key, json);
      if (changed) updates.add(date);
    }
    return DailyPlan.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Reps visible to the caller — `/team` is scoped server-side, so a manager
  /// gets their reports and an MR gets only themselves.
  Future<List<DayRep>> reps() async {
    final r = await _dio.get<dynamic>('/team');
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((m) => DayRep(
              id: m['id']?.toString() ?? '',
              name: m['name']?.toString() ?? 'Rep',
            ))
        .where((rep) => rep.id.isNotEmpty)
        .toList();
  }

  /// The day's plan-versus-actual. [repId] is honoured for managers only.
  Future<DailyPlan> day(String date, {String? repId}) async {
    final requestKey = '$date:$repId';
    Future<DailyPlan> refresh() => _loading[requestKey] ??=
        _loadDay(date, repId).whenComplete(() { _loading.remove(requestKey); });
    if (cacheOwner != null) {
      final prefs = await SharedPreferences.getInstance();
      final cached = prefs.getString('daily-plan:$cacheOwner:${repId ?? 'self'}:$date');
      if (cached != null) {
        try {
          final plan = DailyPlan.fromJson(Map<String, dynamic>.from(jsonDecode(cached) as Map));
          unawaited(refresh().then<void>((_) {}, onError: (Object _) {}));
          return plan;
        } catch (_) { /* An invalid cache is replaced by the server response. */ }
      }
    }
    return refresh();
  }

  Future<void> confirmActivity(String date, Map<String, dynamic> payload) async {
    await _dio.post<dynamic>('/daily-plan/$date/confirm-activity', data: payload);
  }

  /// Server-scored slate of doctors worth visiting today, in saved order.
  Future<List<PlannerSlot>> today() async {
    final r = await _dio.get<dynamic>('/planner/today');
    final raw = r.data is Map ? r.data['slots'] : r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(PlannerSlot.fromJson).toList();
  }

  /// Persist a hand-reordered route (Redis, expires after a day).
  Future<void> reorder(List<String> orderedDoctorIds) => _dio.post<dynamic>(
        '/planner/reorder',
        data: {'orderedDoctorIds': orderedDoctorIds},
      );

  /// Short nudges shown above the day plan.
  Future<List<PlannerSuggestion>> suggestions() async {
    final r = await _dio.get<dynamic>('/planner/suggestions');
    // The endpoint answers `{ suggestions: [...] }`. Mobile tested
    // `r.data is List`, which a Map never satisfies, so the nudges silently
    // never appeared.
    final raw = r.data is Map ? r.data['suggestions'] : r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(PlannerSuggestion.fromJson).toList();
  }
}

final dailyPlanApiProvider =
    Provider<DailyPlanApi>((ref) {
      final user = ref.watch(authNotifierProvider).valueOrNull?.user;
      return DailyPlanApi(ref.watch(apiClientProvider),
          cacheOwner: user == null ? null : '${user.tenantId}:${user.id}');
    });

/// Plan-versus-actual for a date, optionally for another rep.
///
/// `repId` is honoured server-side only for managers and admins; an MR asking
/// for someone else's day is silently scoped back to their own.
typedef DayQuery = ({String date, String? repId});

final dailyPlanProvider = FutureProvider.family<DailyPlan, DayQuery>(
  (ref, q) {
    final sub = DailyPlanApi.updates.stream.where((date) => date == q.date).listen((_) => ref.invalidateSelf());
    ref.onDispose(sub.cancel);
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    return cachedScreenRead(ref, path: '/daily-plan', module: 'daily_plan',
      preferNetwork: ref.state.hasValue,
      legacyKey: user == null ? null : 'daily-plan:${user.tenantId}:${user.id}:${q.repId ?? 'self'}:${q.date}',
      query: {'date': q.date, if (q.repId != null) 'repId': q.repId},
      decode: (data) => DailyPlan.fromJson(Map<String, dynamic>.from(data as Map)),
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s));
  },
);

/// Reps whose day the signed-in user may open.
final dayRepsProvider = FutureProvider<List<DayRep>>(
  (ref) => ref.watch(dailyPlanApiProvider).reps(),
);

final plannerSuggestionsProvider = FutureProvider<List<PlannerSuggestion>>(
  (ref) => ref.watch(dailyPlanApiProvider).suggestions(),
);
