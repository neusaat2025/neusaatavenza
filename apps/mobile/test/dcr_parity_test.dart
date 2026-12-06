// DCR parity with the web app.
//
// Mobile's models dropped most of what both web screens display. `DcrEntry`
// had no doctorName, specialty, repId, joint-work or deviation flags — and a
// `notes` field the list endpoint has never returned, so the card rendering it
// was dead. `DcrDetailModel` had no createdAt, repId, joint-work teammates,
// deviation, expenses or location, so web's Activity and Expenses tabs had no
// data behind them.
//
// Three endpoints were unreachable: `PATCH /dcr/:id` (edit a draft) and both
// bulk decisions. And Submit was offered on *any* draft, including a
// teammate's — the API scopes it to `repId == sub`, so that only ever 404'd.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dcr_api.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart' show VisitTargetType;
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/dcr/dcr_filters_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

/// A row as `GET /dcr` returns it.
Map<String, dynamic> listRowJson({String status = 'submitted'}) => {
      'id': 'dcr1',
      'date': '2026-08-12T00:00:00.000Z',
      'repId': 'r1',
      'repName': 'Asha Rao',
      'status': status,
      'visitsCount': 7,
      'doctorName': 'Dr Anil Kumar',
      'specialty': 'Cardiology',
      'isJointWork': true,
      'jointWithIds': ['u9'],
      'hasDeviation': true,
      'deviationReason': 'Clinic shifted address',
      'approverComment': null,
      'approvedAt': null,
    };

/// The nested record `GET /dcr/:id` returns.
Map<String, dynamic> detailJson({String status = 'submitted'}) => {
      'id': 'dcr1',
      'date': '2026-08-12T00:00:00.000Z',
      'createdAt': '2026-08-12T11:00:00.000Z',
      'status': status,
      'visitsCount': 7,
      'isJointWork': true,
      'jointWith': [
        {'id': 'u9', 'name': 'Vikram Shah'},
      ],
      'hasDeviation': true,
      'deviationReason': 'Clinic shifted address',
      'approverComment': 'Looks good',
      'approvedAt': '2026-08-13T09:00:00.000Z',
      'rep': {'id': 'r1', 'name': 'Asha Rao'},
      'visit': {
        'id': 'v1',
        'scheduledAt': '2026-08-12T04:30:00.000Z',
        'completedAt': '2026-08-12T05:10:00.000Z',
        'notes': 'Discussed new indication',
        'latitude': 18.5204,
        'longitude': 73.8567,
        'doctor': {'id': 'd1', 'name': 'Dr Anil Kumar', 'specialty': 'Cardiology', 'city': 'Pune'},
        'samples': [
          {
            'id': 's1',
            'quantity': 3,
            'product': {'id': 'p1', 'name': 'Amlo 5mg'},
          },
        ],
        'expenses': [
          {'id': 'e1', 'category': 'travel', 'amount': 250, 'status': 'approved'},
          {'id': 'e2', 'category': 'food', 'amount': 120.5, 'status': 'pending'},
        ],
      },
    };

void main() {
  group('status mapping', () {
    test('"submitted" on the wire is clearly awaiting manager review', () {
      expect(DcrStatusX.fromApi('submitted'), DcrStatus.pending);
      expect(DcrStatus.pending.apiValue, 'submitted');
      expect(DcrStatus.pending.label, 'Awaiting manager review');
    });

    test('only a submitted report is pending a decision', () {
      expect(DcrStatus.pending.isPending, isTrue);
      for (final s in [DcrStatus.draft, DcrStatus.approved, DcrStatus.rejected]) {
        expect(s.isPending, isFalse, reason: s.name);
      }
    });

    test('an unknown status fails safe to a non-decisionable draft', () {
      expect(DcrStatusX.fromApi('something_else'), DcrStatus.draft);
    });
  });

  group('list row parsing', () {
    test('carries the columns the card and bulk actions need', () {
      final e = DcrEntry.fromJson(listRowJson());
      expect(e.repId, 'r1', reason: 'needed to tell an own draft from a teammate\'s');
      expect(e.doctorName, 'Dr Anil Kumar');
      expect(e.specialty, 'Cardiology');
      expect(e.visitsCount, 7);
      expect(e.isJointWork, isTrue);
      expect(e.jointWithIds, ['u9']);
      expect(e.hasDeviation, isTrue);
      expect(e.deviationReason, 'Clinic shifted address');
    });

    test('a bare row degrades to safe defaults', () {
      final e = DcrEntry.fromJson({'id': 'x', 'date': '2026-08-12T00:00:00.000Z'});
      expect(e.repName, 'Rep');
      expect(e.visitsCount, 0);
      expect(e.isJointWork, isFalse);
      expect(e.hasDeviation, isFalse);
      expect(e.jointWithIds, isEmpty);
    });

    test('reads repId from a nested rep object too', () {
      final e = DcrEntry.fromJson({
        'id': 'x',
        'date': '2026-08-12T00:00:00.000Z',
        'rep': {'id': 'r2', 'name': 'Bhavna'},
      });
      expect(e.repId, 'r2');
      expect(e.repName, 'Bhavna');
    });
  });

  group('detail parsing', () {
    test('parses joint work, deviation and the approval trail', () {
      final d = DcrDetailModel.fromJson(detailJson());
      expect(d.repId, 'r1');
      expect(d.createdAt, isNotNull, reason: 'the Activity timeline needs it');
      expect(d.isJointWork, isTrue);
      expect(d.jointWith.single.name, 'Vikram Shah');
      expect(d.hasDeviation, isTrue);
      expect(d.deviationReason, 'Clinic shifted address');
      expect(d.approverComment, 'Looks good');
      expect(d.approvedAt, isNotNull);
    });

    test('flattens the visit relation including location', () {
      final d = DcrDetailModel.fromJson(detailJson());
      expect(d.doctorName, 'Dr Anil Kumar');
      expect(d.city, 'Pune');
      expect(d.notes, 'Discussed new indication');
      expect(d.scheduledAt, isNotNull);
      expect(d.completedAt, isNotNull);
      expect(d.latitude, 18.5204);
      expect(d.hasLocation, isTrue);
    });

    test('parses samples and expenses, and totals the expenses', () {
      final d = DcrDetailModel.fromJson(detailJson());
      expect(d.samples.single.productName, 'Amlo 5mg');
      expect(d.samples.single.quantity, 3);
      expect(d.expenses, hasLength(2));
      expect(d.expenseTotal, 370.5);
      expect(d.expenses.first.status, 'approved');
    });

    test('a report with no visit degrades to empty rather than throwing', () {
      final d = DcrDetailModel.fromJson({
        'id': 'dcr2',
        'date': '2026-08-12T00:00:00.000Z',
        'status': 'draft',
        'rep': {'id': 'r1', 'name': 'Asha Rao'},
      });
      expect(d.samples, isEmpty);
      expect(d.expenses, isEmpty);
      expect(d.jointWith, isEmpty);
      expect(d.hasLocation, isFalse);
      expect(d.expenseTotal, 0);
      expect(d.doctorName, isNull);
    });
  });

  group('paging', () {
    test('reads the server envelope', () {
      const page = DcrPage(items: [], page: 2, total: 140, totalPages: 3);
      expect(page.hasMore, isTrue);
      expect(const DcrPage(items: [], page: 3, total: 9, totalPages: 3).hasMore, isFalse);
      expect(DcrPage.empty.total, 0);
    });
  });

  group('filters sheet', () {
    Future<DcrFilters?> runSheet(
      WidgetTester tester, {
      DcrFilters initial = const DcrFilters(),
      bool canFilterByRep = true,
      required Future<void> Function(WidgetTester) interact,
    }) async {
      // Wide enough for the whole status strip; a phone scrolls it instead.
      tester.view.physicalSize = const Size(900, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DcrFilters? result;
      await tester.pumpWidget(ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () async {
                    result = await Navigator.of(context).push<DcrFilters>(
                      MaterialPageRoute(
                        builder: (_) => Scaffold(
                          body: DcrFiltersSheet(
                            initial: initial,
                            canFilterByRep: canFilterByRep,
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
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await interact(tester);
      await tester.pump(const Duration(milliseconds: 400));
      return result;
    }

    Future<void> tapChip(WidgetTester t, String label) async {
      final chip = find.widgetWithText(ChoiceChip, label);
      await t.ensureVisible(chip);
      await t.pump();
      await t.tap(chip);
      await t.pump();
    }

    testWidgets('offers every status the API accepts', (tester) async {
      await runSheet(tester, interact: (t) async {
        for (final label in [
          'All',
          'Ready to submit',
          'Awaiting manager review',
          'Approved',
          'Returned for correction',
        ]) {
          expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
        }
      });
    });

    testWidgets('applies a chosen status', (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await tapChip(t, 'Approved');
        await t.tap(find.text('Apply'));
      });
      expect(result?.status, DcrStatus.approved);
    });

    testWidgets('tapping the active status clears it', (tester) async {
      final result = await runSheet(
        tester,
        initial: const DcrFilters(status: DcrStatus.draft),
        interact: (t) async {
          await tapChip(t, 'Ready to submit');
          await t.tap(find.text('Apply'));
        },
      );
      expect(result?.status, isNull);
    });

    testWidgets('clear all resets every filter', (tester) async {
      final result = await runSheet(
        tester,
        initial: DcrFilters(
          status: DcrStatus.approved,
          mrId: 'r1',
          // Was `doctorId`. The entity filter is typed now: the old one
          // resolved through the legacy per-visit link and matched nothing.
          entityType: VisitTargetType.chemist,
          entityId: 'c1',
          entityName: 'Velachery Pharma',
          from: DateTime(2026, 8, 1),
          to: DateTime(2026, 8, 31),
        ),
        interact: (t) async {
          await t.tap(find.text('Clear all'));
          await t.pump();
          await t.tap(find.text('Apply'));
        },
      );
      expect(result!.status, isNull);
      expect(result.mrId, isNull);
      expect(result.entityId, isNull);
      expect(result.entityType, isNull);
      expect(result.from, isNull);
      expect(result.to, isNull);
    });

    testWidgets('the rep picker is hidden for a rep', (tester) async {
      // `/team` returns only the caller for an MR, so the control would be a
      // one-option no-op.
      await runSheet(tester, canFilterByRep: false, interact: (t) async {
        expect(find.text('REP (MR)'), findsNothing);
        expect(find.text('STATUS'), findsOneWidget);
      });
    });

    testWidgets('apply stays available so the sheet can always be dismissed',
        (tester) async {
      await runSheet(tester, interact: (t) async {
        final apply = t.widget<PrButton>(find.widgetWithText(PrButton, 'Apply'));
        expect(apply.onPressed, isNotNull);
      });
    });
  });
}
