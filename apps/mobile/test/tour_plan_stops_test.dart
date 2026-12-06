// Planning a day with something other than a doctor.
//
// `POST /tour-plan` has always accepted `doctorIds`, `chemistIds`,
// `stockistIds` and `farmIds`, and `TourPlanDay` has always carried all four —
// but the only way to add anything but a doctor was the nearby panel, which
// requires the client to be geocoded *and* inside the search radius. A chemist
// with no saved coordinates could not be planned on either platform.
//
// Territory had the same shape of hole: accepted by the API, preserved on
// edit, settable by nothing.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/territories_api.dart';
import 'package:pharmarep_mobile/core/api/tour_plan_api.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/tour_plan/day_editor_sheet.dart';
import 'package:pharmarep_mobile/features/tour_plan/stop_picker.dart';

Doctor doctor(String id, String name, {String tier = 'A'}) =>
    Doctor(id: id, name: name, city: 'Pune', tier: tier, latitude: 18.5, longitude: 73.8);

VisitTarget target(VisitTargetType type, String id, String name, {bool located = true}) =>
    VisitTarget(
      type: type,
      id: id,
      name: name,
      subtitle: 'Pune',
      latitude: located ? 18.5 : null,
      longitude: located ? 73.8 : null,
    );

Territory territory(String id, String name) => Territory(
      id: id,
      name: name,
      city: 'Pune',
      reps: const [],
      activeDoctors: 0,
      monthVisits: 0,
    );

void main() {
  group('StopSelection', () {
    test('keeps the four buckets apart, because ids only differ within a type', () {
      final selection = StopSelection();
      selection.select(VisitTargetType.doctor, 'x1');
      selection.select(VisitTargetType.chemist, 'x1');
      expect(selection.contains(VisitTargetType.doctor, 'x1'), isTrue);
      expect(selection.contains(VisitTargetType.chemist, 'x1'), isTrue);
      expect(selection.contains(VisitTargetType.stockist, 'x1'), isFalse);
      expect(selection.total, 2);
    });

    test('toggle reports the state it landed in', () {
      final selection = StopSelection();
      expect(selection.toggle(VisitTargetType.farm, 'f1'), isTrue);
      expect(selection.toggle(VisitTargetType.farm, 'f1'), isFalse);
      expect(selection.isEmpty, isTrue);
    });

    test('keys are type-qualified, which is how the map identifies a stop', () {
      final selection = StopSelection(doctors: {'d1'}, chemists: {'c1'});
      expect(selection.keys, {'doctor:d1', 'chemist:c1'});
    });

    test('total counts every type, not just doctors', () {
      final selection = StopSelection(
        doctors: {'d1', 'd2'},
        chemists: {'c1'},
        stockists: {'s1'},
        farms: {'f1'},
      );
      expect(selection.total, 5);
    });
  });

  group('polyline decoding', () {
    test('decodes the shape OSRM returns', () {
      // The canonical example from Google's polyline spec.
      final points = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
      expect(points, hasLength(3));
      expect(points.first.lat, closeTo(38.5, 1e-5));
      expect(points.first.lng, closeTo(-120.2, 1e-5));
      expect(points.last.lat, closeTo(43.252, 1e-5));
      expect(points.last.lng, closeTo(-126.453, 1e-5));
    });

    test('an absent or empty geometry is simply no line', () {
      expect(decodePolyline(null), isEmpty);
      expect(decodePolyline(''), isEmpty);
    });

    test('a truncated geometry degrades to a shorter line rather than throwing', () {
      // A half-written coordinate at the end must not break the planner.
      final full = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
      final cut = decodePolyline('_p~iF~ps|U_ulLnnqC_mqN');
      expect(cut.length, lessThan(full.length));
      expect(cut, isNotEmpty);
    });

    test('garbage does not hang the decoder', () {
      expect(() => decodePolyline('!!!!!!!!'), returnsNormally);
    });
  });

  group('RouteOptimization', () {
    test('reads the geometry the endpoint has always returned', () {
      // Both clients dropped this field, so an "optimised" route could only be
      // seen as a reordered list, never as the roads it follows.
      final result = RouteOptimization.fromJson({
        'order': [0, 2, 1],
        'estimatedKm': 18.4,
        'estimatedMinutes': 42,
        'geometry': '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
      });
      expect(result.order, [0, 2, 1]);
      expect(result.estimatedKm, 18.4);
      expect(result.estimatedMinutes, 42);
      expect(result.geometry, hasLength(3));
    });

    test('a response without geometry still yields a usable order', () {
      final result = RouteOptimization.fromJson({'order': [1, 0], 'estimatedKm': 4.0});
      expect(result.order, [1, 0]);
      expect(result.geometry, isEmpty);
    });
  });

  group('day editor — stops of every type', () {
    Widget host({
      TourPlanDay? existing,
      bool editable = true,
      List<Territory>? territories,
      void Function(DayEditorResult?)? onResult,
    }) {
      final scopedTerritories = territories ?? [territory('t1', 'Pune West')];
      return ProviderScope(
          overrides: [
            doctorsQueryProvider.overrideWith((ref, q) async => [doctor('d1', 'Dr Rao')]),
            territoriesListProvider.overrideWith((ref) async => scopedTerritories),
            operationalTerritoriesProvider.overrideWith((ref) async => [
                  for (final item in scopedTerritories)
                    OperationalTerritory(
                      id: item.id, name: item.name, city: item.city,
                      isPrimary: item.id == 't1', isHead: false,
                      assignmentType: item.id == 't1' ? 'primary' : 'secondary',
                    ),
                ]),
            visitTargetsProvider(VisitTargetQuery(VisitTargetType.doctor, '', territoryId: scopedTerritories.first.id))
                .overrideWith((ref) async => [target(VisitTargetType.doctor, 'd1', 'Dr Rao')]),
            visitTargetsProvider(VisitTargetQuery(VisitTargetType.chemist, '', territoryId: scopedTerritories.first.id))
                .overrideWith((ref) async => [target(VisitTargetType.chemist, 'c1', 'Apollo Pharmacy')]),
            visitTargetsProvider(VisitTargetQuery(VisitTargetType.stockist, '', territoryId: scopedTerritories.first.id))
                .overrideWith((ref) async => [target(VisitTargetType.stockist, 's1', 'Sai Distributors')]),
            visitTargetsProvider(VisitTargetQuery(VisitTargetType.farm, '', territoryId: scopedTerritories.first.id))
                .overrideWith((ref) async => [target(VisitTargetType.farm, 'f1', 'Green Acres', located: false)]),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: ElevatedButton(
                    onPressed: () async {
                      final result = await Navigator.of(context).push<DayEditorResult>(
                        MaterialPageRoute(
                          builder: (_) => Scaffold(
                            body: DayEditorSheet(
                              date: DateTime(2026, 8, 12),
                              existing: existing,
                              editable: editable,
                            ),
                          ),
                        ),
                      );
                      onResult?.call(result);
                    },
                    child: const Text('open'),
                  ),
                ),
              ),
            ),
          ),
        );
    }

    Future<void> open(WidgetTester tester) async {
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
    }

    testWidgets('offers all four client types, not only doctors', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(host());
      await open(tester);

      expect(find.text('Doctors'), findsOneWidget);
      expect(find.text('Chemists'), findsOneWidget);
      expect(find.text('Stockists'), findsOneWidget);
      expect(find.text('Farms'), findsOneWidget);
    });

    testWidgets('a chemist can be selected and is saved on the day', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(host(onResult: (r) => captured = r));
      await open(tester);

      await tester.tap(find.text('Chemists'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Apollo Pharmacy'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Add day'));
      await tester.pumpAndSettle();

      final day = (captured! as DaySaved).day;
      // This is the payload field that no UI could previously populate.
      expect(day.chemistIds, ['c1']);
      expect(day.doctorIds, isEmpty);
    });

    testWidgets('the type chip carries its own count', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(host());
      await open(tester);
      await tester.tap(find.text('Stockists'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Sai Distributors'));
      await tester.pumpAndSettle();

      // Visible without switching back to that tab.
      expect(find.text('Stockists · 1'), findsOneWidget);
    });

    testWidgets('flags a client that cannot be mapped or routed', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(host());
      await open(tester);
      await tester.tap(find.text('Farms'));
      await tester.pumpAndSettle();

      // Green Acres has no coordinates — plannable, but not routable, and that
      // is worth knowing while planning rather than after.
      expect(find.byIcon(Icons.location_off_outlined), findsOneWidget);
    });

    testWidgets('an existing day reloads every type it was saved with', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(host(
        existing: TourPlanDay(
          date: DateTime(2026, 8, 12),
          workType: 'field',
          doctorIds: const ['d1'],
          chemistIds: const ['c1'],
          stockistIds: const ['s1'],
          farmIds: const ['f1'],
        ),
        onResult: (r) => captured = r,
      ));
      await open(tester);
      await tester.tap(find.text('Save changes'));
      await tester.pumpAndSettle();

      final day = (captured! as DaySaved).day;
      expect(day.doctorIds, ['d1']);
      expect(day.chemistIds, ['c1']);
      expect(day.stockistIds, ['s1']);
      expect(day.farmIds, ['f1']);
    });

    testWidgets('switching to a non-field day drops every type of stop', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(host(
        existing: TourPlanDay(
          date: DateTime(2026, 8, 12),
          workType: 'field',
          doctorIds: const ['d1'],
          chemistIds: const ['c1'],
        ),
        onResult: (r) => captured = r,
      ));
      await open(tester);
      await tester.tap(find.text('Meeting'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'Monthly review with the regional team');
      await tester.tap(find.text('Save changes'));
      await tester.pumpAndSettle();

      final day = (captured! as DaySaved).day;
      expect(day.workType, 'meeting');
      expect(day.doctorIds, isEmpty);
      expect(day.chemistIds, isEmpty);
    });
  });

  group('day editor — territory', () {
    Widget host({
      required List<Territory> territories,
      TourPlanDay? existing,
      void Function(DayEditorResult?)? onResult,
    }) =>
        ProviderScope(
          overrides: [
            doctorsQueryProvider.overrideWith((ref, q) async => const <Doctor>[]),
            territoriesListProvider.overrideWith((ref) async => territories),
            operationalTerritoriesProvider.overrideWith((ref) async => [
                  for (final item in territories)
                    OperationalTerritory(
                      id: item.id, name: item.name, city: item.city,
                      isPrimary: territories.isNotEmpty && item.id == territories.first.id,
                      isHead: false,
                      assignmentType: territories.isNotEmpty && item.id == territories.first.id ? 'primary' : 'secondary',
                    ),
                ]),
            if (territories.isEmpty)
              for (final type in kStopTypes)
                visitTargetsProvider(VisitTargetQuery(type, ''))
                    .overrideWith((ref) async => const <VisitTarget>[])
            else
              for (final item in territories)
                for (final type in kStopTypes)
                  visitTargetsProvider(VisitTargetQuery(type, '', territoryId: item.id))
                      .overrideWith((ref) async => const <VisitTarget>[]),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: ElevatedButton(
                    onPressed: () async {
                      final result = await Navigator.of(context).push<DayEditorResult>(
                        MaterialPageRoute(
                          builder: (_) => Scaffold(
                            body: DayEditorSheet(
                              date: DateTime(2026, 8, 12),
                              existing: existing,
                              editable: true,
                            ),
                          ),
                        ),
                      );
                      onResult?.call(result);
                    },
                    child: const Text('open'),
                  ),
                ),
              ),
            ),
          ),
        );

    testWidgets('can be chosen and is saved', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(host(
        territories: [territory('t1', 'Pune West'), territory('t2', 'Pune East')],
        onResult: (r) => captured = r,
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();

      // Tapping the field itself, not its floating label — the label is not
      // hit-testable and only reached the dropdown by falling through.
      await tester.tap(find.byType(DropdownButtonFormField<String?>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pune East').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Add day'));
      await tester.pumpAndSettle();

      // `DayInput.territoryId` was accepted by the API from the start and was
      // null on every plan either platform had ever produced.
      expect((captured! as DaySaved).day.territoryId, 't2');
    });

    testWidgets('is hidden entirely when the tenant has no territories', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(host(territories: const []));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      // Nothing to choose from, so no inert control either.
      expect(find.byType(DropdownButtonFormField<String?>), findsNothing);
      expect(find.text('Territory'), findsNothing);
    });

    testWidgets('an existing territory survives a save untouched', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      DayEditorResult? captured;
      await tester.pumpWidget(host(
        territories: [territory('t1', 'Pune West')],
        existing: TourPlanDay(
          date: DateTime(2026, 8, 12),
          workType: 'field',
          territoryId: 't1',
        ),
        onResult: (r) => captured = r,
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save changes'));
      await tester.pumpAndSettle();

      expect((captured! as DaySaved).day.territoryId, 't1');
    });
  });
}
