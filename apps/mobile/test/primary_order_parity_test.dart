// Primary orders had no create/edit/status/payment UI on mobile at all — the
// module fell through to the generic read-only screen. These tests pin the
// wire contract and the workflow rules against apps/api/src/routes/orders.ts
// and apps/web/app/(app)/orders/page.tsx, the same way secondary_order_parity_test.dart
// does for POB.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/orders_api.dart';

void main() {
  Map<String, dynamic> apiOrder({String status = 'draft'}) => {
        'id': 'o1',
        'orderNumber': 'MG26090001',
        'version': 4,
        'orderDate': '2026-02-10T00:00:00.000Z',
        'deliveryDate': '2026-02-14T00:00:00.000Z',
        'status': status,
        'invoiceNo': 'INV-2026-001',
        'notes': 'deliver by noon',
        'cancelReason': null,
        'totalValue': 10000.0,
        'taxableValue': 10000.0,
        'totalGst': 1200.0,
        'totalValueWithGst': 11200.0,
        'paidAmount': 5000.0,
        'paymentMode': 'upi',
        'paymentDate': '2026-02-11T00:00:00.000Z',
        'paymentRef': 'UPI123456',
        'repId': 'u1',
        'repName': 'Asha Rao',
        'schemeId': 'diwali',
        'schemeVersion': 3,
        'scheme': {'id': 'diwali', 'name': 'Diwali', 'version': 3},
        'schemeBenefit': {
          'payableSavings': 448.0,
          'freeGoodsValue': 0.0,
          'totalBenefit': 448.0,
          'lines': []
        },
        'approvalStatus': 'pending',
        'fulfilmentStatus': 'not_ready',
        'workflow': {
          'phase': 'approval',
          'stage': 'manager',
          'holder': {'name': 'K Manager'},
        },
        'allowedActions': ['request_cancellation'],
        'stockist': {'id': 'st1', 'name': 'Sharma Agencies', 'city': 'Pune'},
        'items': [
          {
            'id': 'i1',
            'quantity': 20,
            'unitPrice': 500.0,
            'discount': 5.0,
            'freeQty': 2,
            'pts': 500.0,
            'gstPercent': 12.0,
            'cgst': 570.0,
            'sgst': 570.0,
            'product': {
              'id': 'p1',
              'name': 'Amoxil 500',
              'category': 'Antibiotic'
            },
          },
        ],
        'createdAt': '2026-02-09T10:00:00.000Z',
      };

  group('reading an order back from the API', () {
    test('does not throw on the real response shape', () {
      expect(() => Order.fromJson(apiOrder()), returnsNormally);
    });

    test('resolves the stockist from the nested object', () {
      final order = Order.fromJson(apiOrder());
      expect(order.stockistId, 'st1');
      expect(order.stockistName, 'Sharma Agencies');
      expect(order.stockistCity, 'Pune');
    });

    test(
        'uses the business number and server workflow instead of guessing from status',
        () {
      final order = Order.fromJson(apiOrder(status: 'confirmed'));
      expect(order.orderNumber, 'MG26090001');
      expect(order.version, 4);
      expect(order.workflowLabel, 'Waiting for order confirmation approval');
      expect(order.workflowHolderName, 'K Manager');
      expect(order.allowedActions, contains('request_cancellation'));
    });

    test('reads line quantities and pricing', () {
      final item = Order.fromJson(apiOrder()).items.single;
      expect(item.quantity, 20);
      expect(item.unitPrice, 500.0);
      expect(item.discount, 5.0);
      expect(item.freeQty, 2);
      expect(item.productId, 'p1');
      expect(item.productName, 'Amoxil 500');
      expect(item.productCategory, 'Antibiotic');
    });

    test('grand total prefers totalValueWithGst over the pre-GST value', () {
      // Matches web: `order.totalValueWithGst ?? order.totalValue`.
      expect(Order.fromJson(apiOrder()).grandTotal, 11200.0);
    });

    test('outstanding is grand total minus paid, never negative', () {
      final order = Order.fromJson(apiOrder());
      expect(order.outstanding, 6200.0);
      final overpaid = Order.fromJson({...apiOrder(), 'paidAmount': 99999.0});
      expect(overpaid.outstanding, 0);
    });

    test('carries the payment method and reference for the drawer', () {
      final order = Order.fromJson(apiOrder());
      expect(order.paymentMode, PaymentMode.upi);
      expect(order.paymentRef, 'UPI123456');
      expect(order.paymentDate, isNotNull);
    });

    test('carries the immutable applied-scheme savings for order detail', () {
      final order = Order.fromJson(apiOrder());
      expect(order.schemeName, 'Diwali');
      expect(order.schemeVersion, 3);
      expect(order.schemePayableSavings, 448);
    });

    test('falls back to summing lines when there is no server total', () {
      // A freshly-built draft that hasn't round-tripped yet.
      final json = apiOrder();
      json.remove('totalValue');
      json.remove('totalValueWithGst');
      final order = Order.fromJson(json);
      // 20 * 500 * (1 - 5/100) = 9500
      expect(order.totalValue, closeTo(9500, 0.01));
      expect(order.grandTotal, closeTo(9500, 0.01));
    });
  });

  group('derived payment status', () {
    test('unpaid, partial and paid match the API\'s own thresholds', () {
      // derivePaymentStatus in orders.ts: paid <= 0 -> unpaid;
      // paid >= total - 0.01 -> paid; else partial.
      expect(Order.fromJson({...apiOrder(), 'paidAmount': 0.0}).paymentStatus,
          PaymentStatus.unpaid);
      expect(
          Order.fromJson({...apiOrder(), 'paidAmount': 5000.0}).paymentStatus,
          PaymentStatus.partial);
      expect(
          Order.fromJson({...apiOrder(), 'paidAmount': 11200.0}).paymentStatus,
          PaymentStatus.paid);
      // Within the 1-paisa tolerance the API itself uses.
      expect(
          Order.fromJson({...apiOrder(), 'paidAmount': 11199.999})
              .paymentStatus,
          PaymentStatus.paid);
    });
  });

  group('draft-only actions', () {
    test('only a draft can be edited or deleted', () {
      expect(Order.fromJson(apiOrder(status: 'draft')).isDraft, isTrue);
      for (final status in [
        'confirmed',
        'dispatched',
        'delivered',
        'cancelled'
      ]) {
        expect(Order.fromJson(apiOrder(status: status)).isDraft, isFalse);
      }
    });

    test('delivered and cancelled orders cannot be cancelled again', () {
      expect(Order.fromJson(apiOrder(status: 'draft')).isCancellable, isTrue);
      expect(
          Order.fromJson(apiOrder(status: 'dispatched')).isCancellable, isTrue);
      expect(
          Order.fromJson(apiOrder(status: 'delivered')).isCancellable, isFalse);
      expect(
          Order.fromJson(apiOrder(status: 'cancelled')).isCancellable, isFalse);
    });
  });

  test('editing products does not silently rewrite the order date', () {
    final source =
        File('lib/features/orders/orders_screen.dart').readAsStringSync();
    final form = source.substring(source.indexOf('class _OrderFormSheetState'));
    expect(form, contains('bool _orderDateChanged = false'));
    expect(form, contains('orderDate: _orderDateChanged ? _orderDate : null'));
    expect(form, contains('_orderDateChanged = true'));
  });

  group('server status compatibility', () {
    test('every wire value round-trips', () {
      for (final wire in [
        'draft',
        'submitted',
        'confirmed',
        'billed',
        'dispatched',
        'in_transit',
        'delivered',
        'cancelled'
      ]) {
        expect(OrderStatus.fromWire(wire).wire, wire);
      }
    });

    test('an unknown status falls back rather than throwing', () {
      expect(OrderStatus.fromWire('not-a-real-status').wire, 'draft');
    });

    test(
        'each simplified next-status jump is one PRIMARY_STATUS_MACHINE allows',
        () {
      // From orders.ts: draft -> [submitted, confirmed, cancelled]; web skips
      // straight to confirmed. confirmed -> [billed, dispatched, cancelled];
      // web skips straight to dispatched. dispatched -> [in_transit,
      // delivered, cancelled]; web skips straight to delivered. Each of these
      // direct jumps is a member of the API's own allow-list, so the
      // simplification is a real shortcut, not a rule violation.
      const allowed = <String, List<String>>{
        'draft': ['submitted', 'confirmed', 'cancelled'],
        'confirmed': ['billed', 'dispatched', 'cancelled'],
        'dispatched': ['in_transit', 'delivered', 'cancelled'],
      };
      orderNextStatus.forEach((from, to) {
        expect(allowed[from.wire], contains(to.wire),
            reason: '${from.wire} -> ${to.wire} would be refused with a 422');
      });
    });

    test('delivered and cancelled are terminal', () {
      expect(orderNextStatus[OrderStatus.delivered], isNull);
      expect(orderNextStatus[OrderStatus.cancelled], isNull);
    });
  });

  group('sending a line to the API', () {
    const line = OrderLineItem(
      productId: 'p1',
      productName: 'Amoxil 500',
      quantity: 20,
      unitPrice: 500,
      discount: 5,
      freeQty: 2,
    );

    test('sends versioned quantities and retains local presentation metadata', () {
      final json = line.toJson();
      expect(json.keys.toSet(),
          {'productId', 'quantity', 'freeQty', 'unitPrice', 'discount','unitVersion','unitSnapshot'});
      expect(json['unitVersion'],0);
      expect(json['unitSnapshot'],isA<Map<String,dynamic>>());
    });

    test('omits the server-computed GST fields', () {
      final json = line.toJson();
      expect(json.containsKey('pts'), isFalse);
      expect(json.containsKey('gstPercent'), isFalse);
      expect(json.containsKey('cgst'), isFalse);
    });

    test('line total matches the API\'s formula', () {
      // quantity * unitPrice * (1 - discount/100)
      expect(line.lineTotal, closeTo(9500, 0.01));
    });
  });

  group('payment modes', () {
    test('only cash needs no reference field', () {
      expect(PaymentMode.cash.needsReference, isFalse);
      for (final mode
          in PaymentMode.values.where((m) => m != PaymentMode.cash)) {
        expect(mode.needsReference, isTrue,
            reason: '${mode.wire} should ask for a reference');
      }
    });

    test('every mode matches the Prisma PaymentMode enum', () {
      const known = {
        'cash',
        'cheque',
        'dd',
        'rtgs',
        'neft',
        'upi',
        'credit_note'
      };
      expect(PaymentMode.values.map((m) => m.wire).toSet(), known);
    });
  });
}
