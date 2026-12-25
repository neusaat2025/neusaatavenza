// Coverage parity with the web app.
//
// Mobile's models dropped fields the module is built on: `CoverageTier` had no
// `totalCalls`, so per-tier call-frequency compliance — the entire point of the
// A/B/C targets — could not be computed at all; `CoverageGap` had no
// `lastVisitAt` or `hasOverduePlan`; `CoverageMetrics` had no `overdueCount`;
// and `CoveragePlan` had no `repId`, so targets could never be saved for a
// team member. Six of the nine coverage endpoints were unreachable.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/coverage_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/coverage/coverage_targets_sheet.dart';
import 'package:pharmarep_mobile/features/coverage/coverage_widgets.dart';
import 'package:pharmarep_mobile/features/coverage/rep_coverage_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

Map<String, dynamic> tierJson(int universe, int visited, int calls) =>
    {'universe': universe, 'visited': visited, 'totalCalls': calls};

Map<String, dynamic> metricsJson() => {
      'month': '2026-08',
      'universe': 40,
      'visited': 30,
      'coveragePct': 75,
      'callAverage': 1.8,
      'totalCalls': 54,
      'missedCount': 3,
      'overdueCount': 10,
      'byTier': {
        'A': tierJson(10, 9, 27),
        'B': tierJson(20, 15, 20),
        'C': tierJson(10, 6, 7),
      },
    };

void main() {
  group('tier frequency compliance', () {
    test('totalCalls survives parsing so an average can be computed', () {
      // The field was absent from the model, so avgCalls was unknowable and
      // mobile could only ever show a visited/universe bar.
      final tier = CoverageTier.fromJson(tierJson(10, 9, 27));
      expect(tier.totalCalls, 27);
      expect(tier.avgCalls, 3.0, reason: '27 calls across 9 doctors met');
    });

    test('the average is per doctor met, not per doctor in the universe', () {
      // 20 calls over 15 met = 1.3, not 20/20 = 1.0. Dividing by the universe
      // would understate frequency for every partially-covered tier.
      final tier = CoverageTier.fromJson(tierJson(20, 15, 20));
      expect(tier.avgCalls, 1.3);
    });

    test('rounds to one decimal, as the API does', () {
      expect(CoverageTier.fromJson(tierJson(3, 3, 7)).avgCalls, 2.3);
    });

    test('a tier with nobody met reports zero rather than dividing by zero', () {
      final tier = CoverageTier.fromJson(tierJson(5, 0, 0));
      expect(tier.avgCalls, 0);
      expect(tier.avgCalls.isNaN, isFalse);
      expect(tier.pct, 0);
    });

    test('compliance compares the average against the tier target', () {
      final tier = CoverageTier.fromJson(tierJson(10, 9, 27)); // 3.0x
      expect(tier.meetsFrequency(2), isTrue);
      expect(tier.meetsFrequency(3), isTrue, reason: 'exactly on target counts');
      expect(tier.meetsFrequency(4), isFalse);
    });

    test('coverage percentage rounds like the server', () {
      expect(CoverageTier.fromJson(tierJson(3, 2, 2)).pct, 67);
      expect(CoverageTier.fromJson(tierJson(0, 0, 0)).pct, 0);
    });
  });

  group('metrics', () {
    test('parses every field including overdueCount', () {
      final m = CoverageMetrics.fromJson(metricsJson());
      expect(m.month, '2026-08');
      expect(m.coveragePct, 75);
      expect(m.callAverage, 1.8);
      expect(m.missedCount, 3);
      expect(m.overdueCount, 10, reason: 'was missing from the model');
      expect(m.tier('A').totalCalls, 27);
    });

    test('an unknown tier degrades to empty rather than throwing', () {
      final m = CoverageMetrics.fromJson({...metricsJson(), 'byTier': const {}});
      expect(m.tier('A').universe, 0);
      expect(m.tier('Z').visited, 0);
    });
  });

  group('plan', () {
    test('maps a tier letter to its monthly target', () {
      const plan = CoveragePlan(
          tierAFreq: 4, tierBFreq: 2, tierCFreq: 1, coverageTargetPct: 90);
      expect(plan.freqFor('A'), 4);
      expect(plan.freqFor('B'), 2);
      expect(plan.freqFor('C'), 1);
      // The server buckets anything that is not A or C into B.
      expect(plan.freqFor('unknown'), 2);
    });

    test('carries repId so a manager can save a team target', () {
      final plan = CoveragePlan.fromJson(
          {'repId': 'r1', 'tierAFreq': 3, 'tierBFreq': 2, 'tierCFreq': 1, 'coverageTargetPct': 70});
      expect(plan.repId, 'r1');
      expect(plan.copyWith(tierAFreq: 5).repId, 'r1',
          reason: 'copyWith must not drop the owner');
    });

    test('falls back to the API defaults when a rep has no saved plan', () {
      final plan = CoveragePlan.fromJson(const {});
      expect(plan.tierAFreq, 2);
      expect(plan.tierBFreq, 1);
      expect(plan.tierCFreq, 1);
      expect(plan.coverageTargetPct, 80);
    });
  });

  group('gaps', () {
    test('parses the fields that drive the row', () {
      final gap = CoverageGap.fromJson({
        'doctorId': 'd1',
        'name': 'Dr One',
        'specialty': 'Cardiology',
        'city': 'Pune',
        'tier': 'A',
        'lastVisitAt': '2026-06-30T00:00:00.000Z',
        'gapDays': 42,
        'hasOverduePlan': true,
      });
      expect(gap.lastVisitAt, isNotNull, reason: 'was missing from the model');
      expect(gap.hasOverduePlan, isTrue, reason: 'was missing from the model');
      expect(gap.gapDays, 42);
    });

    test('a never-visited doctor has no last visit and no gap count', () {
      final gap = CoverageGap.fromJson({
        'doctorId': 'd2',
        'name': 'Dr Two',
        'lastVisitAt': null,
        'gapDays': null,
      });
      expect(gap.lastVisitAt, isNull);
      expect(gap.gapDays, isNull);
      expect(gap.hasOverduePlan, isFalse);
    });
  });

  group('team rows', () {
    test('a team row is the metrics object with rep fields alongside', () {
      // The endpoint spreads the metrics into the row rather than nesting
      // them, so parsing the row as metrics is what the shape requires.
      final row = TeamCoverageRow.fromJson({
        'repId': 'r1',
        'repName': 'Asha Rao',
        ...metricsJson(),
      });
      expect(row.repName, 'Asha Rao');
      expect(row.metrics.coveragePct, 75);
      expect(row.metrics.overdueCount, 10);
    });

    test('entity rows carry their own shape, without tiers or missed', () {
      final row = TeamEntityCoverageRow.fromJson({
        'repId': 'r1',
        'repName': 'Asha Rao',
        'month': '2026-08',
        'entity': 'chemist',
        'universe': 12,
        'visited': 9,
        'coveragePct': 75,
        'callAverage': 1.2,
        'totalCalls': 11,
        'overdueCount': 3,
      });
      expect(row.metrics.entity, 'chemist');
      expect(row.metrics.overdueCount, 3);
    });
  });

  group('entity paths', () {
    test('map to the URL segments the API exposes', () {
      expect(CoverageEntity.chemists.path, 'chemists');
      expect(CoverageEntity.farms.path, 'farms');
      expect(CoverageEntity.doctors.label, 'Doctors');
    });
  });

  group('tone thresholds', () {
    test('coverage tones match web 80 / 60 cutoffs', () {
      expect(coverageTone(80), PrBadgeTone.success);
      expect(coverageTone(79), PrBadgeTone.warning);
      expect(coverageTone(60), PrBadgeTone.warning);
      expect(coverageTone(59), PrBadgeTone.danger);
    });

    test('overdue tones distinguish none, some and many', () {
      expect(overdueTone(0), PrBadgeTone.success);
      expect(overdueTone(3), PrBadgeTone.warning);
      expect(overdueTone(6), PrBadgeTone.danger);
    });
  });

  group('month formatting', () {
    test('renders a YYYY-MM key', () {
      expect(formatCoverageMonth('2026-08'), 'August 2026');
      expect(formatCoverageMonth('2026-01'), 'January 2026');
    });

    test('builds a month key with a padded month', () {
      expect(coverageMonthKey(DateTime(2026, 3, 15)), '2026-03');
      expect(coverageMonthKey(DateTime(2026, 11, 1)), '2026-11');
    });
  });

  group('tier card', () {
    Future<void> pumpCard(WidgetTester tester,
        {required CoverageTier data, required int target}) async {
      tester.view.physicalSize = const Size(420, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(
          body: SingleChildScrollView(
            child: TierCard(tier: 'A', data: data, freqTarget: target),
          ),
        ),
      ));
      await tester.pump();
    }

    testWidgets('shows the average against the target', (tester) async {
      await pumpCard(tester, data: CoverageTier.fromJson(tierJson(10, 9, 27)), target: 2);
      expect(find.text('3.0×'), findsOneWidget);
      expect(find.text('/ 2× target'), findsOneWidget);
      expect(find.text('On track'), findsOneWidget);
      expect(find.text('27 total calls this month'), findsOneWidget);
    });

    testWidgets('flags a tier below its target', (tester) async {
      await pumpCard(tester, data: CoverageTier.fromJson(tierJson(10, 10, 10)), target: 3);
      expect(find.text('Below target'), findsOneWidget);
      expect(find.text('On track'), findsNothing);
    });

    testWidgets('says "no data" rather than 0× when nobody was met', (tester) async {
      // 0× would read as a failure; not having met anyone is a different fact.
      await pumpCard(tester, data: CoverageTier.fromJson(tierJson(5, 0, 0)), target: 2);
      expect(find.text('No data'), findsOneWidget);
      expect(find.text('—'), findsOneWidget);
      expect(find.text('Below target'), findsNothing);
    });

    testWidgets('singularises a lone call', (tester) async {
      await pumpCard(tester, data: CoverageTier.fromJson(tierJson(2, 1, 1)), target: 1);
      expect(find.text('1 total call this month'), findsOneWidget);
    });
  });

  group('gap tile', () {
    Future<void> pumpTile(WidgetTester tester, CoverageGap gap,
        {VoidCallback? onPlan}) async {
      tester.view.physicalSize = const Size(420, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(body: GapTile(gap: gap, onPlanVisit: onPlan ?? () {})),
      ));
      await tester.pump();
    }

    testWidgets('offers "Plan visit" for a doctor with no lapsed plan', (tester) async {
      await pumpTile(tester, const CoverageGap(doctorId: 'd1', name: 'Dr One', gapDays: 12));
      expect(find.text('Plan visit'), findsOneWidget);
      expect(find.text('Reschedule'), findsNothing);
      expect(find.text('Overdue plan'), findsNothing);
    });

    testWidgets('offers "Reschedule" when a planned visit already lapsed', (tester) async {
      await pumpTile(
        tester,
        const CoverageGap(
            doctorId: 'd1', name: 'Dr One', gapDays: 40, hasOverduePlan: true),
      );
      expect(find.text('Reschedule'), findsOneWidget);
      expect(find.text('Plan visit'), findsNothing);
      expect(find.text('Overdue plan'), findsOneWidget);
    });

    testWidgets('shows the last visit date, or says never', (tester) async {
      await pumpTile(
        tester,
        CoverageGap(
            doctorId: 'd1', name: 'Dr One', lastVisitAt: DateTime(2026, 6, 30)),
      );
      expect(find.text('Last visit 30 Jun 2026'), findsOneWidget);

      await pumpTile(tester, const CoverageGap(doctorId: 'd2', name: 'Dr Two'));
      expect(find.text('Never visited'), findsOneWidget);
    });

    testWidgets('the plan action fires with the right doctor', (tester) async {
      var tapped = 0;
      await pumpTile(
        tester,
        const CoverageGap(doctorId: 'd1', name: 'Dr One'),
        onPlan: () => tapped++,
      );
      await tester.tap(find.text('Plan visit'));
      await tester.pump();
      expect(tapped, 1);
    });
  });

  group('targets sheet', () {
    Future<CoveragePlan?> runSheet(
      WidgetTester tester, {
      required CoveragePlan plan,
      String? repName,
      required Future<void> Function(WidgetTester) interact,
    }) async {
      tester.view.physicalSize = const Size(420, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      CoveragePlan? result;
      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () async {
                  result = await Navigator.of(context).push<CoveragePlan>(
                    MaterialPageRoute(
                      builder: (_) => Scaffold(
                        body: CoverageTargetsSheet(plan: plan, repName: repName),
                      ),
                    ),
                  );
                },
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await interact(tester);
      await tester.pumpAndSettle();
      return result;
    }

    testWidgets('save stays disabled until something changes', (tester) async {
      await runSheet(
        tester,
        plan: CoveragePlan.fallback,
        interact: (t) async {
          final button = t.widget<PrButton>(
            find.widgetWithText(PrButton, 'Save targets'),
          );
          expect(button.onPressed, isNull);
        },
      );
    });

    testWidgets('stepping a target up returns the new plan', (tester) async {
      final result = await runSheet(
        tester,
        plan: CoveragePlan.fallback,
        interact: (t) async {
          await t.tap(find.byTooltip('Increase Category A visits'));
          await t.pump();
          await t.tap(find.text('Save targets'));
        },
      );
      expect(result, isNotNull);
      expect(result!.tierAFreq, 3, reason: 'default 2, stepped once');
      expect(result.tierBFreq, 1, reason: 'untouched fields are preserved');
    });

    testWidgets('the coverage goal steps in fives', (tester) async {
      final result = await runSheet(
        tester,
        plan: CoveragePlan.fallback,
        interact: (t) async {
          await t.tap(find.byTooltip('Increase Coverage goal'));
          await t.pump();
          await t.tap(find.text('Save targets'));
        },
      );
      expect(result!.coverageTargetPct, 85);
    });

    testWidgets('a target cannot be driven below zero', (tester) async {
      await runSheet(
        tester,
        plan: const CoveragePlan(
            tierAFreq: 0, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80),
        interact: (t) async {
          final decrease = t.widget<IconButton>(find.ancestor(
            of: find.byTooltip('Decrease Category A visits'),
            matching: find.byType(IconButton),
          ));
          expect(decrease.onPressed, isNull);
        },
      );
    });

    testWidgets('the goal cannot exceed 100', (tester) async {
      // The API rejects anything over 100, so the control must not offer it.
      await runSheet(
        tester,
        plan: const CoveragePlan(
            tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 100),
        interact: (t) async {
          final increase = t.widget<IconButton>(find.ancestor(
            of: find.byTooltip('Increase Coverage goal'),
            matching: find.byType(IconButton),
          ));
          expect(increase.onPressed, isNull);
        },
      );
    });

    testWidgets('names the rep when a manager edits their targets', (tester) async {
      await runSheet(
        tester,
        plan: CoveragePlan.fallback,
        repName: 'Asha Rao',
        interact: (t) async {
          expect(find.text('For Asha Rao'), findsOneWidget);
          expect(find.text('My coverage plan'), findsNothing);
        },
      );
    });
  });
}
