// Visits parity with the web app.
//
// Three fields of the mobile `Visit` model were read under names the API has
// never sent:
//
//   * `date` (falling back to `createdAt`) — the model is `scheduledAt`, and
//     the list endpoint returns neither of the other two, so the whole chain
//     collapsed to `DateTime.now()` and **every row in the list showed the
//     current date and time**.
//   * `lat` / `lng` — the API sends `latitude` / `longitude`, so coordinates
//     were always null and the map on the detail screen could never render.
//   * `outcome` — no such column exists on Visit at all. `POST /visits` even
//     accepts it in the request schema and then discards it (`outcome: _outcome`),
//     so the field was permanently null and the UI reading it was dead.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/visits/visit_filters_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

/// A row exactly as `GET /visits` returns it — flat, no relations.
Map<String, dynamic> listRowJson({String status = 'planned'}) => {
      'id': 'v1',
      'visitType': 'doctor',
      'doctorId': 'd1',
      'chemistId': null,
      'stockistId': null,
      'farmId': null,
      'doctorName': 'Dr Anil Kumar',
      'specialty': 'Cardiology',
      'city': 'Pune',
      'repId': 'r1',
      'repName': 'Asha Rao',
      'accompaniedById': 'u9',
      'accompaniedByName': 'Vikram Shah',
      'scheduledAt': '2026-08-12T04:30:00.000Z',
      'completedAt': null,
      'status': status,
      'feedbackScore': 4,
      'latitude': 18.5204,
      'longitude': 73.8567,
    };

/// The nested record `GET /visits/:id` returns.
Map<String, dynamic> detailJson() => {
      'id': 'v1',
      'visitType': 'doctor',
      'doctorId': 'd1',
      'scheduledAt': '2026-08-12T04:30:00.000Z',
      'completedAt': '2026-08-12T05:15:00.000Z',
      'status': 'completed',
      'notes': 'Discussed new indication',
      'feedbackScore': 5,
      'missedReason': null,
      'latitude': 18.5204,
      'longitude': 73.8567,
      'createdAt': '2026-08-01T00:00:00.000Z',
      'doctor': {'id': 'd1', 'name': 'Dr Anil Kumar', 'specialty': 'Cardiology', 'city': 'Pune'},
      'rep': {'id': 'r1', 'name': 'Asha Rao', 'email': 'asha@medigrand.test'},
      'accompaniedBy': {'id': 'u9', 'name': 'Vikram Shah'},
      'samples': [
        {
          'id': 's1',
          'quantity': 3,
          'product': {'name': 'Amlo 5mg', 'category': 'Cardio'},
        },
      ],
      'expenses': [
        {'id': 'e1', 'category': 'travel', 'amount': 250},
        {'id': 'e2', 'category': 'food', 'amount': 120.5},
      ],
      'dcr': {'id': 'dcr1', 'status': 'approved', 'date': '2026-08-12T00:00:00.000Z'},
    };

void main() {
  group('list row parsing', () {
    test('reads scheduledAt rather than falling back to now', () {
      // The bug: no `date` or `createdAt` on a list row meant every visit
      // rendered with the current timestamp.
      final visit = Visit.fromJson(listRowJson());
      expect(visit.scheduledAt.toUtc(), DateTime.utc(2026, 8, 12, 4, 30));
      // Measured in minutes, not days: the fixture date is fixed, so once the
      // real clock came within 24 hours of it `inDays` rounded to 0 and this
      // guard started failing for a reason that had nothing to do with the bug
      // it protects.
      expect(
        visit.scheduledAt.difference(DateTime.now()).inMinutes.abs(),
        greaterThan(1),
        reason: 'must not be "now"',
      );
    });

    test('reads latitude/longitude, not lat/lng', () {
      final visit = Visit.fromJson(listRowJson());
      expect(visit.latitude, 18.5204);
      expect(visit.longitude, 73.8567);
      expect(visit.hasLocation, isTrue, reason: 'the detail map depends on this');
    });

    test('carries the columns the list card and filters need', () {
      final visit = Visit.fromJson(listRowJson());
      expect(visit.specialty, 'Cardiology');
      expect(visit.city, 'Pune');
      expect(visit.repName, 'Asha Rao');
      expect(visit.accompaniedByName, 'Vikram Shah');
      expect(visit.feedbackScore, 4);
      expect(visit.visitType, 'doctor');
    });

    test('a non-doctor visit resolves its own target id', () {
      final visit = Visit.fromJson({
        ...listRowJson(),
        'visitType': 'chemist',
        'doctorId': null,
        'chemistId': 'c7',
      });
      expect(visit.visitType, 'chemist');
      expect(visit.doctorId, 'c7');
    });

    test('a row with no coordinates reports no location rather than 0,0', () {
      final visit = Visit.fromJson({...listRowJson(), 'latitude': null, 'longitude': null});
      expect(visit.hasLocation, isFalse);
      expect(visit.latitude, isNull);
    });
  });

  group('detail parsing', () {
    test('flattens the nested doctor, rep and accompaniedBy relations', () {
      final visit = Visit.fromJson(detailJson());
      expect(visit.doctorName, 'Dr Anil Kumar');
      expect(visit.specialty, 'Cardiology');
      expect(visit.city, 'Pune');
      expect(visit.repName, 'Asha Rao');
      expect(visit.repEmail, 'asha@medigrand.test');
      expect(visit.accompaniedByName, 'Vikram Shah');
    });

    test('prefers scheduledAt over createdAt when both are present', () {
      // Detail does include createdAt, which the old fallback would have used.
      final visit = Visit.fromJson(detailJson());
      expect(visit.scheduledAt.toUtc(), DateTime.utc(2026, 8, 12, 4, 30));
    });

    test('parses samples with their product name and category', () {
      final sample = Visit.fromJson(detailJson()).samples.single;
      expect(sample.productName, 'Amlo 5mg');
      expect(sample.category, 'Cardio');
      expect(sample.quantity, 3);
    });

    test('parses expenses and totals them', () {
      final visit = Visit.fromJson(detailJson());
      expect(visit.expenses, hasLength(2));
      expect(visit.expenseTotal, 370.5);
    });

    test('parses the linked DCR', () {
      final dcr = Visit.fromJson(detailJson()).dcr;
      expect(dcr, isNotNull);
      expect(dcr!.status, 'approved');
      expect(dcr.id, 'dcr1');
    });

    test('a visit with no relations degrades to empty rather than throwing', () {
      final visit = Visit.fromJson({'id': 'v2', 'scheduledAt': '2026-08-12T00:00:00.000Z'});
      expect(visit.samples, isEmpty);
      expect(visit.expenses, isEmpty);
      expect(visit.dcr, isNull);
      expect(visit.doctorName, 'Unnamed');
      expect(visit.expenseTotal, 0);
    });
  });

  group('edit and delete eligibility', () {
    // The API answers 409 `only_planned` / `visit_past` outside this window,
    // so the UI must not offer the actions there.
    Visit withStatusAndTime(String status, Duration offset) => Visit.fromJson({
          ...listRowJson(status: status),
          'scheduledAt': DateTime.now().add(offset).toIso8601String(),
        });

    test('a future planned visit can be edited', () {
      expect(withStatusAndTime('planned', const Duration(days: 1)).isEditable, isTrue);
    });

    test('a past planned visit cannot', () {
      expect(withStatusAndTime('planned', const Duration(days: -1)).isEditable, isFalse);
    });

    test('a completed or missed visit cannot, even in the future', () {
      for (final status in ['completed', 'missed', 'in_progress']) {
        expect(withStatusAndTime(status, const Duration(days: 1)).isEditable, isFalse,
            reason: status);
      }
    });
  });

  group('paging', () {
    test('reads the server envelope', () {
      // Hand-built because VisitPage is what the api layer assembles.
      const page = VisitPage(items: [], page: 2, total: 140, totalPages: 3);
      expect(page.hasMore, isTrue);
      expect(const VisitPage(items: [], page: 3, total: 140, totalPages: 3).hasMore, isFalse);
    });
  });

  group('filters sheet', () {
    Future<VisitFilters?> runSheet(
      WidgetTester tester, {
      VisitFilters initial = const VisitFilters(),
      required Future<void> Function(WidgetTester) interact,
    }) async {
      tester.view.physicalSize = const Size(420, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      VisitFilters? result;
      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () async {
                  result = await Navigator.of(context).push<VisitFilters>(
                    MaterialPageRoute(
                      builder: (_) => Scaffold(
                        body: VisitFiltersSheet(
                          initial: initial,
                          entityTypeOptions: const ['doctor', 'chemist', 'stockist', 'farm'],
                          cityOptions: const ['Pune', 'Mumbai'],
                          statusOptions: const ['planned', 'completed', 'missed'],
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
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await interact(tester);
      await tester.pumpAndSettle();
      return result;
    }

    /// The option strips scroll horizontally, so a chip past the fold has to
    /// be brought into view before it can be tapped.
    Future<void> tapChip(WidgetTester t, String label) async {
      final chip = find.widgetWithText(ChoiceChip, label);
      await t.ensureVisible(chip);
      await t.pumpAndSettle();
      await t.tap(chip);
      await t.pump();
    }

    // Was 'applies a chosen doctor and status'. The doctor and rep pickers are
    // gone: they listed names gathered from the rows already on screen, and the
    // API filters by id, so nothing they returned could be sent to the server.
    // Entity type replaces them and maps straight to `visitType`.
    testWidgets('applies a chosen entity type and status', (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await tapChip(t, 'Chemist');
        await tapChip(t, 'Completed');
        await t.tap(find.text('Apply'));
      });

      expect(result, isNotNull);
      expect(result!.visitType, 'chemist', reason: 'the wire value, not the label');
      expect(result.status, 'completed', reason: 'the wire value, not the label');
      expect(result.city, isEmpty);
    });

    testWidgets('tapping the active chip clears it, as web does', (tester) async {
      final result = await runSheet(
        tester,
        initial: const VisitFilters(city: 'Pune'),
        interact: (t) async {
          await tapChip(t, 'Pune');
          await t.tap(find.text('Apply'));
        },
      );
      expect(result!.city, isEmpty);
    });

    testWidgets('clear all resets every filter', (tester) async {
      final result = await runSheet(
        tester,
        initial: VisitFilters(
          visitType: 'chemist',
          city: 'Pune',
          status: 'planned',
          from: DateTime(2026, 8, 1),
        ),
        interact: (t) async {
          await t.tap(find.text('Clear all'));
          await t.pump();
          await t.tap(find.text('Apply'));
        },
      );
      expect(result!.visitType, isEmpty);
      expect(result.city, isEmpty);
      expect(result.status, isEmpty);
      expect(result.from, isNull);
    });

    testWidgets('a filter with no options on the page is hidden', (tester) async {
      // Options come from the loaded rows; an empty list means there is
      // nothing to filter on, so the control would be dead.
      tester.view.physicalSize = const Size(420, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: const Scaffold(
          body: VisitFiltersSheet(
            initial: VisitFilters(),
            entityTypeOptions: ['doctor', 'chemist', 'stockist', 'farm'],
            cityOptions: [],
            statusOptions: ['planned'],
          ),
        ),
      ));
      await tester.pump();

      // City has no options on this page, so its control would be dead.
      expect(find.text('CITY'), findsNothing);
      // Entity type is a fixed list, so it is always offered.
      expect(find.text('ENTITY TYPE'), findsOneWidget);
      expect(find.text('STATUS'), findsOneWidget);
    });

    testWidgets('apply is always available so filters can be dismissed cleanly',
        (tester) async {
      tester.view.physicalSize = const Size(420, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: const Scaffold(
          body: VisitFiltersSheet(
            initial: VisitFilters(),
            entityTypeOptions: ['doctor', 'chemist', 'stockist', 'farm'],
            cityOptions: [],
            statusOptions: ['planned'],
          ),
        ),
      ));
      await tester.pump();

      final apply = tester.widget<PrButton>(find.widgetWithText(PrButton, 'Apply'));
      expect(apply.onPressed, isNotNull);
    });
  });
}
