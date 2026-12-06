import 'dart:async';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/notices/company_updates_api.dart';
import 'package:pharmarep_mobile/features/notices/notices_screen.dart';
import 'package:pharmarep_mobile/core/notifications/notification_routes.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';

UpdateJson post(
        {String id = 'post1',
        String title = 'Company news',
        bool unread = true}) =>
    {
      'id': id,
      'title': title,
      'body': 'New offers for our team',
      'category': 'news',
      'authorName': 'Company Admin',
      'publishedAt': '2026-09-26T20:00:00Z',
      'isPublished': true,
      'unread': unread,
      'publicationRevision': 2,
      'attachments': [],
      'liked': false,
      'likeCount': 2,
      'commentCount': 3,
      'capabilities': {'manage': false, 'like': true, 'comment': true}
    };

class _UpdatesApi extends CompanyUpdatesApi {
  _UpdatesApi(
      {this.likeResult,
      this.detail,
      this.older = const [],
      this.likes = const []})
      : super(Dio());
  final Completer<UpdateJson>? likeResult;
  final UpdateJson? detail;
  final List<UpdateJson> older;
  final List<UpdateJson> likes;
  int writes = 0;
  int feedCalls = 0;
  @override
  Future<UpdatesPage> feed(FeedQuery q, {String? cursor}) async {
    feedCalls++;
    return UpdatesPage({
      'rows': older,
      'nextCursor': null,
      'total': older.length + 10,
      'unreadCount': 0,
      'canManage': false
    });
  }

  @override
  Future<UpdateJson> get(String path, [UpdateJson? query]) async {
    if (path.endsWith('/likes')) {
      return {'rows': likes, 'nextCursor': null, 'total': likes.length};
    }
    if (path.endsWith('/comments')) return {'rows': [], 'nextCursor': null};
    return Map<String, dynamic>.from(detail!);
  }

  @override
  Future<UpdateJson> write(String path, String method, [UpdateJson? data]) {
    writes++;
    if (path.endsWith('/like')) return likeResult!.future;
    return Future.value({});
  }
}

void main() {
  test('only exact validated post routes are accepted', () {
    expect(sanitizeNotificationRoute('/notices?post=cm123'),
        '/notices?post=cm123');
    for (final route in [
      'https://evil.test/notices?post=cm123',
      '//evil.test/notices?post=cm123',
      '/notices?post=../x',
      '/notices?post=x&post=y',
      '/notices?post=x&redirect=https://evil.test'
    ]) {
      expect(sanitizeNotificationRoute(route), '/notifications');
    }
  });
  test('warehouse navigation includes updates without dashboard permission',
      () {
    expect(AppModules.forWorkspace(true, (_) => false).map((m) => m.path),
        contains('/notices'));
  });
  test('cache retains server revision, counts, and stale state', () {
    final page = UpdatesPage({
      'rows': [post()],
      'unreadCount': 7,
      'nextCursor': 'page2',
      'canManage': false
    }, stale: true);
    expect(page.rows.single['publicationRevision'], 2);
    expect(page.unread, 7);
    expect(page.cursor, 'page2');
    expect(page.stale, true);
  });
  testWidgets(
      'feed shows server unread status, discussion counts, and explicit IST',
      (tester) async {
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesProvider.overrideWith((ref, q) async => UpdatesPage({
            'rows': [post()],
            'unreadCount': 7,
            'canManage': false
          })),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 7),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();
    expect(find.text('Unread (7)'), findsOneWidget);
    expect(find.text('Updated'), findsOneWidget);
    expect(find.text('27 Sep 2026, 01:30 AM IST'), findsOneWidget);
    expect(find.text('Company news'), findsOneWidget);
    expect(find.text('Comment · 3'), findsOneWidget);
    expect(find.text('2 likes'), findsOneWidget);
    // AppShell already owns the module title. The screen must not draw it a
    // second time below the app bar.
    expect(find.text('Company Updates'), findsNothing);
    expect(
        find.text('News, offers and updates from your company.'), findsNothing);
    expect(find.byTooltip('New update'), findsNothing);
  });
  testWidgets('offline feed is clearly stale and disables participation',
      (tester) async {
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesProvider.overrideWith((ref, q) async => UpdatesPage({
            'rows': [post()],
            'unreadCount': 1
          }, stale: true)),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 1),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();
    expect(find.text('Cached updates · reconnect to interact'), findsOneWidget);
    final button = tester
        .widget<TextButton>(find.widgetWithText(TextButton, 'Mark all read'));
    expect(button.onPressed, isNull);
  });
  testWidgets(
      'liking one update keeps every other card visible and loads only that action',
      (tester) async {
    final result = Completer<UpdateJson>();
    final first = post(id: 'post1', title: 'First update');
    final second = post(id: 'post2', title: 'Second update');
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesApiProvider
          .overrideWithValue(_UpdatesApi(likeResult: result)),
      companyUpdatesProvider.overrideWith((ref, q) async => UpdatesPage({
            'rows': [first, second],
            'unreadCount': 0,
            'canManage': false
          })),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 0),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.favorite_border).first);
    await tester.pump();
    expect(find.text('First update'), findsOneWidget);
    expect(find.text('Second update'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);

    result.complete({...first, 'liked': true, 'likeCount': 3});
    await tester.pumpAndSettle();
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(find.byIcon(Icons.favorite), findsOneWidget);
    expect(find.text('3 likes'), findsOneWidget);
    expect(find.text('Second update'), findsOneWidget);
  });
  testWidgets('like count opens a compact list of people who liked the update',
      (tester) async {
    final item = post();
    final api = _UpdatesApi(likes: [
      {
        'id': 'like1',
        'name': 'Anita Rao',
        'role': 'mr',
        'designation': 'Medical Representative',
        'likedAt': '2026-09-26T10:00:00Z'
      },
      {
        'id': 'like2',
        'name': 'Suresh Kumar',
        'role': 'manager',
        'designation': null,
        'likedAt': '2026-09-26T09:00:00Z'
      }
    ]);
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesApiProvider.overrideWithValue(api),
      companyUpdatesProvider.overrideWith((ref, q) async => UpdatesPage({
            'rows': [item],
            'unreadCount': 0,
            'canManage': false
          })),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 0),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();

    await tester.tap(find.text('2 likes'));
    await tester.pumpAndSettle();
    expect(find.text('Liked by'), findsOneWidget);
    expect(find.text('Anita Rao'), findsOneWidget);
    expect(find.text('Medical Representative'), findsOneWidget);
    expect(find.text('Suresh Kumar'), findsOneWidget);
    expect(find.text('Manager'), findsOneWidget);
  });
  testWidgets('posting a comment closes the detail without reloading the feed',
      (tester) async {
    final item = post();
    final api = _UpdatesApi(detail: item);
    var feedLoads = 0;
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesApiProvider.overrideWithValue(api),
      companyUpdatesProvider.overrideWith((ref, q) async {
        feedLoads++;
        return UpdatesPage({
          'rows': [item],
          'unreadCount': 1,
          'canManage': false
        });
      }),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 1),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Comment · 3'));
    await tester.pumpAndSettle();
    expect(feedLoads, 1);
    final commentField = find.byWidgetPredicate((widget) =>
        widget is TextField && widget.decoration?.labelText == 'Comment');
    await tester.enterText(commentField, 'Useful update');
    await tester.pump();
    final postComment = find.widgetWithText(FilledButton, 'Post comment');
    expect(tester.widget<FilledButton>(postComment).onPressed, isNotNull);
    await tester.ensureVisible(postComment);
    await tester.tap(postComment);
    await tester.pumpAndSettle();
    expect(api.writes, 2); // mark read, then post the comment
    expect(feedLoads, 1);
    expect(commentField, findsNothing);
    expect(find.text('Company news'), findsOneWidget);
  });
  testWidgets('mobile appends the next ten-item page near the end of the feed',
      (tester) async {
    final first =
        List.generate(10, (i) => post(id: 'post$i', title: 'Update ${i + 1}'));
    final api = _UpdatesApi(older: [post(id: 'post10', title: 'Update 11')]);
    await tester.pumpWidget(ProviderScope(overrides: [
      companyUpdatesApiProvider.overrideWithValue(api),
      companyUpdatesProvider.overrideWith((ref, q) async => UpdatesPage({
            'rows': first,
            'nextCursor': 'post9',
            'total': 11,
            'unreadCount': 0,
            'canManage': false
          })),
      companyUpdatesUnreadProvider.overrideWith((ref) async => 0),
    ], child: const MaterialApp(home: Scaffold(body: NoticesScreen()))));
    await tester.pumpAndSettle();

    await tester.drag(find.byType(ListView), const Offset(0, -4000));
    await tester.pumpAndSettle();
    expect(api.feedCalls, 1);
    await tester.drag(find.byType(ListView), const Offset(0, -1200));
    await tester.pumpAndSettle();
    expect(find.text('Update 11'), findsOneWidget);
    expect(find.text('You’re all caught up'), findsOneWidget);
  });
}
