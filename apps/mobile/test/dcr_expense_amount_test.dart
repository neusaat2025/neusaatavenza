import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dcr_api.dart';

void main() {
  // The API sends money as a decimal string ("228"), not a number.
  test('reads an expense amount sent as a string', () {
    final e = DcrExpense.fromJson({'id': 'x', 'category': 'travel', 'amount': '228', 'status': 'pending'});
    expect(e.amount, 228);
  });

  test('reads an expense amount sent as a number', () {
    final e = DcrExpense.fromJson({'id': 'x', 'amount': 99.5});
    expect(e.amount, 99.5);
  });

  test('falls back to 0 for a missing or unreadable amount', () {
    expect(DcrExpense.fromJson({'id': 'x'}).amount, 0);
    expect(DcrExpense.fromJson({'id': 'x', 'amount': 'abc'}).amount, 0);
  });
}
