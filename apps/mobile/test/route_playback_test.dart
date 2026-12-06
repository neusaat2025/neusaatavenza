// Route playback.
//
// The web player steps one stored point per fixed tick. At one fix every 30
// seconds that produces a marker which teleports, and it spends as long
// replaying an hour parked outside a clinic as an hour of driving. This engine
// interpolates along the route and weights progress by *time between fixes*,
// so movement is continuous and a pause reads as a pause.
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/tracking_api.dart';
import 'package:pharmarep_mobile/features/tracking/route_playback.dart';

DateTime t(int minute) => DateTime.utc(2026, 8, 3, 9, minute);

TrailPoint point(double lat, double lng, int minute, {double speed = 20}) =>
    TrailPoint(lat: lat, lng: lng, at: t(minute), speedKmh: speed);

/// A ticker provider that never actually ticks — the engine's arithmetic is
/// exercised through `seek`, which needs no frame clock.
class _Vsync implements TickerProvider {
  final tickers = <Ticker>[];
  @override
  Ticker createTicker(TickerCallback onTick) {
    final ticker = Ticker(onTick);
    tickers.add(ticker);
    return ticker;
  }

  void disposeAll() {
    for (final ticker in tickers) {
      ticker.dispose();
    }
  }
}

void main() {
  // `Ticker.start` reaches for `SchedulerBinding.instance`.
  TestWidgetsFlutterBinding.ensureInitialized();

  late _Vsync vsync;
  late RoutePlayback playback;

  setUp(() {
    vsync = _Vsync();
    playback = RoutePlayback(vsync: vsync);
  });

  tearDown(() {
    playback.dispose();
    vsync.disposeAll();
  });

  group('empty and degenerate routes', () {
    test('a route with no points has nothing to replay', () {
      expect(playback.isEmpty, isTrue);
      expect(playback.frame, isNull);
    });

    test('a single point is not a route', () {
      playback.setPoints([point(19.1, 72.8, 0)]);
      expect(playback.isEmpty, isTrue);
      expect(playback.frame, isNull);
    });

    test('play on an empty route is a no-op rather than a crash', () {
      playback.play();
      expect(playback.playing, isFalse);
    });

    test('points that never advance in time still produce a usable route', () {
      // A device whose clock stood still. Falls back to even spacing rather
      // than dividing by a zero total.
      playback.setPoints([
        point(19.1, 72.8, 0),
        point(19.2, 72.9, 0),
        point(19.3, 73.0, 0),
      ]);
      expect(playback.isEmpty, isFalse);
      playback.seek(1);
      expect(playback.frame!.position.latitude, closeTo(19.3, 1e-6));
    });
  });

  group('interpolation', () {
    setUp(() {
      playback.setPoints([
        point(19.0, 72.0, 0),
        point(19.2, 72.0, 10),
        point(19.4, 72.0, 20),
      ]);
    });

    test('starts at the first fix', () {
      expect(playback.progress, 0);
      expect(playback.frame!.position.latitude, closeTo(19.0, 1e-6));
      expect(playback.frame!.at, t(0));
    });

    test('ends exactly on the last fix', () {
      playback.seek(1);
      expect(playback.frame!.position.latitude, closeTo(19.4, 1e-6));
      expect(playback.frame!.at, t(20));
    });

    test('the head sits between fixes, not on them', () {
      // Halfway through an evenly-timed three-point route is the middle fix.
      playback.seek(0.5);
      expect(playback.frame!.position.latitude, closeTo(19.2, 1e-6));

      // A quarter through is halfway along the first leg — a position no
      // stored point occupies. Stepping point-to-point could never land here.
      playback.seek(0.25);
      expect(playback.frame!.position.latitude, closeTo(19.1, 1e-6));
    });

    test('the clock interpolates with the position', () {
      playback.seek(0.25);
      expect(playback.frame!.at, t(5));
    });

    test('travelled route grows with the head and ends at it', () {
      playback.seek(0.25);
      final frame = playback.frame!;
      expect(frame.travelled.length, 2);
      expect(frame.travelled.last.latitude, closeTo(19.1, 1e-6));
    });
  });

  group('time weighting', () {
    test('a long pause takes proportionally longer to replay', () {
      // Two legs of equal distance: the first takes 1 minute, the second 60.
      // Weighted by index each would take half the replay; weighted by time
      // the slow leg dominates, which is what actually happened.
      playback.setPoints([
        point(19.0, 72.0, 0),
        point(19.1, 72.0, 1),
        point(19.2, 72.0, 61),
      ]);
      playback.seek(0.5);
      // Half the replay is still inside the long second leg.
      expect(playback.frame!.index, 1);
      expect(playback.frame!.position.latitude, greaterThan(19.1));
      expect(playback.frame!.position.latitude, lessThan(19.2));
    });

    test('a tracking gap cannot swallow the whole replay', () {
      // An eight-hour outage between two fixes is clamped, so the rest of the
      // day is still watchable instead of the head sitting still for the
      // entire duration.
      playback.setPoints([
        point(19.0, 72.0, 0),
        point(19.1, 72.0, 1),
        point(19.2, 72.0, 481),
        point(19.3, 72.0, 482),
      ]);
      playback.seek(1);
      expect(playback.frame!.position.latitude, closeTo(19.3, 1e-6));
      // The clamped gap is 120s against two 60s legs, so it is a little over
      // half the replay — not 99.6% of it.
      playback.seek(0.9);
      expect(playback.frame!.index, greaterThanOrEqualTo(2));
    });
  });

  group('transport controls', () {
    setUp(() {
      playback.setPoints([
        point(19.0, 72.0, 0),
        point(19.2, 72.0, 10),
        point(19.4, 72.0, 20),
      ]);
    });

    test('play then pause leaves the head where it was', () {
      playback.seek(0.5);
      playback.play();
      expect(playback.playing, isTrue);
      playback.pause();
      expect(playback.playing, isFalse);
      expect(playback.progress, closeTo(0.5, 1e-9));
    });

    test('stop rewinds to the beginning', () {
      playback.seek(0.8);
      playback.stop();
      expect(playback.playing, isFalse);
      expect(playback.progress, 0);
    });

    test('playing from the end starts over rather than showing one frame', () {
      playback.seek(1);
      expect(playback.finished, isTrue);
      playback.play();
      expect(playback.progress, 0);
      expect(playback.playing, isTrue);
    });

    test('scrubbing pauses, so the head stops fighting the finger', () {
      playback.play();
      playback.seek(0.3);
      expect(playback.playing, isFalse);
    });

    test('seek is clamped to the route', () {
      playback.seek(5);
      expect(playback.progress, 1);
      playback.seek(-3);
      expect(playback.progress, 0);
    });

    test('loading a new day resets the head and stops playback', () {
      playback.seek(0.7);
      playback.play();
      playback.setPoints([point(20.0, 73.0, 0), point(20.1, 73.0, 5)]);
      expect(playback.progress, 0);
      expect(playback.playing, isFalse);
    });
  });

  group('speed', () {
    test('cycles through every multiplier and wraps', () {
      expect(playback.speed, PlaybackSpeed.normal);
      playback.cycleSpeed();
      expect(playback.speed, PlaybackSpeed.double_);
      playback.cycleSpeed();
      expect(playback.speed, PlaybackSpeed.quadruple);
      playback.cycleSpeed();
      expect(playback.speed, PlaybackSpeed.octuple);
      playback.cycleSpeed();
      expect(playback.speed, PlaybackSpeed.half);
      playback.cycleSpeed();
      expect(playback.speed, PlaybackSpeed.normal);
    });

    test('every speed has a label and a positive multiplier', () {
      for (final speed in PlaybackSpeed.values) {
        expect(speed.label, isNotEmpty);
        expect(speed.multiplier, greaterThan(0));
      }
    });
  });

  group('jump to a moment', () {
    setUp(() {
      playback.setPoints([
        point(19.0, 72.0, 0),
        point(19.2, 72.0, 10),
        point(19.4, 72.0, 20),
      ]);
    });

    test('lands on the fix nearest the requested time', () {
      // This is what backs the timeline: tapping a visit moves the replay to
      // when it happened.
      playback.seekToTime(t(10));
      expect(playback.frame!.position.latitude, closeTo(19.2, 1e-6));
    });

    test('a time before the day clamps to the start', () {
      playback.seekToTime(t(-60));
      expect(playback.progress, 0);
    });

    test('a time after the day clamps to the end', () {
      playback.seekToTime(t(600));
      expect(playback.progress, 1);
    });
  });

  group('bearing', () {
    test('due north is 0 and due east is 90', () {
      expect(RoutePlayback.bearingBetween(point(19.0, 72.0, 0), point(19.1, 72.0, 1)),
          closeTo(0, 0.5));
      expect(RoutePlayback.bearingBetween(point(19.0, 72.0, 0), point(19.0, 72.1, 1)),
          closeTo(90, 0.5));
    });

    test('south and west come back in the 0-360 range, never negative', () {
      final south = RoutePlayback.bearingBetween(point(19.1, 72.0, 0), point(19.0, 72.0, 1));
      final west = RoutePlayback.bearingBetween(point(19.0, 72.1, 0), point(19.0, 72.0, 1));
      expect(south, closeTo(180, 0.5));
      expect(west, closeTo(270, 0.5));
    });

    test('two identical fixes point north rather than at a NaN angle', () {
      // A stationary rep produces exactly this, and a NaN rotation renders the
      // direction arrow as a blank.
      final bearing = RoutePlayback.bearingBetween(point(19.0, 72.0, 0), point(19.0, 72.0, 1));
      expect(bearing.isFinite, isTrue);
      expect(bearing, 0);
    });
  });
}
