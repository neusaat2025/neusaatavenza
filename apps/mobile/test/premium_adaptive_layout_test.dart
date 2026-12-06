import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/adaptive_layout.dart';
import 'package:pharmarep_mobile/shared/widgets/premium_dashboard_header.dart';
import 'package:pharmarep_mobile/shared/widgets/premium_surface.dart';

void main() {
  Future<void> pumpAt(WidgetTester tester, Size size, Widget child) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(theme: AppTheme.light(), home: Scaffold(body: child)));
    await tester.pump();
  }

  for (final size in const [Size(390, 844), Size(800, 1280), Size(1280, 800), Size(1920, 1200)]) {
    testWidgets('adaptive primitives fit ${size.width.toInt()}x${size.height.toInt()}', (tester) async {
      await pumpAt(
        tester,
        size,
        AdaptivePage(
          scrollable: true,
          child: Column(
            children: [
              const PageHeader(title: 'Clinical workspace', subtitle: 'Territory execution'),
              const SizedBox(height: 16),
              ResponsiveGrid(
                children: List.generate(
                  7,
                  (index) => MetricTile(label: 'Metric $index', value: '$index', icon: Icons.insights_outlined),
                ),
              ),
            ],
          ),
        ),
      );
      expect(tester.takeException(), isNull);
      expect(find.text('Clinical workspace'), findsOneWidget);
    });
  }

  test('every registered module resolves to an adaptive presentation archetype', () {
    for (final module in AppModules.all) {
      final spec = ModulePresentationSpec.forModule(module);
      expect(AdaptiveArchetype.values, contains(spec.archetype), reason: module.path);
      expect(spec.titleKeys, isNotEmpty, reason: module.path);
      expect(spec.subtitleKeys, isNotEmpty, reason: module.path);
    }
  });

  test('premium typography keeps Poppins for hierarchy and Inter for operations', () {
    expect(AppTheme.light().textTheme.displayLarge?.fontFamily, 'Poppins');
    expect(AppTheme.light().textTheme.bodyMedium?.fontFamily, 'Inter');
    expect(AppTheme.dark().textTheme.titleLarge?.fontFamily, 'Poppins');
  });

  for (final dark in const [false, true]) {
    for (final size in const [Size(390, 844), Size(800, 1280), Size(1280, 800), Size(1920, 1200)]) {
      testWidgets('premium workspace fits ${dark ? 'dark' : 'light'} ${size.width.toInt()}x${size.height.toInt()}', (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await tester.pumpWidget(
          MaterialApp(
            theme: dark ? AppTheme.dark() : AppTheme.light(),
            home: Scaffold(
              body: AdaptivePage(
                scrollable: true,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    PremiumDashboardHeader(
                      eyebrow: 'Manager command center',
                      title: 'Keep the field team moving',
                      subtitle: 'Execution, coverage, and exceptions requiring attention.',
                      icon: Icons.groups_2_outlined,
                      actions: [
                        DashboardHeaderAction(label: 'Review', icon: Icons.fact_check_outlined, onPressed: () {}, primary: true),
                      ],
                    ),
                    const SizedBox(height: 16),
                    const CommandBar(
                      search: TextField(decoration: InputDecoration(hintText: 'Search records')),
                      filters: [StatusBadge('12 records')],
                    ),
                    const SizedBox(height: 16),
                    const PremiumPanel(child: Text('Operational content')),
                    const SizedBox(height: 16),
                    ResponsiveGrid(
                      children: List.generate(
                        4,
                        (index) => MetricTile(label: 'Metric $index', value: '$index', icon: Icons.insights_outlined),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.text('Keep the field team moving'), findsOneWidget);
      });
    }
  }
}
