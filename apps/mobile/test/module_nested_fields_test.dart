// The generic module detail sheet used to filter every List and Map out of the
// record (`entry.value is! List && entry.value is! Map`), so order line items,
// territory members and a team member's last visit were silently discarded —
// the user saw a record that looked complete and was not. This covers all 17
// modules that render through OperationalModuleScreen.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';

void main() {
  final orders = ModulePresentationSpec.forModule(AppModules.byPath('/orders')!);

  final order = <String, dynamic>{
    'orderNumber': 'SO-1042',
    'customerName': 'Sunrise Medicals',
    'total': 18400,
    'status': 'confirmed',
    'items': [
      {'productId': 'p1', 'productName': 'Amoxil 500', 'qty': 20, 'rate': 120},
      {'productId': 'p2', 'productName': 'Zincovit', 'qty': 15, 'rate': 95},
    ],
    'stockist': {'name': 'Metro Distributors', 'city': 'Pune'},
  };

  test('scalar fields still come through details()', () {
    final keys = orders.details(order).map((e) => e.key).toList();
    expect(keys, contains('orderNumber'));
    expect(keys, contains('customerName'));
    expect(keys, contains('total'));
  });

  test('details() no longer tries to render nested values', () {
    // A List rendered into a key/value cell reads as "[{id: ...}]".
    final keys = orders.details(order).map((e) => e.key).toList();
    expect(keys, isNot(contains('items')));
    expect(keys, isNot(contains('stockist')));
  });

  test('line items are surfaced as their own collection', () {
    final collections = orders.collections(order);
    final items = collections.firstWhere((c) => c.key == 'items');

    expect(items.rows, hasLength(2));
    expect(items.rows.first['productName'], 'Amoxil 500');
    expect(items.rows.first['qty'], 20);
  });

  test('a nested object becomes a single-row collection', () {
    // One rendering path for both shapes keeps the sheet simple.
    final stockist = orders.collections(order).firstWhere((c) => c.key == 'stockist');
    expect(stockist.rows, hasLength(1));
    expect(stockist.rows.single['name'], 'Metro Distributors');
  });

  test('a list of scalars is not promoted to a section', () {
    // Tags belong in a field, not a panel of their own.
    final tagged = ModulePresentationSpec.forModule(AppModules.byPath('/orders')!)
        .collections({'tags': ['urgent', 'cold-chain']});
    expect(tagged, isEmpty);
  });

  test('records with no nested data produce no sections', () {
    expect(orders.collections({'orderNumber': 'SO-1', 'total': 100}), isEmpty);
  });

  test('empty collections are skipped', () {
    expect(orders.collections({'items': <dynamic>[]}), isEmpty);
  });
}
