import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/doctor_inventory_api.dart';
import 'package:pharmarep_mobile/shared/widgets/product_multi_picker_sheet.dart';

void main() {
  const products = [
    ProductSummary(
      id: 'p1',
      name: 'Alpha Tablets',
      category: 'Tablets',
      stock: 20,
      pts: 42.5,
    ),
    ProductSummary(
      id: 'p2',
      name: 'Beta Syrup',
      category: 'Syrups',
      stock: 8,
      pts: 75,
    ),
    ProductSummary(
      id: 'p3',
      name: 'Unpriced Capsules',
      category: 'Capsules',
      stock: 12,
    ),
  ];

  testWidgets('select all includes only products with the required master price',
      (tester) async {
    List<ProductSummary>? result;

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: FilledButton(
              onPressed: () async {
                result = await showProductMultiPickerSheet(
                  context,
                  products: products,
                  selectedIds: const {},
                  priceLabel: 'PTS',
                  priceOf: (product) => product.pts,
                  showCompanyStock: true,
                );
              },
              child: const Text('Open picker'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open picker'));
    await tester.pumpAndSettle();

    expect(find.text('PTS missing'), findsOneWidget);
    expect(find.textContaining('20 units in stock'), findsOneWidget);

    await tester.tap(find.text('Select all filtered'));
    await tester.pump();
    expect(find.text('2 products selected'), findsOneWidget);

    await tester.tap(find.text('Apply selection'));
    await tester.pumpAndSettle();

    expect(result?.map((product) => product.id).toSet(), {'p1', 'p2'});
  });

  testWidgets('keeps existing selections and applies search to bulk selection',
      (tester) async {
    List<ProductSummary>? result;

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: FilledButton(
              onPressed: () async {
                result = await showProductMultiPickerSheet(
                  context,
                  products: products,
                  selectedIds: const {'p1'},
                  priceLabel: 'PTS',
                  priceOf: (product) => product.pts,
                );
              },
              child: const Text('Open picker'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open picker'));
    await tester.pumpAndSettle();
    expect(find.text('1 product selected'), findsOneWidget);

    await tester.enterText(
      find.widgetWithText(TextField, 'Search product or category'),
      'Beta',
    );
    await tester.pump();
    await tester.tap(find.text('Select all filtered'));
    await tester.pump();
    await tester.tap(find.text('Apply selection'));
    await tester.pumpAndSettle();

    expect(result?.map((product) => product.id).toSet(), {'p1', 'p2'});
  });
}
