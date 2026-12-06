// Booking a secondary order from mobile — tester finding TC16.
//
// "While add New Order — add product — apply schema is not available." Mobile
// had no secondary-order creation at all.
//
// The load-bearing decision here is what the client does *not* do. The server
// applies the scheme: `POST /secondary-orders` reads the scheme's own
// conditions, derives `schemeDiscount` and `freeQty`, and splits GST from each
// product's `gstPercent`. So the client sends `schemeId` plus raw lines and
// nothing else. Recomputing any of that on the phone would duplicate a business
// rule that can change without the app — and would disagree with the order the
// rep had just created, which is the worst possible way to be wrong about money.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/secondary_orders_api.dart';

void main() {
  const line = SecondaryOrderLine(
    productId: 'p1',
    productName: 'Amoxycillin 500mg',
    quantity: 10,
    ptr: 100,
    discount: 10,
    freeQty: 2,
  );

  group('what a line sends to the server', () {
    test('only the fields the API accepts', () {
      // `ItemInput` on the server is exactly these five. Anything extra is
      // silently dropped by Zod, which hides a client that thinks it is in
      // control of pricing.
      expect(line.toJson().keys.toSet(),
          {'productId', 'quantity', 'ptr', 'discount', 'freeQty'});
    });

    test('never a scheme discount or a GST split', () {
      // The two things the server derives. If these ever appear here, the
      // client has started competing with the pricing engine.
      final json = line.toJson();
      expect(json.containsKey('schemeDiscount'), isFalse);
      expect(json.containsKey('gstPercent'), isFalse);
      expect(json.containsKey('cgst'), isFalse);
      expect(json.containsKey('sgst'), isFalse);
      expect(json.containsKey('totalValue'), isFalse);
    });

    test('carries the display name only in memory', () {
      // `productName` exists so the sheet can render a line without a second
      // lookup; the API resolves the product from its id.
      expect(line.toJson().containsKey('productName'), isFalse);
      expect(line.productName, 'Amoxycillin 500mg');
    });
  });

  group('indicative subtotal', () {
    test('applies the manual discount only', () {
      // 10 x 100, less 10% = 900. The scheme is not in this number, which is
      // why the sheet labels it "before scheme and GST".
      expect(line.subtotal, 900);
    });

    test('is the raw line value when nothing is discounted', () {
      const plain = SecondaryOrderLine(
          productId: 'p1', productName: 'X', quantity: 3, ptr: 250);
      expect(plain.subtotal, 750);
    });

    test('ignores free quantity, which is given away rather than sold', () {
      const withFree = SecondaryOrderLine(
          productId: 'p1', productName: 'X', quantity: 10, ptr: 100, freeQty: 5);
      expect(withFree.subtotal, 1000);
    });

    test('a full discount produces zero, not a negative line', () {
      const free = SecondaryOrderLine(
          productId: 'p1', productName: 'X', quantity: 4, ptr: 50, discount: 100);
      expect(free.subtotal, 0);
    });
  });

  group('copyWith', () {
    test('changes one field and leaves the rest', () {
      final edited = line.copyWith(quantity: 20);
      expect(edited.quantity, 20);
      expect(edited.ptr, 100);
      expect(edited.discount, 10);
      expect(edited.freeQty, 2);
      expect(edited.productName, 'Amoxycillin 500mg');
    });
  });

  group('create() guards before the network', () {
    test('refuses an empty order with a message, not a 400', () async {
      // The API rejects `items: []` with a Zod error the rep cannot read.
      // Saying so here costs no round trip.
      final api = SecondaryOrdersApi(_NeverCalledDio());
      expect(
        () => api.create(chemistId: 'c1', lines: const []),
        throwsA(isA<SecondaryOrderError>()),
      );
    });
  });
}

/// Fails loudly if the client tries to make a request it should have stopped.
class _NeverCalledDio implements Dio {
  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw StateError('No HTTP call should be made for an invalid order');
}
