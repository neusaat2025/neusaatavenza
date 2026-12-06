// The manager's "Tour plans" count opened their own calendar with the team's
// plans to approve below it (Android test 6 Dec 2026, BUG-015). Plans waiting
// for the manager now come first.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('pending approvals come before the calendar for managers', () {
    final source = File('lib/features/tour_plan/tour_plan_screen.dart').readAsStringSync();
    final pending = source.indexOf('_pendingSection(doctorName),');
    final calendar = source.indexOf('_calendarSection(plan, editable, status),');
    expect(pending, greaterThan(0));
    expect(calendar, greaterThan(0));
    expect(pending, lessThan(calendar));
  });
}
