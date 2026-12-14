import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/hr_self_api.dart';

Map<String, dynamic> _payout({String status = 'approved', String? ref, Map<String, dynamic>? payment}) => {
      'id': 'p1',
      'scheme': {'name': 'Monthly push', 'periodKey': '2026-11'},
      'net': 3000,
      'status': status,
      'paidReference': ref,
      'adjustment': 0,
      'components': <dynamic>[],
      if (payment != null) 'payment': payment,
    };

void main() {
  test('shows where an approved payout is paid in payroll', () {
    final p = IncentivePayout.fromJson(_payout(payment: {'state': 'in_payroll', 'label': 'To be paid in the December 2026 payslip'}));
    expect(p.paymentLabel, 'To be paid in the December 2026 payslip');
    expect(p.paidText, isNull);
  });

  test('a payslip payment reads as a sentence, a hand-entered one as a reference', () {
    expect(IncentivePayout.fromJson(_payout(status: 'paid', ref: 'Paid in the December 2026 payslip')).paidText, 'Paid in the December 2026 payslip');
    expect(IncentivePayout.fromJson(_payout(status: 'paid', ref: 'NEFT 42')).paidText, 'Ref. NEFT 42');
  });

  test('companies without built-in payroll send no payment status', () {
    expect(IncentivePayout.fromJson(_payout()).paymentLabel, isNull);
  });
}
