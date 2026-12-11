// Tour Plan parity with the web app.
//
// The headline defect was silent data loss: mobile modelled only
// date/workType/doctorIds/chemistIds/notes, but `POST /tour-plan` *replaces*
// the entire day list. Opening a web-built plan on mobile and pressing Save
// therefore wiped every day's stockists, farms, route order, estimated km,
// territory and joint-work partner — with no error and nothing on screen to
// suggest it had happened.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/territories_api.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';
import 'package:pharmarep_mobile/core/api/tour_plan_api.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/tour_plan/day_editor_sheet.dart';
import 'package:pharmarep_mobile/features/tour_plan/plan_review_sheet.dart';
import 'package:pharmarep_mobile/features/tour_plan/stop_picker.dart';
import 'package:pharmarep_mobile/features/tour_plan/tour_calendar.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

/// A day as the API returns it, using every field the schema accepts.
Map<String, dynamic> fullDayJson() => {
      'id': 'day1',
      'date': '2026-08-12T00:00:00.000Z',
      'workType': 'field',
      'doctorIds': ['d1', 'd2'],
      'chemistIds': ['c1'],
      'stockistIds': ['s1', 's2'],
      'farmIds': ['f1'],
      'routeOrder': ['d2', 'd1', 'c1'],
      'estimatedKm': 42.5,
      'territoryId': 't1',
      'jointWithId': 'u9',
      'notes': 'Start at the depot',
    };

/// Everything the day editor reads besides doctors.
///
/// The editor now offers chemists, stockists and farms — which `POST
/// /tour-plan` always accepted but no UI could set — plus a territory picker,
/// so a widget test that stubs only doctors leaves three live Dio calls and a
/// pending timer behind.
final dayEditorStubs = <Override>[
  territoriesListProvider.overrideWith((ref) async => const <Territory>[]),
  operationalTerritoriesProvider.overrideWith((ref) async => const [
        OperationalTerritory(
          id: 't1', name: 'Test territory', city: 'Pune',
          isPrimary: true, isHead: false, assignmentType: 'primary',
        ),
      ]),
  // Each doctor row now shows what is planned to be handed to them. Without a
  // stub the family provider reaches the network and leaves a pending timer.
  samplePlansProvider.overrideWith((ref, day) async => const <PlannedSample>[]),
  for (final type in kStopTypes)
    if (type != VisitTargetType.doctor)
      visitTargetsProvider(VisitTargetQuery(type, '', territoryId: 't1'))
          .overrideWith((ref) async => const <VisitTarget>[]),
  for (final type in kStopTypes)
    visitTargetsProvider(VisitTargetQuery(type, ''))
        .overrideWith((ref) async => const <VisitTarget>[]),
];

void main() {
  test('workday choices include the new activities, not HRMS leave', () {
    expect(kWorkTypes, ['field', 'office', 'meeting', 'training', 'travel']);
    for (final type in [...kWorkTypes, 'leave', 'holiday']) {
      final day = TourPlanDay.fromJson({...fullDayJson(), 'workType': type});
      expect(day.toJson()['workType'], type);
      expect(workTypeLabel(type).toLowerCase(), type == 'office' ? 'admin activity' : type);
    }
  });
  group('day payload round-trip', () {
    test('every field the API accepts survives a decode/encode cycle', () {
      final day = TourPlanDay.fromJson(fullDayJson());

      expect(day.doctorIds, ['d1', 'd2']);
      expect(day.chemistIds, ['c1']);
      expect(day.stockistIds, ['s1', 's2'], reason: 'was dropped entirely');
      expect(day.farmIds, ['f1'], reason: 'was dropped entirely');
      expect(day.routeOrder, ['d2', 'd1', 'c1'], reason: 'optimised order was lost');
      expect(day.estimatedKm, 42.5);
      expect(day.territoryId, 't1');
      expect(day.jointWithId, 'u9');

      final json = day.toJson();
      expect(json['stockistIds'], ['s1', 's2']);
      expect(json['farmIds'], ['f1']);
      expect(json['routeOrder'], ['d2', 'd1', 'c1']);
      expect(json['estimatedKm'], 42.5);
      expect(json['territoryId'], 't1');
      expect(json['jointWithId'], 'u9');
      expect(json['notes'], 'Start at the depot');
    });

    test('the date is sent as a plain YYYY-MM-DD, not a timestamp', () {
      // The column is a DateTime, so the API answers with a full ISO string.
      // Sending one back re-interprets the instant against the server's zone
      // and can land the day either side of midnight; web only ever exchanges
      // the date part.
      final day = TourPlanDay.fromJson(fullDayJson());
      expect(day.toJson()['date'], '2026-08-12');
    });

    test('a day with no optional fields omits them rather than sending nulls', () {
      final day = TourPlanDay(date: DateTime(2026, 8, 3));
      final json = day.toJson();

      expect(json['date'], '2026-08-03');
      expect(json['workType'], 'field');
      expect(json.containsKey('routeOrder'), isFalse);
      expect(json.containsKey('estimatedKm'), isFalse);
      expect(json.containsKey('notes'), isFalse);
      // The id lists are always present — the API defaults them to [].
      expect(json['stockistIds'], isEmpty);
    });

    test('copy() is deep, so editing a day cannot mutate the cached plan', () {
      final original = TourPlanDay.fromJson(fullDayJson());
      final copy = original.copy()
        ..doctorIds.add('d3')
        ..stockistIds.clear();

      expect(original.doctorIds, ['d1', 'd2']);
      expect(original.stockistIds, ['s1', 's2']);
      expect(copy.doctorIds, ['d1', 'd2', 'd3']);
    });

    test('server-selected FEFO allocations survive reopening and resubmission', () {
      final day = TourPlanDay.fromJson({
        ...fullDayJson(),
        'sampleSelections': [
          {
            'doctorId': 'd1',
            'productId': 'product-1',
            'productName': 'CardioMax',
            'quantity': 8,
            'allocations': [
              {'batchId': 'batch-1', 'batchNo': 'B100', 'quantity': 5},
              {'batchId': 'batch-2', 'batchNo': 'B104', 'quantity': 3},
            ],
          },
        ],
      });

      expect(day.samplesEmbedded, isTrue);
      expect(day.samplePlans.single.quantity, 8);
      expect(day.samplePlans.single.allocations.map((row) => row.batchNo), ['B100', 'B104']);
      final submitted = (day.toJson()['sampleSelections'] as List).single as Map;
      expect(submitted['productId'], 'product-1');
      expect(submitted.containsKey('allocations'), isFalse,
          reason: 'ordinary clients must let the server revalidate FEFO');
    });
  });

  group('plan model', () {
    TourPlan planWith(String status) => TourPlan.fromJson({
          'id': 'p1',
          'repId': 'r1',
          'repName': 'Asha Rao',
          'month': '2026-08',
          'status': status,
          'approverComment': 'Please add Tier A cover',
          'repRevisionNote': 'Territory changed',
          'submittedAt': '2026-08-01T10:00:00.000Z',
          'approvedAt': '2026-08-02T09:00:00.000Z',
          'days': [fullDayJson()],
        });

    test('parses the approval-workflow fields web renders', () {
      final plan = planWith('approved');
      expect(plan.repName, 'Asha Rao');
      expect(plan.repId, 'r1');
      expect(plan.approverComment, 'Please add Tier A cover');
      expect(plan.repRevisionNote, 'Territory changed');
      expect(plan.submittedAt, isNotNull);
      expect(plan.approvedAt, isNotNull);
      expect(plan.days.single.stockistIds, ['s1', 's2']);
    });

    test('only draft and revising plans are editable or deletable', () {
      // Matches the server: POST 409s on submitted/approved, DELETE 409s on
      // anything that is not draft/revising.
      for (final status in ['draft', 'revising']) {
        expect(planWith(status).editable, isTrue, reason: status);
        expect(planWith(status).deletable, isTrue, reason: status);
      }
      for (final status in ['submitted', 'approved', 'revision_requested', 'rejected']) {
        expect(planWith(status).editable, isFalse, reason: status);
        expect(planWith(status).deletable, isFalse, reason: status);
      }
    });

    test('revision_requested is not mistaken for a draft', () {
      // It used to fall through the switch to `draft`, so mobile drew an
      // approved plan awaiting a manager's answer as freely editable.
      final plan = planWith('revision_requested');
      expect(plan.status, TourPlanStatus.revisionRequested);
      expect(plan.status.label, 'Revision requested');
      expect(plan.status.wire, 'revision_requested');
      expect(plan.editable, isFalse);
    });
  });

  group('calendar', () {
    Future<void> pumpCalendar(
      WidgetTester tester, {
      required String month,
      required List<TourPlanDay> days,
      bool editable = true,
      void Function(DateTime, TourPlanDay?)? onTap,
    }) async {
      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(
          body: SingleChildScrollView(
            child: TourCalendar(
              month: month,
              days: days,
              editable: editable,
              onDayTap: onTap ?? (_, __) {},
            ),
          ),
        ),
      ));
      // The operational Primary is selected after the first frame so changing
      // territory can use the same confirmation path as an explicit choice.
      await tester.pumpAndSettle();
    }

    testWidgets('renders one cell per day of the month', (tester) async {
      // February 2027 has 28 days and starts on a Monday, so there are no
      // leading blanks to confuse the count.
      await pumpCalendar(tester, month: '2027-02', days: const []);
      expect(find.text('28'), findsOneWidget);
      expect(find.text('29'), findsNothing);
    });

    testWidgets('handles a 31-day month and a leap February', (tester) async {
      await pumpCalendar(tester, month: '2026-08', days: const []);
      expect(find.text('31'), findsOneWidget);

      await pumpCalendar(tester, month: '2028-02', days: const []);
      expect(find.text('29'), findsOneWidget, reason: '2028 is a leap year');
      expect(find.text('30'), findsNothing);
    });

    testWidgets('tapping a planned day reports that day', (tester) async {
      final day = TourPlanDay(date: DateTime(2026, 8, 12), doctorIds: ['d1']);
      DateTime? tappedDate;
      TourPlanDay? tappedDay;

      await pumpCalendar(
        tester,
        month: '2026-08',
        days: [day],
        onTap: (d, existing) {
          tappedDate = d;
          tappedDay = existing;
        },
      );
      await tester.tap(find.text('12'));
      await tester.pump();

      expect(tappedDate, DateTime(2026, 8, 12));
      expect(tappedDay, same(day), reason: 'the editor must open on the existing day');
    });

    testWidgets('an empty day is tappable only while the plan is editable', (tester) async {
      var taps = 0;
      await pumpCalendar(
        tester,
        month: '2026-08',
        days: const [],
        editable: false,
        onTap: (_, __) => taps++,
      );
      await tester.tap(find.text('12'));
      await tester.pump();
      expect(taps, 0);

      await pumpCalendar(
        tester,
        month: '2026-08',
        days: const [],
        onTap: (_, __) => taps++,
      );
      await tester.tap(find.text('12'));
      await tester.pump();
      expect(taps, 1);
    });

    testWidgets('a planned day stays readable once the plan is locked', (tester) async {
      // Web keeps `clickable = editable || !!planned` so an approved plan can
      // still be inspected day by day.
      var taps = 0;
      await pumpCalendar(
        tester,
        month: '2026-08',
        days: [TourPlanDay(date: DateTime(2026, 8, 12))],
        editable: false,
        onTap: (_, __) => taps++,
      );
      await tester.tap(find.text('12'));
      await tester.pump();
      expect(taps, 1);
    });

    testWidgets('shows the stop count on a planned day', (tester) async {
      await pumpCalendar(
        tester,
        month: '2026-08',
        days: [
          TourPlanDay(
            date: DateTime(2026, 8, 12),
            doctorIds: ['d1', 'd2'],
            chemistIds: ['c1'],
            stockistIds: ['s1'],
          ),
        ],
      );
      // 2 doctors + 1 chemist + 1 stockist — every client type counts, not
      // just doctors.
      expect(find.text('4'), findsWidgets);
    });
  });

  group('day editor', () {
    final doctors = [
      const Doctor(id: 'd1', name: 'Anil Kumar', city: 'Pune', tier: 'B'),
      const Doctor(id: 'd2', name: 'Bhavna Shah', city: 'Mumbai', tier: 'A'),
      const Doctor(id: 'd3', name: 'Chetan Rao', city: 'Pune', tier: 'C'),
    ];

    Future<void> pumpEditor(
      WidgetTester tester, {
      TourPlanDay? existing,
      bool editable = true,
      Set<String> gapIds = const {},
      Set<String> alreadyPlannedIds = const {},
    }) async {
      tester.view.physicalSize = const Size(420, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        overrides: [
          doctorsQueryProvider.overrideWith((ref, q) async => doctors),
          visitTargetsProvider(const VisitTargetQuery(
            VisitTargetType.doctor, '', territoryId: 't1',
          )).overrideWith((ref) async => [
                for (final doctor in doctors)
                  VisitTarget(
                    type: VisitTargetType.doctor,
                    id: doctor.id,
                    name: doctor.name,
                    subtitle: doctor.city,
                    latitude: null,
                    longitude: null,
                    tier: doctor.tier,
                  ),
              ]),
          ...dayEditorStubs,
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(
            body: DayEditorSheet(
              date: DateTime(2026, 8, 12),
              existing: existing,
              editable: editable,
              gapIds: gapIds,
              alreadyPlannedIds: alreadyPlannedIds,
            ),
          ),
        ),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('offers all five work activities without leave or holiday entry', (tester) async {
      await pumpEditor(tester);
      for (final label in ['Field', 'Admin Activity', 'Meeting', 'Training', 'Travel']) {
        expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
      }
      expect(find.widgetWithText(ChoiceChip, 'Leave'), findsNothing);
      expect(find.widgetWithText(ChoiceChip, 'Holiday'), findsNothing);
    });

    testWidgets('flags coverage gaps and doctors booked on another day', (tester) async {
      await pumpEditor(
        tester,
        gapIds: {'d2'},
        alreadyPlannedIds: {'d3'},
      );
      expect(find.text('Gap'), findsOneWidget);
      expect(find.text('Planned'), findsOneWidget);
    });

    testWidgets('sorts unvisited gap doctors to the top', (tester) async {
      // Web ranks gap-and-unplanned first so the doctors who most need this
      // day are the ones the rep sees without scrolling. "Chetan" sorts last
      // alphabetically but is the only gap.
      await pumpEditor(tester, gapIds: {'d3'});

      final tiles = tester.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).toList();
      final firstTitle = (tiles.first.title! as Text).data;
      expect(firstTitle, 'Chetan Rao');
    });

    testWidgets('the category filter narrows the list', (tester) async {
      await pumpEditor(tester);
      expect(find.text('Anil Kumar'), findsOneWidget);

      await tester.tap(find.widgetWithText(ChoiceChip, 'Category A'));
      await tester.pump();

      expect(find.text('Bhavna Shah'), findsOneWidget);
      expect(find.text('Anil Kumar'), findsNothing, reason: 'tier B is filtered out');
    });

    testWidgets('hides the doctor picker for a non-field day', (tester) async {
      await pumpEditor(tester);
      expect(find.text('Anil Kumar'), findsOneWidget);

      await tester.tap(find.widgetWithText(ChoiceChip, 'Training'));
      await tester.pump();

      expect(find.text('Anil Kumar'), findsNothing);
      expect(find.text('All categories'), findsNothing);
    });

    /// Opens the editor as a real route so the popped result can be captured.
    Future<DayEditorResult?> runEditor(
      WidgetTester tester, {
      TourPlanDay? existing,
      required Future<void> Function(WidgetTester) interact,
    }) async {
      tester.view.physicalSize = const Size(420, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(ProviderScope(
        overrides: [
          doctorsQueryProvider.overrideWith((ref, q) async => doctors),
          visitTargetsProvider(const VisitTargetQuery(
            VisitTargetType.doctor, '', territoryId: 't1',
          )).overrideWith((ref) async => [
                for (final doctor in doctors)
                  VisitTarget(
                    type: VisitTargetType.doctor,
                    id: doctor.id,
                    name: doctor.name,
                    subtitle: doctor.city,
                    latitude: null,
                    longitude: null,
                    tier: doctor.tier,
                  ),
              ]),
          ...dayEditorStubs,
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () async {
                    captured = await Navigator.of(context).push<DayEditorResult>(
                      MaterialPageRoute(
                        // showAdaptiveSheet supplies the Material ancestor in
                        // the app; a bare route has to bring its own.
                        builder: (_) => Scaffold(
                          body: DayEditorSheet(
                            date: DateTime(2026, 8, 12),
                            existing: existing,
                            editable: true,
                          ),
                        ),
                      ),
                    );
                  },
                  child: const Text('open'),
                ),
              ),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await interact(tester);
      await tester.pumpAndSettle();
      return captured;
    }

    testWidgets('switching to a non-field day clears the stops it saves', (tester) async {
      // Otherwise a day could be filed as Travel while still carrying the
      // doctors picked before the switch — invisible on screen, but sent.
      final result = await runEditor(
        tester,
        existing: TourPlanDay(
          date: DateTime(2026, 8, 12),
          doctorIds: ['d1'],
          stockistIds: ['s1'],
          estimatedKm: 12,
        ),
        interact: (t) async {
          await t.tap(find.widgetWithText(ChoiceChip, 'Travel'));
          await t.pump();
          expect(find.text('Optional notes for this day'), findsNothing);
          await t.tap(find.text('Save changes'));
          await t.pumpAndSettle();
          expect(find.text('Describe the travel activity in 5 to 1,000 characters to save this day.'), findsOneWidget);
          await t.enterText(find.byType(TextField).last, 'Trip');
          await t.tap(find.text('Save changes'));
          await t.pumpAndSettle();
          expect(find.text('Describe the travel activity in 5 to 1,000 characters to save this day.'), findsOneWidget);
          await t.enterText(find.byType(TextField).last, 'Travel to the regional office for the review');
          await t.tap(find.text('Save changes'));
        },
      );

      final day = (result! as DaySaved).day;
      expect(day.workType, 'travel');
      expect(day.notes, 'Travel to the regional office for the review');
      expect(day.doctorIds, isEmpty);
      expect(day.stockistIds, isEmpty);
      expect(day.estimatedKm, isNull);
    });

    testWidgets('historical leave days are readable but cannot be edited', (tester) async {
      final result = await runEditor(
        tester,
        existing: TourPlanDay(date: DateTime(2026, 8, 12), workType: 'leave', notes: 'Historical'),
        interact: (t) async {
          expect(find.textContaining('historical entry, read-only'), findsOneWidget);
          expect(find.text('Save changes'), findsNothing);
          expect(find.widgetWithText(ChoiceChip, 'Leave'), findsNothing);
          final meeting = t.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Meeting'));
          expect(meeting.onSelected, isNull);
          await t.tap(find.text('Close'));
        },
      );
      expect(result, isNull);
    });

    testWidgets('a field day keeps every picked stop type', (tester) async {
      final result = await runEditor(
        tester,
        existing: TourPlanDay(
          date: DateTime(2026, 8, 12),
          doctorIds: ['d1'],
          chemistIds: ['c1'],
          stockistIds: ['s1'],
          farmIds: ['f1'],
          routeOrder: ['d1', 'c1'],
          estimatedKm: 12,
          territoryId: 't1',
          jointWithId: 'u9',
        ),
        interact: (t) async => t.tap(find.text('Save changes')),
      );

      final day = (result! as DaySaved).day;
      expect(day.doctorIds, ['d1']);
      expect(day.chemistIds, ['c1']);
      expect(day.stockistIds, ['s1']);
      expect(day.farmIds, ['f1']);
      expect(day.routeOrder, ['d1', 'c1']);
      expect(day.estimatedKm, 12);
      // Not editable on this sheet, but must survive rather than be nulled.
      expect(day.territoryId, 't1');
      expect(day.jointWithId, 'u9');
    });

    testWidgets('removing a day reports a removal, not an empty day', (tester) async {
      final result = await runEditor(
        tester,
        existing: TourPlanDay(date: DateTime(2026, 8, 12), doctorIds: ['d1']),
        interact: (t) async => t.tap(find.text('Remove day')),
      );
      expect(result, isA<DayRemoved>());
    });

    testWidgets('read-only mode offers no way to change the day', (tester) async {
      await pumpEditor(
        tester,
        existing: TourPlanDay(date: DateTime(2026, 8, 12), doctorIds: ['d1']),
        editable: false,
      );

      expect(find.text('Close'), findsOneWidget);
      expect(find.text('Save changes'), findsNothing);
      expect(find.text('Remove day'), findsNothing);
      // The location tools are an editing affordance.
      expect(find.text('Location-based planning'), findsNothing);
    });

    testWidgets('an existing day can be removed', (tester) async {
      await pumpEditor(
        tester,
        existing: TourPlanDay(date: DateTime(2026, 8, 12)),
      );
      expect(find.text('Remove day'), findsOneWidget);
    });

    testWidgets('a new day offers no remove action', (tester) async {
      await pumpEditor(tester);
      expect(find.text('Remove day'), findsNothing);
      expect(find.text('Add day'), findsOneWidget);
    });
  });

  group('manager review', () {
    final plan = TourPlan.fromJson({
      'id': 'p1',
      'repName': 'Asha Rao',
      'month': '2026-08',
      'status': 'submitted',
      'submittedAt': '2026-08-01T10:00:00.000Z',
      'days': [fullDayJson()],
    });

    Future<void> pumpReview(WidgetTester tester, TourPlan p, {bool canAct = true, bool pro = true}) async {
      tester.view.physicalSize = const Size(420, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        overrides: [permissionsProvider.overrideWith(pro ? _ProPlan.new : _CorePlan.new)],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(
            body: PlanReviewSheet(
              plan: p,
              canAct: canAct,
              doctorName: (id) => 'Dr $id',
            ),
          ),
        ),
      ));
      await tester.pump();
    }

    testWidgets('Pro shows the Samples and Detailing tiles', (tester) async {
      await pumpReview(tester, plan);
      expect(find.text('Samples'), findsOneWidget);
      expect(find.text('Detailing'), findsOneWidget);
    });

    testWidgets('Core shows neither tile', (tester) async {
      await pumpReview(tester, plan, pro: false);
      expect(find.text('Samples'), findsNothing);
      expect(find.text('Detailing'), findsNothing);
    });

    // The day listed the planned samples and materials with no doctor, so with
    // three doctors in a day the manager could not tell who they were for.
    testWidgets('names the doctor on each planned sample and material', (tester) async {
      final reviewed = TourPlan.fromJson({
        'id': 'p2', 'repName': 'Asha Rao', 'month': '2026-08', 'status': 'submitted',
        'submittedAt': '2026-08-01T10:00:00.000Z', 'days': [fullDayJson()],
        'review': {
          'totals': {'plannedDays': 1, 'fieldDays': 1, 'stops': 2, 'doctors': 2, 'sampleUnits': 2, 'detailingMaterials': 1},
          'days': [{
            'date': '2026-08-05', 'workType': 'field',
            'stops': [
              {'id': 'd1', 'type': 'doctor', 'name': 'Dr. One', 'sequence': 1},
              {'id': 'd2', 'type': 'doctor', 'name': 'Dr. Two', 'sequence': 2},
            ],
            'samples': [{'doctorId': 'd2', 'productId': 'p1', 'productName': 'GlucoBalance', 'quantity': 2}],
            'detailings': [{'targetType': 'doctor', 'targetId': 'd2', 'assetId': 'a1', 'assetTitle': 'Starter Visual'}],
          }],
        },
      });
      await pumpReview(tester, reviewed);
      await tester.tap(find.textContaining('5 Aug'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Dr. Two: GlucoBalance'), findsOneWidget);
      expect(find.textContaining('Dr. Two: Starter Visual'), findsOneWidget);
    });

    testWidgets('summarises the plan the manager is deciding on', (tester) async {
      await pumpReview(tester, plan);
      expect(find.text('Asha Rao · August 2026'), findsOneWidget);
      expect(find.text('Planned days'), findsOneWidget);
      expect(find.text('Doctors'), findsOneWidget);
      expect(find.textContaining('Dr d1'), findsOneWidget);
    });

    testWidgets('sending back for revision is a two-step flow needing a reason',
        (tester) async {
      await pumpReview(tester, plan);
      // Step one: approve and request-revision sit side by side.
      expect(find.text('Approve'), findsOneWidget);

      await tester.tap(find.text('Request revision'));
      await tester.pump();

      // Step two: the reason field appears and approve is out of reach, so a
      // rejection cannot be sent without telling the rep why.
      expect(find.text('Reason for revision (shown to rep)'), findsOneWidget);
      expect(find.text('Approve'), findsNothing);

      final blocked = tester.widget<PrButton>(
        find.widgetWithText(PrButton, 'Send for revision'),
      );
      expect(blocked.onPressed, isNull, reason: 'disabled until a reason is given');

      await tester.enterText(find.byType(TextField), 'Add Tier A cover');
      await tester.pump();

      final unlocked = tester.widget<PrButton>(
        find.widgetWithText(PrButton, 'Send for revision'),
      );
      expect(unlocked.onPressed, isNotNull);
    });

    testWidgets('a revision request is decided with grant / deny, not approve', (tester) async {
      final requested = TourPlan.fromJson({
        'id': 'p2',
        'repName': 'Asha Rao',
        'month': '2026-08',
        'status': 'revision_requested',
        'repRevisionNote': 'My territory changed',
        'days': [fullDayJson()],
      });
      await pumpReview(tester, requested);

      expect(find.text('Grant revision'), findsOneWidget);
      expect(find.text('Deny'), findsOneWidget);
      expect(find.text('Approve'), findsNothing);
      // The rep's reason is what the manager is judging.
      expect(find.text('My territory changed'), findsOneWidget);
    });

    testWidgets('a plan past its decision point is read-only', (tester) async {
      final approved = TourPlan.fromJson({
        'id': 'p3',
        'repName': 'Asha Rao',
        'month': '2026-08',
        'status': 'approved',
        'days': [fullDayJson()],
      });
      await pumpReview(tester, approved, canAct: false);

      expect(find.text('Close'), findsOneWidget);
      expect(find.text('Approve'), findsNothing);
      expect(find.text('Request revision'), findsNothing);
    });
  });

  group('month formatting', () {
    test('renders a YYYY-MM key as a readable month', () {
      expect(formatMonth('2026-08'), 'August 2026');
      expect(formatMonth('2026-01'), 'January 2026');
    });
  });
}

class _ProPlan extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(
      loaded: true, permissions: {'samples': AccessLevel.write, 'detailing': AccessLevel.read});
}

class _CorePlan extends PermissionsNotifier {
  @override
  Future<PermissionState> build() async => const PermissionState(loaded: true);
}
