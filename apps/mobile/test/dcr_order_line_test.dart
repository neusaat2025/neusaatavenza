import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/dcr/dcr_detail_sheet.dart';

void main() {
  test('an order line on the DCR reads as a date and a status in words', () {
    expect(dcrOrderDetail({'workDate': '2026-11-24', 'status': 'invoiced'}), '24 Nov 2026 · Invoiced');
    expect(dcrOrderDetail({'workDate': '2026-11-24', 'status': 'partially_delivered'}), '24 Nov 2026 · Partially delivered');
    expect(dcrOrderDetail({}), '');
  });
}
