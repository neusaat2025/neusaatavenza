// The Daily Plan map.
//
// The route card has always shown "Suggested route · N stops · X km · ~H hrs"
// with nothing underneath it — partly because `/daily-plan` returned no
// coordinates, so there was nothing to draw.
//
// It shows the plan; it does not re-plan. The order is the slot order, which is
// what the rep arranged and the manager approved, and the polyline just joins
// those points in that sequence.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/planner/day_route_map.dart';
import 'package:pharmarep_mobile/features/planner/planner_engine.dart';

void main() {
  PlannedSlot slot(
    String id, {
    double? lat,
    double? lng,
    PlannedSlotStatus status = PlannedSlotStatus.planned,
    String type = 'doctor',
  }) =>
      PlannedSlot(
        doctorId: id,
        doctorName: 'Stop $id',
        stopType: type,
        tier: 'B',
        startAt: DateTime(2026, 8, 13, 9),
        estimatedMinutes: 20,
        travelMinutesFromPrev: 0,
        distanceKmFromPrev: 0,
        lat: lat,
        lng: lng,
        status: status,
      );

  Future<void> pump(WidgetTester tester, List<PlannedSlot> slots) async {
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.light(),
      home: Scaffold(body: DayRouteMap(slots: slots)),
    ));
    // FlutterMap resolves its camera after first layout, so markers are not
    // built on the initial frame.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
  }

  testWidgets('says so plainly when nothing is planned', (tester) async {
    await pump(tester, const []);
    expect(find.textContaining('No stops planned'), findsOneWidget);
  });

  testWidgets('explains an unplottable plan rather than showing a blank map',
      (tester) async {
    // A plan of clients who were never geocoded is a data problem the rep can
    // act on. An empty world view would read as a broken screen.
    await pump(tester, [slot('a'), slot('b')]);
    expect(find.textContaining('saved location'), findsOneWidget);
  });

  group('which stops get plotted', () {
    // Tested through `plottableStops` rather than by finding pins: FlutterMap
    // culls markers outside the visible region, so a widget test in an 800x600
    // surface cannot honestly assert what was drawn. This is the part with a
    // decision in it; the drawing needs a device.

    test('numbers the pins by visiting order', () {
      final plotted = plottableStops([
        slot('a', lat: 12.97, lng: 77.59),
        slot('b', lat: 12.95, lng: 77.60),
        slot('c', lat: 12.93, lng: 77.62),
      ]);
      expect(plotted.map((p) => p.order), [1, 2, 3]);
      expect(plotted.map((p) => p.slot.doctorId), ['a', 'b', 'c']);
    });

    test('numbering stays contiguous around an unplottable stop', () {
      // The middle stop has no coordinates. Numbering by list index would draw
      // pins 1 and 3 — and a 3 with no 2 anywhere reads as a missing pin.
      final plotted = plottableStops([
        slot('a', lat: 12.97, lng: 77.59),
        slot('b'),
        slot('c', lat: 12.93, lng: 77.62),
      ]);
      expect(plotted.map((p) => p.order), [1, 2]);
      expect(plotted.map((p) => p.slot.doctorId), ['a', 'c']);
    });

    test('drops stops with no location but keeps the rest', () {
      expect(plottableStops([slot('a'), slot('b')]), isEmpty);
    });

    test('plots every client type, not just doctors', () {
      final plotted = plottableStops([
        slot('a', lat: 12.97, lng: 77.59, type: 'chemist'),
        slot('b', lat: 12.95, lng: 77.60, type: 'stockist'),
        slot('c', lat: 12.93, lng: 77.62, type: 'farm'),
      ]);
      expect(plotted.map((p) => p.slot.stopType), ['chemist', 'stockist', 'farm']);
    });

    test('keeps completed and missed stops on the map', () {
      // The day's shape is the whole route, not only what is left.
      final plotted = plottableStops([
        slot('a', lat: 12.97, lng: 77.59, status: PlannedSlotStatus.done),
        slot('b', lat: 12.95, lng: 77.60, status: PlannedSlotStatus.skipped),
        slot('c', lat: 12.93, lng: 77.62),
      ]);
      expect(plotted, hasLength(3));
    });

    test('rejects coordinates that are out of range', () {
      // `safeLatLng` guards this; a bad row must not throw inside build.
      expect(plottableStops([slot('a', lat: 999, lng: 77.59)]), isEmpty);
    });
  });
}
