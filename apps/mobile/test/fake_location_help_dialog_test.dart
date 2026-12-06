import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pharmarep_mobile/shared/widgets/fake_location_help_dialog.dart';

/// C2 — the fake-GPS help dialog should explain the problem in plain language
/// and never use accusatory wording.
void main() {
  testWidgets('FakeLocationHelpDialog shows layman guidance', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (ctx) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () => FakeLocationHelpDialog.show(ctx),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text("We couldn't confirm your location"), findsOneWidget);
    expect(find.text('Open location settings'), findsOneWidget);
    expect(find.text('Got it'), findsOneWidget);

    // Plain language — no accusatory words.
    expect(find.textContaining('fraud', findRichText: true), findsNothing);
    expect(find.textContaining('cheat', findRichText: true), findsNothing);

    // Dismisses cleanly.
    await tester.tap(find.text('Got it'));
    await tester.pumpAndSettle();
    expect(find.text('Got it'), findsNothing);
  });
}
