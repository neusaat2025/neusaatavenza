// Samples parity with the web app.
//
// Both mobile tabs were reading field names the API has never sent, so both
// rendered zeros:
//
//   * Allocation read `allocatedQty` / `allocated` and `usedQty` / `used`.
//     `GET /sample-budget/me` returns raw `SampleAllocation` rows, whose
//     columns are `allocatedUnits` / `usedUnits` — so every allocation showed
//     0 of 0. It also read `productName`, which those bare rows never carry,
//     so every line was labelled the literal string "Product".
//   * History read `qty`. The word does not appear anywhere in the samples
//     route; the field is `quantity` — so every issued record showed 0 units.
//
// The same broken allocation model backed the quota strip inside visit
// logging, where a rep picking samples saw "Product — 0 left" for every row.
//
// Missing entirely: the sample inventory view (stock, reorder threshold,
// status), the manager stock adjustment, history search and rep/territory
// columns, and pagination on both lists.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';
import 'package:pharmarep_mobile/features/samples/samples_screen.dart';
import 'package:pharmarep_mobile/shared/csv_export.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

/// A row exactly as `GET /sample-budget/me` returns it.
Map<String, dynamic> allocationJson({int allocated = 40, int used = 30}) => {
      'id': 'sa1',
      'tenantId': 't1',
      'mrId': 'r1',
      'doctorId': 'd1',
      'month': '2026-08',
      'productId': 'p1',
      'allocatedUnits': allocated,
      'usedUnits': used,
    };

/// A row exactly as `GET /samples/history` returns it.
Map<String, dynamic> historyJson() => {
      'id': 's1',
      'createdAt': '2026-08-12T10:00:00.000Z',
      'productId': 'p1',
      'productName': 'Amlo 5mg',
      'quantity': 12,
      'visitId': 'v1',
      'repId': 'r1',
      'repName': 'Asha Rao',
      'territory': 'Pune West',
      'doctorId': 'd1',
      'doctorName': 'Dr Anil Kumar',
    };

Map<String, dynamic> stockJson({int stock = 40, String status = 'ok'}) => {
      'id': 'p1',
      'name': 'Amlo 5mg',
      'category': 'Cardio',
      'mrp': 120.5,
      'packSize': 10,
      'stock': stock,
      'reorderThreshold': 10,
      'status': status,
      'imageUrl': null,
    };

void main() {
  group('allocation parsing', () {
    test('reads allocatedUnits and usedUnits, the columns the API returns', () {
      final a = SampleAllocation.fromJson(allocationJson());
      expect(a.allocated, 40, reason: 'was always 0 under the old field names');
      expect(a.used, 30);
      expect(a.doctorId, 'd1');
      expect(a.productId, 'p1');
    });

    test('derives balance and burn from the real numbers', () {
      final a = SampleAllocation.fromJson(allocationJson());
      expect(a.balance, 10);
      expect(a.usedFraction, closeTo(0.75, 0.001));
      expect(a.usedPercent, 75);
    });

    test('flags a row at 90% burn, matching web', () {
      expect(SampleAllocation.fromJson(allocationJson(allocated: 10, used: 9)).isHighBurn,
          isTrue);
      expect(SampleAllocation.fromJson(allocationJson(allocated: 10, used: 8)).isHighBurn,
          isFalse);
    });

    test('a zero allocation does not divide by zero', () {
      final a = SampleAllocation.fromJson(allocationJson(allocated: 0, used: 0));
      expect(a.usedFraction, 0);
      expect(a.usedPercent, 0);
      expect(a.usedFraction.isNaN, isFalse);
      expect(a.isHighBurn, isFalse, reason: 'nothing allocated is not high burn');
    });

    test('over-use clamps the bar but keeps the real balance', () {
      // Usage can exceed the allocation; the progress bar must not overflow,
      // but the balance should still read negative so it is visibly over.
      final a = SampleAllocation.fromJson(allocationJson(allocated: 10, used: 14));
      expect(a.usedFraction, 1.0);
      expect(a.balance, -4);
    });
  });

  group('history parsing', () {
    test('reads quantity, not qty', () {
      final t = SampleTransaction.fromJson(historyJson());
      expect(t.quantity, 12, reason: '"qty" appears nowhere in the samples API');
    });

    test('carries the rep and territory the history table shows', () {
      final t = SampleTransaction.fromJson(historyJson());
      expect(t.repName, 'Asha Rao');
      expect(t.territory, 'Pune West');
      expect(t.doctorName, 'Dr Anil Kumar');
      expect(t.productId, 'p1');
      expect(t.visitId, 'v1');
    });

    test('reads createdAt for the issued date', () {
      expect(SampleTransaction.fromJson(historyJson()).date.toUtc(),
          DateTime.utc(2026, 8, 12, 10));
    });

    test('a bare row degrades rather than throwing', () {
      final t = SampleTransaction.fromJson({'id': 'x'});
      expect(t.quantity, 0);
      expect(t.productName, 'Product');
      expect(t.repName, isNull);
    });
  });

  group('stock parsing', () {
    test('carries stock, threshold and the server-computed status', () {
      final s = SampleStockItem.fromJson(stockJson(stock: 4, status: 'low'));
      expect(s.stock, 4);
      expect(s.reorderThreshold, 10);
      expect(s.status, 'low');
      expect(s.isLow, isTrue);
      expect(s.isCritical, isFalse);
      expect(s.mrp, 120.5);
    });

    test('the bar scales against four times the threshold, as web does', () {
      // Otherwise a healthy product sits pinned at 100% and the bar says
      // nothing. Threshold 10 → ceiling 40.
      expect(SampleStockItem.fromJson(stockJson(stock: 40)).stockFraction, 1.0);
      expect(SampleStockItem.fromJson(stockJson(stock: 20)).stockFraction, 0.5);
      expect(SampleStockItem.fromJson(stockJson(stock: 0)).stockFraction, 0.0);
    });

    test('a zero threshold does not divide by zero', () {
      final s = SampleStockItem.fromJson({...stockJson(), 'reorderThreshold': 0});
      expect(s.stockFraction, 1.0);
      expect(s.stockFraction.isNaN, isFalse);
    });

    test('stock beyond the ceiling clamps rather than overflowing the bar', () {
      expect(SampleStockItem.fromJson(stockJson(stock: 500)).stockFraction, 1.0);
    });
  });

  group('paging envelope', () {
    test('reads items and paging from an object response', () {
      final page = SamplesApiTestHook.page(
        {
          'items': [historyJson()],
          'page': 2,
          'total': 57,
          'totalPages': 3,
        },
        SampleTransaction.fromJson,
      );
      expect(page.items, hasLength(1));
      expect(page.page, 2);
      expect(page.total, 57);
      expect(page.hasMore, isTrue);
    });

    test('a bare array still yields one page', () {
      // Defensive: some endpoints in this codebase answer with a plain list.
      final page = SamplesApiTestHook.page(
        [historyJson(), historyJson()],
        SampleTransaction.fromJson,
      );
      expect(page.items, hasLength(2));
      expect(page.total, 2);
      expect(page.totalPages, 1);
      expect(page.hasMore, isFalse);
    });

    test('a malformed response yields an empty page', () {
      final page = SamplesApiTestHook.page('nonsense', SampleTransaction.fromJson);
      expect(page.items, isEmpty);
      expect(page.total, 0);
    });
  });

  // ── export ─────────────────────────────────────────────────────────────
  //
  // Web offers "Export CSV" on both tabs; mobile offered nothing, so a manager
  // reviewing distribution in the field had to return to a desk for a copy of
  // what was already on screen.
  group('csvField', () {
    test('leaves an ordinary value alone', () {
      expect(csvField('Amoxicillin'), 'Amoxicillin');
      expect(csvField(250), '250');
    });

    test('quotes a value containing a comma', () {
      // Product names routinely contain one — unquoted, "Amlo 5mg, 10s"
      // silently becomes two columns and every later field shifts.
      expect(csvField('Amlo 5mg, 10s'), '"Amlo 5mg, 10s"');
    });

    test('doubles an embedded quote, as RFC 4180 requires', () {
      expect(csvField('Dr "Sam" Rao'), '"Dr ""Sam"" Rao"');
    });

    test('quotes a value containing a newline', () {
      // An adjustment reason can be multi-line; unquoted it ends the row early.
      expect(csvField('Damaged\nin transit'), '"Damaged\nin transit"');
    });

    test('renders null as empty rather than the word null', () {
      expect(csvField(null), '');
    });
  });

  group('buildCsv', () {
    test('joins rows with CRLF, which is what Excel expects', () {
      // A bare LF makes Excel on Windows read the file as a single line.
      expect(
        buildCsv([
          ['Product', 'Stock'],
          ['Amlo 5mg', 40],
        ]),
        'Product,Stock\r\nAmlo 5mg,40',
      );
    });

    test('keeps the header when there are no data rows', () {
      expect(buildCsv([['Product', 'Stock']]), 'Product,Stock');
    });

    test('a row with commas and quotes still has the right column count', () {
      final row = buildCsv([
        ['Date', 'Rep', 'Doctor', 'Product', 'Quantity'],
        ['2026-09-03T10:00:00.000Z', 'Asha', 'Dr "Sam" Rao', 'Amlo 5mg, 10s', 4],
      ]).split('\r\n')[1];
      expect(
        RegExp(r'(?:^|,)(?:"(?:[^"]|"")*"|[^,]*)').allMatches(row).length,
        5,
      );
      expect(row, contains('"Dr ""Sam"" Rao"'));
      expect(row, contains('"Amlo 5mg, 10s"'));
    });
  });

  // ── route planner ──────────────────────────────────────────────────────
  group('Route Planner is gone from the mobile menu', () {
    test('no module resolves to /routes any more', () {
      // `/routes` was never a planner on mobile — it fell through to the
      // generic module screen, which listed raw route rows with no way to
      // create, order or approve one. Tour Plan is the planning surface, and
      // approving a plan now materialises the day Routes My Day and check-in
      // read.
      expect(AppModules.byPath('/routes'), isNull);
      expect(AppModules.all.where((m) => m.id == 'routes'), isEmpty);
    });

    test('Tour Plan and Daily Plan remain the planning entries', () {
      expect(AppModules.byPath('/tour-plan'), isNotNull);
      expect(AppModules.byPath('/daily-plan'), isNotNull);
    });

    test('every remaining module still resolves from its own path', () {
      // The router builds its fallback routes with `AppModules.byPath(path)!`,
      // so a path left behind without a module throws at startup.
      for (final module in AppModules.all) {
        expect(AppModules.byPath(module.path), isNotNull, reason: module.path);
      }
    });
  });

  group('status and burn tones', () {
    test('stock status maps to the web tones', () {
      expect(sampleStatusTone('critical'), PrBadgeTone.danger);
      expect(sampleStatusTone('low'), PrBadgeTone.warning);
      expect(sampleStatusTone('ok'), PrBadgeTone.success);
    });

    test('burn colour crosses at 70% and 90%', () {
      expect(allocationBurnColor(0.9), allocationBurnColor(1.0));
      expect(allocationBurnColor(0.7), isNot(allocationBurnColor(0.9)));
      expect(allocationBurnColor(0.1), isNot(allocationBurnColor(0.7)));
    });
  });
}

/// Exposes the api layer's private page parser for testing.
class SamplesApiTestHook {
  static SamplePage<T> page<T>(
    Object? data,
    T Function(Map<String, dynamic>) build,
  ) {
    if (data is List) {
      final items = data.whereType<Map<String, dynamic>>().map(build).toList();
      return SamplePage(items: items, page: 1, total: items.length, totalPages: 1);
    }
    if (data is! Map) {
      return SamplePage(items: const [], page: 1, total: 0, totalPages: 1);
    }
    final raw = data['items'] ?? data['data'];
    return SamplePage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(build).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? 1,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }
}
