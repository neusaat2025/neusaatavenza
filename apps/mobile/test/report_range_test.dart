// Report date ranges — tester finding TC21, "date wise filters are not
// available".
//
// Mobile Reports showed only the download audit log, with no way to generate a
// report and no date control at all. The presets here resolve to concrete
// `from`/`to` dates sent to `GET /reports/download` — the same endpoint web
// uses.
//
// Boundaries are the whole risk. A report that quietly starts a day late is not
// obviously wrong on screen; it is wrong in the workbook someone forwards to
// their director. `resolve` takes the current day as an argument precisely so
// these can be pinned rather than depending on the hour the suite runs.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/reports_api.dart';
import 'package:pharmarep_mobile/features/reports/generate_report_sheet.dart';

void main() {
  // Mid-month, mid-afternoon, in a month long enough to catch off-by-ones.
  final today = DateTime(2026, 8, 13, 15, 42);

  ({DateTime from, DateTime to}) window(ReportRange range) {
    final resolved = range.resolve(today);
    expect(resolved, isNotNull, reason: '$range should resolve without user input');
    return (from: resolved!.$1, to: resolved.$2);
  }

  group('presets', () {
    test('This month runs from the 1st to today', () {
      final w = window(ReportRange.thisMonth);
      expect(w.from, DateTime(2026, 8, 1));
      expect(w.to, DateTime(2026, 8, 13));
    });

    test('Last month is the whole previous month, not 30 days back', () {
      // July has 31 days; the end must be the 31st, not the 30th, and not a
      // date in August.
      final w = window(ReportRange.lastMonth);
      expect(w.from, DateTime(2026, 7, 1));
      expect(w.to, DateTime(2026, 7, 31));
    });

    test('Last 7 days includes today and the six before it', () {
      final w = window(ReportRange.last7);
      expect(w.from, DateTime(2026, 8, 7));
      expect(w.to, DateTime(2026, 8, 13));
      expect(w.to.difference(w.from).inDays, 6);
    });

    test('Last 30 days spans a month boundary', () {
      final w = window(ReportRange.last30);
      expect(w.from, DateTime(2026, 7, 15));
      expect(w.to, DateTime(2026, 8, 13));
    });

    test('every preset drops the time of day', () {
      // A `from` carrying 15:42 would exclude everything that happened earlier
      // on its own first day.
      for (final range in ReportRange.values) {
        final resolved = range.resolve(today);
        if (resolved == null) continue;
        for (final date in [resolved.$1, resolved.$2]) {
          expect(date.hour, 0, reason: '$range');
          expect(date.minute, 0, reason: '$range');
        }
      }
    });

    test('no preset ever ends after today', () {
      for (final range in ReportRange.values) {
        final resolved = range.resolve(today);
        if (resolved == null) continue;
        expect(resolved.$2.isAfter(DateTime(2026, 8, 13)), isFalse, reason: '$range');
      }
    });

    test('Custom resolves to nothing until the rep picks dates', () {
      expect(ReportRange.custom.resolve(today), isNull);
    });
  });

  group('month-boundary edges', () {
    test('on the 1st, This month is a single day', () {
      final w = ReportRange.thisMonth.resolve(DateTime(2026, 8, 1, 9))!;
      expect(w.$1, DateTime(2026, 8, 1));
      expect(w.$2, DateTime(2026, 8, 1));
    });

    test('in January, Last month rolls back a year', () {
      // `DateTime(2026, 0)` is December 2025 — the arithmetic has to survive
      // the wrap rather than produce month zero.
      final w = ReportRange.lastMonth.resolve(DateTime(2026, 1, 10))!;
      expect(w.$1, DateTime(2025, 12, 1));
      expect(w.$2, DateTime(2025, 12, 31));
    });

    test('after a 29-day February, Last month ends on the 29th', () {
      final w = ReportRange.lastMonth.resolve(DateTime(2028, 3, 5))!;
      expect(w.$1, DateTime(2028, 2, 1));
      expect(w.$2, DateTime(2028, 2, 29), reason: '2028 is a leap year');
    });
  });

  // The `ReportType` enum these tests used to pin is gone, and deliberately so.
  // It was a hand-written copy of the server's five report ids, duplicated again
  // in the web client — three lists in three languages, which is why the
  // catalogue never grew past five. `GET /reports/catalogue` is the contract
  // now, so there is no local list left to drift.
  //
  // What replaces the old assertion is the parsing of that contract: a report
  // the client cannot read is as broken as one it names wrongly.
  group('reading the catalogue', () {
    ReportEntry entry(Map<String, dynamic> overrides) => ReportEntry.fromJson({
          'id': 'dcr_statement',
          'name': 'DCR Statement',
          'description': 'The day-wise call report.',
          'category': 'activity',
          'categoryLabel': 'Daily Activity & Calls',
          'keywords': ['DCR', 'daily call report'],
          'formats': ['xlsx', 'pdf'],
          'defaultFormat': 'pdf',
          'filters': ['month', 'reps'],
          'heavy': false,
          ...overrides,
        });

    test('reads what the sheet needs to render itself', () {
      final r = entry(const {});

      expect(r.id, 'dcr_statement');
      expect(r.formats, [ReportFormat.xlsx, ReportFormat.pdf]);
      expect(r.defaultFormat, ReportFormat.pdf);
      expect(r.filters, contains('month'));
    });

    test('survives a report that omits the optional fields', () {
      // A server on an older build, or a report with no filters at all: the
      // screen must still list it rather than throwing and blanking the page.
      final r = ReportEntry.fromJson({'id': 'x', 'name': 'X'});

      expect(r.formats, [ReportFormat.xlsx]);
      expect(r.filters, isEmpty);
      expect(r.heavy, isFalse);
    });

    test('an unknown format falls back to Excel rather than throwing', () {
      final r = entry(const {'formats': ['xlsx', 'ods']});

      expect(r.formats, [ReportFormat.xlsx, ReportFormat.xlsx]);
    });
  });

  group('finding a report', () {
    ReportEntry entry() => ReportEntry.fromJson({
          'id': 'expense_statement',
          'name': 'TA/DA Expense Statement',
          'description': 'Travel and daily allowance for the period.',
          'keywords': ['TA DA', 'TADA', 'claim'],
        });

    test('matches on the abbreviation a rep actually types', () {
      // The reason keywords exist at all: nobody searches for the formal name.
      expect(entry().matches('TA DA'), isTrue);
      expect(entry().matches('tada'), isTrue);
    });

    test('matches on the name and the description too', () {
      expect(entry().matches('expense'), isTrue);
      expect(entry().matches('allowance'), isTrue);
    });

    test('is case and whitespace insensitive', () {
      expect(entry().matches('  CLAIM '), isTrue);
    });

    test('an empty query matches everything', () {
      expect(entry().matches(''), isTrue);
      expect(entry().matches('   '), isTrue);
    });

    test('does not match an unrelated term', () {
      expect(entry().matches('rcpa'), isFalse);
    });
  });
}
