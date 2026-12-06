import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:pharmarep_mobile/features/ai/visit_prep/visit_prep_card.dart';
import 'package:pharmarep_mobile/features/ai/visit_prep/visit_prep_service.dart';

/// MC2 — the card paints without throwing before model state is known.
///
/// A bare `ProviderScope` leaves `modelManagerProvider` unresolved, which is
/// the state the card now renders a third way for: not "no model", which would
/// flash a set-up instruction at a rep who has one, but "checking". On a device
/// that lasts as long as a secure-storage read.
void main() {
  testWidgets('VisitPrepCard renders without a model', (tester) async {
    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(
          home: Scaffold(
            body: VisitPrepCard(
              doctorId: 'doc-1',
              input: VisitPrepInput(
                doctorName: 'Dr. Test',
                specialty: 'Cardiology',
                tier: 'A',
                recentNotes: ['Prescribes Lipitor'],
                competitorSummary: 'No competitor activity',
                pendingCommitments: [],
              ),
            ),
          ),
        ),
      ),
    );

    // Card paints at least once.
    expect(find.byType(VisitPrepCard), findsOneWidget);

    // And says it is still checking, rather than asserting there is no model.
    expect(find.textContaining('Checking for Avenza AI'), findsOneWidget);
  });
}
