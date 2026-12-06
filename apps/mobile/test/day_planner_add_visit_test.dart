// TC14 — "Add visit" on the Day Planner went to the doctor directory.
//
// The rep tapped Add visit, landed on `/doctors` (a browsing list), tapped a
// doctor, and arrived at `/visits/new?doctorId=…`. `VisitLoggingScreen` already
// carries its own doctor search — `doctorId` merely preselects one — so the
// directory hop was a detour to the screen they were trying to reach.
//
// A source-level check: the defect is one wrong route constant at one call
// site, and the surrounding screen needs a live plan, auth and location stack
// to build. What matters is which route the button asks for.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source =
      File('lib/features/planner/day_planner_screen.dart').readAsStringSync();

  // Narrow to the FAB, so an unrelated `/doctors` link elsewhere on the screen
  // does not make this pass or fail for the wrong reason.
  final fabStart = source.indexOf("label: const Text('Add visit')");
  final windowStart = (fabStart - 900).clamp(0, source.length);
  final fab = source.substring(windowStart, fabStart.clamp(0, source.length));

  test('Add visit opens the visit workflow', () {
    expect(fabStart, greaterThan(-1), reason: 'the Add visit action must exist');
    expect(fab, contains('AppRoutes.logVisit'));
  });

  test('Add visit does not route through the doctor directory', () {
    expect(fab, isNot(contains('AppRoutes.doctors')),
        reason: 'this is the detour the tester reported');
  });

  test('it plans rather than logs, because this is the planner', () {
    // `mode=plan` schedules a future visit; without it the screen records one
    // that already happened, which is the wrong verb for a day being planned.
    expect(fab, contains('mode=plan'));
  });
}
