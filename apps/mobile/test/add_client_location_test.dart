import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:pharmarep_mobile/features/clients/add_client_location.dart';
import 'package:pharmarep_mobile/shared/widgets/client_location_map.dart';

/// Clients imported from Excel have no location; the rep adds it on site.
Position fix({double accuracy = 12, bool mocked = false}) => Position(
      latitude: 12.13, longitude: 78.16, timestamp: DateTime.utc(2026, 10, 1, 9, 30),
      accuracy: accuracy, altitude: 0, altitudeAccuracy: 0, heading: 0, headingAccuracy: 0,
      speed: 0, speedAccuracy: 0, isMocked: mocked,
    );

Widget host(Widget child) => ProviderScope(child: MaterialApp(home: Scaffold(body: child)));

void main() {
  group('the reading sent to the server', () {
    test('carries accuracy, capture time and the fake-location flag', () {
      expect(AddClientLocation.payload(fix()), {
        'lat': 12.13, 'lng': 78.16, 'accuracy': 12.0,
        'capturedAt': '2026-10-01T09:30:00.000Z', 'isMocked': false,
      });
    });

    test('accepts a precise fix and explains a weak or fake one', () {
      expect(AddClientLocation.problemWith(fix()), isNull);
      expect(AddClientLocation.problemWith(fix(accuracy: 80)), contains('±80 m'));
      expect(AddClientLocation.problemWith(fix(mocked: true)), contains('fake-location'));
    });

    test('uses the same ±50 m limit as the server', () {
      final server = File('../api/src/services/client-changes.service.ts').readAsStringSync();
      expect(server, contains('maxAccuracyMetres: ${AddClientLocation.maxAccuracyMetres.round()}'));
    });
  });

  group('the location panel on a client', () {
    testWidgets('offers Add location only when the client has none', (tester) async {
      await tester.pumpWidget(host(const ClientLocationMap(latitude: null, longitude: null, addLocationPath: '/chemists/c1')));
      expect(find.text('Add location'), findsOneWidget);
    });

    testWidgets('keeps the old Edit button where no add path is given', (tester) async {
      await tester.pumpWidget(host(ClientLocationMap(latitude: null, longitude: null, onEdit: () {})));
      expect(find.text('Add location'), findsNothing);
      expect(find.text('Edit'), findsOneWidget);
    });
  });

  test('every client detail screen offers it', () {
    for (final file in [
      'lib/features/doctors/doctor_detail_screen.dart',
      'lib/features/chemists/chemists_screen.dart',
      'lib/features/modules/operational_module_screen.dart',
    ]) {
      expect(File(file).readAsStringSync(), contains('addLocationPath:'), reason: file);
    }
  });
}
