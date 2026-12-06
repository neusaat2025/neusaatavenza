// Live Tracking parity with the web app.
//
// Three defects sat behind this module, all of them silent:
//
// 1. `LocationTrailService.start()` had no callers anywhere in the app. Its
//    60-second sampler and 5-minute uploader therefore never ran, so the local
//    `location_trail` table stayed empty — `recentSamplesForVisit()` always
//    returned `[]` and every visit was submitted with no `locationTrail`
//    anti-fraud evidence, and `POST /mobile/trail-batch` was never called.
//
// 2. Because of (1) the server's `DailyTrail` rows were never created, yet
//    `/tracking/daily` read distance, active minutes and point count from
//    them unconditionally — even when the polyline it returned came from
//    field-day points. Web drew a full day's route captioned "0.0 km · 0 min".
//    `/tracking/summary.withLocationToday` counted the same empty table and
//    so reported 0 every day.
//
// 3. Mobile's manager screen read `/field-days/manager/live`, which returns
//    only sessions whose status is `active`. A rep who had not started a day,
//    or whose day had auto-closed, was absent from the screen entirely — so it
//    could not answer "who is out of contact?". Web has always read
//    `/tracking/live`, which returns every rep with a known position plus a
//    presence status derived from `lastSeen`.
//
// Missing UI, all present on web: presence status, battery, speed, accuracy,
// today's visit count, summary counters, day route history with stats and a
// stop timeline. Missing on both: the `territoryId` filter `/tracking/live`
// has always accepted.
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/territories_api.dart';
import 'package:pharmarep_mobile/core/api/tracking_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/tracking/live_team_panel.dart';
import 'package:pharmarep_mobile/features/tracking/day_timeline.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

class _RecordingAdapter implements HttpClientAdapter {
  _RecordingAdapter(this.body);
  final String body;
  final calls = <(String method, String path, Map<String, dynamic> query)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream,
      Future<void>? cancelFuture) async {
    calls.add((options.method, options.path, options.queryParameters));
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

Dio _dioWith(_RecordingAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.httpClientAdapter = adapter;
  return dio;
}

/// Exactly what `GET /tracking/live` returns per rep.
Map<String, dynamic> liveRepJson({
  String id = 'r1',
  String name = 'Asha Rao',
  String status = 'online',
  int? battery = 68,
  double? speed = 34.2,
  bool withFieldDay = true,
}) =>
    {
      'mrId': id,
      'name': name,
      'role': 'mr',
      'territory': {'id': 't1', 'name': 'Pune West'},
      'lat': 18.5204,
      'lng': 73.8567,
      'accuracy': 12.5,
      'speed': speed,
      'heading': 91.0,
      'battery': battery,
      'lastSeen': DateTime.now().toUtc().toIso8601String(),
      'status': status,
      'todayVisits': 4,
      'fieldDay': withFieldDay
          ? {
              'id': 'fd1',
              'status': 'active',
              'trackingHealth': 'healthy',
              'startedAt': '2026-08-14T03:30:00.000Z',
              'effectiveCheckoutAt': null,
              'completedStops': 3,
              'plannedStops': 7,
              'nextStop': 'Dr Anil Kumar',
              'openAlerts': [
                {'id': 'a1', 'severity': 'high', 'type': 'movement_integrity'},
              ],
              'requiresReview': false,
            }
          : null,
    };

/// Exactly what `GET /tracking/daily` returns.
Map<String, dynamic> dailyJson({List<Object>? trail, List<Object>? visits}) => {
      'mr': {'id': 'r1', 'name': 'Asha Rao', 'role': 'mr'},
      'date': '2026-08-14',
      'trail': trail ??
          [
            [18.5204, 73.8567, 1786000000, 0.0],
            [18.5300, 73.8600, 1786001800, 42.5],
            [18.5400, 73.8700, 1786003600, 12.0],
          ],
      'stats': {
        'distanceKm': 23.4,
        'activeMin': 61,
        'pointCount': 3,
        'avgSpeed': 27.3,
        'maxSpeed': 42.5,
      },
      'visits': visits ??
          [
            {
              'id': 'v1',
              'doctorName': 'Dr Anil Kumar',
              'status': 'completed',
              'scheduledAt': '2026-08-14T04:00:00.000Z',
              'lat': 18.53,
              'lng': 73.86,
              'arriveTs': 1786001800,
              'departTs': 1786003000,
            },
          ],
      'fieldDay': {
        'id': 'fd1',
        'status': 'completed',
        'trackingHealth': 'healthy',
        'requiresReview': false,
        'alerts': [
          {'id': 'a1'},
        ],
      },
    };

void main() {
  group('live rep parsing', () {
    test('carries every field the live DTO sends', () {
      final r = LiveRep.fromJson(liveRepJson());
      expect(r.mrId, 'r1');
      expect(r.name, 'Asha Rao');
      expect(r.territory?.name, 'Pune West');
      expect(r.status, RepPresence.online);
      expect(r.todayVisits, 4);
      expect(r.battery, 68);
      expect(r.accuracy, 12.5);
      expect(r.speed, 34.2);
    });

    test('reads the field-day block, counting open alerts', () {
      final fd = LiveRep.fromJson(liveRepJson()).fieldDay!;
      expect(fd.isActive, isTrue);
      expect(fd.completedStops, 3);
      expect(fd.plannedStops, 7);
      expect(fd.nextStop, 'Dr Anil Kumar');
      // `openAlerts` is an array of alert objects, not a count.
      expect(fd.openAlerts, 1);
    });

    test('a rep with no field day parses rather than throwing', () {
      final r = LiveRep.fromJson(liveRepJson(withFieldDay: false));
      expect(r.fieldDay, isNull);
      expect(r.status, RepPresence.online);
    });

    test('a bare row degrades rather than throwing', () {
      final r = LiveRep.fromJson({'mrId': 'x'});
      expect(r.name, 'Unnamed');
      expect(r.status, RepPresence.offline,
          reason: 'an unknown presence must never read as online');
      expect(r.todayVisits, 0);
      expect(r.battery, isNull);
    });

    test('presence maps every value repStatus emits', () {
      expect(RepPresenceX.fromWire('online'), RepPresence.online);
      expect(RepPresenceX.fromWire('away'), RepPresence.away);
      expect(RepPresenceX.fromWire('offline'), RepPresence.offline);
      expect(RepPresenceX.fromWire(null), RepPresence.offline);
    });

    test('tones and colours separate the three presences', () {
      expect(presenceTone(RepPresence.online), PrBadgeTone.success);
      expect(presenceTone(RepPresence.away), PrBadgeTone.warning);
      expect(presenceTone(RepPresence.offline), PrBadgeTone.neutral);
      expect(presenceColor(RepPresence.online),
          isNot(presenceColor(RepPresence.offline)));
    });
  });

  group('actionable flags', () {
    test('battery is flagged below 20%, as web does', () {
      expect(LiveRep.fromJson(liveRepJson(battery: 19)).batteryLow, isTrue);
      expect(LiveRep.fromJson(liveRepJson(battery: 20)).batteryLow, isFalse);
      expect(LiveRep.fromJson(liveRepJson(battery: null)).batteryLow, isFalse,
          reason: 'an unreported battery is not a low battery');
    });

    test('movement needs more than GPS jitter', () {
      // A stationary fix reports a metre or two of drift; web only shows speed
      // above 2 km/h for the same reason.
      expect(LiveRep.fromJson(liveRepJson(speed: 1.4)).isMoving, isFalse);
      expect(LiveRep.fromJson(liveRepJson(speed: 12)).isMoving, isTrue);
      expect(LiveRep.fromJson(liveRepJson(speed: null)).isMoving, isFalse);
    });

    test('relative time reads the way the web sidebar does', () {
      final now = DateTime.now();
      expect(relativeTime(now), 'Just now');
      expect(relativeTime(now.subtract(const Duration(minutes: 12))), '12m ago');
      expect(relativeTime(now.subtract(const Duration(minutes: 125))), '2h 5m ago');
    });
  });

  group('daily trail parsing', () {
    test('decodes the bare 4-tuple wire format', () {
      // Points are `[lat, lng, unix_seconds, speed_kmh]`, not objects.
      final day = DailyTrail.fromJson(dailyJson());
      expect(day.trail, hasLength(3));
      expect(day.trail.first.lat, 18.5204);
      expect(day.trail[1].speedKmh, 42.5);
      expect(day.trail.first.at.toUtc(),
          DateTime.fromMillisecondsSinceEpoch(1786000000 * 1000, isUtc: true));
    });

    test('a malformed point is dropped, not fatal', () {
      final day = DailyTrail.fromJson(dailyJson(trail: [
        [18.5, 73.8, 1786000000, 0.0],
        [18.5],
        'nonsense',
        {'lat': 1},
      ]));
      expect(day.trail, hasLength(1));
    });

    test('carries the stats the route computes', () {
      final day = DailyTrail.fromJson(dailyJson());
      expect(day.stats.distanceKm, 23.4);
      expect(day.stats.activeMin, 61);
      expect(day.stats.maxSpeed, 42.5);
      expect(day.stats.pointCount, 3);
    });

    test('reads the field-day banner and its alert count', () {
      final day = DailyTrail.fromJson(dailyJson());
      expect(day.fieldDayStatus, 'completed');
      expect(day.trackingHealth, 'healthy');
      expect(day.requiresReview, isFalse);
      expect(day.alertCount, 1);
    });

    test('a day with neither route nor stops reports itself empty', () {
      final day = DailyTrail.fromJson(dailyJson(trail: [], visits: []));
      expect(day.isEmpty, isTrue);
      expect(DailyTrail.fromJson(dailyJson()).isEmpty, isFalse);
    });
  });

  group('stop timeline', () {
    TrailVisit visitWith({int? arrive, int? depart}) =>
        TrailVisit.fromJson({
          'id': 'v1',
          'doctorName': 'Dr Anil Kumar',
          'status': 'completed',
          'arriveTs': arrive,
          'departTs': depart,
        });

    test('converts unix arrive/depart stamps to local time', () {
      final v = visitWith(arrive: 1786001800, depart: 1786003000);
      expect(v.arrivedAt?.toUtc(),
          DateTime.fromMillisecondsSinceEpoch(1786001800 * 1000, isUtc: true));
      expect(v.departedAt, isNotNull);
    });

    test('dwell needs both ends and a forward interval', () {
      expect(visitWith(arrive: 1786001800, depart: 1786003000).dwellMinutes, 20);
      expect(visitWith(arrive: 1786001800).dwellMinutes, isNull);
      expect(visitWith(depart: 1786003000).dwellMinutes, isNull);
      // Equal stamps mean a single ping, not a zero-minute visit worth showing.
      expect(visitWith(arrive: 1786001800, depart: 1786001800).dwellMinutes, isNull);
    });

    test('status tones cover the states the route emits', () {
      expect(visitStatusTone('completed'), PrBadgeTone.success);
      expect(visitStatusTone('in_progress'), PrBadgeTone.info);
      expect(visitStatusTone('planned'), PrBadgeTone.brand);
      expect(visitStatusTone('skipped'), PrBadgeTone.danger);
      expect(visitStatusTone('whatever'), PrBadgeTone.neutral);
    });
  });

  group('requests', () {
    test('the territory filter is sent, not dropped', () async {
      // `/tracking/live?territoryId=` has always been supported; no client
      // ever sent it, so an admin could not narrow a nationwide team.
      final adapter = _RecordingAdapter('{"reps":[]}');
      await TrackingApi(_dioWith(adapter)).live(territoryId: 't1');
      expect(adapter.calls.single.$2, '/tracking/live');
      expect(adapter.calls.single.$3['territoryId'], 't1');
    });

    test('no territory means no parameter, so server scoping applies', () async {
      // A manager is scoped to their own territory only when the override is
      // absent — sending an empty string would defeat that.
      final adapter = _RecordingAdapter('{"reps":[]}');
      await TrackingApi(_dioWith(adapter)).live();
      expect(adapter.calls.single.$3.containsKey('territoryId'), isFalse);
    });

    test('omitting the date lets the route apply its IST today', () async {
      final adapter = _RecordingAdapter(jsonEncode(dailyJson()));
      await TrackingApi(_dioWith(adapter)).daily('r1');
      expect(adapter.calls.single.$3['mrId'], 'r1');
      expect(adapter.calls.single.$3.containsKey('date'), isFalse);
    });

    test('an explicit date is passed through', () async {
      final adapter = _RecordingAdapter(jsonEncode(dailyJson()));
      await TrackingApi(_dioWith(adapter)).daily('r1', date: '2026-08-01');
      expect(adapter.calls.single.$3['date'], '2026-08-01');
    });
  });

  group('summary', () {
    test('reads every counter the route returns', () {
      final s = TrackingSummary.fromJson({
        'totalMrs': 40,
        'online': 12,
        'away': 5,
        'offline': 23,
        'withLocationToday': 17,
      });
      expect(s.totalMrs, 40);
      expect(s.online, 12);
      expect(s.offline, 23);
      expect(s.withLocationToday, 17);
    });

    test('a missing payload reads as zeroes, not nulls', () {
      final s = TrackingSummary.fromJson(const {});
      expect(s.totalMrs, 0);
      expect(s.offline, 0);
    });
  });

  group('rep filtering', () {
    List<LiveRep> team() => [
          LiveRep.fromJson(liveRepJson()),
          LiveRep.fromJson(liveRepJson(
              id: 'r2', name: 'Vikram Shah', status: 'offline', withFieldDay: false)),
        ];

    test('presence narrows the list', () {
      final out = visibleReps(team(), presence: RepPresence.offline);
      expect(out.map((r) => r.name), ['Vikram Shah']);
    });

    test('search matches name or territory, case-insensitively', () {
      expect(visibleReps(team(), search: 'VIKRAM').map((r) => r.name),
          ['Vikram Shah']);
      expect(visibleReps(team(), search: 'pune west'), hasLength(2),
          reason: 'both reps sit in the same territory');
      expect(visibleReps(team(), search: 'nobody'), isEmpty);
    });

    test('search and presence compose', () {
      expect(
          visibleReps(team(), search: 'shah', presence: RepPresence.online),
          isEmpty);
    });

    test('most recently seen comes first', () {
      final stale = LiveRep.fromJson({
        ...liveRepJson(id: 'r3', name: 'Stale Rep'),
        'lastSeen': DateTime.now()
            .subtract(const Duration(hours: 6))
            .toUtc()
            .toIso8601String(),
      });
      final out = visibleReps([stale, ...team()]);
      expect(out.last.name, 'Stale Rep');
    });

    test('territory is not filtered on-device', () {
      // `/tracking/live` scopes by territory server-side; filtering the loaded
      // page again would drop a rep the moment they moved between territories.
      expect(visibleReps(team()), hasLength(2));
    });
  });

  group('team panel', () {
    Future<void> pumpPanel(
      WidgetTester tester, {
      required List<LiveRep> all,
      String search = '',
      RepPresence? presence,
      ValueChanged<String>? onSearch,
      ValueChanged<RepPresence?>? onPresence,
    }) async {
      tester.view.physicalSize = const Size(900, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final visible = visibleReps(all, search: search, presence: presence);
      await tester.pumpWidget(ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(
            body: LiveTeamPanel(
              reps: visible,
              totalCount: all.length,
              summary: TrackingSummary.fromJson(const {
                'totalMrs': 4,
                'online': 1,
                'away': 1,
                'offline': 2,
                'withLocationToday': 2,
              }),
              territories: const <OperationalTerritory>[],
              search: search,
              presence: presence,
              territoryId: null,
              selectedId: null,
              onSearch: onSearch ?? (_) {},
              onPresence: onPresence ?? (_) {},
              onTerritory: (_) {},
              onClear: () {},
              onSelect: (_) {},
              onViewDay: (_) {},
              onViewAlerts: (_) {},
            ),
          ),
        ),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('surfaces the offline count web never showed', (tester) async {
      await pumpPanel(tester, all: [LiveRep.fromJson(liveRepJson())]);
      // "Team" has no filter chip and no badge, so it appears exactly once
      // and pins the counter row. The presences each also appear as a chip,
      // and "Online" a third time as the rep's own status badge.
      expect(find.text('Team'), findsOneWidget);
      expect(find.text('4'), findsOneWidget, reason: 'the team total');
      for (final label in ['Online', 'Away', 'Offline']) {
        expect(find.text(label), findsAtLeastNWidgets(1), reason: label);
        expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
      }
    });

    testWidgets('lists reps regardless of field-day state', (tester) async {
      // The old screen showed only active field days; a rep with a stale fix
      // and no session was invisible.
      await pumpPanel(tester, all: [
        LiveRep.fromJson(liveRepJson()),
        LiveRep.fromJson(liveRepJson(
            id: 'r2', name: 'Vikram Shah', status: 'offline', withFieldDay: false)),
      ]);
      expect(find.text('Asha Rao'), findsOneWidget);
      expect(find.text('Vikram Shah'), findsOneWidget);
      expect(find.text('2 of 2 team members'), findsOneWidget);
      expect(find.text('not started'), findsOneWidget,
          reason: 'a rep with no session is shown, not hidden');
    });

    testWidgets('a filtered-out rep is reflected in the count', (tester) async {
      await pumpPanel(
        tester,
        presence: RepPresence.offline,
        all: [
          LiveRep.fromJson(liveRepJson()),
          LiveRep.fromJson(liveRepJson(
              id: 'r2', name: 'Vikram Shah', status: 'offline', withFieldDay: false)),
        ],
      );
      expect(find.text('1 of 2 team members'), findsOneWidget);
      expect(find.text('Asha Rao'), findsNothing);
    });

    testWidgets('typing reports the query upward', (tester) async {
      String? typed;
      await pumpPanel(
        tester,
        all: [LiveRep.fromJson(liveRepJson())],
        onSearch: (v) => typed = v,
      );
      await tester.enterText(find.byType(TextField), 'vikram');
      await tester.pump();
      expect(typed, 'vikram');
    });

    testWidgets('tapping a presence chip reports it upward', (tester) async {
      RepPresence? picked;
      await pumpPanel(
        tester,
        all: [LiveRep.fromJson(liveRepJson())],
        onPresence: (p) => picked = p,
      );
      final chip = find.widgetWithText(ChoiceChip, 'Away');
      await tester.ensureVisible(chip);
      await tester.pump();
      await tester.tap(chip);
      await tester.pump();
      expect(picked, RepPresence.away);
    });

    testWidgets('a low battery is flagged on the card', (tester) async {
      await pumpPanel(tester, all: [LiveRep.fromJson(liveRepJson(battery: 8))]);
      expect(find.byIcon(Icons.battery_alert_rounded), findsOneWidget);
    });

    testWidgets('an empty filter result offers a way out', (tester) async {
      await pumpPanel(tester,
          search: 'nobody', all: [LiveRep.fromJson(liveRepJson())]);
      expect(find.text('Nothing matches'), findsOneWidget);
      expect(find.text('Clear filters'), findsOneWidget);
    });
  });

  group('status pill: breaks, finished days and weak GPS', () {
    LiveRep withPresence(String? presence, {String status = 'away'}) =>
        LiveRep.fromJson({...liveRepJson(status: status), 'presence': presence});

    test('a rep on a lunch break reads On break, not Away', () {
      final r = withPresence('on_break');
      expect(r.status, RepPresence.onBreak);
      expect(r.statusLabel, 'On break');
      expect(presenceTone(r.status), PrBadgeTone.info);
    });

    test('a finished day reads Checked out and files under Offline', () {
      final r = withPresence('checked_out', status: 'offline');
      expect(r.status, RepPresence.offline);
      expect(r.statusLabel, 'Checked out');
    });

    test('weak indoor GPS reads Online · weak GPS and files under Online', () {
      final r = withPresence('weak_gps');
      expect(r.status, RepPresence.online);
      expect(r.statusLabel, 'Online · weak GPS');
    });

    test('an older server without presence still works from status', () {
      final r = LiveRep.fromJson(liveRepJson(status: 'away'));
      expect(r.status, RepPresence.away);
      expect(r.statusLabel, 'Away');
    });

    test('the summary carries the on-break count', () {
      final s = TrackingSummary.fromJson({'totalMrs': 5, 'online': 2, 'away': 1, 'offline': 1, 'onBreak': 1, 'withLocationToday': 3});
      expect(s.onBreak, 1);
      expect(TrackingSummary.fromJson({'totalMrs': 1}).onBreak, 0);
    });
  });
}
