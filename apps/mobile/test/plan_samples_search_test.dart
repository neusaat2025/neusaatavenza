// The sample picker's search, rendered rather than grepped.
//
// A territory carrying a full catalogue puts dozens of rows in this sheet — one
// per *batch*, and a single product routinely has several — so scrolling for one
// product is not a search. The field is gated on the list being long enough to
// need it: with two batches on screen everything is already visible and a search
// box would just take the top of the sheet.
//
// Rendered because a source scan proves the code exists, not that the field
// appears, and not that typing in it filters anything.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';
import 'package:pharmarep_mobile/features/samples/plan_samples_sheet.dart';

SampleShelfLine _line(String product, String batchNo, {int onHand = 20}) => SampleShelfLine(
      productId: 'prod-$product',
      productName: product,
      batchId: 'batch-$batchNo',
      batchNo: batchNo,
      expiryDate: DateTime.now().add(const Duration(days: 400)),
      onHand: onHand,
      reserved: 0,
      available: onHand,
    );

Future<void> _pump(WidgetTester tester, List<SampleShelfLine> lines) async {
  tester.view.devicePixelRatio = 1.0;
  tester.view.physicalSize = const Size(400, 1400);
  addTearDown(tester.view.reset);

  final date = DateTime.utc(2026, 9, 4);
  final grouped = <String, List<SampleShelfLine>>{};
  for (final line in lines) {
    (grouped[line.productId] ??= []).add(line);
  }

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        sampleAvailabilityProvider((date: date, doctorId: 'doc-1')).overrideWith(
          (ref) async => SampleAvailability(
            territoryId: 'ter-1',
            territoryName: 'Bangalore South',
            lines: lines,
            products: [for (final group in grouped.values) SampleShelfProduct.fromLines(group)],
            message: null,
          ),
        ),
        samplePlansProvider(date).overrideWith((ref) async => const <PlannedSample>[]),
      ],
      child: MaterialApp(
        home: Scaffold(
          body: PlanSamplesSheet(doctorId: 'doc-1', date: date),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('no search box for a short list', (tester) async {
    await _pump(tester, [_line('CardioMax', 'BT2214'), _line('CardioMax', 'BT9939')]);

    expect(find.text('CardioMax'), findsOneWidget);
    expect(
      find.widgetWithText(TextField, 'Search product or batch'),
      findsNothing,
      reason: 'Two rows are already all visible; a search field would only take '
          'the top of the sheet.',
    );
  });

  testWidgets('the search box appears once the list is long enough to need it',
      (tester) async {
    await _pump(tester, [
      _line('CardioMax', 'BT2214'),
      _line('NeuroCalm', 'BT3001'),
      _line('DiabaCare', 'BT4001'),
      _line('PulmoClear', 'BT5001'),
      _line('GlucoBalance', 'BT6001'),
      _line('HeartGuard', 'BT7001'),
    ]);

    expect(find.widgetWithText(TextField, 'Search product or batch'), findsOneWidget);
  });

  testWidgets('typing a product name filters the list', (tester) async {
    await _pump(tester, [
      _line('CardioMax', 'BT2214'),
      _line('NeuroCalm', 'BT3001'),
      _line('DiabaCare', 'BT4001'),
      _line('PulmoClear', 'BT5001'),
      _line('GlucoBalance', 'BT6001'),
      _line('HeartGuard', 'BT7001'),
    ]);

    await tester.enterText(
      find.widgetWithText(TextField, 'Search product or batch'),
      'neuro',
    );
    await tester.pumpAndSettle();

    expect(find.text('NeuroCalm'), findsOneWidget);
    expect(find.text('CardioMax'), findsNothing);
    expect(find.text('DiabaCare'), findsNothing);
  });

  testWidgets('a batch number finds its product', (tester) async {
    // Reps read batch numbers off the carton, so the field has to match those
    // too — searching only by product name would miss the way the sheet is
    // actually used.
    await _pump(tester, [
      _line('CardioMax', 'BT2214'),
      _line('CardioMax', 'BT9939'),
      _line('NeuroCalm', 'BT3001'),
      _line('DiabaCare', 'BT4001'),
      _line('PulmoClear', 'BT5001'),
      _line('GlucoBalance', 'BT6001'),
      _line('HeartGuard', 'BT7001'),
    ]);

    await tester.enterText(
      find.widgetWithText(TextField, 'Search product or batch'),
      'BT9939',
    );
    await tester.pumpAndSettle();

    expect(find.text('CardioMax'), findsOneWidget);
    expect(find.text('NeuroCalm'), findsNothing);
  });

  testWidgets('no match says so, rather than claiming the shelf is empty',
      (tester) async {
    // "Nothing available to plan" would be wrong and alarming when the stock is
    // there and the query simply matched nothing.
    await _pump(tester, [
      _line('CardioMax', 'BT2214'),
      _line('CardioMax', 'BT9939'),
      _line('NeuroCalm', 'BT3001'),
      _line('DiabaCare', 'BT4001'),
      _line('PulmoClear', 'BT5001'),
      _line('GlucoBalance', 'BT6001'),
      _line('HeartGuard', 'BT7001'),
    ]);

    await tester.enterText(
      find.widgetWithText(TextField, 'Search product or batch'),
      'zzz',
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('No product or batch matches'), findsOneWidget);
    expect(find.textContaining('Nothing available to plan'), findsNothing);
  });
}
