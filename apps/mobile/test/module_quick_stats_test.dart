// Quick-status figures for the generic module screen — tester findings TC15
// and TC17 ("quick status is not displayed").
//
// The strip itself is presentation, but the numbers in it are not: a KPI that
// is quietly wrong is worse than one that is missing, because a rep acts on it.
// These pin the arithmetic, particularly the credit-utilisation rule, which is
// the figure that decides whether another order can be taken today.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';

void main() {
  final stockists = ModulePresentationSpec.forModule(AppModules.byPath('/stockists')!);

  ModuleQuickStat statNamed(String label) =>
      stockists.quickStats.firstWhere((s) => s.label == label);

  Map<String, dynamic> row({
    String city = 'Pune',
    Object? outstanding = 0,
    Object? limit = 0,
  }) =>
      {'city': city, 'outstandingBalance': outstanding, 'creditLimit': limit};

  group('the strip is declared for stockists', () {
    test('carries the four figures web leads with', () {
      expect(
        stockists.quickStats.map((s) => s.label),
        containsAll(<String>['Stockists', 'Cities', 'Outstanding', 'Near limit']),
      );
    });

    test('modules that declare none render no strip', () {
      // Empty is the default: a summary is noise on most directories, so this
      // must stay opt-in rather than appearing everywhere.
      final doctors = ModulePresentationSpec.forModule(AppModules.byPath('/doctors')!);
      expect(doctors.quickStats, isEmpty);
    });
  });

  group('counts', () {
    test('counts the rows it was given', () {
      expect(statNamed('Stockists').compute([row(), row(), row()]).display, '3');
      expect(statNamed('Stockists').compute([]).display, '0');
    });

    test('counts distinct cities, not rows', () {
      final rows = [row(city: 'Pune'), row(city: 'Pune'), row(city: 'Nashik')];
      expect(statNamed('Cities').compute(rows).display, '2');
    });

    test('ignores blank and missing cities rather than counting them as one', () {
      final rows = [row(city: 'Pune'), row(city: ''), row(city: '   '), <String, dynamic>{}];
      expect(statNamed('Cities').compute(rows).display, '1');
    });
  });

  group('outstanding total', () {
    test('sums the balances', () {
      final rows = [row(outstanding: 120000), row(outstanding: 80000)];
      expect(statNamed('Outstanding').compute(rows).display, '₹2.0L');
    });

    test('reads a Prisma Decimal, which arrives as a string', () {
      // Money crosses the wire as a string. Treating it as 0 would report a
      // clean book for a stockist who owes lakhs.
      final rows = [row(outstanding: '150000'), row(outstanding: '50000')];
      expect(statNamed('Outstanding').compute(rows).display, '₹2.0L');
    });

    test('compacts by Indian units, not thousands-separators', () {
      expect(statNamed('Outstanding').compute([row(outstanding: 500)]).display, '₹500');
      expect(statNamed('Outstanding').compute([row(outstanding: 25000)]).display, '₹25K');
      expect(statNamed('Outstanding').compute([row(outstanding: 2500000)]).display, '₹25.0L');
      expect(statNamed('Outstanding').compute([row(outstanding: 30000000)]).display, '₹3.0Cr');
    });

    test('warns whenever anything is owed, and not when the book is clean', () {
      expect(statNamed('Outstanding').compute([row(outstanding: 1)]).warn, isTrue);
      expect(statNamed('Outstanding').compute([row(outstanding: 0)]).warn, isFalse);
      expect(statNamed('Outstanding').compute([]).warn, isFalse);
    });
  });

  group('near credit limit', () {
    test('counts stockists at or above 80% utilisation', () {
      final rows = [
        row(outstanding: 80000, limit: 100000),   // exactly 80% — counts
        row(outstanding: 95000, limit: 100000),   // over — counts
        row(outstanding: 40000, limit: 100000),   // under — does not
      ];
      expect(statNamed('Near limit').compute(rows).display, '2');
    });

    test('skips a stockist with no credit limit instead of dividing by zero', () {
      // A zero limit is "no credit terms recorded", not "infinitely utilised".
      // Dividing would yield Infinity, which is >= 0.8 and would flag every
      // such stockist as at-risk.
      final rows = [row(outstanding: 50000, limit: 0), row(outstanding: 50000)];
      expect(statNamed('Near limit').compute(rows).display, '0');
    });

    test('warns only when at least one stockist is near the line', () {
      expect(statNamed('Near limit').compute([row(outstanding: 90000, limit: 100000)]).warn, isTrue);
      expect(statNamed('Near limit').compute([row(outstanding: 10000, limit: 100000)]).warn, isFalse);
    });

    test('handles string money on both sides of the ratio', () {
      final rows = [row(outstanding: '90000', limit: '100000')];
      expect(statNamed('Near limit').compute(rows).display, '1');
    });
  });

  group('robustness', () {
    test('a malformed row does not take the whole strip down', () {
      // Rows come straight from the API; one unexpected shape must not throw
      // inside a build.
      final rows = <Map<String, dynamic>>[
        {'outstandingBalance': 'not-a-number', 'creditLimit': null, 'city': 42},
      ];
      for (final stat in stockists.quickStats) {
        expect(() => stat.compute(rows), returnsNormally, reason: stat.label);
      }
    });
  });

  group('city filter — the rest of TC15', () {
    test('stockists declare city as their filter key', () {
      expect(stockists.filterKey, 'city');
    });

    test('modules without one declare nothing, so no chip row appears', () {
      final doctors = ModulePresentationSpec.forModule(AppModules.byPath('/doctors')!);
      expect(doctors.filterKey, isNull);
    });

    test('the key names a real field on the stockist record', () {
      // A filter key that does not exist on the row would produce an empty
      // option list and a chip row that never appears — failing silently.
      expect(stockists.detailKeys, contains('city'));
    });
  });

  group('date range presets — TC21', () {
    // `now` is pinned: a boundary test against DateTime.now() passes or fails
    // depending on the hour it runs at.
    final now = DateTime(2026, 8, 12, 14, 30);
    String iso(DateTime d) => d.toIso8601String();

    test('reports declare their timestamp key', () {
      final reports = ModulePresentationSpec.forModule(AppModules.byPath('/reports')!);
      expect(reports.dateFilterKey, 'createdAt');
      expect(reports.detailKeys, contains('createdAt'),
          reason: 'the key must name a field the record actually carries');
    });

    test('"All" keeps everything, including undated rows', () {
      expect(ModuleDateRange.all.includes(iso(DateTime(2001, 1, 1))), isTrue);
      expect(ModuleDateRange.all.includes(null), isTrue);
    });

    test('"Today" is the calendar day, not the last 24 hours', () {
      // 08:00 this morning is "today" even though it is more than 24h before
      // a 14:30 run would place the cutoff.
      expect(ModuleDateRange.today.includes(iso(DateTime(2026, 8, 12, 8)), now: now), isTrue);
      expect(ModuleDateRange.today.includes(iso(DateTime(2026, 8, 11, 23, 59)), now: now), isFalse);
    });

    test('"7 days" includes today and the six days before it', () {
      expect(ModuleDateRange.week.includes(iso(DateTime(2026, 8, 6)), now: now), isTrue);
      expect(ModuleDateRange.week.includes(iso(DateTime(2026, 8, 5, 23, 59)), now: now), isFalse);
    });

    test('"30 days" spans a month boundary correctly', () {
      expect(ModuleDateRange.month.includes(iso(DateTime(2026, 7, 14)), now: now), isTrue);
      expect(ModuleDateRange.month.includes(iso(DateTime(2026, 7, 13, 23, 59)), now: now), isFalse);
    });

    test('keeps a row whose timestamp cannot be parsed', () {
      // Dropping it would make records vanish with no explanation — worse than
      // showing one that may be out of range.
      expect(ModuleDateRange.today.includes('not-a-date', now: now), isTrue);
      expect(ModuleDateRange.today.includes(null, now: now), isTrue);
      expect(ModuleDateRange.week.includes('', now: now), isTrue);
    });

    test('a future timestamp is never excluded by a lower bound', () {
      expect(ModuleDateRange.today.includes(iso(DateTime(2026, 12, 1)), now: now), isTrue);
    });
  });
}
