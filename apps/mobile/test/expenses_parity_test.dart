// Expenses parity with the web app.
//
// The headline defect: mobile uploaded receipts by asking
// `GET /expenses/receipt-upload-url` for a presigned S3 PUT. **That route has
// never existed.** Storage is only reachable on the internal Docker network,
// so the API takes the file itself at `POST /expenses/receipt-upload`. The 404
// escaped the upload block and hit the submit handler's outer catch, so
// attaching a receipt made the *entire claim* fail — a rep who photographed a
// bill could not file the expense at all, and the error they saw was a raw
// DioException.
//
// The model was also missing most of what `toDto` returns: repId, repName,
// doctorName, city, visitId, dcrId, approverComment, submittedAt, and the
// whole allowance triplet (isAllowance / distanceKm / ratePerKm) — so a travel
// claim looked identical to a typed one and no manager could see whose claim
// they were deciding.
//
// Unreachable endpoints: approve, reject, both bulk decisions, the receipt
// stream, and the allowance rate cards. Missing UI: filters (status / rep /
// doctor / date range), pagination, the pending-review count, and the receipt
// viewer.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart'
    show DayRep, dayRepsProvider;
import 'package:pharmarep_mobile/core/api/expenses_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/expenses/expense_detail_sheet.dart';
import 'package:pharmarep_mobile/features/expenses/expense_filters_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

/// A row exactly as `toDto` in apps/api/src/routes/expenses.ts returns it.
Map<String, dynamic> expenseJson({
  String status = 'pending',
  bool allowance = false,
  String? receiptUrl,
}) =>
    {
      'id': 'e1',
      'repId': 'r1',
      'repName': 'Asha Rao',
      'visitId': 'v1',
      'doctorName': 'Dr Anil Kumar',
      'city': 'Pune',
      'category': 'travel',
      'amount': 1240.5,
      'date': '2026-08-12T00:00:00.000Z',
      'status': status,
      'isAllowance': allowance,
      'distanceKm': allowance ? 130 : null,
      'ratePerKm': allowance ? 8 : null,
      'dcrId': 'd1',
      'notes': 'Pune West cycle',
      'approverComment': status == 'rejected' ? 'Missing bill' : null,
      'receiptUrl': receiptUrl,
      'submittedAt': '2026-08-12T11:04:00.000Z',
      'currentApproverId': 'manager-1',
    };

/// A row exactly as `GET /expenses/allowance-rates` returns it.
Map<String, dynamic> rateJson({bool active = true}) => {
      'id': 'ar1',
      'designation': 'MR',
      'perKmRate': 8,
      'dailyAllowance': 200,
      'isActive': active,
    };

void main() {
  group('expense parsing', () {
    test('carries every field the DTO sends', () {
      final e = Expense.fromJson(expenseJson());
      expect(e.id, 'e1');
      expect(e.amount, 1240.5);
      expect(e.category, 'travel');
      expect(e.status, ExpenseStatus.pending);
      // All of these were dropped before, so the claims list could not name
      // the rep, the doctor, or the visit a claim belonged to.
      expect(e.repId, 'r1');
      expect(e.repName, 'Asha Rao');
      expect(e.doctorName, 'Dr Anil Kumar');
      expect(e.city, 'Pune');
      expect(e.visitId, 'v1');
      expect(e.dcrId, 'd1');
      expect(e.notes, 'Pune West cycle');
      expect(e.submittedAt?.toUtc(), DateTime.utc(2026, 8, 12, 11, 4));
      expect(e.currentApproverId, 'manager-1');
    });

    test('reads the allowance triplet, so travel claims are distinguishable', () {
      final e = Expense.fromJson(expenseJson(allowance: true));
      expect(e.isAllowance, isTrue);
      expect(e.distanceKm, 130);
      expect(e.ratePerKm, 8);
    });

    test('a typed claim is not marked as an allowance', () {
      final e = Expense.fromJson(expenseJson());
      expect(e.isAllowance, isFalse);
      expect(e.distanceKm, isNull);
      expect(e.ratePerKm, isNull);
    });

    test('carries the approver comment on a decided claim', () {
      final e = Expense.fromJson(expenseJson(status: 'rejected'));
      expect(e.status, ExpenseStatus.rejected);
      expect(e.approverComment, 'Missing bill');
    });

    test('falls back to submittedAt when date is absent', () {
      final json = expenseJson()..remove('date');
      expect(Expense.fromJson(json).date.toUtc(),
          DateTime.utc(2026, 8, 12, 11, 4));
    });

    test('a bare row degrades rather than throwing', () {
      final e = Expense.fromJson({'id': 'x'});
      expect(e.amount, 0);
      expect(e.category, 'misc');
      expect(e.status, ExpenseStatus.pending,
          reason: 'an unknown status must not read as approved');
      expect(e.hasReceipt, isFalse);
    });
  });

  group('claim state', () {
    test('only a pending claim is editable or decidable', () {
      expect(Expense.fromJson(expenseJson()).isPending, isTrue);
      expect(Expense.fromJson(expenseJson(status: 'approved')).isPending, isFalse);
      expect(Expense.fromJson(expenseJson(status: 'rejected')).isPending, isFalse);
    });

    test('hasReceipt is false for both null and empty', () {
      expect(Expense.fromJson(expenseJson()).hasReceipt, isFalse);
      expect(Expense.fromJson(expenseJson(receiptUrl: '')).hasReceipt, isFalse);
      expect(
          Expense.fromJson(expenseJson(receiptUrl: 'http://s/b/receipts/a.jpg'))
              .hasReceipt,
          isTrue);
    });

    test('a PDF receipt is routed to the PDF viewer, an image is not', () {
      expect(
          Expense.fromJson(expenseJson(receiptUrl: 'http://s/b/r/a.PDF'))
              .receiptIsPdf,
          isTrue,
          reason: 'the storage key preserves case; matching must not');
      expect(
          Expense.fromJson(expenseJson(receiptUrl: 'http://s/b/r/a.jpg'))
              .receiptIsPdf,
          isFalse);
    });
  });

  group('status mapping', () {
    test('expense views distinguish own claims from the assigned queue', () {
      expect(ExpenseScope.mine.name, 'mine');
      expect(ExpenseScope.assigned.name, 'assigned');
      expect(ExpenseScope.team.name, 'team');
    });

    test('maps the three wire values the API emits', () {
      expect(ExpenseStatusX.fromWire('pending'), ExpenseStatus.pending);
      expect(ExpenseStatusX.fromWire('approved'), ExpenseStatus.approved);
      expect(ExpenseStatusX.fromWire('rejected'), ExpenseStatus.rejected);
    });

    test('an unknown or missing status is never treated as approved', () {
      expect(ExpenseStatusX.fromWire(null), ExpenseStatus.pending);
      expect(ExpenseStatusX.fromWire('settled'), ExpenseStatus.pending);
    });

    test('round-trips to the exact query value the route accepts', () {
      for (final s in ExpenseStatus.values) {
        expect(ExpenseStatusX.fromWire(s.wire), s);
      }
      expect(ExpenseStatus.pending.wire, 'pending');
    });

    test('tones match web: pending warns, rejected is danger', () {
      expect(expenseStatusTone(ExpenseStatus.pending), PrBadgeTone.warning);
      expect(expenseStatusTone(ExpenseStatus.approved), PrBadgeTone.success);
      expect(expenseStatusTone(ExpenseStatus.rejected), PrBadgeTone.danger);
    });
  });

  group('allowance rate card', () {
    test('reads the rate card fields', () {
      final r = AllowanceRate.fromJson(rateJson());
      expect(r.designation, 'MR');
      expect(r.perKmRate, 8);
      expect(r.dailyAllowance, 200);
      expect(r.isActive, isTrue);
    });

    test('the estimate always includes DA, because the server always does', () {
      // Web offers an "include daily allowance" toggle, but createExpense
      // never sends it and the route calls computeAllowance() without the
      // flag — whose default is true. Mirroring web's toggle here would show
      // reps an estimate lower than what actually gets saved.
      final r = AllowanceRate.fromJson(rateJson());
      expect(r.estimateFor(130), 130 * 8 + 200);
      expect(r.estimateFor(0), 200);
    });

    test('an inactive card is flagged, not silently used', () {
      expect(AllowanceRate.fromJson(rateJson(active: false)).isActive, isFalse);
    });
  });

  group('paging envelope', () {
    test('an empty page is a valid single page, not a divide-by-zero', () {
      expect(ExpensePage.empty.totalPages, 1);
      expect(ExpensePage.empty.hasMore, isFalse);
    });

    test('hasMore is true only below the last page', () {
      const mid = ExpensePage(items: [], page: 2, total: 57, totalPages: 3);
      const last = ExpensePage(items: [], page: 3, total: 57, totalPages: 3);
      expect(mid.hasMore, isTrue);
      expect(last.hasMore, isFalse);
    });
  });

  group('upload guards mirror the API', () {
    test('accepts exactly the extensions the route allows', () {
      // apps/api/src/routes/expenses.ts rejects anything else with a 400
      // before it reaches storage.
      expect(ExpensesApi.receiptExtensions, ['jpg', 'jpeg', 'png', 'pdf']);
      expect(ExpensesApi.receiptExtensions.contains('heic'), isFalse);
      expect(ExpensesApi.receiptExtensions.contains('webp'), isFalse);
    });

    test('the size cap matches the route, so a big file fails locally', () {
      expect(ExpensesApi.maxReceiptBytes, 5 * 1024 * 1024);
    });

    test('the claim cap matches the Zod schema', () {
      expect(ExpensesApi.maxClaimAmount, 100000.0);
    });
  });

  group('filters', () {
    test('an untouched filter set is inactive', () {
      const f = ExpenseFilters();
      expect(f.isActive, isFalse);
      expect(f.activeCount, 0);
    });

    test('a date range counts once, not twice', () {
      final f = ExpenseFilters(
        from: DateTime(2026, 8, 1),
        to: DateTime(2026, 8, 31),
      );
      expect(f.activeCount, 1);
    });

    test('counts each independent dimension', () {
      final f = ExpenseFilters(
        status: ExpenseStatus.pending,
        mrId: 'r1',
        doctorId: 'd1',
        from: DateTime(2026, 8, 1),
      );
      expect(f.activeCount, 4);
      expect(f.isActive, isTrue);
    });
  });

  group('filters sheet', () {
    Future<ExpenseFilters?> runSheet(
      WidgetTester tester, {
      ExpenseFilters initial = const ExpenseFilters(),
      bool canFilterByRep = true,
      required Future<void> Function(WidgetTester) interact,
    }) async {
      // Wide enough for the whole status strip; a phone scrolls it instead.
      tester.view.physicalSize = const Size(900, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      ExpenseFilters? result;
      await tester.pumpWidget(ProviderScope(
        overrides: [
          dayRepsProvider.overrideWith(
            (ref) async => const [DayRep(id: 'r1', name: 'Asha Rao')],
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () async {
                    result = await Navigator.of(context).push<ExpenseFilters>(
                      MaterialPageRoute(
                        builder: (_) => Scaffold(
                          body: ExpenseFiltersSheet(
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

    testWidgets('offers every status the list query accepts', (tester) async {
      await runSheet(tester, interact: (t) async {
        for (final label in ['All', 'Pending', 'Approved', 'Rejected']) {
          expect(find.widgetWithText(ChoiceChip, label), findsOneWidget,
              reason: label);
        }
      });
    });

    testWidgets('applies a chosen status', (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await tapChip(t, 'Approved');
        await t.tap(find.text('Apply'));
      });
      expect(result?.status, ExpenseStatus.approved);
    });

    testWidgets('tapping the active status clears it', (tester) async {
      final result = await runSheet(
        tester,
        initial: const ExpenseFilters(status: ExpenseStatus.approved),
        interact: (t) async {
          await tapChip(t, 'Approved');
          await t.tap(find.text('Apply'));
        },
      );
      expect(result?.status, isNull);
    });

    testWidgets('picks a rep and keeps their name for the chip label',
        (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await tapChip(t, 'Asha Rao');
        await t.tap(find.text('Apply'));
      });
      expect(result?.mrId, 'r1');
      expect(result?.mrName, 'Asha Rao');
    });

    testWidgets('hides the rep picker for a rep, whose /team is just themselves',
        (tester) async {
      await runSheet(tester, canFilterByRep: false, interact: (t) async {
        expect(find.text('REP (MR)'), findsNothing);
        expect(find.widgetWithText(ChoiceChip, 'Asha Rao'), findsNothing);
      });
    });

    testWidgets('clear all resets every dimension', (tester) async {
      final result = await runSheet(
        tester,
        initial: ExpenseFilters(
          status: ExpenseStatus.rejected,
          mrId: 'r1',
          mrName: 'Asha Rao',
          from: DateTime(2026, 8, 1),
        ),
        interact: (t) async {
          await t.tap(find.text('Clear all'));
          await t.pump();
          await t.tap(find.text('Apply'));
        },
      );
      expect(result, isNotNull);
      expect(result!.isActive, isFalse);
    });

    testWidgets('a status change does not drop the rep already chosen',
        (tester) async {
      // The sheet rebuilds its draft through a positional copy helper, so this
      // guards against a status tap silently wiping the other filters.
      final result = await runSheet(
        tester,
        initial: const ExpenseFilters(mrId: 'r1', mrName: 'Asha Rao'),
        interact: (t) async {
          await tapChip(t, 'Pending');
          await t.tap(find.text('Apply'));
        },
      );
      expect(result?.status, ExpenseStatus.pending);
      expect(result?.mrId, 'r1', reason: 'the rep filter must survive');
    });
  });
}
