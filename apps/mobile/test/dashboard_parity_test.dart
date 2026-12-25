// Dashboard parity and correctness.
//
// The headline defect was server-side and hit both platforms: `/dashboard/
// stats`, `/dashboard/summary` and `/dashboard/activity` applied **no rep
// scoping at all**. They counted every visit, DCR and expense in the tenant
// for every caller, so an MR's "Today's Calls" was the whole company's visit
// count, and `recentActivity` listed other reps by name alongside the doctors
// they had just visited. `/dashboard/upcoming` had already been fixed for
// exactly this; the other three had not. The routes now use `repScopeWhere` /
// `visibleRepIds`, and the Redis keys carry the scope so one caller's
// dashboard is never served to the next.
//
// `/summary` now also reports which scope it applied, so a client can label a
// number honestly instead of assuming it is company-wide.
//
// Client-side, the MR dashboard rendered fabricated metrics in the same style
// as the real counts: `trendText: '+12%'`, `'+8%'`, `progress: 0.74`, and
// "100% Active" were literals, and `progress: summary.visitsToday / 10`
// assumed a daily target nothing configures. Those are gone; the only trend
// kept is one the 7-day series actually supports.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dashboard_api.dart';

Map<String, dynamic> summaryJson({
  String? scope = 'self',
  int visitsToday = 6,
  List<Object?>? sparkline,
}) =>
    {
      'visitsToday': visitsToday,
      'monthVisits': 84,
      'activeReps': 1,
      'pendingDcrs': 2,
      if (scope != null) 'scope': scope,
      'today': const {'planned': 3, 'completed': 5, 'onDuty': 1},
      'approvals': const {'dcrs': 2, 'expenses': 4, 'tourPlans': 1, 'total': 7},
      'myActions': const {
        'draftDcrs': 1,
        'pendingExpenses': 2,
        'visitsRemaining': 3,
      },
      'weeklySparkline': sparkline ?? [3, 5, 4, 6, 2, 5, 6],
      'recentActivity': [
        {
          'id': 'v1',
          'title': 'Visited Dr Anil Kumar',
          'subtitle': 'Asha Rao',
          'at': '2026-08-14T09:30:00.000Z',
        },
      ],
      'alerts': const [],
    };

void main() {
  group('summary parsing', () {
    test('carries every field the route returns', () {
      final s = DashboardSummary.fromJson(summaryJson());
      expect(s.visitsToday, 6);
      expect(s.monthVisits, 84);
      expect(s.pendingDcrs, 2);
      expect(s.activeReps, 1);
      expect(s.weeklySparkline, hasLength(7));
      expect(s.recentActivity.single.title, 'Visited Dr Anil Kumar');
    });

    test('a sparse sparkline day does not throw', () {
      // `weeklySparkline` is built server-side from a Json array; a hard
      // `as num` cast blew up on a null entry.
      final s = DashboardSummary.fromJson(
          summaryJson(sparkline: [3, null, 4, 6, 2, 5, 6]));
      expect(s.weeklySparkline[1], 0);
    });

    test('a bare payload degrades rather than throwing', () {
      final s = DashboardSummary.fromJson(const {});
      expect(s.visitsToday, 0);
      expect(s.weeklySparkline, isEmpty);
      expect(s.recentActivity, isEmpty);
    });

    test('retains the approved non-field purpose, outcome, and review owner', () {
      final summary = DashboardSummary.fromJson({
        ...summaryJson(),
        'attendance': {
          'workType': 'training',
          'approvalStatus': 'approved',
          'attendanceRequired': true,
          'state': 'review_required',
          'plannedActivity': 'Product knowledge training',
          'completedOutcome': 'Completed the product assessment',
          'review': {'status': 'pending', 'currentReviewerName': 'Asha Manager'},
          'reviewReasons': ['checkout_location_low_confidence'],
        },
      });
      expect(summary.attendance?.plannedActivity, 'Product knowledge training');
      expect(summary.attendance?.completedOutcome, 'Completed the product assessment');
      expect(summary.attendance?.currentReviewerName, 'Asha Manager');
    });
  });

  group('scope', () {
    test('maps every value the route emits', () {
      expect(DashboardScopeX.fromWire('self'), DashboardScope.self);
      expect(DashboardScopeX.fromWire('team'), DashboardScope.team);
      expect(DashboardScopeX.fromWire('tenant'), DashboardScope.tenant);
    });

    test('a missing scope reads as self, never as tenant', () {
      // An older API build sends no scope. Assuming tenant would relabel one
      // rep's own numbers as the whole company's.
      expect(DashboardScopeX.fromWire(null), DashboardScope.self);
      expect(DashboardSummary.fromJson(summaryJson(scope: null)).scope,
          DashboardScope.self);
    });

    test('an unrecognised scope is not treated as company-wide', () {
      expect(DashboardScopeX.fromWire('region'), DashboardScope.self);
    });

    test('active reps is hidden only for a single-person scope', () {
      // "Active Field Reps: 1" on a rep's own dashboard is themselves.
      expect(DashboardSummary.fromJson(summaryJson(scope: 'self')).showsActiveReps,
          isFalse);
      expect(DashboardSummary.fromJson(summaryJson(scope: 'team')).showsActiveReps,
          isTrue);
      expect(
          DashboardSummary.fromJson(summaryJson(scope: 'tenant')).showsActiveReps,
          isTrue);
    });

    test('each scope has its own label qualifier', () {
      expect(DashboardScope.self.qualifier, 'mine');
      expect(DashboardScope.team.qualifier, 'my team');
      expect(DashboardScope.tenant.qualifier, 'company');
    });
  });

  group('today snapshot', () {
    test('reads the round and attendance the payload never carried', () {
      final t = DashboardSummary.fromJson(summaryJson()).today;
      expect(t.planned, 3);
      expect(t.completed, 5);
      expect(t.onDuty, 1);
      // An older API sends no plan totals: the counts stand in for them.
      expect(t.total, 3);
      expect(t.plannedCompleted, 5);
      expect(t.plannedRemaining, 3);
    });

    test('reads the plan totals when the API sends them', () {
      final t = TodaySnapshot.fromJson(const {
        'planned': 2,
        'completed': 4,
        'plannedTotal': 6,
        'plannedCompleted': 3,
        'plannedRemaining': 2,
        'additionalCompleted': 1,
        'attendanceRequired': true,
      });
      expect(t.total, 6);
      expect(t.plannedCompleted, 3);
      expect(t.plannedRemaining, 2);
      expect(t.additionalCompleted, 1);
      expect(t.attendanceRequired, isTrue);
    });

    test('progress is a fraction of the plan, clamped', () {
      expect(const TodaySnapshot(plannedTotal: 10, plannedCompleted: 5).progress, 0.5);
      // Completions beyond the plan must not overflow the bar.
      expect(const TodaySnapshot(plannedTotal: 2, plannedCompleted: 4).progress, 1.0);
      // Unplanned extra visits do not count as progress through the plan.
      expect(const TodaySnapshot(additionalCompleted: 4).progress, 0);
    });

    test('an empty day does not divide by zero', () {
      const t = TodaySnapshot();
      expect(t.progress, 0);
      expect(t.progress.isNaN, isFalse);
      expect(t.isClear, isTrue);
    });

    test('a day is only clear when nothing in the plan remains', () {
      expect(const TodaySnapshot(plannedRemaining: 1, plannedCompleted: 9).isClear, isFalse);
      expect(const TodaySnapshot(plannedRemaining: 0, plannedCompleted: 9).isClear, isTrue);
    });
  });

  group('approvals queue', () {
    test('reads each queue and totals them', () {
      final a = DashboardSummary.fromJson(summaryJson()).approvals;
      expect(a.dcrs, 2);
      expect(a.expenses, 4);
      expect(a.tourPlans, 1);
      expect(a.total, 7);
      expect(a.isEmpty, isFalse);
    });

    test('a rep is never shown an approvals card', () {
      // The route zeroes the queue for a rep, but the scope check is what
      // guarantees the card stays hidden even if that ever changed.
      final rep = DashboardSummary.fromJson(summaryJson(scope: 'self'));
      expect(rep.showsApprovals, isFalse);
    });

    test('a manager with an empty queue is not shown an empty card', () {
      final quiet = DashboardSummary.fromJson({
        ...summaryJson(scope: 'team'),
        'approvals': const {'dcrs': 0, 'expenses': 0, 'tourPlans': 0, 'total': 0},
      });
      expect(quiet.approvals.isEmpty, isTrue);
      expect(quiet.showsApprovals, isFalse);
    });

    test('a manager with work pending is shown the card', () {
      expect(
          DashboardSummary.fromJson(summaryJson(scope: 'team')).showsApprovals,
          isTrue);
    });
  });

  group('my actions', () {
    test('reads the rep backlog', () {
      final m = DashboardSummary.fromJson(summaryJson()).myActions;
      expect(m.draftDcrs, 1);
      expect(m.pendingExpenses, 2);
      expect(m.visitsRemaining, 3);
      expect(m.total, 6);
      expect(m.isEmpty, isFalse);
    });

    test('an empty backlog reports itself empty', () {
      expect(const MyActions().isEmpty, isTrue);
    });
  });

  group('alerts', () {
    test('folds both API severity vocabularies into three tones', () {
      // `Alert.severity` is info|warning|critical; `FieldDayAlert.severity`
      // is low|medium|high. The route maps them, and the client accepts
      // either in case an older build sends the raw value.
      expect(AlertToneX.fromWire('critical'), AlertTone.danger);
      expect(AlertToneX.fromWire('high'), AlertTone.danger);
      expect(AlertToneX.fromWire('danger'), AlertTone.danger);
      expect(AlertToneX.fromWire('warning'), AlertTone.warn);
      expect(AlertToneX.fromWire('medium'), AlertTone.warn);
      expect(AlertToneX.fromWire('warn'), AlertTone.warn);
      expect(AlertToneX.fromWire('info'), AlertTone.info);
    });

    test('an unknown severity reads as info, not as danger', () {
      expect(AlertToneX.fromWire(null), AlertTone.info);
      expect(AlertToneX.fromWire('catastrophic'), AlertTone.info);
    });

    test('carries the body the route now sends', () {
      final a = AlertEntry.fromJson(const {
        'id': 'a1',
        'message': 'Implausible movement detected',
        'detail': 'A sample reported movement above the supported threshold.',
        'severity': 'high',
        'at': '2026-08-14T09:00:00.000Z',
      });
      expect(a.tone, AlertTone.danger);
      expect(a.detail, contains('threshold'));
      expect(a.at?.toUtc(), DateTime.utc(2026, 8, 14, 9));
    });

    test('an alert with no body or timestamp still renders', () {
      final a = AlertEntry.fromJson(const {'id': 'a1', 'message': 'Heads up'});
      expect(a.detail, isNull);
      expect(a.at, isNull);
      expect(a.tone, AlertTone.info);
    });
  });

  group('backward compatibility', () {
    test('a payload with none of the new blocks still parses', () {
      // An app update can reach a device before the API deploys.
      final s = DashboardSummary.fromJson(const {
        'visitsToday': 4,
        'monthVisits': 30,
        'activeReps': 0,
        'pendingDcrs': 0,
        'weeklySparkline': [1, 2],
        'recentActivity': [],
        'alerts': [],
      });
      expect(s.visitsToday, 4);
      expect(s.today.total, 0);
      expect(s.approvals.isEmpty, isTrue);
      expect(s.myActions.isEmpty, isTrue);
      expect(s.showsApprovals, isFalse);
    });
  });

  group('activity entries', () {
    test('a missing timestamp does not throw', () {
      final e = ActivityEntry.fromJson(const {'id': 'v1', 'title': 'Visited'});
      expect(e.title, 'Visited');
      expect(e.subtitle, isNull);
    });
  });
}
