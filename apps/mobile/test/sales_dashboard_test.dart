import 'dart:convert';
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dio/dio.dart';
import 'package:pharmarep_mobile/core/api/cached_screen_read.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/dashboard/sales_dashboard.dart';
import 'package:pharmarep_mobile/features/dashboard/employee_dashboard.dart';

void main() {
  setUpAll(() async {
    for (final entry in {
      'Inter': ['assets/fonts/Inter-Variable.ttf'],
      'Poppins': [
        'assets/fonts/Poppins-Regular.ttf',
        'assets/fonts/Poppins-SemiBold.ttf'
      ],
      'MaterialIcons': ['fonts/MaterialIcons-Regular.otf']
    }.entries) {
      final loader = FontLoader(entry.key);
      for (final path in entry.value) {
        loader.addFont(rootBundle.load(path));
      }
      await loader.load();
    }
  });
  test(
      'overlapping refreshes share transport only within the same session and scope',
      () async {
    final completion = Completer<Response<dynamic>>();
    var attempts = 0;
    Future<Response<dynamic>> fetch() {
      attempts++;
      return completion.future;
    }

    final a = sharedScreenRequest('session-a:scope-a', fetch),
        b = sharedScreenRequest('session-a:scope-a', fetch),
        other = sharedScreenRequest('session-b:scope-a', fetch);
    expect(attempts, 2);
    completion.complete(Response(
        requestOptions: RequestOptions(path: '/dashboard/v2/performance'),
        data: {'ok': true}));
    await Future.wait([a, b, other]);
    await sharedScreenRequest('session-a:scope-a', () async {
      attempts++;
      return Response(
          requestOptions: RequestOptions(path: '/dashboard/v2/performance'));
    });
    expect(attempts, 3,
        reason: 'Acknowledged reads must remain eligible for future refresh');
  });
  final fixture = jsonDecode(
          File('../../tests/fixtures/dashboard-sales.json').readAsStringSync())
      as Map<String, dynamic>;
  test(
      'partial sales failure retains only same-owner authorised cached sections',
      () {
    final previous = {
      '_cacheOwner': 'one',
      'extras': {'sales': fixture['sales']}
    };
    final next = {
      'extras': {
        'sales': {
          'primary': null,
          'secondary': null,
          'target': {'state': 'not_permitted'},
          'comparison': {'type': 'secondary'},
          'sectionStates': {
            'primary': 'not_permitted',
            'secondary': 'temporarily_unavailable',
            'target': 'not_permitted'
          }
        }
      }
    };
    final result = preserveEmployeeSections(next, previous, 'one');
    final sales = employeeMap(employeeMap(result['extras'])['sales']);
    expect(sales['primary'], isNull);
    expect(employeeMap(sales['secondary'])['current'], 105026.25);
    expect(employeeMap(sales['target'])['state'], 'not_permitted');
    final switched = preserveEmployeeSections(next, previous, 'two');
    expect(employeeMap(employeeMap(switched['extras'])['sales'])['secondary'],
        isNull);
  });
  for (final width in [390.0, 720.0]) {
    for (final mode in [
      'personal',
      'team',
      'primary',
      'restricted',
      'failure',
      'dark-large'
    ]) {
      testWidgets('sales $mode at $width', (tester) async {
        tester.view.physicalSize = Size(width, 5000);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final key = GlobalKey();
        final data = employeeMap(jsonDecode(jsonEncode(fixture['sales'])));
        if (mode == 'failure') {
          data['secondary'] = null;
          data['customerMix'] = null;
          data['target'] = {'state': 'temporarily_unavailable'};
        }
        await tester.pumpWidget(MaterialApp(
            theme: AppTheme.light(),
            darkTheme: AppTheme.dark(),
            themeMode: mode == 'dark-large' ? ThemeMode.dark : ThemeMode.light,
            home: MediaQuery(
                data: MediaQueryData(
                    size: Size(width, 5000),
                    textScaler:
                        TextScaler.linear(mode == 'dark-large' ? 1.35 : 1)),
                child: Scaffold(
                    body: SingleChildScrollView(
                        child: RepaintBoundary(
                            key: key,
                            child: ColoredBox(
                                color: mode == 'dark-large'
                                    ? const Color(0xFF111827)
                                    : const Color(0xFFF6F8FC),
                                child: Padding(
                                    padding: const EdgeInsets.all(16),
                                    child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          const Text(
                                              'TEST FIXTURE — SALES PREVIEW'),
                                          SalesDashboard(
                                              data: data,
                                              period: employeeMap(
                                                  fixture['period']),
                                              filters: {
                                                'salesType': mode == 'primary'
                                                    ? 'primary'
                                                    : 'secondary',
                                                'group': 'employees'
                                              },
                                              permissions: {
                                                'primary': mode != 'restricted',
                                                'secondary': true,
                                                'target': mode != 'restricted'
                                              },
                                              change: (_) {},
                                              open: (_) {},
                                              team: mode == 'team',
                                              failed: mode == 'failure')
                                        ])))))))));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.text('Sales by recorded client type'),
            mode == 'primary' ? findsNothing : findsOneWidget);
        if (mode == 'restricted') {
          expect(find.text('Configured target progress'), findsNothing);
          expect(find.text('Target achieved'), findsNothing);
        }
        if (mode == 'failure') {
          expect(find.text('Target information is temporarily unavailable.'),
              findsOneWidget);
        }
        if (const bool.fromEnvironment('DASHBOARD_PREVIEWS')) {
          await tester.runAsync(() async {
            final boundary =
                key.currentContext!.findRenderObject() as RenderRepaintBoundary;
            final image = await boundary.toImage(pixelRatio: 1);
            final bytes =
                await image.toByteData(format: ui.ImageByteFormat.png);
            final file = File(
                'build/dashboard-previews/sales-$mode-${width.toInt()}.png');
            await file.parent.create(recursive: true);
            await file.writeAsBytes(bytes!.buffer.asUint8List());
            image.dispose();
          });
        }
      });
    }
  }
  testWidgets('retained dashboard parts survive twenty scroll traversals',
      (tester) async {
    var created = 0, disposed = 0;
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: ListView(children: [
      DashboardRetained(
          child: _Lifetime(
              onCreate: () => created++, onDispose: () => disposed++)),
      const SizedBox(height: 6000)
    ]))));
    for (var i = 0; i < 20; i++) {
      await tester.drag(
          find.byType(ListView), Offset(0, i.isEven ? -4500 : 4500));
      await tester.pumpAndSettle();
    }
    expect(created, 1);
    expect(disposed, 0);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    expect(disposed, 1);
  });
}

class _Lifetime extends StatefulWidget {
  const _Lifetime({required this.onCreate, required this.onDispose});
  final VoidCallback onCreate, onDispose;
  @override
  State<_Lifetime> createState() => _LifetimeState();
}

class _LifetimeState extends State<_Lifetime> {
  @override
  void initState() {
    super.initState();
    widget.onCreate();
  }

  @override
  void dispose() {
    widget.onDispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      const SizedBox(height: 300, child: Text('Header state'));
}
