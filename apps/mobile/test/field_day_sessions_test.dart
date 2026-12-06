// Multiple check-ins and check-outs in a single field day.
//
// The old model had one of each. `FieldDaySessionModel.active` was the only
// state anyone read, checkout produced a terminal `completed`, and the status
// card offered "Start day" or nothing — a rep who checked out for lunch had no
// way back in, and the day's duration was measured from the first check-in to
// the last check-out, billing the break as work.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/core/api/tracking_api.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_controller.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_status_card.dart';

DateTime t(String iso) => DateTime.parse(iso).toLocal();

FieldDaySegmentModel segment({
  required int sequence,
  required String start,
  String? end,
  double distanceKm = 0,
}) =>
    FieldDaySegmentModel(
      id: 'seg-$sequence',
      sequence: sequence,
      status: end == null ? 'active' : 'completed',
      startedAt: t(start),
      endedAt: end == null ? null : t(end),
      effectiveEndAt: end == null ? null : t(end),
      distanceKm: distanceKm,
    );

FieldDaySessionModel session({
  required String status,
  List<FieldDaySegmentModel> segments = const [],
  List<FieldDayStopModel> stops = const [],
  DateTime? effectiveCheckoutAt,
  double distanceKm = 0,
}) =>
    FieldDaySessionModel(
      id: 'fd1',
      status: status,
      startedAt: segments.isEmpty ? t('2026-08-03T03:30:00Z') : segments.first.startedAt,
      stops: stops,
      segments: segments,
      lastSequence: 100,
      trackingHealth: 'healthy',
      requiresReview: false,
      effectiveCheckoutAt: effectiveCheckoutAt,
      distanceKm: distanceKm,
    );

void main() {
  group('FieldDaySessionModel states', () {
    test('paused is an open day, not a finished one', () {
      final day = session(status: 'paused', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
      ]);
      expect(day.active, isFalse);
      expect(day.paused, isTrue);
      // The whole point: the rep can come back after lunch.
      expect(day.resumable, isTrue);
      expect(day.openSegment, isNull);
    });

    test('an auto-closed day cannot be resumed', () {
      expect(session(status: 'auto_closed').resumable, isFalse);
    });

    test('active exposes the open check-in', () {
      final open = segment(sequence: 2, start: '2026-08-03T09:30:00Z');
      final day = session(status: 'active', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
        open,
      ]);
      expect(day.active, isTrue);
      expect(day.openSegment?.id, open.id);
    });
  });

  group('worked time', () {
    test('excludes the break between a check-out and the next check-in', () {
      // 4h + 3h across a 2h lunch. Measured end-to-end it would read 9h.
      final day = session(status: 'paused', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
        segment(sequence: 2, start: '2026-08-03T09:30:00Z', end: '2026-08-03T12:30:00Z'),
      ]);
      expect(day.workedToday().inMinutes, 7 * 60);
      expect(day.sessionCount, 2);
    });

    test('counts an open check-in up to now', () {
      final day = session(status: 'active', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
        segment(sequence: 2, start: '2026-08-03T09:30:00Z'),
      ]);
      expect(day.workedToday(t('2026-08-03T11:00:00Z')).inMinutes, 4 * 60 + 90);
    });

    test('never goes negative when a device clock ran backwards', () {
      final day = session(status: 'paused', segments: [
        segment(sequence: 1, start: '2026-08-03T12:00:00Z', end: '2026-08-03T09:00:00Z'),
      ]);
      expect(day.workedToday().inMinutes, 0);
    });

    test('falls back to the day span when the server sent no segments', () {
      // A day recorded before segments existed still has to report something.
      final day = session(status: 'paused', effectiveCheckoutAt: t('2026-08-03T07:30:00Z'));
      expect(day.workedToday().inMinutes, 4 * 60);
      expect(day.sessionCount, 1);
    });
  });

  group('FieldDaySessionModel.fromJson', () {
    test('reads the segment list the server sends', () {
      final day = FieldDaySessionModel.fromJson({
        'id': 'fd1',
        'status': 'paused',
        'startedAt': '2026-08-03T03:30:00.000Z',
        'stops': [],
        'segments': [
          {
            'id': 'seg-1', 'sequence': 1, 'status': 'completed',
            'startedAt': '2026-08-03T03:30:00.000Z',
            'endedAt': '2026-08-03T07:30:00.000Z',
            'effectiveEndAt': '2026-08-03T07:30:00.000Z',
            'distanceKm': 22.2,
          },
          {
            'id': 'seg-2', 'sequence': 2, 'status': 'active',
            'startedAt': '2026-08-03T09:30:00.000Z',
            'distanceKm': 4.1,
          },
        ],
      });
      expect(day.segments, hasLength(2));
      expect(day.segments.first.distanceKm, 22.2);
      expect(day.openSegment?.id, 'seg-2');
      expect(day.sessionCount, 2);
    });

    test('survives a payload with no segments at all', () {
      final day = FieldDaySessionModel.fromJson({
        'id': 'fd1', 'status': 'active', 'startedAt': '2026-08-03T03:30:00.000Z',
      });
      expect(day.segments, isEmpty);
      expect(day.sessionCount, 1);
    });

    test('round-trips through toJson, which is what the offline cache stores', () {
      final day = session(status: 'paused', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z', distanceKm: 9.5),
      ]);
      final restored = FieldDaySessionModel.fromJson(day.toJson());
      expect(restored.segments, hasLength(1));
      expect(restored.segments.first.distanceKm, 9.5);
      expect(restored.paused, isTrue);
    });
  });

  group('status card', () {
    Widget host(FieldDaySessionModel? value) => ProviderScope(
          overrides: [
            fieldDayControllerProvider.overrideWith(() => _StubController(value)),
            fieldDayConfigProvider.overrideWith((ref) async => const FieldDayConfig()),
          ],
          child: const MaterialApp(
            home: Scaffold(body: SingleChildScrollView(child: FieldDayStatusCard())),
          ),
        );

    testWidgets('offers a way back in after a check-out', (tester) async {
      await tester.pumpWidget(host(session(status: 'paused', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
      ], effectiveCheckoutAt: t('2026-08-03T07:30:00Z'))));
      await tester.pumpAndSettle();

      expect(find.text('Checked out'), findsOneWidget);
      // Before segments, this state rendered "Field day completed" with no
      // action at all — the rep's day was over whether they meant it or not.
      expect(find.text('Check in again'), findsOneWidget);
      expect(find.text('Check out'), findsNothing);
    });

    testWidgets('offers check-out while a session is open', (tester) async {
      await tester.pumpWidget(host(session(status: 'active', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z'),
      ])));
      await tester.pumpAndSettle();

      expect(find.text('Field day active'), findsOneWidget);
      expect(find.text('Check out'), findsOneWidget);
      expect(find.text('Check in again'), findsNothing);
    });

    testWidgets('shows the check-in count once there is more than one', (tester) async {
      await tester.pumpWidget(host(session(status: 'active', segments: [
        segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z'),
        segment(sequence: 2, start: '2026-08-03T09:30:00Z'),
      ])));
      await tester.pumpAndSettle();

      expect(find.textContaining('2 check-ins'), findsOneWidget);
    });

    testWidgets('a terminal day offers nothing to press', (tester) async {
      await tester.pumpWidget(host(session(
        status: 'auto_closed',
        segments: [segment(sequence: 1, start: '2026-08-03T03:30:00Z', end: '2026-08-03T07:30:00Z')],
        effectiveCheckoutAt: t('2026-08-03T07:30:00Z'),
      )));
      await tester.pumpAndSettle();

      expect(find.text('Check in again'), findsNothing);
      expect(find.text('Check out'), findsNothing);
    });

    testWidgets('an untouched day still offers Start day', (tester) async {
      await tester.pumpWidget(host(null));
      await tester.pumpAndSettle();
      expect(find.text('Start day'), findsOneWidget);
    });
  });

  group('DailyTrail segments', () {
    test('reads one trail per work session', () {
      final day = DailyTrail.fromJson({
        'mr': {'id': 'rep-1', 'name': 'Asha'},
        'date': '2026-08-03',
        'trail': [
          [19.11, 72.86, 1785000000, 0],
          [19.05, 72.82, 1785010000, 3],
        ],
        'segments': [
          {
            'id': 'seg-1', 'sequence': 1, 'status': 'completed',
            'distanceKm': 22.2, 'activeMin': 240,
            'trail': [[19.11, 72.86, 1785000000, 0]],
          },
          {
            'id': 'seg-2', 'sequence': 2, 'status': 'completed',
            'distanceKm': 14.2, 'activeMin': 180,
            'trail': [[19.05, 72.82, 1785010000, 3]],
          },
        ],
      });
      expect(day.segments, hasLength(2));
      expect(day.sessionCount, 2);
      expect(day.segments.first.distanceKm, 22.2);
      expect(day.segments.last.activeMin, 180);
    });

    test('treats a segment-less payload as one continuous session', () {
      // A day recorded before the split, or an older server. The map must still
      // draw rather than going blank.
      final day = DailyTrail.fromJson({
        'mr': {'id': 'rep-1', 'name': 'Asha'},
        'trail': [
          [19.11, 72.86, 1785000000, 0],
          [19.05, 72.82, 1785010000, 3],
        ],
        'stats': {'distanceKm': 12.5, 'activeMin': 90},
      });
      expect(day.segments, hasLength(1));
      expect(day.segments.first.trail, hasLength(2));
      expect(day.segments.first.distanceKm, 12.5);
    });

    test('drops a segment whose trail is entirely unusable', () {
      final day = DailyTrail.fromJson({
        'mr': {'id': 'rep-1', 'name': 'Asha'},
        'trail': [],
        'segments': [
          {'id': 'seg-1', 'sequence': 1, 'trail': [[0, 0, 1785000000, 0]]},
          {'id': 'seg-2', 'sequence': 2, 'trail': [[19.05, 72.82, 1785010000, 3]]},
        ],
      });
      expect(day.segments, hasLength(1));
      expect(day.segments.first.id, 'seg-2');
    });
  });

  group('TrailPoint.fromTuple guards the map', () {
    test('accepts a well-formed tuple', () {
      expect(TrailPoint.fromTuple([19.11, 72.86, 1785000000, 24.5]), isNotNull);
    });

    test('rejects the values that crash the camera', () {
      expect(TrailPoint.fromTuple([double.nan, 72.86, 1785000000, 0]), isNull);
      expect(TrailPoint.fromTuple([19.11, double.infinity, 1785000000, 0]), isNull);
      expect(TrailPoint.fromTuple([91.0, 72.86, 1785000000, 0]), isNull);
      expect(TrailPoint.fromTuple([19.11, 181.0, 1785000000, 0]), isNull);
      expect(TrailPoint.fromTuple([0, 0, 1785000000, 0]), isNull);
    });

    test('rejects malformed shapes without throwing', () {
      expect(TrailPoint.fromTuple(null), isNull);
      expect(TrailPoint.fromTuple('not a tuple'), isNull);
      expect(TrailPoint.fromTuple([19.11, 72.86]), isNull);
      expect(TrailPoint.fromTuple([19.11, 72.86, null]), isNull);
    });

    test('normalises a nonsense speed rather than propagating it', () {
      expect(TrailPoint.fromTuple([19.11, 72.86, 1785000000, double.nan])!.speedKmh, 0);
      expect(TrailPoint.fromTuple([19.11, 72.86, 1785000000, -5])!.speedKmh, 0);
    });
  });
}

/// Serves a fixed session so the card can be rendered in every state.
class _StubController extends FieldDayController {
  _StubController(this._value);
  final FieldDaySessionModel? _value;

  @override
  Future<FieldDaySessionModel?> build() async => _value;
}
