// Notices parity with the web app.
//
// Mobile had no notices screen. `/notices` fell through to the generic
// `OperationalModuleScreen`, and the module has no `ModulePresentationSpec`,
// so the fallback applied: `titleKeys` matched `title`, and of the fallback
// `subtitleKeys` (`description`, `city`, `email`, `createdAt`) an announcement
// only carries `createdAt`. The board therefore listed titles above raw ISO
// timestamps — **the message body never appeared in the list at all**, and
// neither did the author, the audience, the pin, or the draft state. A notice
// board on which you cannot read the notice.
//
// Two parsing traps are pinned below:
//   * `isPublished` defaults to true in the schema, so a payload missing the
//     field is a published notice. Reading it as `== true` would hide live
//     notices behind a Draft badge.
//   * `updatedAt` moves on every write, including a pin toggle. Web only
//     shows "Edited" past a 60-second gap, and so does this.
//
// Read/unread is device-local by necessity: `Announcement` carries no per-user
// state and the API has no read endpoint.
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/announcements_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/notices/notice_composer_sheet.dart';
import 'package:pharmarep_mobile/features/notices/notice_read_store.dart';
import 'package:pharmarep_mobile/features/notices/notices_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _RecordingAdapter implements HttpClientAdapter {
  _RecordingAdapter(this.body);
  final String body;
  final calls = <(String method, String path, String? payload)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream,
      Future<void>? cancelFuture) async {
    calls.add((options.method, options.path, options.data?.toString()));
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

/// Exactly what `GET /announcements` returns per row.
Map<String, dynamic> noticeJson({
  String id = 'n1',
  String title = 'Monthly cycle meeting',
  String body = 'Friday 10am at the Pune office.\n\nBring your DCR summary.',
  String audience = 'all',
  bool pinned = false,
  bool isPublished = true,
  String createdAt = '2026-08-10T04:30:00.000Z',
  String? updatedAt,
}) =>
    {
      'id': id,
      'tenantId': 't1',
      'title': title,
      'body': body,
      'audience': audience,
      'pinned': pinned,
      'isPublished': isPublished,
      'createdBy': 'u1',
      'authorName': 'Asha Rao',
      'createdAt': createdAt,
      'updatedAt': updatedAt ?? createdAt,
    };

void main() {
  group('notice parsing', () {
    test('carries every column the route returns', () {
      final n = Notice.fromJson(noticeJson(pinned: true, audience: 'mrs'));
      expect(n.id, 'n1');
      expect(n.title, 'Monthly cycle meeting');
      expect(n.body, contains('Bring your DCR summary'));
      expect(n.audience, NoticeAudience.mrs);
      expect(n.pinned, isTrue);
      expect(n.isPublished, isTrue);
      expect(n.authorName, 'Asha Rao');
      expect(n.createdAt.toUtc(), DateTime.utc(2026, 8, 10, 4, 30));
    });

    test('a missing isPublished reads as published, matching the default', () {
      // `isPublished Boolean @default(true)` — treating an absent field as
      // false would badge live notices as drafts and hide them from reps.
      final json = noticeJson()..remove('isPublished');
      expect(Notice.fromJson(json).isPublished, isTrue);
      expect(Notice.fromJson(noticeJson(isPublished: false)).isPublished, isFalse);
    });

    test('maps every audience the enum accepts', () {
      expect(NoticeAudienceX.fromWire('all'), NoticeAudience.all);
      expect(NoticeAudienceX.fromWire('managers'), NoticeAudience.managers);
      expect(NoticeAudienceX.fromWire('mrs'), NoticeAudience.mrs);
    });

    test('an unknown audience widens to everyone rather than hiding the notice', () {
      expect(NoticeAudienceX.fromWire(null), NoticeAudience.all);
      expect(NoticeAudienceX.fromWire('interns'), NoticeAudience.all);
    });

    test('audience wire values round-trip', () {
      for (final a in NoticeAudience.values) {
        expect(NoticeAudienceX.fromWire(a.wire), a, reason: a.name);
      }
    });

    test('a bare row degrades rather than throwing', () {
      final n = Notice.fromJson({'id': 'x'});
      expect(n.title, 'Untitled notice');
      expect(n.body, '');
      expect(n.authorName, 'Admin');
      expect(n.pinned, isFalse);
    });

    test('a missing updatedAt falls back to createdAt, not to now', () {
      // Defaulting to DateTime.now() would make every notice read as edited.
      final json = noticeJson()..remove('updatedAt');
      final n = Notice.fromJson(json);
      expect(n.updatedAt, n.createdAt);
      expect(n.wasEdited, isFalse);
    });
  });

  group('edited flag', () {
    test('a pin toggle is not an edit', () {
      // `updatedAt` moves on every write; web uses a 60-second threshold so a
      // pin or publish toggle does not falsely mark the text as changed.
      final n = Notice.fromJson(noticeJson(
        createdAt: '2026-08-10T04:30:00.000Z',
        updatedAt: '2026-08-10T04:30:20.000Z',
      ));
      expect(n.wasEdited, isFalse);
    });

    test('a genuine later edit is flagged', () {
      final n = Notice.fromJson(noticeJson(
        createdAt: '2026-08-10T04:30:00.000Z',
        updatedAt: '2026-08-11T09:00:00.000Z',
      ));
      expect(n.wasEdited, isTrue);
    });
  });

  group('preview', () {
    test('collapses newlines so the card renders one clean line', () {
      final n = Notice.fromJson(noticeJson());
      expect(n.preview, 'Friday 10am at the Pune office. Bring your DCR summary.');
      expect(n.preview, isNot(contains('\n')));
    });

    test('an empty body previews as empty rather than throwing', () {
      expect(Notice.fromJson(noticeJson(body: '')).preview, '');
      expect(Notice.fromJson(noticeJson(body: '   \n  ')).preview, '');
    });
  });

  group('requests', () {
    test('posting sends the whole Body schema', () async {
      final adapter = _RecordingAdapter('{"id":"n1","title":"x","body":"y"}');
      await AnnouncementsApi(_dioWith(adapter)).create(
        title: 'Cycle meeting',
        body: 'Friday 10am',
        audience: NoticeAudience.mrs,
        pinned: true,
        isPublished: false,
      );
      final call = adapter.calls.single;
      expect(call.$1, 'POST');
      expect(call.$2, '/announcements');
      expect(call.$3, allOf(contains('Cycle meeting'), contains('mrs'),
          contains('pinned'), contains('isPublished')));
    });

    test('a pin toggle sends only pinned, never the text', () async {
      // `Body.partial()` means an omitted field is untouched. Resending the
      // title and body on a pin would re-sanitise and rewrite them.
      final adapter = _RecordingAdapter('{"id":"n1"}');
      await AnnouncementsApi(_dioWith(adapter)).update('n1', pinned: true);
      final payload = adapter.calls.single.$3!;
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$2, '/announcements/n1');
      expect(payload, contains('pinned'));
      expect(payload, isNot(contains('title')));
      expect(payload, isNot(contains('body')));
      expect(payload, isNot(contains('audience')));
    });

    test('unpublishing sends isPublished false, not a delete', () async {
      final adapter = _RecordingAdapter('{"id":"n1"}');
      await AnnouncementsApi(_dioWith(adapter)).update('n1', isPublished: false);
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$3, contains('false'));
    });

    test('the field caps match the Zod schema', () {
      expect(AnnouncementsApi.maxTitleLength, 160);
      expect(AnnouncementsApi.maxBodyLength, 8000);
    });

    test('a bare array response parses; so does an items envelope', () async {
      final bare = _RecordingAdapter('[${_json(noticeJson())}]');
      expect(await AnnouncementsApi(_dioWith(bare)).list(), hasLength(1));
      final wrapped = _RecordingAdapter('{"items":[${_json(noticeJson())}]}');
      expect(await AnnouncementsApi(_dioWith(wrapped)).list(), hasLength(1));
    });
  });

  group('local read state', () {
    setUp(() => SharedPreferences.setMockInitialValues({}));

    Future<NoticeReadStore> store() async =>
        NoticeReadStore(await SharedPreferences.getInstance());

    test('marking read persists across a reload', () async {
      final notice = Notice.fromJson(noticeJson());
      final s = await store();
      expect(s.isRead(notice), isFalse);
      await s.markRead(notice);
      expect((await store()).isRead(notice), isTrue);
    });

    test('an edited notice becomes unread again', () async {
      // A corrected meeting time is new information; the stamp is keyed on
      // `updatedAt` so the reader is shown it again.
      final original = Notice.fromJson(noticeJson());
      final s = await store();
      await s.markRead(original);

      final edited = Notice.fromJson(
          noticeJson(updatedAt: '2026-08-11T09:00:00.000Z'));
      expect(s.isRead(edited), isFalse);
      expect(s.isRead(original), isTrue, reason: 'the old version stays read');
    });

    test('mark all read covers the whole list', () async {
      final notices = [
        Notice.fromJson(noticeJson(id: 'n1')),
        Notice.fromJson(noticeJson(id: 'n2')),
      ];
      final s = await store();
      await s.markAllRead(notices);
      expect(notices.every(s.isRead), isTrue);
    });

    test('pruning drops stamps for notices that no longer exist', () async {
      final gone = Notice.fromJson(noticeJson(id: 'old'));
      final kept = Notice.fromJson(noticeJson(id: 'n1'));
      final s = await store();
      await s.markAllRead([gone, kept]);
      await s.prune([kept]);
      expect(s.isRead(kept), isTrue);
      expect(s.isRead(gone), isFalse);
    });

    test('the unread badge ignores drafts', () {
      // A draft is not something the reader is waiting on.
      final notices = [
        Notice.fromJson(noticeJson(id: 'n1')),
        Notice.fromJson(noticeJson(id: 'n2', isPublished: false)),
      ];
      expect(unreadCount(notices, const {}), 1);
      expect(unreadCount(notices, const {'n1'}), 0);
    });
  });

  group('explicit IST time', () {
    test('shows the same instant in IST across UTC midnight', () {
      expect(noticeAge(DateTime.parse('2026-09-26T20:00:00Z')), '27 Sep 2026, 01:30 AM IST');
    });

    test('past a week it falls back to a date, not a huge day count', () {
      final old = DateTime.now().subtract(const Duration(days: 40));
      expect(noticeAge(old), isNot(contains('d ago')));
    });
  });

  group('composer', () {
    Future<void> pumpComposer(WidgetTester tester, {Notice? existing}) async {
      tester.view.physicalSize = const Size(900, 1800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(body: NoticeComposerSheet(existing: existing)),
        ),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('offers every audience the schema accepts', (tester) async {
      await pumpComposer(tester);
      for (final label in ['Everyone', 'Managers only', 'Field reps only']) {
        expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
      }
    });

    testWidgets('posting is disabled until both title and message are filled',
        (tester) async {
      await pumpComposer(tester);
      final post = find.widgetWithText(InkWell, 'Post notice');
      expect(tester.widget<InkWell>(post).onTap, isNull);

      await tester.enterText(find.byType(TextField).first, 'Cycle meeting');
      await tester.pumpAndSettle();
      expect(tester.widget<InkWell>(find.widgetWithText(InkWell, 'Post notice')).onTap,
          isNull,
          reason: 'a title alone is not enough — the API requires a body');

      await tester.enterText(find.byType(TextField).last, 'Friday 10am');
      await tester.pumpAndSettle();
      expect(tester.widget<InkWell>(find.widgetWithText(InkWell, 'Post notice')).onTap,
          isNotNull);
    });

    testWidgets('editing pre-fills every field', (tester) async {
      await pumpComposer(
        tester,
        existing: Notice.fromJson(
            noticeJson(audience: 'managers', pinned: true, isPublished: false)),
      );
      expect(find.text('Monthly cycle meeting'), findsOneWidget);
      expect(find.textContaining('Friday 10am'), findsOneWidget);
      expect(
          tester
              .widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Managers only'))
              .selected,
          isTrue);
      expect(find.text('Save changes'), findsOneWidget);
      // A draft says so, rather than silently sitting on a false switch.
      expect(find.textContaining('Saved as a draft'), findsOneWidget);
    });
  });
}

String _json(Map<String, dynamic> map) => '{'
    '"id":"${map['id']}","title":"${map['title']}","body":"x",'
    '"audience":"${map['audience']}","pinned":${map['pinned']},'
    '"isPublished":${map['isPublished']},"authorName":"${map['authorName']}",'
    '"createdAt":"${map['createdAt']}","updatedAt":"${map['updatedAt']}"'
    '}';
