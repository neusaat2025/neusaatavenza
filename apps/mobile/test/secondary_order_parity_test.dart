// Secondary orders (POB) could not work at all on mobile. Three independent
// wire-contract bugs, each verified against apps/api/src/routes/secondary-orders.ts:
//
//   1. Lines were sent as `qty`; `ItemInput` requires `quantity`, so every
//      create was rejected by Zod.
//   2. Lines were read back as `qty` too, so saved orders showed 0 units and a
//      ₹0 total.
//   3. `PobOrder.fromJson` did `j['chemistId'] as String`, but the endpoint
//      returns a nested `chemist` object and no top-level chemistId — a null
//      cast that threw for every real record, so the list never loaded.
//
// These pin the shapes so none of them can come back.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/pob_api.dart';

void main() {
  /// A row shaped exactly like `orderRow` in the API.
  Map<String, dynamic> apiOrder({String status = 'draft'}) => {
        'id': 'so1',
        'orderDate': '2026-02-10T00:00:00.000Z',
        'deliveryDate': '2026-02-14T00:00:00.000Z',
        'status': status,
        'invoiceNo': 'INV-88',
        'notes': 'leave at counter',
        'cancelReason': null,
        'totalValue': 1275.0,
        'totalGst': 153.0,
        'schemeId': 'sch1',
        'schemeVersion': 2,
        'scheme': {'id': 'sch1', 'name': 'Monsoon 5%', 'type': 'flat_discount'},
        'schemeBenefit': {'payableSavings': 21.25, 'freeGoodsValue': 85.0, 'totalBenefit': 106.25, 'lines': []},
        'repId': 'u1',
        'repName': 'Asha Rao',
        'chemist': {'id': 'c1', 'name': 'Apollo Pharmacy', 'city': 'Pune', 'tier': 'A'},
        'stockist': {'id': 'st1', 'name': 'Sharma Agencies', 'city': 'Pune'},
        'items': [
          {
            'id': 'i1',
            'quantity': 10,
            'freeQty': 2,
            'ptr': 42.5,
            'discount': 5.0,
            'schemeDiscount': 5.0,
            'gstPercent': 12.0,
            'cgst': 22.95,
            'sgst': 22.95,
            'product': {'id': 'p1', 'name': 'Amoxil 500', 'category': 'Antibiotic'},
          },
        ],
        'createdAt': '2026-02-09T10:00:00.000Z',
      };

  group('reading an order back from the API', () {
    test('does not throw on the real response shape', () {
      // `j['chemistId'] as String` on a payload that only has a nested
      // `chemist` threw a null cast, which surfaced as "Failed to load".
      expect(() => PobOrder.fromJson(apiOrder()), returnsNormally);
    });

    test('resolves the chemist from the nested object', () {
      final order = PobOrder.fromJson(apiOrder());
      expect(order.chemistId, 'c1');
      expect(order.chemistName, 'Apollo Pharmacy');
      expect(order.chemistCity, 'Pune');
      expect(order.chemistTier, 'A');
    });

    test('reads line quantities, which used to all parse as zero', () {
      final item = PobOrder.fromJson(apiOrder()).items.single;
      expect(item.quantity, 10, reason: 'the wire field is `quantity`, not `qty`');
      expect(item.freeQty, 2);
      expect(item.ptr, 42.5);
      expect(item.productId, 'p1', reason: 'read from the nested product');
      expect(item.productName, 'Amoxil 500');
    });

    test('uses the order date, not the creation timestamp', () {
      // `date` was never a field on this endpoint, so this silently fell back
      // to createdAt and showed the wrong day.
      expect(PobOrder.fromJson(apiOrder()).orderDate.toUtc().day, 10);
    });

    test('carries the workflow fields the detail view shows', () {
      final order = PobOrder.fromJson(apiOrder(status: 'invoiced'));
      expect(order.status, 'invoiced');
      expect(order.invoiceNo, 'INV-88');
      expect(order.stockistName, 'Sharma Agencies');
      expect(order.schemeName, 'Monsoon 5%');
      expect(order.repName, 'Asha Rao');
      expect(order.deliveryDate, isNotNull);
    });

    test('carries applied scheme version and benefit values', () {
      final order = PobOrder.fromJson(apiOrder());
      expect(order.schemeVersion, 2);
      expect(order.schemePayableSavings, 21.25);
      expect(order.schemeFreeGoodsValue, 85);
    });

    test('prefers the server total over re-deriving it', () {
      // The server applies scheme discounts the client cannot recompute.
      expect(PobOrder.fromJson(apiOrder()).total, 1275.0);
      expect(PobOrder.fromJson(apiOrder()).totalGst, 153.0);
    });

    test('only a draft is editable, matching the API guard', () {
      expect(PobOrder.fromJson(apiOrder()).isDraft, isTrue);
      expect(PobOrder.fromJson(apiOrder(status: 'booked')).isDraft, isFalse);
    });
  });

  group('sending a line to the API', () {
    const line = PobLineItem(
      productId: 'p1',
      productName: 'Amoxil 500',
      quantity: 4,
      ptr: 42.5,
      discount: 5,
      freeQty: 1,
    );

    test('uses the key ItemInput requires', () {
      final json = line.toJson();
      expect(json['quantity'], 4);
      expect(json.containsKey('qty'), isFalse,
          reason: 'sending `qty` failed Zod on every create');
    });

    test('includes free quantity, which was previously dropped', () {
      expect(line.toJson()['freeQty'], 1);
    });

    test('omits the server-computed fields', () {
      // schemeDiscount and the GST columns are derived server-side; echoing
      // them back is not part of ItemInput.
      final json = line.toJson();
      expect(json.containsKey('schemeDiscount'), isFalse);
      expect(json.containsKey('cgst'), isFalse);
      expect(json.containsKey('gstPercent'), isFalse);
    });

    test('line total applies scheme discount on top of the manual one', () {
      const discounted = PobLineItem(
        productId: 'p1', productName: 'x', quantity: 10, ptr: 100,
        discount: 5, schemeDiscount: 5,
      );
      // Matches the API: quantity * ptr * (1 - (discount + schemeDiscount)/100)
      expect(discounted.lineTotal, closeTo(900, 0.001));
    });
  });

  group('workflow', () {
    test('every tab status is one the API can return', () {
      // The screen offered four tabs, so most of the workflow was invisible.
      expect(pobStatuses, containsAll(<String>[
        'draft', 'submitted', 'booked', 'invoiced', 'billed',
        'dispatched', 'in_transit', 'delivered', 'returned', 'cancelled',
      ]));
    });

    test('each forward move is permitted by the API status machine', () {
      // Mirrors STATUS_MACHINE in secondary-orders.ts.
      const allowed = <String, List<String>>{
        'draft': ['submitted', 'booked', 'cancelled'],
        'submitted': ['booked', 'cancelled'],
        'booked': ['invoiced', 'billed', 'cancelled'],
        'invoiced': ['billed', 'dispatched', 'cancelled'],
        'dispatched': ['in_transit', 'delivered', 'returned'],
      };
      pobNextStatus.forEach((from, to) {
        expect(allowed[from], contains(to),
            reason: '$from -> $to would be refused with a 422');
      });
    });

    test('terminal states offer no next move', () {
      for (final status in ['delivered', 'returned', 'cancelled']) {
        expect(pobNextStatus[status], isNull);
      }
    });

    test('cancel is offered only where web offers it', () {
      expect(pobCancellable, ['draft', 'booked', 'invoiced']);
      expect(pobCancellable, isNot(contains('delivered')));
    });
  });
}
