// How much of the Inventory Hub is left for the product list, and what happens
// to that when you scroll.
//
// Reported: "Product details are not clearly visible while scrolling. Some
// information is getting cut off... scroll only happens after half screen."
//
// Measured on a 360×780 handset, every band was pinned in a Column and the
// product list got 127dp — 16% of the screen, under one card — with the list
// starting 653dp down. The KPI grid is 276dp of that (two columns, two rows)
// and the supply-chain banner ~175dp.
//
// The fix moves those two into a NestedScrollView header so they scroll away,
// and keeps the tab bar and each tab's search and filters reachable. These
// tests pin both halves of that: the space must actually be reclaimed, and the
// controls must survive reclaiming it.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/inventory_api.dart';
import 'package:pharmarep_mobile/features/inventory/inventory_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_search_field.dart';

/// A mid-range Android handset in logical pixels, which is what most reps carry.
const _phone = Size(360, 780);

List<CompanyStockItem> _stock() => [
      for (var i = 0; i < 12; i++)
        CompanyStockItem(
          id: 'p$i',
          name: 'Product $i',
          category: i.isEven ? 'Cardiology' : 'Diabetology',
          stock: 100 + i,
          reorderThreshold: 50,
          mrp: 120,
          packSize: 10,
          batches: const [],
        ),
    ];

Future<void> _pumpHub(WidgetTester tester) async {
  tester.view.physicalSize = _phone;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [companyStockProvider.overrideWith((ref) async => _stock())],
      child: const MaterialApp(home: InventoryScreen()),
    ),
  );
  await tester.pumpAndSettle();
}

/// The product list — the last downward Scrollable on the page. The ones above
/// it are the horizontal supply-chain strip and the filter-chip row.
RenderBox _productList(WidgetTester tester) {
  final lists = find.byType(Scrollable).evaluate().where((e) {
    return (e.widget as Scrollable).axisDirection == AxisDirection.down;
  }).toList();
  expect(lists, isNotEmpty, reason: 'no vertical list found on the page');
  return lists.last.renderObject! as RenderBox;
}

void main() {
  testWidgets('scrolling reclaims the screen the header was holding', (tester) async {
    await _pumpHub(tester);

    final atRest = _productList(tester).size.height;

    // Drag the product list up, as a rep looking down their stock would.
    await tester.drag(find.byType(ListView).last, const Offset(0, -400));
    await tester.pumpAndSettle();

    final afterScroll = _productList(tester).size.height;
    final share = afterScroll / _phone.height;

    // ignore: avoid_print
    print('list height: ${atRest.toInt()}dp at rest → ${afterScroll.toInt()}dp '
        'scrolled (${(share * 100).round()}% of a ${_phone.height.toInt()}dp screen)');

    expect(
      share,
      greaterThan(0.6),
      reason: 'After scrolling, the KPI cards and supply-chain banner should '
          'have moved out of the way and left the products most of the screen. '
          'The list is ${afterScroll.toInt()}dp of ${_phone.height.toInt()}dp. '
          'If this equals the at-rest ${atRest.toInt()}dp, the header is still '
          'pinned and nothing was reclaimed.',
    );
  });

  testWidgets('the filters stay put while the context scrolls away', (tester) async {
    await _pumpHub(tester);

    expect(find.byType(PrSearchField), findsOneWidget);
    expect(find.text('All categories'), findsOneWidget);

    await tester.drag(find.byType(ListView).last, const Offset(0, -400));
    await tester.pumpAndSettle();

    // The whole point of moving the KPI cards rather than the filters: you
    // change a category, look, change it again, so the controls have to stay
    // reachable without scrolling back to the top.
    expect(find.byType(PrSearchField), findsOneWidget,
        reason: 'the search field scrolled away with the header');
    expect(find.text('All categories'), findsOneWidget,
        reason: 'the category filters scrolled away with the header');

    // And the tabs, or you could not leave the Company tab from here.
    expect(find.byType(TabBar), findsOneWidget,
        reason: 'the tab bar scrolled away instead of pinning');
  });

  testWidgets('the KPI cards are what moved', (tester) async {
    await _pumpHub(tester);

    // Rendered uppercase by KpiMetricCard. Present to begin with — this is
    // page-level orientation, read once.
    expect(find.text('TOTAL SKUS'), findsOneWidget);

    await tester.drag(find.byType(ListView).last, const Offset(0, -400));
    await tester.pumpAndSettle();

    expect(find.text('TOTAL SKUS'), findsNothing,
        reason: 'the KPI cards should scroll out of the way; if they are still '
            'here the header is pinned and the list gained nothing');
  });

  test('every tab leaves its list to the shared controller', () {
    // How the collapse actually works: the tabs know nothing about the header.
    // Their lists take no controller, so each attaches to the inner
    // PrimaryScrollController that NestedScrollView installs, and scrolling any
    // of them drives the header. Give one its own ScrollController and that tab
    // silently stops collapsing the header while the other four still do —
    // which would look like a bug in the header, not in the tab.
    for (final name in [
      'company_stock_tab',
      'stockist_inventory_tab',
      'chemist_inventory_tab',
      'expiry_tracker_tab',
      'gap_analytics_tab',
    ]) {
      final source = File('lib/features/inventory/$name.dart').readAsStringSync();
      // Only the vertical list matters; a horizontal chip strip with its own
      // controller is harmless, and TextEditingControllers are unrelated.
      for (final match in RegExp(r'ListView[.\w]*\(([^;]{0,400})').allMatches(source)) {
        final args = match.group(1)!;
        expect(
          args.contains('controller:') && !args.contains('scrollDirection: Axis.horizontal'),
          isFalse,
          reason: '$name gives its vertical list a ScrollController, so it will '
              'not attach to the NestedScrollView inner controller and the KPI '
              'header will not collapse on that tab',
        );
      }
    }
  });
}
