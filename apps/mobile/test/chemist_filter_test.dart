// Chemist list filtering — tester finding TC14.
//
// "Filters like status, cities, stockist are not available, only tiers are
// available."
//
// They were right, and there was a second defect underneath. `GET /chemists`
// has always accepted `q`, `city`, `territory`, `stockistId`, `tier` and
// `isActive`, but the mobile client's `list()` only ever sent `q`, `tier` and
// `limit`. The screen made up the difference by filtering the fetched list in
// Dart — over a `limit`-capped response, which silently hides every match past
// the cap. Adding the missing controls without moving the work to the server
// would have shipped filters that quietly lie on a large territory.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/chemists_api.dart';

void main() {
  group('ChemistFilter is a safe family key', () {
    test('equal filters are equal, so the screen does not refetch per frame', () {
      // Riverpod keys `.family` providers by value. Without `==`/`hashCode`
      // every rebuild constructs a fresh key, which Riverpod treats as a new
      // provider — an unbounded refetch loop on every frame.
      // Deliberately built through copyWith rather than as two `const`
      // literals: Dart canonicalises identical const instances to the same
      // object, so a const-to-const comparison passes even when `==` and
      // `hashCode` are broken. These are two distinct instances.
      final a = const ChemistFilter().copyWith(query: 'apollo', city: 'Pune', stockistId: 's1');
      final b = const ChemistFilter().copyWith(query: 'apollo', city: 'Pune', stockistId: 's1');
      expect(identical(a, b), isFalse, reason: 'the test would prove nothing otherwise');
      expect(a, equals(b));
      expect(a.hashCode, equals(b.hashCode));
    });

    test('a change in any dimension produces a different key', () {
      const base = ChemistFilter();
      expect(base, isNot(equals(base.copyWith(query: 'x'))));
      expect(base, isNot(equals(base.copyWith(city: 'Pune'))));
      expect(base, isNot(equals(base.copyWith(stockistId: 's1'))));
      expect(base, isNot(equals(base.copyWith(isActive: false))));
    });
  });

  group('defaults', () {
    test('lists active chemists, matching the API default', () {
      expect(const ChemistFilter().isActive, isTrue);
      expect(const ChemistFilter().isNarrowed, isFalse);
    });

    test('an inactive filter counts as narrowing, so the badge shows', () {
      // Otherwise a rep looking at closed shops sees no indication of why the
      // list looks wrong.
      expect(const ChemistFilter(isActive: false).isNarrowed, isTrue);
    });
  });

  group('copyWith', () {
    test('clears a dimension rather than treating null as "leave alone"', () {
      // `copyWith(city: null)` cannot mean "remove the city": null is also what
      // an unset argument looks like. The explicit clear flag is the only way
      // to express "All cities" — without it, a filter could never be undone.
      const filter = ChemistFilter(city: 'Pune', stockistId: 's1');
      expect(filter.copyWith(city: null).city, 'Pune');
      expect(filter.copyWith(clearCity: true).city, isNull);
      expect(filter.copyWith(clearCity: true).stockistId, 's1',
          reason: 'clearing one dimension must not disturb another');
      expect(filter.copyWith(clearStockist: true).stockistId, isNull);
    });

    test('keeps every other dimension untouched', () {
      const filter = ChemistFilter(query: 'apollo', city: 'Pune', stockistId: 's1', isActive: false);
      final next = filter.copyWith(query: 'medi');
      expect(next.city, 'Pune');
      expect(next.stockistId, 's1');
      expect(next.isActive, isFalse);
    });
  });

  group('active filter count', () {
    // Mirrors what the badge on the filter button shows.
    int count(ChemistFilter f) =>
        (f.city != null ? 1 : 0) + (f.stockistId != null ? 1 : 0) + (!f.isActive ? 1 : 0);

    test('the search term is not counted as a filter', () {
      // Search has its own visible input; counting it would double-report.
      expect(count(const ChemistFilter(query: 'apollo')), 0);
    });

    test('counts each narrowing dimension once', () {
      expect(count(const ChemistFilter(city: 'Pune')), 1);
      expect(count(const ChemistFilter(city: 'Pune', stockistId: 's1')), 2);
      expect(count(const ChemistFilter(city: 'Pune', stockistId: 's1', isActive: false)), 3);
    });
  });

  group('detail payload — the half of TC14 about View Details', () {
    // `GET /chemists/:id` has always returned the last ten secondary orders and
    // the shop's stock on hand. The mobile model parsed neither key, so both
    // were decoded off the wire and dropped on the floor every time a rep
    // opened a chemist. Nothing failed; the sections were simply never there.
    Map<String, dynamic> detailJson() => {
          'id': 'c1',
          'name': 'Apollo Pharmacy',
          'tier': 'A',
          'recentOrders': [
            {
              'id': 'o1',
              'orderDate': '2026-08-01T00:00:00.000Z',
              'status': 'delivered',
              'totalValue': 12500.5,
              'repName': 'Anita Sharma',
            },
          ],
          'inventory': [
            {
              'productId': 'p1',
              'productName': 'Amoxycillin 500mg',
              'category': 'Antibiotic',
              'quantity': 24,
              'updatedAt': '2026-08-10T00:00:00.000Z',
            },
            {'productId': 'p2', 'productName': 'Paracetamol', 'quantity': 0},
          ],
        };

    test('reads recent orders', () {
      final chemist = Chemist.fromJson(detailJson());
      expect(chemist.recentOrders, hasLength(1));
      final order = chemist.recentOrders.single;
      expect(order.totalValue, 12500.5);
      expect(order.repName, 'Anita Sharma');
      expect(order.orderDate, isNotNull);
    });

    test('reads stock on hand from `inventory`, which is what the API calls it', () {
      // The key mismatch is the whole trap: the endpoint says `inventory`, the
      // screen says "Stock on hand".
      final chemist = Chemist.fromJson(detailJson());
      expect(chemist.stockOnHand, hasLength(2));
      expect(chemist.stockOnHand.first.productName, 'Amoxycillin 500mg');
      expect(chemist.stockOnHand.first.quantity, 24);
    });

    test('flags a zero quantity as a stockout', () {
      final chemist = Chemist.fromJson(detailJson());
      expect(chemist.stockOnHand.first.isStockout, isFalse);
      expect(chemist.stockOnHand.last.isStockout, isTrue);
    });

    test('a list row carries neither, and that is not an error', () {
      // The list endpoint does not include them, so the sheet has to fetch the
      // detail rather than reuse the row it was opened with.
      final row = Chemist.fromJson({'id': 'c1', 'name': 'Apollo', 'tier': 'B'});
      expect(row.recentOrders, isEmpty);
      expect(row.stockOnHand, isEmpty);
    });

    test('survives malformed rows rather than throwing mid-list', () {
      final chemist = Chemist.fromJson({
        'id': 'c1', 'name': 'Apollo', 'tier': 'B',
        'recentOrders': ['not-an-object', {'id': 'o1', 'status': 'draft'}],
        'inventory': null,
      });
      expect(chemist.recentOrders, hasLength(1));
      expect(chemist.recentOrders.single.totalValue, 0);
      expect(chemist.stockOnHand, isEmpty);
    });
  });
}
