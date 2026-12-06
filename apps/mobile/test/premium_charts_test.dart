import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/core/theme/tokens.dart';
import 'package:pharmarep_mobile/shared/widgets/premium_charts.dart';

void main() {
  Future<void> pumpChart(WidgetTester tester, Widget chart, {Size size = const Size(390, 844)}) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(body: SingleChildScrollView(child: chart)),
      ),
    );
    await tester.pump(const Duration(milliseconds: 250));
  }

  testWidgets('area chart renders honest zero and single-point states', (tester) async {
    await pumpChart(tester, const PremiumAreaChart(points: []));
    expect(find.text('No trend data available'), findsOneWidget);
    expect(tester.takeException(), isNull);

    await pumpChart(
      tester,
      const PremiumAreaChart(points: [ChartPoint(label: 'Today', value: 3)]),
    );
    expect(find.text('Today'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('area chart handles negative, seven-day, and large datasets', (tester) async {
    const points = [
      ChartPoint(label: 'M', value: -2),
      ChartPoint(label: 'T', value: 0),
      ChartPoint(label: 'W', value: 4),
      ChartPoint(label: 'T', value: 3),
      ChartPoint(label: 'F', value: 8),
      ChartPoint(label: 'S', value: 6),
      ChartPoint(label: 'S', value: 9),
    ];
    await pumpChart(tester, const PremiumAreaChart(points: points), size: const Size(800, 1280));
    expect(tester.takeException(), isNull);

    await pumpChart(
      tester,
      PremiumAreaChart(
        points: List.generate(64, (index) => ChartPoint(label: '$index', value: (index % 11).toDouble())),
      ),
      size: const Size(1280, 800),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('donut and comparison charts render empty and populated data', (tester) async {
    await pumpChart(tester, const PremiumDonutChart(segments: []));
    expect(find.text('No distribution data available'), findsOneWidget);

    await pumpChart(
      tester,
      const Column(
        children: [
          PremiumDonutChart(
            centerLabel: 'Team',
            segments: [
              ChartSegment(label: 'On track', value: 5, color: AppColors.success),
              ChartSegment(label: 'At risk', value: 2, color: AppColors.warning),
            ],
          ),
          ExecutionComparisonChart(
            rows: [ComparisonDatum(label: 'Representative', primary: 3, secondary: 5)],
          ),
        ],
      ),
      size: const Size(800, 1280),
    );
    expect(find.text('On track  5'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
