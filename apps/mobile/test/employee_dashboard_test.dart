import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';
import 'package:pharmarep_mobile/features/companion/employee_hero.dart';
import 'package:pharmarep_mobile/features/companion/avi_character.dart';

EmployeeData overview(bool full) => {
      'generatedAt': DateTime.now().toIso8601String(),
      'views': ['self'],
      'today': {
        'date': '2026-10-31',
        'stops': {
          'total': full ? 8 : 0,
          'path': '/my-day',
          'items': [
            if (full)
              for (var i = 0; i < 8; i++)
                {
                  'targetType': 'doctor',
                  'targetId': 'doctor$i',
                  'name': 'Dr. ${['Kumar', 'Meena', 'Ravi', 'Priya'][i % 4]}',
                  'sequence': i + 1,
                  'status': i < 5 ? 'completed' : 'planned'
                }
          ]
        },
        'completed': full ? 6 : 0,
        'planned': full ? 8 : 0,
        'plannedCompleted': full ? 5 : 0,
        'workforce': [
          if (full) {'next': 'Dr. Meena · Anna Nagar'}
        ]
      },
      'actions': [
        {'path': '/my-day'}
      ],
      'queues': [
        {
          'label': 'Tour Plans to finish',
          'count': 1,
          'kind': 'action',
          'path': '/tour-plan',
          'oldestAt':
              DateTime.now().subtract(const Duration(days: 3)).toIso8601String()
        },
        if (full)
          {
            'label': 'Reports to complete',
            'count': 3,
            'kind': 'action',
            'path': '/dcr'
          },
        {
          'label': 'DCRs awaiting approval',
          'count': 2,
          'kind': 'waiting',
          'path': '/dcr'
        },
      ],
    };
EmployeeData performance(bool full) => {
      'generatedAt': DateTime.now().toIso8601String(),
      'period': {
        'current': {'from': '2026-10-01', 'to': '2026-10-31'},
        'previous': {'from': '2026-09-01', 'to': '2026-09-30'}
      },
      'calls': {
        'current': full ? 84 : 2,
        'change': full ? 12 : 2,
        'percent': full ? 16.7 : null
      },
      'reach': full ? 62 : 1,
      'coverage': full
          ? {
              'covered': 62,
              'assigned': 100,
              'percent': 62,
              'byType': [
                {'type': 'doctor', 'covered': 38, 'assigned': 60},
                {'type': 'chemist', 'covered': 12, 'assigned': 18},
                {'type': 'stockist', 'covered': 8, 'assigned': 12},
                {'type': 'farm', 'covered': 4, 'assigned': 10}
              ]
            }
          : null,
      'callTarget': {
        'configured': full ? 1 : 0,
        'target': full ? 100 : null,
        'actual': full ? 84 : null,
        'percent': full ? 84 : null
      },
      'salesTarget': {
        'configured': full ? 1 : 0,
        'target': full ? 200000 : null,
        'actual': full ? 155000 : null,
        'percent': full ? 77.5 : null
      },
      'dcr': {
        'statuses': {
          'draft': full ? 2 : 0,
          'rejected': full ? 1 : 0,
          'submitted': 2,
          'approved': full ? 18 : 0
        },
        'overdue': full ? 1 : 0
      },
      'series': [
        for (var i = 1; i <= 31; i++)
          {
            'date': '2026-10-${i.toString().padLeft(2, '0')}',
            'value': full ? (i <= 28 ? 3 : 0) : (i == 29 || i == 30 ? 1 : 0)
          }
      ],
      'plannedSeries': [
        for (var i = 1; i <= 31; i++)
          {
            'date': '2026-10-${i.toString().padLeft(2, '0')}',
            'value': full ? 4 : 0
          }
      ],
      'salesSeries': [
        for (var i = 1; i <= 31; i++)
          {
            'date': '2026-10-${i.toString().padLeft(2, '0')}',
            'primary': full ? 26000 : 0,
            'secondary': full ? 20000 : 0
          }
      ],
      'sectionStates': {
        'calls': 'available',
        'reach': 'available',
        'coverage': full ? 'available' : 'temporarily_unavailable',
        'dcr': 'available',
        'callTarget': full ? 'available' : 'not_configured',
        'salesTarget': full ? 'available' : 'not_configured',
        'sales': 'available',
        'engagement': 'available'
      },
      'coaching': [
        {
          'text': full
              ? 'Calls increased by 12 against the comparable period.'
              : 'Calls increased by 2 against the comparable period.',
          'positive': true,
          'path': '/visits'
        }
      ],
    };

void main() {
  testWidgets('call target ring keeps exact achievement and bounds its fill',
      (tester) async {
    await tester.pumpWidget(const MaterialApp(
        home: Scaffold(body: DashboardTargetRing(percent: 125))));
    expect(find.text('125%'), findsOneWidget);
    expect(
        tester
            .widget<CircularProgressIndicator>(
                find.byType(CircularProgressIndicator))
            .value,
        1);
    expect(tester.takeException(), isNull);
  });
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
  test(
      'daily, weekly and monthly buckets preserve exact totals and partial periods',
      () {
    for (final days in [1, 31, 32, 120, 121, 365]) {
      final start = DateTime(2026, 1, 3);
      final rows = [
        for (var i = 0; i < days; i++)
          {
            'date':
                start.add(Duration(days: i)).toIso8601String().substring(0, 10),
            'value': i % 7
          }
      ];
      final buckets = employeeCallBuckets(rows);
      expect(buckets.fold<int>(0, (n, b) => n + b.value),
          rows.fold<int>(0, (n, r) => n + (r['value'] as int)));
      if (days <= 31) expect(buckets.length, days);
      if (days == 32) expect(buckets.last.partial, true);
      if (days > 120) expect(buckets.first.partial, true);
    }
  });
  test(
      'missing, denied and unconfigured data are distinct, including old payloads',
      () {
    expect(employeeSection({}, 'coverage'), 'temporarily_unavailable');
    expect(employeeSection({}, 'coverage', permitted: false), 'not_permitted');
    expect(
        employeeSection({
          'callTarget': {'configured': 0}
        }, 'callTarget'),
        'not_configured');
    expect(
        employeeSection({
          'coverage': {'assigned': 0},
          'unavailable': ['calls']
        }, 'coverage'),
        'temporarily_unavailable');
  });
  test(
      'temporary failures retain same-scope authorised data, never another account or denied data',
      () {
    final old = {...performance(true), '_cacheOwner': 'tenant.employee.scope'};
    final failed = {
      'coverage': null,
      'sectionStates': {'coverage': 'temporarily_unavailable'}
    };
    final kept = preserveEmployeeSections(failed, old, 'tenant.employee.scope');
    expect(employeeMap(kept['coverage'])['covered'], 62);
    expect(kept['_savedSections'], contains('coverage'));
    expect(
        preserveEmployeeSections(failed, old, 'tenant.other.scope')['coverage'],
        isNull);
    expect(
        preserveEmployeeSections({
          'coverage': null,
          'sectionStates': {'coverage': 'not_permitted'}
        }, old, 'tenant.employee.scope')['coverage'],
        isNull);
  });

  for (final scenario in [
    'sparse',
    'populated',
    'offline',
    'restricted',
    'failure',
    'large-dark'
  ]) {
    for (final width in [390.0, 720.0]) {
      testWidgets('$scenario employee dashboard at $width, full-page preview',
          (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width, 4400);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final full = scenario != 'sparse',
            o = overview(full),
            p = performance(full);
        if (scenario == 'restricted') {
          p['sectionStates'] = {
            ...employeeMap(p['sectionStates']),
            'coverage': 'not_permitted',
            'sales': 'not_permitted',
            'engagement': 'not_permitted',
            'callTarget': 'not_permitted',
            'salesTarget': 'not_permitted'
          };
        }
        if (scenario == 'offline') {
          p['generatedAt'] = DateTime.now()
              .subtract(const Duration(hours: 2))
              .toIso8601String();
        }
        if (scenario == 'failure') {
          p['sectionStates'] = {
            ...employeeMap(p['sectionStates']),
            'coverage': 'temporarily_unavailable'
          };
          p['coverage'] = null;
          o['sectionStates'] = {'queues': 'temporarily_unavailable'};
        }
        final boundary = GlobalKey();
        final opened = <String>[], loaded = <String>[];
        Widget screen() => MaterialApp(
            theme:
                scenario == 'large-dark' ? AppTheme.dark() : AppTheme.light(),
            home: MediaQuery(
                data: MediaQueryData(
                    size: Size(width, 4400),
                    textScaler:
                        TextScaler.linear(scenario == 'large-dark' ? 1.6 : 1),
                    disableAnimations: true),
                child: RepaintBoundary(
                    key: boundary,
                    child: Scaffold(
                        appBar: AppBar(
                            title: Text('DESIGN PREVIEW · $scenario',
                                style: const TextStyle(fontSize: 13))),
                        body: EmployeeDashboard(
                          overview: o,
                          performance: p,
                          filters: const {'period': 'month'},
                          open: opened.add,
                          onPeriod: (_) {},
                          onFilters: () {},
                          secondary: (s) {
                            loaded.add(s);
                            return const Text('Fixture secondary detail');
                          },
                          hero: EmployeeHero(
                              greeting: 'Good afternoon, Demo',
                              identity: scenario == 'large-dark'
                                  ? 'Senior Regional Business Development Manager · Veterinary Sales Department'
                                  : 'Medical Representative · Sales',
                              date: 'Saturday, 31 October',
                              character: const AviCharacter(
                                  reducedMotion: true, size: Size(92, 112)),
                              footer: Column(children: [
                                Padding(
                                    padding: const EdgeInsets.all(10),
                                    child: Wrap(
                                        spacing: 20,
                                        crossAxisAlignment:
                                            WrapCrossAlignment.center,
                                        children: [
                                          Text(full
                                              ? 'Your field day is active'
                                              : 'Ready for your day'),
                                          FilledButton(
                                              onPressed: () {},
                                              child: Text(full
                                                  ? 'Check out'
                                                  : 'Start day'))
                                        ])),
                                EmployeeToday(
                                    overview: o,
                                    open: opened.add,
                                    pending: scenario == 'offline' ? 3 : 0)
                              ])),
                        )))));
        await tester.pumpWidget(screen());
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(loaded, isEmpty, reason: 'Secondary data must remain lazy');
        expect(find.text('0 / 0'), findsNothing);
        if (scenario == 'restricted') {
          expect(find.text('Client coverage'), findsNothing);
        }
        if (scenario == 'offline') {
          expect(find.text('Showing saved data'), findsOneWidget);
        }
        final footerY = tester
            .getBottomRight(find.text(scenario == 'offline'
                ? 'Showing saved data'
                : 'Updated recently'))
            .dy;
        tester.view.physicalSize = Size(width, footerY + 110);
        await tester.pumpAndSettle();
        if (const bool.fromEnvironment('DASHBOARD_PREVIEWS')) {
          final rendered = boundary.currentContext!.findRenderObject()!
              as RenderRepaintBoundary;
          await tester.runAsync(() async {
            final image = await rendered.toImage(pixelRatio: 1);
            final bytes =
                await image.toByteData(format: ui.ImageByteFormat.png);
            final dir = Directory('build/dashboard-previews');
            await dir.create(recursive: true);
            await File('${dir.path}/$scenario-${width.toInt()}.png')
                .writeAsBytes(bytes!.buffer.asUint8List());
            image.dispose();
          });
        }
        expect(tester.takeException(), isNull);
        if (scenario == 'populated' && width == 720) {
          await tester.tap(find.text('Waiting for approval · 2'));
          await tester.pumpAndSettle();
          expect(find.text('DCRs awaiting approval'), findsOneWidget);
          await tester.tap(find.text('DCRs awaiting approval'));
          expect(opened, contains('/dcr'));
          await tester.tap(find.text('Sales'));
          await tester.pumpAndSettle();
          expect(loaded, contains('sales'));
          await tester.tap(find.text('Chart details').first);
          await tester.pumpAndSettle();
          expect(find.textContaining('Completed: 3'), findsWidgets);
          await tester.tap(find.text('Chart details').first);
          await tester.pumpAndSettle();
          expect(tester.takeException(), isNull);
        }
      });
    }
  }
}
