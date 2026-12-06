import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';

void main() {
  final performance = <String, dynamic>{
    'primaryOrders': {'value': 123456.75, 'count': 4},
    'primaryComparison': {'percent': 23.46},
    'secondaryOrders': {'current': 76543.25, 'percent': null},
    'salesTarget': {'percent': 76.54},
    'sectionStates': {
      'sales': 'available',
      'primaryOrders': 'available',
      'secondaryOrders': 'available',
      'salesTarget': 'available'
    },
  };
  for (final width in [390.0, 720.0]) {
    testWidgets('separate Overview values and sales links at $width',
        (tester) async {
      tester.view.physicalSize = Size(width, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final opened = <String>[];
      await tester.pumpWidget(MaterialApp(
          home: Scaffold(
              body: SingleChildScrollView(
        child: DashboardSalesOverview(
            performance: performance,
            permissions: const {
              'primaryOrders': true,
              'secondaryOrders': true,
              'salesTarget': true
            },
            onOpen: opened.add),
      ))));
      expect(find.text('Primary orders'), findsOneWidget);
      expect(find.text('Secondary sales'), findsOneWidget);
      expect(find.text('₹1,23,456.75'), findsOneWidget);
      expect(find.text('₹76,543.25'), findsOneWidget);
      expect(find.text('76.54% of configured target'), findsOneWidget);
      await tester.tap(find.text('View primary orders'));
      await tester.tap(find.text('View secondary sales'));
      expect(opened, ['primary', 'secondary']);
      expect(tester.takeException(), isNull);
    });
  }
  testWidgets(
      'denied and failed sections do not expose cached values or invent zero',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: DashboardSalesOverview(
      performance: {
        ...performance,
        'secondaryOrders': null,
        'sectionStates': const {
          'primaryOrders': 'not_permitted',
          'secondaryOrders': 'temporarily_unavailable'
        }
      },
      permissions: const {'primaryOrders': true, 'secondaryOrders': true},
      onOpen: (_) {},
    ))));
    expect(find.text('Primary orders'), findsNothing);
    expect(find.text('₹1,23,456.75'), findsNothing);
    expect(find.text('Temporarily unavailable'), findsOneWidget);
    expect(find.text('₹0'), findsNothing);
    expect(find.text('No previous baseline'), findsNothing);
  });
}
