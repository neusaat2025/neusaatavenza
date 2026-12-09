import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// A feature outside the company's plan must not appear inside other screens
/// either (Core has no Samples, RCPA, e-Detailing or Orders). The menu is
/// gated by `/rbac/effective`; these inner sections must ask the same
/// permission. Each entry: file, the permission check it must contain.
const _guards = <String, List<String>>{
  'lib/features/visits/visit_logging_screen.dart': [
    "can('detailing'", "can('samples', AccessLevel.write", "can('rcpa', AccessLevel.write", "can('secondary_orders', AccessLevel.write",
  ],
  'lib/features/doctors/doctor_detail_screen.dart': ["can('rcpa'"],
  'lib/features/dashboard/dashboard_screen.dart': ["can('rcpa'", "can('secondary_orders', AccessLevel.write"],
  'lib/features/tour_plan/day_editor_sheet.dart': ["can('samples', AccessLevel.write", "can('detailing'"],
  'lib/features/tour_plan/plan_review_sheet.dart': ["can('samples'", "can('detailing'"],
  'lib/features/visits/quick_log_sheet.dart': ["can('samples', AccessLevel.write"],
  'lib/features/visits/visit_detail_screen.dart': ["can('samples'"],
  'lib/features/dcr/dcr_detail_sheet.dart': ["can('samples'", "can('rcpa'", "can('detailing'"],
};

void main() {
  for (final entry in _guards.entries) {
    test('${entry.key} checks the plan before showing Pro sections', () {
      final source = File(entry.key).readAsStringSync();
      for (final check in entry.value) {
        expect(source.contains(check), isTrue, reason: '${entry.key} is missing $check');
      }
    });
  }
}
