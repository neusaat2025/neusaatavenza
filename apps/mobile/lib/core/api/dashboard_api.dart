import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';

/// Whose numbers a dashboard payload covers.
///
/// `/dashboard/summary` counted the whole tenant for everybody, so an MR's
/// "Visits today" was the company's visit count and their activity feed listed
/// other reps by name. The route now scopes to the caller and says which scope
/// it applied, so the labels can be honest instead of guessing.
enum DashboardScope {
  /// Just this user — an MR.
  self,

  /// A manager's direct reports.
  team,

  /// Everyone in the tenant — an admin.
  tenant,
}

extension DashboardScopeX on DashboardScope {
  /// Qualifier for a KPI label, e.g. "Visits today · my team".
  String get qualifier => switch (this) {
        DashboardScope.self => 'mine',
        DashboardScope.team => 'my team',
        DashboardScope.tenant => 'company',
      };

  static DashboardScope fromWire(String? v) => switch (v) {
        'tenant' => DashboardScope.tenant,
        'team' => DashboardScope.team,
        // An older API build sends no scope. `self` is the safe read: it never
        // claims a number covers more people than it does.
        _ => DashboardScope.self,
      };
}

/// Today at a glance.
class TodaySnapshot {
  const TodaySnapshot({
    this.planned = 0,
    this.completed = 0,
    this.onDuty = 0,
    this.workType,
    this.planStatus = 'missing',
    this.plannedTotal = 0,
    this.plannedCompleted = 0,
    this.plannedRemaining = 0,
    this.additionalCompleted = 0,
    this.attendanceRequired = false,
  });

  /// Visits still in `planned` for today.
  final int planned;
  final int completed;

  /// Field days started today and not yet checked out — attendance, which
  /// the dashboard payload never carried.
  final int onDuty;
  final String? workType;
  final String planStatus;
  final int plannedTotal;
  final int plannedCompleted;
  final int plannedRemaining;
  final int additionalCompleted;
  final bool attendanceRequired;

  int get total => plannedTotal;

  /// Progress through today's plan, clamped so an unplanned extra visit
  /// cannot overflow the bar.
  double get progress => total == 0 ? 0 : (plannedCompleted / total).clamp(0.0, 1.0);

  bool get isClear => plannedRemaining == 0;

  factory TodaySnapshot.fromJson(Map<String, dynamic> j) => TodaySnapshot(
        planned: (j['planned'] as num?)?.toInt() ?? 0,
        completed: (j['completed'] as num?)?.toInt() ?? 0,
        onDuty: (j['onDuty'] as num?)?.toInt() ?? 0,
        workType: j['workType']?.toString(),
        planStatus: (j['planStatus'] ?? 'missing').toString(),
        plannedTotal: (j['plannedTotal'] as num?)?.toInt() ?? (j['planned'] as num?)?.toInt() ?? 0,
        plannedCompleted: (j['plannedCompleted'] as num?)?.toInt() ?? (j['completed'] as num?)?.toInt() ?? 0,
        plannedRemaining: (j['plannedRemaining'] as num?)?.toInt() ?? (j['planned'] as num?)?.toInt() ?? 0,
        additionalCompleted: (j['additionalCompleted'] as num?)?.toInt() ?? 0,
        attendanceRequired: j['attendanceRequired'] as bool? ?? false,
      );
}

/// What is waiting on this manager's decision.
class ApprovalQueue {
  const ApprovalQueue({
    this.dcrs = 0,
    this.expenses = 0,
    this.tourPlans = 0,
  });

  final int dcrs;
  final int expenses;
  final int tourPlans;

  int get total => dcrs + expenses + tourPlans;
  bool get isEmpty => total == 0;

  factory ApprovalQueue.fromJson(Map<String, dynamic> j) => ApprovalQueue(
        dcrs: (j['dcrs'] as num?)?.toInt() ?? 0,
        expenses: (j['expenses'] as num?)?.toInt() ?? 0,
        tourPlans: (j['tourPlans'] as num?)?.toInt() ?? 0,
      );
}

/// The user's own backlog — work nobody else can clear for them.
class MyActions {
  const MyActions({
    this.draftDcrs = 0,
    this.pendingExpenses = 0,
    this.visitsRemaining = 0,
  });

  final int draftDcrs;
  final int pendingExpenses;
  final int visitsRemaining;

  int get total => draftDcrs + pendingExpenses + visitsRemaining;
  bool get isEmpty => total == 0;

  factory MyActions.fromJson(Map<String, dynamic> j) => MyActions(
        draftDcrs: (j['draftDcrs'] as num?)?.toInt() ?? 0,
        pendingExpenses: (j['pendingExpenses'] as num?)?.toInt() ?? 0,
        visitsRemaining: (j['visitsRemaining'] as num?)?.toInt() ?? 0,
      );
}

class DashboardAttendance {
  const DashboardAttendance({
    required this.workType,
    required this.approvalStatus,
    required this.attendanceRequired,
    required this.state,
    this.checkedInAt,
    this.checkedOutAt,
    this.plannedActivity,
    this.activitySummary,
    this.completedOutcome,
    this.reviewStatus,
    this.currentReviewerName,
    this.decisionComment,
    this.reviewReasons = const [],
  });

  final String? workType;
  final String approvalStatus;
  final bool attendanceRequired;
  final String state;
  final DateTime? checkedInAt;
  final DateTime? checkedOutAt;
  final String? plannedActivity;
  final String? activitySummary;
  final String? completedOutcome;
  final String? reviewStatus;
  final String? currentReviewerName;
  final String? decisionComment;
  final List<String> reviewReasons;

  factory DashboardAttendance.fromJson(Map<String, dynamic> json) {
    final confirmation = json['activityConfirmation'] as Map?;
    final review = json['review'] as Map?;
    return DashboardAttendance(
      workType: json['workType']?.toString(),
      approvalStatus: (json['approvalStatus'] ?? 'missing').toString(),
      attendanceRequired: json['attendanceRequired'] as bool? ?? false,
      state: (json['state'] ?? 'not_started').toString(),
      checkedInAt: DateTime.tryParse(json['checkedInAt']?.toString() ?? '')?.toLocal(),
      checkedOutAt: DateTime.tryParse(json['checkedOutAt']?.toString() ?? '')?.toLocal(),
      plannedActivity: json['plannedActivity']?.toString(),
      activitySummary: confirmation?['summary']?.toString(),
      completedOutcome: json['completedOutcome']?.toString(),
      reviewStatus: review?['status']?.toString(),
      currentReviewerName: review?['currentReviewerName']?.toString(),
      decisionComment: review?['decisionComment']?.toString(),
      reviewReasons: ((json['reviewReasons'] as List?) ?? const []).map((value) => value.toString()).toList(),
    );
  }
}

class DashboardSummary {
  const DashboardSummary({
    required this.visitsToday,
    required this.monthVisits,
    required this.pendingDcrs,
    required this.activeReps,
    required this.weeklySparkline,
    required this.recentActivity,
    required this.alerts,
    this.scope = DashboardScope.self,
    this.today = const TodaySnapshot(),
    this.approvals = const ApprovalQueue(),
    this.myActions = const MyActions(),
    this.attendance,
  });

  final int visitsToday;
  final int monthVisits;
  final int pendingDcrs;
  final int activeReps;
  final List<double> weeklySparkline;
  final List<ActivityEntry> recentActivity;
  final List<AlertEntry> alerts;
  final DashboardScope scope;
  final TodaySnapshot today;
  final ApprovalQueue approvals;
  final MyActions myActions;
  final DashboardAttendance? attendance;

  /// An MR is the only rep in their own scope, so "Active reps: 1" is noise.
  bool get showsActiveReps => scope != DashboardScope.self;

  /// The approvals queue only exists for someone who can decide on it; the
  /// route sends zeroes to a rep.
  bool get showsApprovals =>
      scope != DashboardScope.self && !approvals.isEmpty;

  factory DashboardSummary.fromJson(Map<String, dynamic> json) {
    final spark = (json['weeklySparkline'] as List?) ?? const [];
    final activity = (json['recentActivity'] as List?) ?? const [];
    final alerts = (json['alerts'] as List?) ?? const [];
    return DashboardSummary(
      visitsToday: (json['visitsToday'] as num?)?.toInt() ?? 0,
      monthVisits: (json['monthVisits'] as num?)?.toInt() ?? 0,
      pendingDcrs: (json['pendingDcrs'] as num?)?.toInt() ?? 0,
      activeReps: (json['activeReps'] as num?)?.toInt() ?? 0,
      scope: DashboardScopeX.fromWire(json['scope'] as String?),
      // The sparkline is a Json array; a hard `as num` cast throws on a null
      // day, which a sparse week produces.
      weeklySparkline:
          spark.map((e) => (e as num?)?.toDouble() ?? 0).toList(),
      recentActivity: activity
          .whereType<Map<String, dynamic>>()
          .map(ActivityEntry.fromJson)
          .toList(),
      alerts: alerts.whereType<Map<String, dynamic>>().map(AlertEntry.fromJson).toList(),
      // Older API builds omit these blocks entirely; the defaults render as
      // "nothing pending" rather than crashing the whole dashboard.
      today: json['today'] is Map<String, dynamic>
          ? TodaySnapshot.fromJson(json['today'] as Map<String, dynamic>)
          : const TodaySnapshot(),
      approvals: json['approvals'] is Map<String, dynamic>
          ? ApprovalQueue.fromJson(json['approvals'] as Map<String, dynamic>)
          : const ApprovalQueue(),
      myActions: json['myActions'] is Map<String, dynamic>
          ? MyActions.fromJson(json['myActions'] as Map<String, dynamic>)
          : const MyActions(),
      attendance: json['attendance'] is Map<String, dynamic>
          ? DashboardAttendance.fromJson(json['attendance'] as Map<String, dynamic>)
          : null,
    );
  }
}

class ActivityEntry {
  const ActivityEntry({required this.id, required this.title, required this.at, this.subtitle});
  final String id;
  final String title;
  final String? subtitle;
  final DateTime at;

  factory ActivityEntry.fromJson(Map<String, dynamic> json) => ActivityEntry(
        id: (json['id'] ?? '') as String,
        title: (json['title'] ?? '') as String,
        subtitle: json['subtitle'] as String?,
        at: DateTime.tryParse((json['at'] ?? '') as String)?.toLocal() ?? DateTime.now(),
      );
}

/// How loudly an alert should read. The route folds the API's two severity
/// vocabularies (`info|warning|critical` on `Alert`, `low|medium|high` on
/// `FieldDayAlert`) into these three.
enum AlertTone { info, warn, danger }

extension AlertToneX on AlertTone {
  static AlertTone fromWire(String? v) => switch (v) {
        'danger' || 'critical' || 'high' => AlertTone.danger,
        'warn' || 'warning' || 'medium' => AlertTone.warn,
        _ => AlertTone.info,
      };
}

class AlertEntry {
  const AlertEntry({
    required this.id,
    required this.message,
    required this.tone,
    this.detail,
    this.at,
  });

  final String id;
  final String message;
  final AlertTone tone;

  /// The alert body. `alerts` was hardcoded to an empty array server-side, so
  /// nothing here was ever exercised until now.
  final String? detail;
  final DateTime? at;

  factory AlertEntry.fromJson(Map<String, dynamic> json) => AlertEntry(
        id: (json['id'] ?? '').toString(),
        message: (json['message'] as String?) ?? '',
        tone: AlertToneX.fromWire(json['severity'] as String?),
        detail: json['detail'] as String?,
        at: DateTime.tryParse((json['at'] ?? '').toString())?.toLocal(),
      );
}

class DashboardApi {
  DashboardApi(this._dio);
  final Dio _dio;

  Future<DashboardSummary> fetchSummary() async {
    final r = await _dio.get<dynamic>('/dashboard/summary');
    if (r.statusCode == 200 && r.data is Map<String, dynamic>) {
      return DashboardSummary.fromJson(r.data as Map<String, dynamic>);
    }
    throw DioException(requestOptions: r.requestOptions, response: r, message: 'Failed to load dashboard');
  }
}

final dashboardApiProvider =
    Provider<DashboardApi>((ref) => DashboardApi(ref.watch(apiClientProvider)));

final dashboardSummaryProvider = FutureProvider<DashboardSummary>((ref) async {
  return cachedScreenRead(ref,
      preferNetwork: ref.state.hasValue,
      path: '/dashboard/summary',
      decode: (raw) =>
          DashboardSummary.fromJson(Map<String, dynamic>.from(raw as Map)),
      publish: (value) => ref.state = AsyncData(value),
      reject: (e, s) => ref.state = AsyncError(e, s));
});
