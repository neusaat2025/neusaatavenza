// My Day, the screen a rep opens most.
//
// It used to be a map with a stop list under it: no greeting, no sense of
// progress, no worked time or distance, and — because the status card was
// rendered compact while a day was active — no way to check out at all on a
// phone. These tests pin the sections that answer "what do I do next, and
// where am I against today?".
//
// `FlutterMap` cannot render in a widget test (tile fetches fail and the zoom
// maths runs against a zero-size viewport), so the route section is exercised
// through its own logic rather than by pumping the map.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dashboard_api.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_controller.dart';
import 'package:pharmarep_mobile/features/live/live_screen.dart';

DateTime t(String iso) => DateTime.parse(iso).toLocal();

FieldDaySessionModel session({
  required String status,
  List<FieldDaySegmentModel> segments = const [],
  double distanceKm = 0,
  String trackingHealth = 'healthy',
}) =>
    FieldDaySessionModel(
      id: 'fd1',
      status: status,
      startedAt: t('2026-08-03T03:30:00Z'),
      stops: const [],
      segments: segments,
      lastSequence: 10,
      trackingHealth: trackingHealth,
      requiresReview: false,
      distanceKm: distanceKm,
    );

FieldDaySegmentModel segment({required int sequence, required String start, String? end}) =>
    FieldDaySegmentModel(
      id: 'seg-$sequence',
      sequence: sequence,
      status: end == null ? 'active' : 'completed',
      startedAt: t(start),
      endedAt: end == null ? null : t(end),
      effectiveEndAt: end == null ? null : t(end),
      distanceKm: 0,
    );

DashboardSummary summary({
  TodaySnapshot today = const TodaySnapshot(),
  MyActions myActions = const MyActions(),
  ApprovalQueue approvals = const ApprovalQueue(),
  DashboardScope scope = DashboardScope.self,
  List<ActivityEntry> activity = const [],
  List<AlertEntry> alerts = const [],
}) =>
    DashboardSummary(
      visitsToday: today.completed,
      monthVisits: 0,
      pendingDcrs: 0,
      activeReps: 0,
      weeklySparkline: const [],
      recentActivity: activity,
      alerts: alerts,
      scope: scope,
      today: today,
      approvals: approvals,
      myActions: myActions,
    );

/// The screen with every network provider stubbed. `todaysRouteProvider`
/// resolves to null so no map is ever built.
Widget host({
  FieldDaySessionModel? day,
  DashboardSummary? stats,
  Map<String, AccessLevel> permissions = const {'visits': AccessLevel.write, 'expenses': AccessLevel.write},
}) =>
    ProviderScope(
      overrides: [
        fieldDayControllerProvider.overrideWith(() => _StubController(day)),
        fieldDayConfigProvider.overrideWith((ref) async => const FieldDayConfig()),
        todaysRouteProvider.overrideWith((ref) async => null),
        dashboardSummaryProvider.overrideWith((ref) async => stats ?? summary()),
        permissionsProvider.overrideWith(() => _StubPermissions(permissions)),
      ],
      child: const MaterialApp(home: LiveScreen()),
    );

void main() {
  group('greeting and work status', () {
    testWidgets('says the rep is not checked in before they start', (tester) async {
      await tester.pumpWidget(host());
      await tester.pumpAndSettle();
      expect(find.text('Not checked in'), findsOneWidget);
      expect(find.text('Ready for field work'), findsOneWidget);
    });

    testWidgets('says on duty while a session is open', (tester) async {
      await tester.pumpWidget(host(
        day: session(status: 'active', segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z')]),
      ));
      await tester.pumpAndSettle();
      expect(find.text('On duty'), findsOneWidget);
      expect(find.text('You are checked in'), findsOneWidget);
    });

    testWidgets('distinguishes a break from a finished day', (tester) async {
      await tester.pumpWidget(host(
        day: session(
          status: 'paused',
          segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z')],
        ),
      ));
      await tester.pumpAndSettle();
      // "On break", not "completed" — the rep can and often will come back.
      expect(find.text('On break'), findsOneWidget);
      expect(find.text('Check in again'), findsOneWidget);
    });
  });

  group('day metrics', () {
    testWidgets('shows worked time, distance and check-in count', (tester) async {
      await tester.pumpWidget(host(
        day: session(
          status: 'paused',
          distanceKm: 36.4,
          segments: [
            segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
            segment(sequence: 2, start: '2026-08-03T09:30:00Z', end: '2026-08-03T12:30:00Z'),
          ],
        ),
      ));
      await tester.pumpAndSettle();

      // 4h + 3h across a two-hour break. End-to-end it would read 9h.
      expect(find.text('7h 0m'), findsOneWidget);
      expect(find.text('36.4 km'), findsOneWidget);
      expect(find.text('2'), findsWidgets);
      expect(find.text('Worked'), findsOneWidget);
      expect(find.text('Check-ins'), findsOneWidget);
    });

    testWidgets('no metrics strip before the day starts', (tester) async {
      await tester.pumpWidget(host());
      await tester.pumpAndSettle();
      expect(find.text('Worked'), findsNothing);
    });
  });

  group('GPS status', () {
    testWidgets('says recording when tracking is healthy and open', (tester) async {
      await tester.pumpWidget(host(
        day: session(status: 'active', segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z')]),
      ));
      await tester.pumpAndSettle();
      expect(find.text('GPS good — route recording normally'), findsOneWidget);
    });

    testWidgets('explains an offline session instead of showing a raw status word',
        (tester) async {
      await tester.pumpWidget(host(
        day: session(
          status: 'active',
          trackingHealth: 'offline',
          segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z')],
        ),
      ));
      await tester.pumpAndSettle();
      // `trackingHealth` used to be rendered verbatim in a badge; "offline"
      // alone tells a rep nothing about whether their work is safe.
      expect(find.text('Offline — your route is saved and will sync'), findsOneWidget);
    });

    testWidgets('says location is not recorded once checked out', (tester) async {
      await tester.pumpWidget(host(
        day: session(
          status: 'paused',
          segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z')],
        ),
      ));
      await tester.pumpAndSettle();
      expect(find.text('Location is not being recorded'), findsOneWidget);
    });
  });

  group("today's progress", () {
    testWidgets('counts completed and remaining visits', (tester) async {
      await tester.pumpWidget(host(
        stats: summary(today: const TodaySnapshot(plannedTotal: 8, plannedCompleted: 5, plannedRemaining: 3)),
      ));
      await tester.pumpAndSettle();
      expect(find.text("Today's progress"), findsOneWidget);
      expect(find.text('3 to go'), findsOneWidget);
      expect(find.text('Completed'), findsOneWidget);
    });

    testWidgets('celebrates a cleared plan rather than showing a zero', (tester) async {
      await tester.pumpWidget(host(
        stats: summary(today: const TodaySnapshot(plannedTotal: 6, plannedCompleted: 6)),
      ));
      await tester.pumpAndSettle();
      expect(find.text('All done'), findsOneWidget);
    });
  });

  group('quick actions', () {
    testWidgets('only offers what the rep may open', (tester) async {
      await tester.pumpWidget(host(
        permissions: const {'expenses': AccessLevel.write},
      ));
      await tester.pumpAndSettle();
      expect(find.text('Expense'), findsOneWidget);
      // No `orders` permission, so no Order tile.
      expect(find.text('Order'), findsNothing);
    });

    testWidgets('hides New visit until the rep is checked in', (tester) async {
      // Logging a visit while checked out records it against no session.
      await tester.pumpWidget(host(
        permissions: const {'visits': AccessLevel.write},
      ));
      await tester.pumpAndSettle();
      expect(find.text('New visit'), findsNothing);
    });

    testWidgets('offers New visit once checked in', (tester) async {
      await tester.pumpWidget(host(
        day: session(status: 'active', segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z')]),
        permissions: const {'visits': AccessLevel.write},
      ));
      await tester.pumpAndSettle();
      expect(find.text('New visit'), findsOneWidget);
    });
  });

  group('role-aware sections', () {
    testWidgets('a rep sees their own backlog and no approvals queue', (tester) async {
      await tester.pumpWidget(host(
        stats: summary(
          myActions: const MyActions(draftDcrs: 2, pendingExpenses: 1),
          approvals: const ApprovalQueue(dcrs: 4),
          scope: DashboardScope.self,
        ),
      ));
      await tester.pumpAndSettle();
      expect(find.text('Needs your attention'), findsOneWidget);
      expect(find.text('DCRs in draft'), findsOneWidget);
      // `showsApprovals` is false for a self-scoped payload.
      expect(find.text('Waiting on you'), findsNothing);
    });

    testWidgets('a manager sees the approvals queue', (tester) async {
      await tester.pumpWidget(host(
        stats: summary(
          approvals: const ApprovalQueue(dcrs: 4, expenses: 2),
          scope: DashboardScope.team,
        ),
      ));
      await tester.pumpAndSettle();
      expect(find.text('Waiting on you'), findsOneWidget);
      expect(find.text('4 DCRs'), findsOneWidget);
    });

    testWidgets('sections with nothing in them are not rendered as empty cards',
        (tester) async {
      await tester.pumpWidget(host(stats: summary()));
      await tester.pumpAndSettle();
      expect(find.text('Needs your attention'), findsNothing);
      expect(find.text('Recent activity'), findsNothing);
      expect(find.text('ALERTS'), findsNothing);
    });

    testWidgets('recent activity appears when there is any', (tester) async {
      await tester.pumpWidget(host(
        stats: summary(activity: [
          ActivityEntry(id: 'a1', title: 'Visit logged — Dr Rao', at: t('2026-08-03T06:00:00Z')),
        ]),
      ));
      await tester.pumpAndSettle();
      expect(find.text('Recent activity'), findsOneWidget);
      expect(find.text('Visit logged — Dr Rao'), findsOneWidget);
    });

    testWidgets('recent activity from an earlier day says which day', (tester) async {
      final yesterday = DateTime.now().subtract(const Duration(days: 1));
      await tester.pumpWidget(host(
        stats: summary(activity: [
          ActivityEntry(id: 'a2', title: 'Visit logged — Dr Mani', at: DateTime(yesterday.year, yesterday.month, yesterday.day, 15, 45)),
        ]),
      ));
      await tester.pumpAndSettle();
      expect(find.textContaining('Yesterday, 3:45'), findsOneWidget);
    });
  });

  group('no route planned', () {
    testWidgets('says so without blocking the day', (tester) async {
      await tester.pumpWidget(host());
      await tester.pumpAndSettle();
      expect(find.text('No approved plan'), findsOneWidget);
      // The control is still offered; whether the day may start without an
      // approved plan is decided when the check-in reaches the server.
      expect(find.text('Start day'), findsOneWidget);
    });
  });
}

class _StubController extends FieldDayController {
  _StubController(this._value);
  final FieldDaySessionModel? _value;

  @override
  Future<FieldDaySessionModel?> build() async => _value;
}

class _StubPermissions extends PermissionsNotifier {
  _StubPermissions(this._permissions);
  final Map<String, AccessLevel> _permissions;

  @override
  Future<PermissionState> build() async =>
      PermissionState(permissions: _permissions, loaded: true);
}
