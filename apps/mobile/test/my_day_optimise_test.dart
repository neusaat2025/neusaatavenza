// Optimising today's route from a chosen starting point.
//
// No new optimiser: `POST /tour-plan/optimize` calls OSRM `/trip` with
// `source: "first"` and `roundtrip: false`, which pins the first point sent as
// the start and orders the rest around it. "Start here, then optimise" is
// therefore just a matter of which point goes first in the request.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final section =
      File('lib/features/live/my_day_route_section.dart').readAsStringSync();
  final screen = File('lib/features/live/live_screen.dart').readAsStringSync();
  final code = section
      .split('\n')
      .where((l) => !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('///'))
      .join('\n');

  group('the start point decides the order', () {
    test('the chosen start is sent first, because index 0 is pinned', () {
      expect(code, contains("stops.add((id: '__me__'"));
      expect(code, contains('stops.add((id: start.id'));
    });

    test('current location is offered as well as any stop', () {
      expect(section, contains('My current location'));
      expect(code, contains('Geolocator.getCurrentPosition'));
    });

    test('the synthetic start is not treated as a stop to visit', () {
      // "Where I am now" orders the day; it is not somewhere the rep calls.
      expect(code, contains("stops[index].id != '__me__'"));
    });
  });

  group('what may be reordered', () {
    test('only stops still pending are sent', () {
      // A completed or missed stop is history — moving it would rewrite where
      // the rep has already been.
      expect(code, contains('widget.route.stops.where((s) => s.isPending)'));
    });

    test('settled stops keep their place at the front of the day', () {
      expect(code, contains('widget.route.stops.where((s) => !s.isPending)'));
      expect(code, contains('[...settled, ...sequence]'));
    });

    test('it refuses when there is nothing to decide', () {
      expect(code, contains('pending.length < 2'));
    });
  });

  group('applying the order', () {
    test('the route builder honours a chosen order', () {
      expect(screen, contains('final chosen = ref.watch(myDayOrderProvider)'));
      expect(screen, contains('ordered.sort('));
    });

    test('an unlisted stop sinks rather than jumping to the front', () {
      // A missing rank must not sort as 0.
      expect(screen, contains('1 << 30'));
    });

    test('no chosen order means the approved plan order stands', () {
      expect(screen, contains('if (chosen != null && chosen.isNotEmpty)'));
    });
  });

  group('saving the order', () {
    test("it persists onto the day's own routeOrder", () {
      // Not `/planner/reorder`: that writes a Redis key read by
      // `/planner/today`, the scored doctor slate, which is not the source My
      // Day uses — saving there would change nothing.
      expect(code, contains('saveDayOrder(date, full)'));
      expect(code, isNot(contains('reorder(')));
    });

    test('the order is applied before it is saved', () {
      // The map re-sequences immediately; the write is not on the critical path.
      final fn = code.substring(code.indexOf('Future<void> _optimise()'));
      expect(fn.indexOf('myDayOrderProvider.notifier'), lessThan(fn.indexOf('saveDayOrder')));
    });

    test('a failed save keeps the order rather than discarding it', () {
      // The rep's optimisation is still useful for today even if it cannot be
      // stored, so the failure is reported, not thrown away.
      expect(code, contains('var saved = true;'));
      expect(section, contains('could not be saved'));
    });

    test('success says the order was saved', () {
      expect(section, contains("Saved to today's plan"));
    });
  });

  group('the entry point', () {
    test('appears only when there is a choice to make', () {
      expect(code, contains('if (_active && remaining > 1)'));
    });

    test('is a labelled button, not a tooltip-only icon', () {
      // A tooltip needs a long-press on a phone, so an icon-only control reads
      // as an absent feature.
      expect(section, contains("label: const Text('Optimise route')"));
      expect(code, isNot(contains("tooltip: 'Optimise route'")));
    });

    test('is raised from the root navigator', () {
      expect(code, contains('rootNavigatorKey.currentContext'));
    });
  });
}
