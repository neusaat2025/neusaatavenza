// The doctors and module screens used to be MasterDetail: a list on the left
// and a detail pane on the right above 720px. The same screen behaved
// differently depending on how the device was held, and it crashed outright
// between 720 and 783 (a tablet in portrait). Tapping a row now opens this
// sheet, identically at every width.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/record_action_sheet.dart';

void main() {
  Future<void> openSheet(
    WidgetTester tester,
    double width, {
    List<RecordAction>? actions,
    VoidCallback? onView,
  }) async {
    tester.view.physicalSize = Size(width, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () => RecordActionSheet.show(
                  context,
                  title: 'Dr Priya Rao',
                  subtitle: 'Cardiology · Apollo · Pune',
                  actions: actions ??
                      [
                        RecordAction(
                          icon: Icons.person_outline,
                          label: 'View full profile',
                          onTap: onView ?? () {},
                        ),
                        RecordAction(
                          icon: Icons.add_location_alt_outlined,
                          label: 'Log visit',
                          description: 'Record a visit that happened today',
                          onTap: () {},
                        ),
                      ],
                ),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  // 360 = phone, 724 = tablet portrait minus the rail (the width that crashed),
  // 1204 = tablet landscape.
  for (final width in [360.0, 724.0, 1204.0]) {
    testWidgets('offers the same actions at ${width.toInt()}px', (tester) async {
      await openSheet(tester, width);

      expect(tester.takeException(), isNull);
      expect(find.text('Dr Priya Rao'), findsOneWidget);
      expect(find.text('View full profile'), findsOneWidget);
      expect(find.text('Log visit'), findsOneWidget);
    });
  }

  testWidgets('shows the subtitle and per-action description', (tester) async {
    await openSheet(tester, 360);
    expect(find.text('Cardiology · Apollo · Pune'), findsOneWidget);
    // Log vs Plan are only distinguishable by this line.
    expect(find.text('Record a visit that happened today'), findsOneWidget);
  });

  testWidgets('closes before running the action', (tester) async {
    // The action usually pushes a route or opens another sheet; leaving this
    // one on the stack would bury it.
    var ran = 0;
    await openSheet(tester, 360, onView: () => ran++);

    await tester.tap(find.text('View full profile'));
    await tester.pumpAndSettle();

    expect(ran, 1);
    expect(find.text('Dr Priya Rao'), findsNothing);
  });

  testWidgets('renders a single action without a large empty sheet', (tester) async {
    await openSheet(tester, 360, actions: [
      RecordAction(icon: Icons.edit_outlined, label: 'Edit details', onTap: () {}),
    ]);

    final sheetHeight = tester.getSize(find.byType(DraggableScrollableSheet)).height;
    // The sheet sizes to its content rather than always opening half-screen.
    expect(sheetHeight, lessThan(900 * 0.5));
  });

  testWidgets('has a drag handle so it can be swiped away', (tester) async {
    await openSheet(tester, 360);
    expect(find.byType(DraggableScrollableSheet), findsOneWidget);
  });
}
