// The day timeline.
//
// The old panel listed visits and nothing else, so the two things a manager
// checks first — when the rep started and when they stopped — were absent, and
// a two-hour gap between visits looked identical to a two-minute one.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/tracking_api.dart';
import 'package:pharmarep_mobile/features/tracking/day_timeline.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

DateTime t(int hour, [int minute = 0]) => DateTime.utc(2026, 8, 3, hour, minute).toLocal();
int unix(int hour, [int minute = 0]) =>
    DateTime.utc(2026, 8, 3, hour, minute).millisecondsSinceEpoch ~/ 1000;

TrailPoint point(double lat, double lng, int hour, [int minute = 0]) =>
    TrailPoint(lat: lat, lng: lng, at: t(hour, minute), speedKmh: 20);

TrailSegment segment({
  required int sequence,
  required int startHour,
  int? endHour,
  double distanceKm = 10,
  int activeMin = 240,
  String status = 'completed',
  List<TrailPoint> trail = const [],
}) =>
    TrailSegment(
      id: 'seg-$sequence',
      sequence: sequence,
      status: status,
      trail: trail,
      distanceKm: distanceKm,
      activeMin: activeMin,
      startedAt: t(startHour),
      endedAt: endHour == null ? null : t(endHour),
      effectiveEndAt: endHour == null ? null : t(endHour),
    );

TrailVisit visit({
  required String name,
  int? arriveHour,
  int? departHour,
  String status = 'completed',
  double? lat = 19.1,
  double? lng = 72.8,
}) =>
    TrailVisit(
      id: name,
      name: name,
      status: status,
      lat: lat,
      lng: lng,
      arrivedAt: arriveHour == null ? null : t(arriveHour),
      departedAt: departHour == null ? null : t(departHour),
    );

DailyTrail day({
  List<TrailSegment> segments = const [],
  List<TrailVisit> visits = const [],
  List<TrailPoint> trail = const [],
}) =>
    DailyTrail(
      repId: 'rep-1',
      repName: 'Asha',
      date: '2026-08-03',
      trail: trail,
      segments: segments,
      stats: TrailStats.empty,
      visits: visits,
    );

void main() {
  group('check-in and check-out', () {
    test('both ends of a session appear', () {
      final events = buildDayTimeline(day(segments: [segment(sequence: 1, startHour: 9, endHour: 13)]));
      expect(events.map((e) => e.kind), containsAll([DayEventKind.checkIn, DayEventKind.checkOut]));
      expect(events.first.title, 'Checked in');
    });

    test('an open session has no check-out yet', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, status: 'active'),
      ]));
      expect(events.where((e) => e.kind == DayEventKind.checkOut), isEmpty);
    });

    test('several sessions are numbered so they can be told apart', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, endHour: 13),
        segment(sequence: 2, startHour: 15, endHour: 18),
      ]));
      expect(events.where((e) => e.title == 'Checked in (1)'), hasLength(1));
      expect(events.where((e) => e.title == 'Checked in (2)'), hasLength(1));
    });

    test('a session closed without a check-out is flagged', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, endHour: 13, status: 'auto_closed'),
      ]));
      final checkout = events.firstWhere((e) => e.kind == DayEventKind.checkOut);
      expect(checkout.badge, 'no checkout');
    });

    test('check-in carries the position of its first fix, so it is tappable', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, endHour: 13, trail: [point(19.05, 72.82, 9)]),
      ]));
      final checkIn = events.firstWhere((e) => e.kind == DayEventKind.checkIn);
      expect(checkIn.position, isNotNull);
      expect(checkIn.position!.latitude, closeTo(19.05, 1e-6));
    });
  });

  group('breaks', () {
    test('the gap between two sessions becomes a break with its length', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, endHour: 13),
        segment(sequence: 2, startHour: 15, endHour: 18),
      ]));
      final breaks = events.where((e) => e.kind == DayEventKind.breakGap).toList();
      expect(breaks, hasLength(1));
      expect(breaks.single.subtitle, contains('2h 0m'));
    });

    test('a single unbroken session produces no break', () {
      final events = buildDayTimeline(day(segments: [segment(sequence: 1, startHour: 9, endHour: 18)]));
      expect(events.where((e) => e.kind == DayEventKind.breakGap), isEmpty);
    });

    test('a break has no position, because it happened over a period not a place', () {
      final events = buildDayTimeline(day(segments: [
        segment(sequence: 1, startHour: 9, endHour: 13),
        segment(sequence: 2, startHour: 15, endHour: 18),
      ]));
      expect(events.firstWhere((e) => e.kind == DayEventKind.breakGap).position, isNull);
    });
  });

  group('visits', () {
    test('a visit with an arrival is placed at that time', () {
      final events = buildDayTimeline(day(visits: [visit(name: 'Dr Rao', arriveHour: 10)]));
      final entry = events.firstWhere((e) => e.kind == DayEventKind.visit);
      expect(entry.title, 'Dr Rao');
      expect(entry.at.hour, t(10).hour);
      expect(entry.badgeTone, PrBadgeTone.success);
    });

    test('dwell time is shown when both ends are known', () {
      final events = buildDayTimeline(day(visits: [
        visit(name: 'Dr Rao', arriveHour: 10, departHour: 11),
      ]));
      expect(events.firstWhere((e) => e.kind == DayEventKind.visit).subtitle, contains('60 min on site'));
    });

    test('a visit with no time at all is left off the chronology', () {
      // It has no place on a timeline, and guessing one would be a fiction.
      final events = buildDayTimeline(day(visits: [visit(name: 'Dr Rao')]));
      expect(events.where((e) => e.kind == DayEventKind.visit), isEmpty);
    });

    test('a visit with no coordinates is listed but not tappable', () {
      final events = buildDayTimeline(day(visits: [
        visit(name: 'Dr Rao', arriveHour: 10, lat: null, lng: null),
      ]));
      expect(events.firstWhere((e) => e.kind == DayEventKind.visit).position, isNull);
    });
  });

  group('milestones', () {
    test('the furthest point of the day is called out', () {
      final events = buildDayTimeline(day(trail: [
        point(19.0, 72.0, 9),
        point(19.3, 72.0, 11), // ~33 km north
        point(19.05, 72.0, 13),
      ]));
      final milestone = events.firstWhere((e) => e.kind == DayEventKind.milestone);
      expect(milestone.title, 'Furthest point');
      expect(milestone.subtitle, contains('km from where the day started'));
    });

    test('a rep who never left the block gets no milestone', () {
      // Under a kilometre is noise, not a milestone.
      final events = buildDayTimeline(day(trail: [
        point(19.0, 72.0, 9),
        point(19.001, 72.0, 11),
      ]));
      expect(events.where((e) => e.kind == DayEventKind.milestone), isEmpty);
    });
  });

  group('ordering', () {
    test('everything is merged into one chronology', () {
      final events = buildDayTimeline(day(
        segments: [
          segment(sequence: 1, startHour: 9, endHour: 13),
          segment(sequence: 2, startHour: 15, endHour: 18),
        ],
        visits: [
          visit(name: 'Dr Late', arriveHour: 16),
          visit(name: 'Dr Early', arriveHour: 10),
        ],
      ));
      final times = events.map((e) => e.at).toList();
      for (var i = 1; i < times.length; i++) {
        expect(times[i].isBefore(times[i - 1]), isFalse, reason: 'events must be in order');
      }
      // The morning visit lands between the first check-in and check-out.
      final names = events.map((e) => e.title).toList();
      expect(names.indexOf('Dr Early'), greaterThan(names.indexOf('Checked in (1)')));
      expect(names.indexOf('Dr Early'), lessThan(names.indexOf('Checked out (1)')));
      expect(names.indexOf('Dr Late'), greaterThan(names.indexOf('Checked in (2)')));
    });

    test('an empty day produces an empty timeline rather than throwing', () {
      expect(buildDayTimeline(day()), isEmpty);
    });
  });

  group('visitStatusTone', () {
    test('covers the states the route emits', () {
      expect(visitStatusTone('completed'), PrBadgeTone.success);
      expect(visitStatusTone('in_progress'), PrBadgeTone.info);
      expect(visitStatusTone('checked_in'), PrBadgeTone.info);
      expect(visitStatusTone('planned'), PrBadgeTone.brand);
      expect(visitStatusTone('arrived'), PrBadgeTone.brand);
      expect(visitStatusTone('skipped'), PrBadgeTone.danger);
      expect(visitStatusTone('missed'), PrBadgeTone.danger);
      expect(visitStatusTone('whatever'), PrBadgeTone.neutral);
    });
  });

  group('trail parsing gains accuracy', () {
    test('reads a fifth tuple element as GPS accuracy', () {
      final parsed = TrailPoint.fromTuple([19.1, 72.8, unix(9), 24.0, 12.5]);
      expect(parsed!.accuracyM, 12.5);
    });

    test('a four-element tuple — a compacted track — reports no accuracy', () {
      expect(TrailPoint.fromTuple([19.1, 72.8, unix(9), 24.0])!.accuracyM, isNull);
    });

    test('a nonsense accuracy is dropped rather than displayed', () {
      expect(TrailPoint.fromTuple([19.1, 72.8, unix(9), 24.0, -5])!.accuracyM, isNull);
      expect(TrailPoint.fromTuple([19.1, 72.8, unix(9), 24.0, double.nan])!.accuracyM, isNull);
    });
  });

  group('movement statistics', () {
    test('reads the moving/idle split and accuracy the route now sends', () {
      final stats = TrailStats.fromJson({
        'distanceKm': 36.4,
        'activeMin': 420,
        'pointCount': 800,
        'avgSpeed': 22.0,
        'maxSpeed': 68.0,
        'movingMin': 180,
        'idleMin': 210,
        'gapMin': 30,
        'avgAccuracy': 14.2,
      });
      expect(stats.movingMin, 180);
      expect(stats.idleMin, 210);
      expect(stats.gapMin, 30);
      expect(stats.avgAccuracyM, 14.2);
    });

    test('an older payload without them reads as zero, not as missing', () {
      final stats = TrailStats.fromJson({'distanceKm': 5.0, 'activeMin': 60});
      expect(stats.movingMin, 0);
      expect(stats.idleMin, 0);
      expect(stats.avgAccuracyM, isNull);
    });
  });
}
