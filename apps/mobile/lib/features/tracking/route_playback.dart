import 'dart:math' as math;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/tracking_api.dart';

/// How fast a replay runs.
///
/// Multipliers apply to a *compressed* clock, not real time: a nine-hour day
/// replayed at wall-clock speed is unwatchable, so the base rate covers the
/// whole route in [RoutePlayback.baseDuration] and the multiplier scales from
/// there.
enum PlaybackSpeed { half, normal, double_, quadruple, octuple }

extension PlaybackSpeedX on PlaybackSpeed {
  double get multiplier => switch (this) {
        PlaybackSpeed.half => 0.5,
        PlaybackSpeed.normal => 1,
        PlaybackSpeed.double_ => 2,
        PlaybackSpeed.quadruple => 4,
        PlaybackSpeed.octuple => 8,
      };

  String get label => switch (this) {
        PlaybackSpeed.half => '0.5×',
        PlaybackSpeed.normal => '1×',
        PlaybackSpeed.double_ => '2×',
        PlaybackSpeed.quadruple => '4×',
        PlaybackSpeed.octuple => '8×',
      };

  PlaybackSpeed get next => switch (this) {
        PlaybackSpeed.half => PlaybackSpeed.normal,
        PlaybackSpeed.normal => PlaybackSpeed.double_,
        PlaybackSpeed.double_ => PlaybackSpeed.quadruple,
        PlaybackSpeed.quadruple => PlaybackSpeed.octuple,
        PlaybackSpeed.octuple => PlaybackSpeed.half,
      };
}

/// Where the replay head currently is.
@immutable
class PlaybackFrame {
  const PlaybackFrame({
    required this.position,
    required this.at,
    required this.speedKmh,
    required this.bearing,
    required this.index,
    required this.travelled,
  });

  /// Interpolated position — not a stored point, so the marker glides rather
  /// than jumping between fixes 30 seconds apart.
  final LatLng position;

  /// Interpolated capture time, so the clock reads continuously too.
  final DateTime at;
  final double speedKmh;

  /// Degrees clockwise from north — which way the rep was heading. Drives the
  /// direction arrow.
  final double bearing;

  /// Index of the last stored point at or before the head.
  final int index;

  /// The route up to the head, for the "already travelled" polyline.
  final List<LatLng> travelled;
}

/// Replays a day's route.
///
/// Movement is interpolated *along the polyline by elapsed fraction* rather
/// than stepped point-to-point. Stepping is what the web player does, and at
/// one fix every 30 seconds it produces a marker that teleports; interpolating
/// gives continuous motion regardless of how sparse the fixes are.
///
/// Drives itself from a [Ticker], so it is bound to the device's frame clock
/// and stops cleanly when the screen is disposed or backgrounded.
class RoutePlayback extends ChangeNotifier {
  RoutePlayback({required TickerProvider vsync, List<TrailPoint> points = const []}) {
    _ticker = vsync.createTicker(_onTick);
    setPoints(points);
  }

  /// How long a full replay takes at 1×. Chosen so a typical day reads as a
  /// journey rather than a slideshow, and a long one is still watchable.
  static const Duration baseDuration = Duration(seconds: 40);

  late final Ticker _ticker;
  List<TrailPoint> _points = const [];

  /// Cumulative distance-free progress weights: each point's fractional offset
  /// along the route, keyed on *time* so a fast stretch covers more ground per
  /// second than a slow one and pauses read as pauses.
  List<double> _offsets = const [];

  double _progress = 0;
  Duration _lastTick = Duration.zero;
  PlaybackSpeed _speed = PlaybackSpeed.normal;
  bool _playing = false;

  List<TrailPoint> get points => _points;
  bool get playing => _playing;
  bool get isEmpty => _points.length < 2;
  PlaybackSpeed get speed => _speed;

  /// 0…1 along the route.
  double get progress => _progress;

  /// True once the head has reached the end.
  bool get finished => _progress >= 1;

  void setPoints(List<TrailPoint> value) {
    _points = value;
    _offsets = _computeOffsets(value);
    _progress = 0;
    _playing = false;
    if (_ticker.isActive) _ticker.stop();
    notifyListeners();
  }

  /// Fractional offset of each point, weighted by the time between fixes.
  ///
  /// Weighting by index instead would make an hour parked at a clinic take the
  /// same replay time as an hour of driving, and would compress a burst of
  /// closely-spaced fixes into a blur.
  static List<double> _computeOffsets(List<TrailPoint> points) {
    if (points.length < 2) return const [];
    final gaps = <double>[0];
    var total = 0.0;
    for (var i = 1; i < points.length; i++) {
      // Clamped: a tracking gap must not swallow the whole replay, and a
      // non-positive delta (a clock that stepped backwards) must not make the
      // offsets non-monotonic.
      final seconds = points[i].at.difference(points[i - 1].at).inMilliseconds / 1000;
      total += seconds.clamp(0.5, 120);
      gaps.add(total);
    }
    if (total <= 0) {
      return [for (var i = 0; i < points.length; i++) i / (points.length - 1)];
    }
    return [for (final gap in gaps) gap / total];
  }

  void play() {
    if (isEmpty) return;
    // Replaying from the end would show one static frame; start over instead.
    if (finished) _progress = 0;
    _playing = true;
    _lastTick = Duration.zero;
    if (!_ticker.isActive) _ticker.start();
    notifyListeners();
  }

  void pause() {
    _playing = false;
    if (_ticker.isActive) _ticker.stop();
    notifyListeners();
  }

  void toggle() => _playing ? pause() : play();

  /// Back to the start, stopped.
  void stop() {
    _playing = false;
    if (_ticker.isActive) _ticker.stop();
    _progress = 0;
    notifyListeners();
  }

  void setSpeed(PlaybackSpeed value) {
    _speed = value;
    notifyListeners();
  }

  void cycleSpeed() => setSpeed(_speed.next);

  /// Scrub. Pauses first — a moving head under the user's finger fights them.
  void seek(double value) {
    _progress = value.clamp(0, 1);
    if (_playing) pause();
    notifyListeners();
  }

  /// Jump to the frame nearest a wall-clock time. Backs the timeline: tapping
  /// a visit moves the replay to when it happened.
  void seekToTime(DateTime target) {
    if (_points.length < 2) return;
    var best = 0;
    var bestDelta = (target.difference(_points.first.at)).abs();
    for (var i = 1; i < _points.length; i++) {
      final delta = (target.difference(_points[i].at)).abs();
      if (delta < bestDelta) {
        bestDelta = delta;
        best = i;
      }
    }
    seek(_offsets.isEmpty ? 0 : _offsets[best]);
  }

  void _onTick(Duration elapsed) {
    if (!_playing || isEmpty) return;
    final delta = _lastTick == Duration.zero
        ? Duration.zero
        : elapsed - _lastTick;
    _lastTick = elapsed;
    if (delta == Duration.zero) {
      notifyListeners();
      return;
    }
    final step = delta.inMicroseconds /
        baseDuration.inMicroseconds *
        _speed.multiplier;
    _progress += step;
    if (_progress >= 1) {
      _progress = 1;
      _playing = false;
      _ticker.stop();
    }
    notifyListeners();
  }

  /// The current head, or null when there is nothing to replay.
  PlaybackFrame? get frame {
    if (_points.length < 2 || _offsets.length != _points.length) return null;

    // Last point at or before the head.
    var index = 0;
    for (var i = 1; i < _offsets.length; i++) {
      if (_offsets[i] > _progress) break;
      index = i;
    }
    final next = index + 1 < _points.length ? index + 1 : index;
    final from = _points[index];
    final to = _points[next];

    final span = _offsets[next] - _offsets[index];
    final t = span <= 0 ? 0.0 : ((_progress - _offsets[index]) / span).clamp(0.0, 1.0);

    final lat = from.lat + (to.lat - from.lat) * t;
    final lng = from.lng + (to.lng - from.lng) * t;
    final at = from.at.add(
      Duration(milliseconds: (to.at.difference(from.at).inMilliseconds * t).round()),
    );

    return PlaybackFrame(
      position: LatLng(lat, lng),
      at: at,
      speedKmh: from.speedKmh + (to.speedKmh - from.speedKmh) * t,
      bearing: bearingBetween(from, to),
      index: index,
      travelled: [
        for (var i = 0; i <= index; i++) LatLng(_points[i].lat, _points[i].lng),
        LatLng(lat, lng),
      ],
    );
  }

  /// Initial bearing from one point to the next, in degrees clockwise from
  /// north. Two identical fixes have no direction, so the arrow points north
  /// rather than to a NaN angle.
  static double bearingBetween(TrailPoint from, TrailPoint to) {
    const toRad = math.pi / 180;
    final lat1 = from.lat * toRad;
    final lat2 = to.lat * toRad;
    final dLng = (to.lng - from.lng) * toRad;
    final y = math.sin(dLng) * math.cos(lat2);
    final x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dLng);
    if (x == 0 && y == 0) return 0;
    return (math.atan2(y, x) / toRad + 360) % 360;
  }

  @override
  void dispose() {
    // Disposing a running ticker asserts, and a screen can be popped mid-replay.
    if (_ticker.isActive) _ticker.stop();
    _ticker.dispose();
    super.dispose();
  }
}
