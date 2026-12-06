// Events / CME parity with the web app.
//
// The headline defect: `POST /events` and `PATCH /events/:id` answer with the
// *list* DTO, where `registrations` is an integer count. Mobile parsed both as
// a `CmeEventDetail`, whose `fromJson` did `j['registrations'] as List?` — so a
// successful 201 threw a TypeError on the way back. The error was not a
// DioException, so the form's `on DioException` never caught it: the sheet
// stayed open, nothing refreshed, and the organiser had no idea the event had
// in fact been created. Tapping "Create" again made a duplicate.
//
// The model also dropped `doctorId` and `repId` from registrations, which made
// web's "already invited" check impossible, and `principalName` from the list.
//
// Missing UI, all present on web: the event type filter, the doctor invite
// search, per-registration status changes, and the post-event feedback editor.
// The registrations list was hidden from reps entirely, though web shows it to
// everyone and only gates the controls.
//
// Separately: every doctor search box in the app sent `q`, a parameter
// `ListQuery` in apps/api/src/routes/doctors.ts does not declare. Zod dropped
// it and the route returned the unfiltered first page.
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/events_api.dart';
import 'package:pharmarep_mobile/core/api/territories_api.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/events/event_detail_sheet.dart';
import 'package:pharmarep_mobile/features/events/event_form_sheet.dart';
import 'package:pharmarep_mobile/features/events/events_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';

/// Records the request and replies with [body].
class _RecordingAdapter implements HttpClientAdapter {
  _RecordingAdapter(this.body);
  final String body;
  final calls = <(String method, String path, String? payload, Map<String, dynamic> query)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream,
      Future<void>? cancelFuture) async {
    calls.add((options.method, options.path, options.data?.toString(), options.queryParameters));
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

/// Exactly what `GET /events` returns per item.
Map<String, dynamic> listJson({String type = 'cme', int regs = 4, int attended = 3}) => {
      'id': 'ev1',
      // Deliberately not the form's placeholder text, which is the same string
      // web uses and would otherwise match the same finder.
      'title': 'Diabetes Update — Pune',
      'type': type,
      'startsAt': '2026-09-01T10:00:00.000Z',
      'venue': 'Hotel Grand, Pune',
      'principalName': 'Acme Pharma',
      'budget': 45000,
      'registrations': regs,
      'attended': attended,
    };

/// Exactly what `GET /events/:id` returns.
Map<String, dynamic> detailJson({List<Map<String, dynamic>>? registrations}) => {
      'id': 'ev1',
      // Deliberately not the form's placeholder text, which is the same string
      // web uses and would otherwise match the same finder.
      'title': 'Diabetes Update — Pune',
      'type': 'cme',
      'startsAt': '2026-09-01T10:00:00.000Z',
      'venue': 'Hotel Grand, Pune',
      'principalName': 'Acme Pharma',
      'budget': 45000,
      'myRegistration': {'id': 'reg9', 'status': 'invited'},
      'registrations': registrations ??
          [
            regJson(id: 'reg1', doctorId: 'd1', doctorName: 'Dr Anil Kumar', status: 'attended'),
            regJson(id: 'reg2', repId: 'r1', repName: 'Asha Rao', status: 'confirmed'),
          ],
    };

Map<String, dynamic> regJson({
  String id = 'reg1',
  String? doctorId,
  String? doctorName,
  String? repId,
  String? repName,
  String status = 'invited',
  String? feedback,
}) =>
    {
      'id': id,
      'status': status,
      'feedback': feedback,
      'doctorId': doctorId,
      'doctorName': doctorName,
      'repId': repId,
      'repName': repName,
    };

void main() {
  group('event parsing', () {
    test('carries every field the list DTO sends', () {
      final e = CmeEvent.fromJson(listJson());
      expect(e.id, 'ev1');
      expect(e.title, 'Diabetes Update — Pune');
      expect(e.type, EventType.cme);
      expect(e.venue, 'Hotel Grand, Pune');
      // Dropped before, so the card could never name the sponsoring principal.
      expect(e.principalName, 'Acme Pharma');
      expect(e.budget, 45000);
      expect(e.registrations, 4);
      expect(e.attended, 3);
    });

    test('reads each event type the API enum emits', () {
      for (final (wire, type) in [
        ('cme', EventType.cme),
        ('camp', EventType.camp),
        ('conference', EventType.conference),
        ('rcpa_meet', EventType.rcpaMeet),
      ]) {
        expect(CmeEvent.fromJson(listJson(type: wire)).type, type, reason: wire);
      }
    });

    test('an unknown type falls back rather than throwing', () {
      expect(CmeEvent.fromJson(listJson(type: 'webinar')).type, EventType.cme);
    });

    test('a bare row degrades rather than throwing', () {
      final e = CmeEvent.fromJson({'id': 'x'});
      expect(e.title, '');
      expect(e.registrations, 0);
      expect(e.pct, 0);
    });
  });

  group('attendance maths', () {
    test('percentage matches web', () {
      expect(CmeEvent.fromJson(listJson(regs: 4, attended: 3)).pct, 75);
    });

    test('no registrations does not divide by zero', () {
      final e = CmeEvent.fromJson(listJson(regs: 0, attended: 0));
      expect(e.pct, 0);
      expect(e.attendedFraction, 0);
      expect(e.attendedFraction.isNaN, isFalse);
    });

    test('an over-count clamps the bar instead of overflowing it', () {
      expect(CmeEvent.fromJson(listJson(regs: 2, attended: 5)).attendedFraction, 1.0);
    });

    test('the bar colour crosses at 50% and 80%, as web does', () {
      expect(attendanceColor(80), attendanceColor(100));
      expect(attendanceColor(50), isNot(attendanceColor(80)));
      expect(attendanceColor(10), isNot(attendanceColor(50)));
    });
  });

  group('detail parsing', () {
    test('reads the registration list with both ids', () {
      final d = CmeEventDetail.fromJson(detailJson());
      expect(d.registrations, hasLength(2));
      // Both ids were dropped, so "already invited" could not be computed.
      expect(d.registrations.first.doctorId, 'd1');
      expect(d.registrations.first.isDoctor, isTrue);
      expect(d.registrations.last.repId, 'r1');
      expect(d.registrations.last.isDoctor, isFalse);
    });

    test('invitedDoctorIds covers only doctors, never reps', () {
      final d = CmeEventDetail.fromJson(detailJson());
      expect(d.invitedDoctorIds, {'d1'});
    });

    test('reads my own registration', () {
      final d = CmeEventDetail.fromJson(detailJson());
      expect(d.myRegistration?.id, 'reg9');
      expect(d.myRegistration?.status, RegStatus.invited);
    });

    test('counts attendance across the list', () {
      final d = CmeEventDetail.fromJson(detailJson());
      expect(d.attendedCount, 1);
      expect(d.pct, 50);
    });

    test('the create/edit response shape does not blow up the parser', () {
      // `POST /events` returns `registrations: 0` — an int, not a list. The
      // old `as List?` cast threw a TypeError after a successful 201.
      final d = CmeEventDetail.fromJson(listJson(regs: 0));
      expect(d.registrations, isEmpty);
      expect(d.title, 'Diabetes Update — Pune');
    });

    test('the list parser survives a detail-shaped registrations list', () {
      // The mirror of the same defect: `registrations` is a count on the list
      // DTO and an array on the detail one. Either must parse.
      final e = CmeEvent.fromJson(detailJson());
      expect(e.registrations, 2);
      expect(e.attended, 1, reason: 'counted from the rows, not the absent field');
      expect(e.pct, 50);
    });

    test('a registration with neither doctor nor rep still renders', () {
      final r = EventRegistration.fromJson(regJson());
      expect(r.displayName, '—');
      expect(r.hasFeedback, isFalse);
    });

    test('whitespace-only feedback does not count as feedback', () {
      expect(EventRegistration.fromJson(regJson(feedback: '   ')).hasFeedback, isFalse);
      expect(EventRegistration.fromJson(regJson(feedback: 'Good')).hasFeedback, isTrue);
    });
  });

  group('registration status mapping', () {
    test('maps every wire value the API enum accepts', () {
      expect(RegStatusX.fromWire('invited'), RegStatus.invited);
      expect(RegStatusX.fromWire('confirmed'), RegStatus.confirmed);
      expect(RegStatusX.fromWire('attended'), RegStatus.attended);
      expect(RegStatusX.fromWire('no_show'), RegStatus.noShow);
    });

    test('no_show round-trips with its underscore', () {
      // `RegStatus.noShow.name` is "noShow"; the API only accepts "no_show".
      expect(RegStatus.noShow.wire, 'no_show');
      expect(RegStatusX.fromWire(RegStatus.noShow.wire), RegStatus.noShow);
    });

    test('an unknown status is never treated as attended', () {
      expect(RegStatusX.fromWire(null), RegStatus.invited);
      expect(RegStatusX.fromWire('cancelled'), RegStatus.invited);
    });

    test('tones match web', () {
      expect(regStatusTone(RegStatus.attended), PrBadgeTone.success);
      expect(regStatusTone(RegStatus.confirmed), PrBadgeTone.info);
      expect(regStatusTone(RegStatus.noShow), PrBadgeTone.warning);
      expect(regStatusTone(RegStatus.invited), PrBadgeTone.neutral);
    });
  });

  group('requests', () {
    test('create returns the list shape without throwing', () async {
      final adapter = _RecordingAdapter(
          '{"id":"ev1","title":"CME","type":"camp","startsAt":"2026-09-01T10:00:00.000Z",'
          '"registrations":0,"attended":0}');
      final created = await EventsApi(_dioWith(adapter)).create(
        title: 'Camp',
        type: EventType.camp,
        startsAt: DateTime.utc(2026, 9, 1, 10),
      );
      expect(created?.id, 'ev1');
      expect(created?.type, EventType.camp);
    });

    test('editing sends an explicit null to clear venue and budget', () async {
      final adapter = _RecordingAdapter('{"id":"ev1"}');
      await EventsApi(_dioWith(adapter)).update('ev1', venue: null, budget: null);
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$3, allOf(contains('venue'), contains('null')));
    });

    test('omitting a field leaves it untouched rather than clearing it', () async {
      final adapter = _RecordingAdapter('{"id":"ev1"}');
      await EventsApi(_dioWith(adapter)).update('ev1', title: 'Renamed');
      final payload = adapter.calls.single.$3!;
      expect(payload, contains('Renamed'));
      expect(payload, isNot(contains('venue')),
          reason: 'a PATCH that omits venue must not wipe it');
      expect(payload, isNot(contains('budget')));
    });

    test('inviting a doctor posts doctorId with the invited status', () async {
      final adapter = _RecordingAdapter('{"id":"reg1","status":"invited"}');
      await EventsApi(_dioWith(adapter)).invite('ev1', 'd1');
      expect(adapter.calls.single.$1, 'POST');
      expect(adapter.calls.single.$2, '/events/ev1/register');
      expect(adapter.calls.single.$3, allOf(contains('d1'), contains('invited')));
    });

    test('RSVP posts no doctorId, so the route defaults repId to the caller', () async {
      final adapter = _RecordingAdapter('{"id":"reg1","status":"confirmed"}');
      await EventsApi(_dioWith(adapter)).rsvp('ev1');
      expect(adapter.calls.single.$3, contains('confirmed'));
      expect(adapter.calls.single.$3, isNot(contains('doctorId')));
    });

    test('a status change hits the registration route with the wire value', () async {
      final adapter = _RecordingAdapter('{"id":"reg1"}');
      await EventsApi(_dioWith(adapter))
          .updateRegistration('reg1', status: RegStatus.noShow);
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$2, '/events/registrations/reg1');
      expect(adapter.calls.single.$3, contains('no_show'));
    });

    test('clearing feedback sends null, not an empty string', () async {
      // `feedback` is `.nullish()`; "" would store an empty string and keep
      // the row flagged as having feedback.
      final adapter = _RecordingAdapter('{"id":"reg1"}');
      await EventsApi(_dioWith(adapter)).updateRegistration('reg1', feedback: '');
      expect(adapter.calls.single.$3, contains('null'));
    });

    test('the doctor search sends `search`, the only param the route reads', () async {
      final adapter = _RecordingAdapter('{"items":[]}');
      await VisitsApi(_dioWith(adapter)).listDoctors(query: 'kumar');
      final query = adapter.calls.single.$4;
      expect(query['search'], 'kumar');
      expect(query.containsKey('q'), isFalse,
          reason: '`q` is not in ListQuery — Zod dropped it and returned everything');
    });
  });

  group('type filter', () {
    Future<void> pumpList(WidgetTester tester) async {
      tester.view.physicalSize = const Size(900, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        overrides: [
          eventsListProvider.overrideWith((ref, scope) async => [
                CmeEvent.fromJson(listJson()),
                CmeEvent.fromJson({...listJson(), 'id': 'ev2', 'type': 'camp', 'title': 'Eye Camp'}),
              ]),
        ],
        child: MaterialApp(theme: AppTheme.light(), home: const EventsScreen()),
      ));
      await tester.pump();
      // The cards stagger in; settle so no entry animation timer outlives the
      // test.
      await tester.pumpAndSettle();
    }

    Future<void> tapChip(WidgetTester tester, String label) async {
      final chip = find.widgetWithText(ChoiceChip, label);
      await tester.ensureVisible(chip);
      await tester.pump();
      await tester.tap(chip);
      await tester.pumpAndSettle();
    }

    testWidgets('offers all four types plus an All chip, as web does',
        (tester) async {
      await pumpList(tester);
      for (final label in ['All types', 'CME', 'Camp', 'Conference', 'RCPA Meet']) {
        expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
      }
    });

    testWidgets('filtering by type narrows the list', (tester) async {
      await pumpList(tester);
      expect(find.text('Eye Camp'), findsOneWidget);

      await tapChip(tester, 'Camp');

      expect(find.text('Eye Camp'), findsOneWidget);
      expect(find.text('Diabetes Update — Pune'), findsNothing);
      expect(find.text('1 event'), findsOneWidget);
    });

    testWidgets('tapping the active type clears it', (tester) async {
      await pumpList(tester);
      await tapChip(tester, 'Camp');
      expect(find.text('1 event'), findsOneWidget);
      await tapChip(tester, 'Camp');
      expect(find.text('2 events'), findsOneWidget);
    });
  });

  group('event form', () {
    Future<void> pumpForm(WidgetTester tester, {CmeEvent? existing}) async {
      tester.view.physicalSize = const Size(900, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        overrides: [
          operationalTerritoriesProvider.overrideWith((ref) async => const [
            OperationalTerritory(
              id: 'ter-1', name: 'Pune', city: 'Pune', isPrimary: true,
              isHead: false, assignmentType: 'primary',
            ),
          ]),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(body: EventFormSheet(existing: existing)),
        ),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('create cannot be submitted without a title', (tester) async {
      await pumpForm(tester);
      final button = tester.widget<InkWell>(
        find.descendant(
          of: find.byType(EventFormSheet),
          matching: find.byWidgetPredicate((w) => w is InkWell && w.onTap == null),
        ).first,
      );
      expect(button.onTap, isNull, reason: 'Create is disabled until a title is typed');
    });

    testWidgets('editing pre-fills the existing budget', (tester) async {
      // The old form built its budget controller empty, so opening an event
      // and saving wiped whatever budget it had.
      await pumpForm(tester, existing: CmeEvent.fromJson(listJson()));
      expect(find.text('45000'), findsOneWidget);
      expect(find.text('Diabetes Update — Pune'), findsOneWidget);
      expect(find.text('Hotel Grand, Pune'), findsOneWidget);
    });

    testWidgets('editing selects the event\'s own type', (tester) async {
      await pumpForm(tester,
          existing: CmeEvent.fromJson({...listJson(), 'type': 'conference'}));
      final chip = tester.widget<ChoiceChip>(
          find.widgetWithText(ChoiceChip, 'Conference'));
      expect(chip.selected, isTrue);
    });
  });
}
