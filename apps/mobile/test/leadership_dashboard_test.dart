import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/companion/employee_hero.dart';
import 'package:pharmarep_mobile/features/dashboard/reference_panels.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';
import 'package:pharmarep_mobile/features/dashboard/leadership_dashboard.dart';
import 'employee_dashboard_test.dart' as fixture;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    for (final entry in {
      'Inter': ['assets/fonts/Inter-Variable.ttf'],
      'Poppins': [
        'assets/fonts/Poppins-Regular.ttf',
        'assets/fonts/Poppins-SemiBold.ttf'
      ],
      'MaterialIcons': ['fonts/MaterialIcons-Regular.otf'],
    }.entries) {
      final loader = FontLoader(entry.key);
      for (final path in entry.value) {
        loader.addFont(rootBundle.load(path));
      }
      await loader.load();
    }
  });
  test('role labels and status never infer performance from missing calls', () {
    expect(leadershipTitle({'scope': 'organisation'}), 'Organisation overview');
    expect(
        leadershipTitle({
          'hierarchy': {'presentation': 'branches'}
        }),
        'Reporting teams');
    expect(leadershipTitle({}), 'Your team');
    expect(leadershipWorkState({'state': 'active', 'workType': 'office'}),
        'Admin Activity · On duty');
    expect(leadershipWorkState({'state': 'not_started', 'completed': 0}),
        'Not started');
    expect(
        leadershipWorkState(
            {'state': 'Update unavailable', 'workType': 'field'}),
        'Update unavailable');
  });
  for (final scenario in [
    'manager',
    'senior',
    'md',
    'admin',
    'sparse',
    'failure',
    'restricted',
    'large-dark',
    'legacy-sales'
  ]) {
    for (final width in [390.0, 720.0]) {
      testWidgets('$scenario preview at $width with scoped interactions',
          (tester) async {
        tester.view.physicalSize = Size(width, 5400);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final org = scenario == 'md' ||
            scenario == 'admin' ||
            scenario == 'legacy-sales';
        final senior = scenario == 'senior' || org;
        final sparse = scenario == 'sparse';
        final o = fixture.overview(!sparse), p = fixture.performance(!sparse);
        o['scope'] = org ? 'organisation' : 'team';
        o['hierarchy'] = {
          'presentation': org
              ? 'organisation'
              : senior
                  ? 'branches'
                  : 'team'
        };
        o['sectionStates'] = {
          'calls': 'available',
          'plans': 'available',
          'attendance': 'available',
          'queues': 'available'
        };
        o['today'] = {
          'activeEmployees': sparse ? 0 : 12,
          'onDuty': sparse ? 0 : 8,
          'completed': sparse ? 0 : 46,
          'planned': sparse ? 0 : 64,
          'plannedCompleted': sparse ? 0 : 39,
          'total': sparse ? 0 : 12,
          'workforceStates': [
            if (!sparse) {'workType': 'field', 'state': 'active', 'count': 8},
            if (!sparse)
              {'workType': 'travel', 'state': 'not_started', 'count': 2},
            if (!sparse) {'workType': 'office', 'state': 'active', 'count': 2},
          ],
          'workforce': [
            if (!sparse)
              {
                'name': 'Meena',
                'workType': 'field',
                'state': 'active',
                'completed': 6
              }
          ],
        };
        o['queues'] = [
          if (!sparse) ...[
            {
              'label': 'DCR approvals',
              'kind': 'review',
              'count': 4,
              'path': '/dcr?scope=assigned',
              'oldestAt': DateTime.now()
                  .subtract(const Duration(days: 2))
                  .toIso8601String()
            },
            {
              'label': 'Client approvals',
              'kind': 'review',
              'count': 3,
              'path': '/client-approvals'
            },
            {
              'label': 'Tour Plan approvals',
              'kind': 'review',
              'count': 2,
              'path': '/tour-plan'
            },
            {
              'label': 'Order approvals',
              'kind': 'review',
              'count': 1,
              'path': '/orders'
            },
          ]
        ];
        final rows = <EmployeeData>[
          if (!sparse)
            for (var i = 0; i < 4; i++)
              {
                'id': 'person$i',
                'name': ['Anitha', 'Kumar', 'Meena', 'Vijay'][i],
                'designation':
                    senior ? 'Area Sales Manager' : 'Medical Representative',
                'headcount': senior ? 3 : 1,
                'calls': [26, 18, 24, 16][i],
                'reach': 12 + i,
                'hasReportees': senior,
                'coverage': {
                  'covered': 20 + i,
                  'assigned': 40,
                  'percent': 50 + i
                },
                'target': i == 3 ? null : 50000,
                'achieved': 35000 + i * 1000,
                'targetPeriod': 'October 2026',
                'awaitingDcrReview': 1,
              }
        ];
        for (final row in rows) {
          row['plannedCalls'] = 30;
        }
        p['primaryOrders'] = {'value': 820000, 'count': 34};
        if (scenario == 'legacy-sales') {
          p.remove('salesSeries');
        }
        p['secondaryOrders'] = {'current': 620000};
        p['exceptions'] = {
          'headquartersAwaitingSetup': 2,
          'clientsAwaitingLocation': 3,
          'missingCallTargets': 2,
          'missingSalesTargets': 1
        };
        if (scenario == 'restricted') {
          p['sectionStates'] = {
            ...employeeMap(p['sectionStates']),
            'coverage': 'not_permitted',
            'sales': 'not_permitted',
            'salesTarget': 'not_permitted',
            'callTarget': 'not_permitted',
            'engagement': 'not_permitted'
          };
        }
        if (scenario == 'failure') {
          p['coverage'] = null;
          p['sectionStates'] = {
            ...employeeMap(p['sectionStates']),
            'coverage': 'temporarily_unavailable'
          };
          o['queues'] = [];
          o['sectionStates'] = {
            ...employeeMap(o['sectionStates']),
            'queues': 'temporarily_unavailable'
          };
          p['generatedAt'] = DateTime.now()
              .subtract(const Duration(hours: 2))
              .toIso8601String();
        }
        final opened = <String>[],
            loaded = <String>[],
            drilled = <String>[],
            groups = <String>[];
        final boundary = GlobalKey();
        await tester.pumpWidget(MaterialApp(
            theme:
                scenario == 'large-dark' ? AppTheme.dark() : AppTheme.light(),
            home: MediaQuery(
                data: MediaQueryData(
                    size: Size(width, 5400),
                    textScaler:
                        TextScaler.linear(scenario == 'large-dark' ? 1.7 : 1),
                    disableAnimations: true),
                child: RepaintBoundary(
                    key: boundary,
                    child: Scaffold(
                        appBar: AppBar(
                            title: Text('FIXTURE · $scenario',
                                style: const TextStyle(fontSize: 13))),
                        body: EmployeeDashboard(
                          leadership: true,
                          organisation: org,
                          organisationMode:
                              scenario == 'admin' ? 'operations' : 'business',
                          overview: o,
                          performance: p,
                          filters: const {'period': 'month'},
                          onPeriod: (_) {},
                          onFilters: () {},
                          open: opened.add,
                          switcher: DashboardViewSwitcher(
                              views: [org ? 'organisation' : 'team', 'self'],
                              selected: org ? 'organisation' : 'team',
                              onChanged: opened.add),
                          hero: EmployeeHero(
                              greeting: 'Good afternoon, Suresh',
                              identity: scenario == 'md'
                                  ? 'Managing Director · Management'
                                  : org
                                      ? 'System Administrator'
                                      : senior
                                          ? 'Regional Sales Manager · Sales'
                                          : 'Area Sales Manager · Sales',
                              date:
                                  'Saturday, 31 October · ${leadershipTitle(o)}',
                              character: DashboardIllustration(business: org)),
                          activityPanel: LeadershipToday(
                              overview: o,
                              open: opened.add,
                              showSummary: false),
                          scopeControl: TextButton.icon(
                              onPressed: () => opened.add('filters'),
                              icon: const Icon(Icons.tune),
                              label: const Text('Team filters')),
                          comparisonChart: LeadershipComparison(
                              data: {'items': rows, 'total': rows.length},
                              group: senior ? 'branches' : 'employees',
                              page: 1,
                              search: '',
                              onGroup: groups.add,
                              onSearch: (_) {},
                              onPage: (_) {},
                              onDrill: (row) => drilled.add('${row['id']}')),
                          administration: org
                              ? LeadershipAdministration(
                                  exceptions: employeeMap(p['exceptions']),
                                  open: opened.add,
                                  permitted: (_) => true)
                              : null,
                          afterMetrics: org
                              ? LeadershipSalesSummary(
                                  performance: p,
                                  primary: true,
                                  secondary: true,
                                  open: opened.add)
                              : null,
                          inventory: org,
                          secondary: (section) {
                            loaded.add(section);
                            return Text('Fixture $section details');
                          },
                        ))))));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(loaded, isEmpty);
        if (scenario == 'legacy-sales') {
          expect(find.text('Temporarily unavailable'), findsOneWidget);
        }
        expect(find.text('0 / 0'), findsNothing);
        expect(find.text('DCRs needing action'), findsNothing);
        expect(find.text(org ? 'Organisation reports' : 'Team reports'),
            findsOneWidget);
        if (scenario == 'failure') {
          expect(find.text('Showing saved data'), findsOneWidget);
        }
        if (scenario == 'restricted') {
          expect(find.text('Client coverage'), findsNothing);
        }
        final footer = find.text(
            scenario == 'failure' ? 'Showing saved data' : 'Updated recently');
        final bottom = tester.getBottomRight(footer).dy;
        tester.view.physicalSize = Size(width, bottom + 110);
        await tester.pumpAndSettle();
        if (const bool.fromEnvironment('DASHBOARD_PREVIEWS')) {
          final render = boundary.currentContext!.findRenderObject()!
              as RenderRepaintBoundary;
          await tester.runAsync(() async {
            final image = await render.toImage(pixelRatio: 1);
            final bytes =
                await image.toByteData(format: ui.ImageByteFormat.png);
            final dir = Directory('build/dashboard-previews');
            await dir.create(recursive: true);
            await File('${dir.path}/leadership-$scenario-${width.toInt()}.png')
                .writeAsBytes(bytes!.buffer.asUint8List());
            image.dispose();
          });
        }
        if (scenario == 'manager' && width == 720) {
          await tester.tap(find.text('DCR approvals'));
          expect(opened, contains('/dcr?scope=assigned'));
          await tester.tap(find.text('Team filters'));
          expect(opened, contains('filters'));
          await tester.tap(find.text('My work'));
          expect(opened, contains('self'));
          await tester.tap(find.text('Anitha'));
          expect(drilled, contains('person0'));
          await tester.tap(find.text('Branches'));
          expect(groups, contains('branches'));
          await tester.tap(find.text('Explore team details'));
          await tester.pumpAndSettle();
          expect(
              find.textContaining('No sales target assigned'), findsOneWidget);
          await tester.tap(find.text('View all 4 actions'));
          await tester.pumpAndSettle();
          expect(find.text('Order approvals'), findsOneWidget);
        }
        if (scenario == 'admin' && width == 720) {
          await tester.tap(find.text('Inventory & samples'));
          await tester.pumpAndSettle();
          expect(loaded, contains('inventory'));
        }
        expect(tester.takeException(), isNull);
      });
    }
  }
}
