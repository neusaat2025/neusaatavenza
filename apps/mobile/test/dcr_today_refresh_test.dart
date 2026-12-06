// After checking out, today's DCR header kept saying "still out" until a
// manual refresh (Android test 6 Dec 2026, BUG-014).
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a successful check-in or check-out refreshes today\'s DCR', () {
    final source = File('lib/features/field_day/field_day_action_button.dart').readAsStringSync();
    final success = source.indexOf('if (next.succeeded) {');
    expect(success, greaterThan(0));
    expect(source.indexOf('ref.invalidate(dcrTodayProvider);', success), greaterThan(success));
  });
}
