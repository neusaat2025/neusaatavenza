// What "View details" on a stockist actually shows.
//
// Reported: the chemist detail view reads well and the stockist one does not.
// Chemists have a bespoke screen with hand-written labels and purpose-built
// "Stock on hand" / "Recent orders" sections. Stockists fall through the
// generic module layer, which rendered:
//
//   "Dl No", "Gst No", "Phone2", "Is Active: Yes"     — machine labels
//   "Credit Limit: 50000.0"                            — a raw double
//   "Id: cmk3x9…", "Latitude", "Longitude"             — plumbing
//   each order as a five-cell grid of key/value pairs  — a wall to scan
//
// The data was never the problem: `GET /stockists/:id` returns `recentOrders`
// and `inventory` in the same shape as `GET /chemists/:id`, on purpose. Only
// the rendering differed. These tests pin the rendering.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';
import 'package:pharmarep_mobile/features/modules/operational_module_screen.dart';

ModulePresentationSpec get _stockist =>
    ModulePresentationSpec.forModule(AppModules.byPath('/stockists')!);

/// A stockist as the detail endpoint actually returns it.
Map<String, dynamic> _record({
  num creditLimit = 100000,
  num outstanding = 20000,
  bool isActive = true,
}) =>
    {
      'id': 'cmk3x9abc',
      'code': 'STK-004',
      'name': 'Sunrise Pharma Distributors',
      'contactName': 'R. Iyer',
      'phone': '9876543210',
      'phone2': '9876500000',
      'dlNo': 'MH/R/2024/001234',
      'gstNo': '27AAPFU0939F1ZV',
      'foodLicenseNo': '10012345000123',
      'address': '14 MG Road',
      'city': 'Pune',
      'territory': 'West',
      'creditLimit': creditLimit,
      'creditDays': 30,
      'outstandingBalance': outstanding,
      'orderCount': 12,
      'isActive': isActive,
      'latitude': 18.520430,
      'longitude': 73.856743,
      'createdAt': '2026-01-04T10:12:00.000Z',
    };

Future<void> _pump(WidgetTester tester, Widget child) async {
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(child: child))));
  await tester.pump();
}

void main() {
  group('field labels read like a person wrote them', () {
    test('abbreviations are spelled out rather than title-cased', () {
      // `humanizeKey` splits on a lowercase-to-uppercase boundary, which is
      // right for `contactName` and wrong for every abbreviation.
      expect(_stockist.labelFor('dlNo'), 'Drug Licence No.');
      expect(_stockist.labelFor('gstNo'), 'GST No.');
      expect(_stockist.labelFor('foodLicenseNo'), 'Food Licence No.');
    });

    test('a trailing digit is not a word boundary, so phone2 needed saying', () {
      // The split only fires between letters, so `phone2` came out "Phone2".
      expect(ModulePresentationSpec.humanizeKey('phone2'), 'Phone2');
      expect(_stockist.labelFor('phone2'), 'Alternate phone');
    });

    test('keys with no override keep the generic split', () {
      // The override map is for what the fallback gets wrong, not a rename of
      // every field.
      expect(_stockist.labelFor('city'), 'City');
      expect(ModulePresentationSpec.humanizeKey('contactName'), 'Contact Name');
    });
  });

  group('the field grid shows what a rep came for and nothing else', () {
    test('plumbing does not leak in through the spillover pass', () {
      // `details()` appends whatever keys the record carries after the ones the
      // module named, so the sheet used to end with the row id, a bare
      // latitude, a bare longitude and a creation timestamp.
      final keys = _stockist.details(_record()).map((e) => e.key);
      expect(keys, isNot(contains('id')));
      expect(keys, isNot(contains('latitude')));
      expect(keys, isNot(contains('longitude')));
      expect(keys, isNot(contains('createdAt')));
    });

    test('isActive is a badge, not a field reading "Is Active: No"', () {
      // Whether a stockist is still trading is the first thing to notice, and
      // it was a grid cell several rows down among the licence numbers.
      expect(_stockist.details(_record(isActive: false)).map((e) => e.key),
          isNot(contains('isActive')));
    });

    test('the fields the module asked for still come through', () {
      final keys = _stockist.details(_record()).map((e) => e.key);
      expect(keys, containsAll(['code', 'contactName', 'dlNo', 'gstNo', 'city', 'territory']));
    });
  });

  group('credit standing answers the question the rep opened the record with', () {
    testWidgets('limit, outstanding and what is left between them', (tester) async {
      await _pump(tester, CreditStandingPanel(record: _record(creditLimit: 100000, outstanding: 20000)));

      expect(find.text('Credit standing'), findsOneWidget);
      // Grouped rupees, Indian digits — not "100000.0".
      expect(find.text('₹1,00,000'), findsOneWidget);
      expect(find.text('₹20,000'), findsOneWidget);
      // The headroom, which the old grid never showed at all.
      expect(find.text('Available'), findsOneWidget);
      expect(find.text('₹80,000'), findsOneWidget);
    });

    testWidgets('a stockist near the line is flagged, on the same 80% rule as the list',
        (tester) async {
      // `_stockistNearLimit` already flags 80% for the "Near limit" figure over
      // the list. If the record disagreed with the list, one of them is lying.
      await _pump(tester, CreditStandingPanel(record: _record(creditLimit: 100000, outstanding: 85000)));

      expect(find.text('Near limit'), findsOneWidget);
      expect(find.text('₹15,000'), findsOneWidget);
    });

    testWidgets('and one past it is told apart from one merely close', (tester) async {
      await _pump(tester, CreditStandingPanel(record: _record(creditLimit: 100000, outstanding: 130000)));

      expect(find.text('Over limit'), findsOneWidget);
      expect(find.text('Over by'), findsOneWidget,
          reason: 'a negative "Available" is not something anyone should have to read');
      expect(find.text('₹30,000'), findsOneWidget);
      expect(find.textContaining('needs approval'), findsOneWidget);
    });

    test('a module that does not run on credit gets no panel', () {
      // An empty credit panel is worse than none — it implies a limit of zero.
      expect(CreditStandingPanel.appliesTo({'creditLimit': 0}), isFalse);
      expect(CreditStandingPanel.appliesTo({'name': 'A farm'}), isFalse);
      expect(CreditStandingPanel.appliesTo({'creditLimit': 50000}), isTrue);
    });
  });

  group('orders and stock are laid out, not dumped as key/value pairs', () {
    testWidgets('an order is one line: date, who and what, then the value', (tester) async {
      await _pump(
        tester,
        const RecordCollectionPanel(
          collection: ModuleCollection(key: 'recentOrders', rows: [
            {
              'id': 'o1',
              'orderDate': '2026-08-12T09:30:00.000Z',
              'status': 'approved',
              'totalValue': 45000,
              'repName': 'S. Kulkarni',
              'itemCount': 6,
            },
          ]),
        ),
      );

      expect(find.text('Recent orders'), findsOneWidget,
          reason: 'the generic humanizer produced "Recent Orders"');
      expect(find.text('approved · S. Kulkarni · 6 items'), findsOneWidget,
          reason: 'these were three separate grid cells');
      expect(find.text('₹45,000'), findsOneWidget, reason: 'was "45000.0"');
    });

    testWidgets('an order with no date still renders rather than showing a blank', (tester) async {
      await _pump(
        tester,
        const RecordCollectionPanel(
          collection: ModuleCollection(key: 'recentOrders', rows: [
            {'id': 'o2', 'status': 'draft', 'totalValue': 0},
          ]),
        ),
      );

      expect(find.text('Undated order'), findsOneWidget);
      expect(find.text('₹0'), findsOneWidget);
    });

    testWidgets('stock held reads as product against quantity', (tester) async {
      await _pump(
        tester,
        const RecordCollectionPanel(
          collection: ModuleCollection(key: 'inventory', rows: [
            {'productId': 'p1', 'productName': 'Cardiozen 10mg', 'quantity': 240},
            {'productId': 'p2', 'productName': 'Glucomet 500', 'quantity': 0},
          ]),
        ),
      );

      expect(find.text('Stock held'), findsOneWidget,
          reason: '"Inventory" is the API\'s word for it, not the rep\'s');
      expect(find.text('Cardiozen 10mg'), findsOneWidget);
      expect(find.text('240'), findsOneWidget);
      // Nothing in stock is worth naming, the way the chemist sheet names it.
      expect(find.text('Stockout'), findsOneWidget);
    });

    testWidgets('a collection nobody has laid out keeps the generic grid', (tester) async {
      // The point of the generic layer: an unfamiliar section still renders
      // something usable rather than nothing.
      await _pump(
        tester,
        const RecordCollectionPanel(
          collection: ModuleCollection(key: 'members', rows: [
            {'id': 'm1', 'name': 'A. Rao', 'role': 'manager'},
          ]),
        ),
      );

      expect(find.text('Members'), findsOneWidget);
      expect(find.text('A. Rao'), findsOneWidget);
      expect(find.text('manager'), findsOneWidget);
    });
  });

  group('it opens the way the chemist sheet does', () {
    final screen = File('lib/features/modules/operational_module_screen.dart').readAsStringSync();
    final chemists = File('lib/features/chemists/chemists_screen.dart').readAsStringSync();

    test('as a bottom sheet at every width, not a dialog on a tablet', () {
      // `showAdaptiveSheet` switches to a centred Dialog at 600dp and up, so on
      // a tablet the record opened as a full-height box with no grabber and no
      // pull-to-dismiss — while the chemist sheet, on the same device, stayed a
      // sheet because it calls showModalBottomSheet directly.
      final viewDetails = screen.indexOf("label: 'View details'");
      expect(viewDetails, greaterThan(0));
      final call = screen.substring(viewDetails, viewDetails + 900);
      expect(call, contains('showModalBottomSheet<void>'));
      // Call syntax, not the bare name — the comment above that call explains
      // why showAdaptiveSheet was wrong here and mentions it by name.
      expect(call, isNot(contains('showAdaptiveSheet<void>(')));
      // The same presenter the chemist sheet uses.
      expect(chemists, contains('showModalBottomSheet<void>'));
    });

    test('it is scroll-controlled and height-capped, so it can be dragged down', () {
      final viewDetails = screen.indexOf("label: 'View details'");
      final call = screen.substring(viewDetails, viewDetails + 900);
      expect(call, contains('isScrollControlled: true'));
      expect(call, contains('maxHeight'));
    });

    test('it draws a grabber, which is what makes it look draggable', () {
      // The chemist sheet has always drawn one; the generic record view had no
      // handle at all.
      expect(screen, contains('The grabber.'));
      expect(screen, contains('width: 40'));
    });

    test('a short record makes a short sheet', () {
      // Flexible over Expanded, and mainAxisSize.min: a two-field record should
      // not open full-height with empty space beneath it.
      expect(screen, contains('Flexible('));
      expect(screen, contains('mainAxisSize: MainAxisSize.min'));
    });
  });

  group('nothing is shown twice', () {
    test('the credit figures do not reappear as raw numbers in the grid', () {
      // Reported from the tablet: "Credit Limit 604163" and "Outstanding
      // Balance 16982" sat in Record details underneath the credit panel's
      // ₹6,04,163 and ₹16,982. Taking them out of `detailKeys` was not enough —
      // `details()` sweeps up whatever keys the record still carries.
      final shown = _stockist.details(_record(creditLimit: 604163, outstanding: 16982));
      expect(shown.map((e) => e.key), containsAll(['creditLimit', 'outstandingBalance']),
          reason: 'the sweep still surfaces them, which is why the screen filters');

      final afterFilter = shown.where((e) => !CreditStandingPanel.ownsKey(e.key));
      expect(afterFilter.map((e) => e.key), isNot(contains('creditLimit')));
      expect(afterFilter.map((e) => e.key), isNot(contains('outstandingBalance')));
    });

    test('the record name is not repeated under its own heading', () {
      // "Name: Sri Balaji Medical" as a field, directly below the title
      // "Sri Balaji Medical".
      expect(_stockist.titleKeyFor(_record()), 'name');
    });

    test('titleKeyFor names the key that actually supplied the title', () {
      // Falls through titleKeys in order, so a record with no name but a code
      // hides the code instead.
      final spec = ModulePresentationSpec.forModule(AppModules.byPath('/stockists')!);
      expect(spec.titleKeyFor({'code': 'STK-1'}), 'code');
      expect(spec.titleKeyFor({'name': 'A', 'code': 'STK-1'}), 'name');
      expect(spec.titleKeyFor({}), isNull);
    });
  });
}
