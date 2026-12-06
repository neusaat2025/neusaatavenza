// The low-stock line a rep sees while building an order has to be the same
// line the manager-facing low-stock alert already uses (`stock <=
// reorderThreshold`, in doctor-inventory.ts and samples.ts) — otherwise a
// product reads as fine on one screen and as a problem on another.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/doctor_inventory_api.dart';

ProductSummary product({int stock = 10, int reorderThreshold = 5}) => ProductSummary.fromJson({
      'id': 'p1',
      'name': 'Paracetamol 500',
      'category': 'Analgesic',
      'stock': stock,
      'reorderThreshold': reorderThreshold,
    });

void main() {
  group('reorderThreshold reaches the client', () {
    test('is read from the API response', () {
      expect(product(reorderThreshold: 25).reorderThreshold, 25);
    });

    test('defaults to zero rather than crashing when the field is absent', () {
      final p = ProductSummary.fromJson({'id': 'p1', 'name': 'X', 'category': 'Y', 'stock': 10});
      expect(p.reorderThreshold, 0);
    });
  });

  group('isLowStock matches the server-side alert rule', () {
    test('at or under the threshold is low', () {
      expect(product(stock: 5, reorderThreshold: 5).isLowStock, isTrue);
      expect(product(stock: 3, reorderThreshold: 5).isLowStock, isTrue);
    });

    test('above the threshold is not', () {
      expect(product(stock: 6, reorderThreshold: 5).isLowStock, isFalse);
    });

    test('a product with no threshold configured is never flagged as low by default', () {
      // reorderThreshold defaults to 0, so isLowStock only fires at zero stock
      // rather than flagging every unconfigured product.
      final p = ProductSummary.fromJson({'id': 'p1', 'name': 'X', 'category': 'Y', 'stock': 10});
      expect(p.isLowStock, isFalse);
    });
  });
}
