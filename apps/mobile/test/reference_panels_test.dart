import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/dashboard/reference_panels.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';
import 'employee_dashboard_test.dart' as fixture;

void main() {
  testWidgets('revoked sections cannot expose cached metrics or coaching',
      (tester) async {
    tester.view.physicalSize = const Size(720, 4000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: EmployeeDashboard(
      hero: const Text('Fixture'),
      overview: fixture.overview(true),
      performance: fixture.performance(true),
      permissions: const {
        'calls': false,
        'reach': false,
        'coverage': false,
        'callTarget': false,
        'salesTarget': false,
        'sales': false,
        'engagement': false,
        'dcr': true
      },
      filters: const {'period': 'month'},
      onPeriod: (_) {},
      onFilters: () {},
      open: (_) {},
      secondary: (_) => const SizedBox(),
    ))));
    await tester.pumpAndSettle();
    expect(find.text('Completed calls'), findsNothing);
    expect(find.text('Client coverage'), findsNothing);
    expect(find.textContaining('Calls increased'), findsNothing);
    expect(find.text('My reports'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
  testWidgets(
      'money aggregation retains decimal amounts in exact chart details',
      (tester) async {
    await tester.pumpWidget(const MaterialApp(
        home: Scaffold(
            body: DashboardPairedChart(
                title: 'Order value trend',
                first: [
                  {'date': '2026-10-01', 'value': 80.25}
                ],
                second: [
                  {'date': '2026-10-01', 'value': 45.5}
                ],
                firstLabel: 'Primary',
                secondLabel: 'Secondary',
                money: true))));
    await tester.tap(find.text('Chart details'));
    await tester.pumpAndSettle();
    // Compact labels can round; the exact data table must retain both amounts.
    expect(find.textContaining('80.25'), findsWidgets);
    expect(find.textContaining('45.5'), findsWidgets);
    expect(tester.takeException(), isNull);
  });
  testWidgets(
      'personal stop preview preserves actual statuses and opens the existing plan',
      (tester) async {
    final opened = <String>[];
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: DashboardStops(overview: const {
      'today': {
        'planned': 2,
        'plannedCompleted': 1,
        'stops': {
          'total': 2,
          'path': '/my-day',
          'items': [
            {
              'sequence': 1,
              'name': 'Dr. Meena',
              'targetType': 'doctor',
              'status': 'completed'
            },
            {
              'sequence': 2,
              'name': 'Central Pharmacy',
              'targetType': 'chemist',
              'status': 'planned'
            }
          ]
        }
      }
    }, open: opened.add))));
    expect(find.text('Completed'), findsOneWidget);
    expect(find.text('Planned'), findsOneWidget);
    await tester.tap(find.text('Dr. Meena'));
    expect(opened, ['/my-day']);
    expect(find.textContaining('10:'), findsNothing);
  });
}
