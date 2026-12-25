// Editing coverage targets.
//
// Reported: after editing, the screen says "Targets saved" and the old numbers
// are still there — specifically when the number is typed into the box rather
// than stepped with the plus and minus buttons. And a two-digit number does not
// display properly in that box.
//
// Both came from the same widget. The box's only handler was `onSubmitted`,
// which fires on the keyboard's Done action and nowhere else, so a typed value
// that was followed by a tap on Save never reached the parent — the request
// carried the previous targets and the success message was truthful about the
// request and wrong about the change. The box was also 56dp wide, holding the
// text plus the field's own padding.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/coverage_api.dart';
import 'package:pharmarep_mobile/features/coverage/coverage_targets_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';
import 'package:pharmarep_mobile/shared/widgets/qty_stepper.dart';

const _plan = CoveragePlan(tierAFreq: 4, tierBFreq: 2, tierCFreq: 1, coverageTargetPct: 80);

/// Pumps the sheet and captures what it pops — which is what gets saved.
Future<CoveragePlan?> _openAndAct(
  WidgetTester tester,
  Future<void> Function(WidgetTester tester) act,
) async {
  CoveragePlan? popped;
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: Builder(
        builder: (context) => TextButton(
          onPressed: () async {
            popped = await showModalBottomSheet<CoveragePlan>(
              context: context,
              isScrollControlled: true,
              builder: (_) => const CoverageTargetsSheet(plan: _plan),
            );
          },
          child: const Text('open'),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();

  await act(tester);

  await tester.tap(find.text('Save targets'));
  await tester.pumpAndSettle();
  return popped;
}

/// The box belonging to one labelled row.
///
/// Anchored on the QtyStepper rather than "the nearest Row ancestor" — the
/// label now sits inside its own Row so a badge can sit beside it, and a
/// layout-shaped finder breaks on changes like that without the behaviour
/// having moved.
Finder _boxFor(String label) => find.descendant(
      of: find.ancestor(of: find.text(label), matching: find.byType(QtyStepper)).first,
      matching: find.byType(TextField),
    );

void main() {
  testWidgets('a typed value is saved without pressing Done', (tester) async {
    // The reported case: type, then tap Save. `onSubmitted` never fires on this
    // path, which is how the old numbers survived a save.
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Category A visits'), '12');
      await t.pump();
    });

    expect(saved, isNotNull, reason: 'Save was disabled, so nothing was sent');
    expect(saved!.tierAFreq, 12);
  });

  testWidgets('and the untouched targets are carried through unchanged', (tester) async {
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Category A visits'), '12');
      await t.pump();
    });

    expect(saved!.tierBFreq, _plan.tierBFreq);
    expect(saved.tierCFreq, _plan.tierCFreq);
    expect(saved.coverageTargetPct, _plan.coverageTargetPct);
  });

  testWidgets('a two-digit entry is not truncated on the way out', (tester) async {
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Coverage goal'), '95');
      await t.pump();
    });

    expect(saved!.coverageTargetPct, 95);
  });

  testWidgets('a three-digit goal fits, since the goal reaches 100', (tester) async {
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Coverage goal'), '100');
      await t.pump();
    });

    expect(saved!.coverageTargetPct, 100);
  });

  testWidgets('the box is wide enough for what it has to hold', (tester) async {
    // 56dp had to fit the text and the field's padding. Measured rather than
    // asserted on the constant, so this fails if the style grows too.
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: CoverageTargetsSheet(plan: _plan)),
    ));
    await tester.pumpAndSettle();

    await tester.enterText(_boxFor('Coverage goal'), '100');
    await tester.pumpAndSettle();

    final box = tester.renderObject<RenderBox>(_boxFor('Coverage goal'));
    final painter = TextPainter(
      text: const TextSpan(text: '100', style: TextStyle(fontFamily: 'Inter', fontSize: 14, fontWeight: FontWeight.w600)),
      textDirection: TextDirection.ltr,
    )..layout();

    expect(box.size.width, greaterThan(painter.width),
        reason: 'the digits do not fit inside the box');
    expect(tester.takeException(), isNull);
  });

  testWidgets('typing past the maximum is clamped rather than rejected', (tester) async {
    // The API refuses anything outside 0..max, so a typo must not 400.
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Category A visits'), '99');
      await t.pump();
    });

    expect(saved!.tierAFreq, 31);
  });

  testWidgets('clearing the box mid-edit does not set the target to zero', (tester) async {
    // Backspacing to retype leaves the field empty for a moment. Reading that
    // as 0 would silently zero a target the rep was about to fill in.
    final saved = await _openAndAct(tester, (t) async {
      await t.enterText(_boxFor('Category A visits'), '');
      await t.pump();
    });

    expect(saved, isNull, reason: 'nothing changed, so Save should stay disabled');
  });

  testWidgets('the plus button still works, and the box follows it', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: CoverageTargetsSheet(plan: _plan)),
    ));
    await tester.pumpAndSettle();

    final row = find.ancestor(of: find.text('Category A visits'), matching: find.byType(QtyStepper)).first;
    await tester.tap(find.descendant(of: row, matching: find.byIcon(Icons.add)));
    await tester.pumpAndSettle();

    // The box has to reflect a change it did not originate, or the number on
    // screen and the number being saved disagree.
    expect(tester.widget<TextField>(_boxFor('Category A visits')).controller!.text, '5');
  });

  testWidgets('Save stays disabled until something actually changes', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: CoverageTargetsSheet(plan: _plan)),
    ));
    await tester.pumpAndSettle();

    // Re-entering the same number is not a change.
    await tester.enterText(_boxFor('Category A visits'), '4');
    await tester.pumpAndSettle();

    // Asserted on PrButton, which is what the sheet actually builds — it
    // renders a gradient-wrapped FilledButton, not a bare ElevatedButton.
    final save = tester.widget<PrButton>(
      find.ancestor(of: find.text('Save targets'), matching: find.byType(PrButton)).first,
    );
    expect(save.onPressed, isNull);
  });
}
