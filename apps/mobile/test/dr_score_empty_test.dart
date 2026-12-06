import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:pharmarep_mobile/features/dr_score/dr_score_screen.dart';

/// C7 — when a rep has no scored doctors yet, the screen should show a helpful
/// placeholder (example gauge + how a score is built) rather than a bare empty
/// state.
void main() {
  testWidgets('DrScoreScreen shows guidance placeholder when empty', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          myDrScoresProvider.overrideWith((ref) => Future.value(<DrScore>[])),
        ],
        child: const MaterialApp(home: DrScoreScreen()),
      ),
    );

    // Let the FutureProvider resolve.
    await tester.pumpAndSettle();

    expect(find.text('No scored doctors yet'), findsOneWidget);
    expect(find.text('How a score is built'), findsOneWidget);
    // The four guidance factors render.
    expect(find.text('Visit regularly'), findsOneWidget);
    expect(find.text('Share samples'), findsOneWidget);
  });
}
