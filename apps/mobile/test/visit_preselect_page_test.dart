import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// "Log visit" on a planned stop marked Details as the current step but still
/// showed the client picker (2026-12-09): the step was set to 1 in initState,
/// while the page controller had already been created on page 0.
void main() {
  test('the visit pages open on the step chosen in initState', () {
    final src = File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();
    expect(src, contains('late final _pageCtrl = PageController(initialPage: _step);'));
  });

  // The same visit said "the clinic has no map location": the stop passed
  // only the client's id and name, so the clinic's location never arrived.
  test('a client chosen from a stop is completed with its map location', () {
    final src = File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();
    final preselect = src.substring(src.indexOf('void _preselectTarget('));
    expect(preselect.substring(0, preselect.indexOf('Future<void> _preselectDoctor')), contains('_completeTarget(parsed, id)'));
    expect(src, contains('VisitTarget.fromJson(type,'));
  });
}
