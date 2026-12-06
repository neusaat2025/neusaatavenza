// Leave, overtime and payslip notifications link to the web's People pages
// (/people/leave ...). The phone has its own screens for these, so a tap must
// open them instead of doing nothing (Android test 6 Dec 2026, BUG-012).
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/notifications/notification_routes.dart';
import 'package:pharmarep_mobile/features/hr_self/hr_approval_counts.dart';

void main() {
  test('HR notification links open the phone screens', () {
    expect(sanitizeNotificationRoute('/people/leave'), '/my-leave');
    expect(sanitizeNotificationRoute('/people/overtime'), '/my-overtime');
    expect(sanitizeNotificationRoute('/people/payslips'), '/my-payslips');
  });

  test('other People pages still fall back to the notifications list', () {
    expect(sanitizeNotificationRoute('/people/leave-admin'), '/notifications');
    expect(sanitizeNotificationRoute('/people/employees/abc'), '/notifications');
  });

  test('the manager total adds leave and overtime when the plan has them', () {
    expect(approvalTotal(5, leave: 2, overtime: 1), 8);
    expect(approvalTotal(5, leave: null, overtime: null), 5);
  });
}
