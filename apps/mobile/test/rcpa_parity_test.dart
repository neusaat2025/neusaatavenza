// RCPA parity with the web app.
//
// Two structural gaps drove this:
//
//   * `source` / `productId` / `chemistId` were absent from the model and the
//     create form, so the API's own-product branch — where brand and company
//     are derived from the product master — was unreachable. A rep could
//     record what competitors were prescribing but never what *we* were. The
//     audited chemist was never captured either, despite RCPA standing for
//     Retail Chemist Prescription Audit.
//   * The summary strip was summed from whatever rows happened to be loaded,
//     so the headline Rx figure only ever covered the first page and
//     "doctors with competitors" did not exist at all. The API returns a
//     tenant-wide rollup on every list response.
//
// Filters (brand, company, minRx, maxRx, doctorId) and paging were also
// server-side capabilities mobile never used.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/rcpa_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/rcpa/rcpa_detail_sheet.dart';
import 'package:pharmarep_mobile/features/rcpa/rcpa_filters_sheet.dart';
import 'package:pharmarep_mobile/features/rcpa/rcpa_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

Map<String, dynamic> entryJson({String source = 'third_party'}) => {
      'id': 'r1',
      'doctorId': 'd1',
      'doctorName': 'Dr Anil Kumar',
      'chemistId': 'c1',
      'chemistName': 'Apollo Pharmacy',
      'source': source,
      'productId': source == 'own' ? 'p1' : null,
      'productName': source == 'own' ? 'Amlo 5mg' : null,
      'visitId': 'v1',
      'brand': 'Amlodac',
      'company': 'Zydus',
      'qtyPerMonth': 42,
      'notes': 'Stocked at three counters',
      'createdAt': '2026-08-12T10:00:00.000Z',
    };

Map<String, dynamic> pageJson() => {
      'items': [entryJson()],
      'page': 2,
      'limit': 25,
      'total': 63,
      'totalPages': 3,
      'summary': {
        'totalRxPerMonth': 1840,
        'doctorsWithCompetitors': 27,
        'topCompetitors': [
          {'company': 'Zydus', 'rxPerMonth': 640},
          {'company': 'Cipla', 'rxPerMonth': 410},
        ],
      },
    };

void main() {
  test('manual Rx input commits on every edit and keeps one controller', () {
    final source = File('lib/features/rcpa/rcpa_form_sheet.dart').readAsStringSync();
    expect(source, contains("final _qtyController = TextEditingController(text: '10')"));
    expect(source, contains('onChanged: (raw)'));
    expect(source, contains("setState(() => _qty = int.tryParse(raw) ?? 0)"));
    expect(source, isNot(contains("controller: TextEditingController(text: '\$_qty')")));
  });

  test('manual Rx editing keeps one controller and saves each typed value', () {
    final source =
        File('lib/features/rcpa/rcpa_detail_sheet.dart').readAsStringSync();
    expect(source, contains('late final TextEditingController _qtyController'));
    expect(source, contains('controller: _qtyController'));
    expect(source, contains('onChanged: (raw)'));
    expect(source, contains('setState(() => _qty = parsed ?? 0)'));
    expect(
      source,
      isNot(contains("controller: TextEditingController(text: '\$_qty')")),
    );
    expect(
      RcpaDetailSheet(entry: RcpaEntry.fromJson(entryJson())),
      isA<RcpaDetailSheet>(),
    );
  });

  group('entry parsing', () {
    test('carries the chemist, source and product the model dropped', () {
      final e = RcpaEntry.fromJson(entryJson());
      expect(e.chemistId, 'c1');
      expect(e.chemistName, 'Apollo Pharmacy',
          reason: 'the audited pharmacy — the C in RCPA');
      expect(e.source, RcpaSource.thirdParty);
      expect(e.visitId, 'v1');
      expect(e.notes, 'Stocked at three counters');
    });

    test('an own-product entry is flagged and carries its product', () {
      final e = RcpaEntry.fromJson(entryJson(source: 'own'));
      expect(e.source, RcpaSource.own);
      expect(e.isOwn, isTrue);
      expect(e.productId, 'p1');
      expect(e.productName, 'Amlo 5mg');
    });

    test('a missing source defaults to competitor, matching the API', () {
      final e = RcpaEntry.fromJson({...entryJson(), 'source': null});
      expect(e.source, RcpaSource.thirdParty);
      expect(e.isOwn, isFalse);
    });

    test('reads createdAt for the logged date', () {
      final e = RcpaEntry.fromJson(entryJson());
      expect(e.date.toUtc(), DateTime.utc(2026, 8, 12, 10));
    });

    test('a bare row degrades rather than throwing', () {
      final e = RcpaEntry.fromJson({'id': 'x'});
      expect(e.doctorName, 'Doctor');
      expect(e.qtyPerMonth, 0);
      expect(e.chemistName, isNull);
    });
  });

  group('source wire values', () {
    test('map to what the API expects', () {
      expect(RcpaSource.own.wire, 'own');
      expect(RcpaSource.thirdParty.wire, 'third_party');
      expect(RcpaSourceX.fromWire('own'), RcpaSource.own);
      expect(RcpaSourceX.fromWire('third_party'), RcpaSource.thirdParty);
      expect(RcpaSourceX.fromWire('anything else'), RcpaSource.thirdParty);
    });
  });

  group('page and summary', () {
    test('reads the tenant-wide rollup rather than summing the page', () {
      // The single loaded row is 42 Rx; the real total is 1840.
      final p = RcpaPage.empty;
      expect(p.summary.totalRxPerMonth, 0);

      final page = _parsePage(pageJson());
      expect(page.items, hasLength(1));
      expect(page.items.single.qtyPerMonth, 42);
      expect(page.summary.totalRxPerMonth, 1840,
          reason: 'summing the page would have given 42');
      expect(page.summary.doctorsWithCompetitors, 27);
    });

    test('parses the top competitors web shows in the strip', () {
      final page = _parsePage(pageJson());
      expect(page.summary.topCompetitors, hasLength(2));
      expect(page.summary.topCompetitors.first.company, 'Zydus');
      expect(page.summary.topCompetitors.first.rxPerMonth, 640);
    });

    test('reads the paging envelope', () {
      final page = _parsePage(pageJson());
      expect(page.page, 2);
      expect(page.total, 63);
      expect(page.totalPages, 3);
      expect(page.hasMore, isTrue);
    });

    test('a response with no summary degrades to zeros', () {
      final page = _parsePage({'items': [], 'total': 0, 'totalPages': 1});
      expect(page.summary.totalRxPerMonth, 0);
      expect(page.summary.topCompetitors, isEmpty);
    });
  });

  group('Rx thresholds', () {
    test('match web: 30+ danger, 10+ warning, below neutral', () {
      expect(rcpaQtyTone(30), PrBadgeTone.danger);
      expect(rcpaQtyTone(29), PrBadgeTone.warning);
      expect(rcpaQtyTone(10), PrBadgeTone.warning);
      expect(rcpaQtyTone(9), PrBadgeTone.neutral);
      expect(rcpaQtyTone(0), PrBadgeTone.neutral);
    });
  });

  group('filters', () {
    test('counts only the filters that are actually set', () {
      expect(const RcpaFilters().activeCount, 0);
      expect(const RcpaFilters().isActive, isFalse);

      const some = RcpaFilters(doctorId: 'd1', brand: 'Amlo', minRx: 10);
      expect(some.activeCount, 3);
      expect(some.isActive, isTrue);
    });

    test('an empty string is not an active filter', () {
      // The sheet nulls blanks on apply, but a stray '' must not light up the
      // chip or send a useless query param.
      const blank = RcpaFilters(brand: '', company: '', q: '');
      expect(blank.activeCount, 0);
    });

    test('a range counts once whether one or both bounds are set', () {
      expect(const RcpaFilters(minRx: 5).activeCount, 1);
      expect(const RcpaFilters(maxRx: 50).activeCount, 1);
      expect(const RcpaFilters(minRx: 5, maxRx: 50).activeCount, 1);
    });
  });

  group('filters sheet', () {
    Future<RcpaFilters?> runSheet(
      WidgetTester tester, {
      RcpaFilters initial = const RcpaFilters(),
      required Future<void> Function(WidgetTester) interact,
    }) async {
      tester.view.physicalSize = const Size(500, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      RcpaFilters? result;
      await tester.pumpWidget(ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () async {
                    result = await Navigator.of(context).push<RcpaFilters>(
                      MaterialPageRoute(
                        builder: (_) =>
                            Scaffold(body: RcpaFiltersSheet(initial: initial)),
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

    testWidgets('rejects a reversed Rx range instead of silently finding nothing',
        (tester) async {
      // min > max matches no rows, which reads as "no data" rather than a typo.
      final result = await runSheet(tester, interact: (t) async {
        await t.enterText(find.widgetWithText(TextField, 'Min'), '50');
        await t.enterText(find.widgetWithText(TextField, 'Max'), '10');
        await t.pump();
        await t.tap(find.text('Apply'));
        await t.pump();
        expect(find.text('Minimum Rx cannot exceed the maximum.'), findsOneWidget);
      });
      expect(result, isNull, reason: 'the sheet stays open');
    });

    testWidgets('applies a valid range', (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await t.enterText(find.widgetWithText(TextField, 'Min'), '10');
        await t.enterText(find.widgetWithText(TextField, 'Max'), '50');
        await t.pump();
        await t.tap(find.text('Apply'));
      });
      expect(result!.minRx, 10);
      expect(result.maxRx, 50);
    });

    testWidgets('blank text fields come back as null, not empty strings',
        (tester) async {
      final result = await runSheet(tester, interact: (t) async {
        await t.tap(find.text('Apply'));
      });
      expect(result, isNotNull);
      expect(result!.brand, isNull);
      expect(result.company, isNull);
      expect(result.q, isNull);
      expect(result.isActive, isFalse);
    });

    testWidgets('clear all empties every field', (tester) async {
      final result = await runSheet(
        tester,
        initial: const RcpaFilters(
            brand: 'Amlo', company: 'Zydus', q: 'x', minRx: 5, maxRx: 40),
        interact: (t) async {
          await t.tap(find.text('Clear all'));
          await t.pump();
          await t.tap(find.text('Apply'));
        },
      );
      expect(result!.isActive, isFalse);
      expect(result.minRx, isNull);
      expect(result.maxRx, isNull);
    });
  });
}

/// Exercises the same parsing the api layer performs on a list response.
RcpaPage _parsePage(Map<String, dynamic> data) {
  final raw = data['items'];
  return RcpaPage(
    items: raw is List
        ? raw.whereType<Map<String, dynamic>>().map(RcpaEntry.fromJson).toList()
        : const [],
    page: (data['page'] as num?)?.toInt() ?? 1,
    total: (data['total'] as num?)?.toInt() ?? 0,
    totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    summary: RcpaSummary.fromJson(
        (data['summary'] as Map?)?.cast<String, dynamic>() ?? const {}),
  );
}
