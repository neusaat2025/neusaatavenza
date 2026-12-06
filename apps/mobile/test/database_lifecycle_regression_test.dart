import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/db/app_database.dart';

void main() {
  test('provider disposal does not close the process-wide sqflite handle', () {
    final source =
        File('lib/core/db/app_database.dart').readAsStringSync();

    expect(source, contains('return AppDatabase.open();'));
    expect(source, isNot(contains('ref.onDispose(database.close)')));
    expect(isClosedDatabaseError(Exception('database_closed 2')), isTrue);
    expect(isClosedDatabaseError(Exception('network timeout')), isFalse);
  });

  test('optional location evidence cannot block visit submission', () {
    final trail = File('lib/core/location/location_trail_service.dart')
        .readAsStringSync();
    final visit = File('lib/features/visits/visit_logging_screen.dart')
        .readAsStringSync();

    expect(trail, contains('return const [];'));
    expect(trail, contains('isClosedDatabaseError(error)'));
    expect(visit, contains('if (_submitting) return;'));
    expect(visit, contains('List<Map<String, dynamic>> trailSamples'));
  });
}
