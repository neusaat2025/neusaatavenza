import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/field_day/travel_attendance_screen.dart';

class _Adapter implements HttpClientAdapter {
  bool accepted = false;
  bool allowConfirmation = true;
  bool failFirst = false;
  bool failRefresh = false;
  bool withReviewHistory = false;
  bool automatic = false;
  int refreshes = 0;
  final posts = <Map<String, dynamic>>[];
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? body,
      Future<void>? cancel) async {
    if (options.method == 'POST') {
      if (options.path.endsWith('/workdays/refresh')) {
        refreshes++;
        return ResponseBody.fromString(
            jsonEncode(failRefresh
                ? {'message': 'Unavailable'}
                : {
                    'successful': 1,
                    'failed': 0,
                    'truncated': false,
                  }),
            failRefresh ? 503 : 200,
            headers: {
              Headers.contentTypeHeader: ['application/json']
            });
      }
      posts.add(Map<String, dynamic>.from(options.data as Map));
      if (failFirst && posts.length == 1) {
        return ResponseBody.fromString(
            jsonEncode({'message': 'Temporarily unavailable'}), 503,
            headers: {
              Headers.contentTypeHeader: ['application/json']
            });
      }
      accepted = true;
      return ResponseBody.fromString('{}', 200, headers: {
        Headers.contentTypeHeader: ['application/json']
      });
    }
    return ResponseBody.fromString(
        jsonEncode({
          'queueCounts': {'mine': 1, 'assigned': 0, 'team': 0},
          'items': [
            {
              'id': 'ledger',
              'sessionId': 'day',
              'workDate': '2026-09-15T00:00:00.000Z',
              'repName': 'Representative',
              'recordedMetres': 0,
              'verifiedMetres': 0,
              'actualMinutes': 120,
              'workType': 'training',
              'approvedRevisionId': 'revision',
              'segmentHash': List.filled(64, 'a').join(),
              'attendanceStatus': accepted ? 'eligible' : 'review',
              'reasons': ['shadow_mode'],
              'canConfirmActivity': allowConfirmation && !accepted,
              'canSubmitOutcome': allowConfirmation && !accepted,
              'activityConfirmed': accepted,
              if (automatic) ...{
                'attendancePolicyVersion': 1,
                'attendanceState': 'waiting_data',
                'attendanceLabel': 'Waiting for data',
                'durationFinalized': false,
                'technicalDiagnostics': ['checkout_incomplete'],
              },
              if (withReviewHistory) ...{
                'revision': 2,
                'currentOwner': 'Kavi K',
                'attendanceReview': {
                  'id': 'review-2',
                  'status': 'pending',
                  'reviewerName': 'Kavi K',
                  'decisionComment': null,
                  'allowedActions': <String>[],
                  'canReassign': false,
                },
                'reviewTimeline': [
                  {
                    'id': 'review-1:assigned',
                    'revision': 1,
                    'action': 'assigned',
                    'toReviewerName': 'Immediate Manager',
                    'occurredAt': '2026-09-15T08:00:00.000Z',
                  },
                  {
                    'id': 'integrity-1:cleared',
                    'revision': 1,
                    'action': 'integrity_cleared',
                    'actorName': 'Immediate Manager',
                    'comment': 'GPS evidence and client location verified.',
                    'occurredAt': '2026-09-15T08:30:00.000Z',
                  },
                  {
                    'id': 'review-1:decision',
                    'revision': 1,
                    'action': 'approved',
                    'actorName': 'Immediate Manager',
                    'comment': 'Visit and route evidence verified.',
                    'occurredAt': '2026-09-15T09:00:00.000Z',
                  },
                  {
                    'id': 'review-2:assigned',
                    'revision': 2,
                    'action': 'assigned',
                    'toReviewerName': 'Kavi K',
                    'occurredAt': '2026-09-15T10:00:00.000Z',
                  },
                ],
              },
            }
          ]
        }),
        200,
        headers: {
          Headers.contentTypeHeader: ['application/json']
        });
  }

  @override
  void close({bool force = false}) {}
}

Future<void> _mount(WidgetTester tester, _Adapter adapter,
    {Size size = const Size(420, 1000), double textScale = 1}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final dio = Dio(BaseOptions(baseUrl: 'http://localhost'))
    ..httpClientAdapter = adapter;
  addTearDown(dio.close);
  await tester.pumpWidget(ProviderScope(
      overrides: [apiClientProvider.overrideWithValue(dio)],
      child: MaterialApp(
          theme: AppTheme.light(),
          builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: TextScaler.linear(textScale)),
              child: child!),
          home: const TravelAttendanceScreen())));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
      'automatic attendance shows diagnostics without a second approval',
      (tester) async {
    await _mount(
        tester,
        _Adapter()
          ..automatic = true
          ..allowConfirmation = false);
    expect(find.text('Waiting for data'), findsOneWidget);
    expect(find.text('Not finalized'), findsWidgets);
    expect(find.text('Technical alerts'), findsOneWidget);
    expect(find.textContaining('Review required'), findsNothing);
    expect(find.text('Review assigned evidence'), findsNothing);
  });
  testWidgets(
      'refreshes same-day evidence without recording activity confirmation',
      (tester) async {
    final adapter = _Adapter();
    await _mount(tester, adapter);
    await tester.tap(find.byTooltip('Refresh evidence'));
    await tester.pumpAndSettle();
    expect(adapter.refreshes, 1);
    expect(adapter.posts, isEmpty);
    expect(find.text('1 workdays checked. 0 need retry.'), findsOneWidget);
    expect(find.text('Submit completed outcome'), findsOneWidget);
  });
  testWidgets(
      'keeps cached calculation clearly labelled when recalculation fails',
      (tester) async {
    final adapter = _Adapter()..failRefresh = true;
    await _mount(tester, adapter);
    await tester.tap(find.byTooltip('Refresh evidence'));
    await tester.pumpAndSettle();
    expect(
        find.text(
            'Could not recalculate evidence. Showing previously calculated values.'),
        findsOneWidget);
    expect(adapter.posts, isEmpty);
  });
  testWidgets(
      'records explicit completion and refreshes without claiming Present attendance',
      (tester) async {
    final adapter = _Adapter();
    await _mount(tester, adapter);
    await tester.tap(find.text('Submit completed outcome'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Submit outcome'));
    await tester.pumpAndSettle();
    expect(adapter.posts, isEmpty,
        reason: 'A summary and explicit confirmation are required');
    await tester.enterText(
        find.byType(TextField), 'Completed product training');
    await tester.tap(find.text('Submit outcome'));
    await tester.pumpAndSettle();
    expect(adapter.posts.single, containsPair('confirmed', true));
    expect(
        adapter.posts.single, containsPair('approvedRevisionId', 'revision'));
    expect(find.text('Completed outcome submitted'), findsOneWidget);
    expect(find.text('Evidence complete · Awaiting HR'), findsOneWidget);
    expect(find.text('Submit completed outcome'), findsNothing);
  });
  testWidgets('keeps the same retry key after a failed delivery',
      (tester) async {
    final adapter = _Adapter()..failFirst = true;
    await _mount(tester, adapter);
    await tester.tap(find.text('Submit completed outcome'));
    await tester.pumpAndSettle();
    await tester.enterText(
        find.byType(TextField), 'Completed product training');
    await tester.tap(find.text('Submit outcome'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    await tester.tap(find.text('Submit outcome'));
    await tester.pumpAndSettle();
    expect(adapter.posts.length, 2);
    expect(adapter.posts.first['clientMutationId'],
        adapter.posts.last['clientMutationId']);
  });
  testWidgets('shows no completion action without the server permission',
      (tester) async {
    await _mount(tester, _Adapter()..allowConfirmation = false);
    expect(find.text('Submit completed outcome'), findsNothing);
  });

  testWidgets('shows prior approver, comments and current review owner',
      (tester) async {
    final adapter = _Adapter()
      ..allowConfirmation = false
      ..withReviewHistory = true;
    await _mount(tester, adapter);
    expect(
        find.text('Previous revision: Immediate Manager approved the evidence'),
        findsOneWidget);
    await tester.tap(find.text('View review status'));
    await tester.pumpAndSettle();
    expect(find.text('Current step - Awaiting Kavi K'), findsOneWidget);
    expect(find.text('Approval history'), findsOneWidget);
    expect(
        find.text('Immediate Manager approved the evidence'), findsOneWidget);
    expect(find.text('Visit and route evidence verified.'), findsOneWidget);
    expect(find.text('Immediate Manager cleared the visit-integrity issue'),
        findsOneWidget);
    expect(find.text('GPS evidence and client location verified.'),
        findsOneWidget);
    expect(find.text('Assigned to Kavi K'), findsOneWidget);
  });

  testWidgets('attendance cards fit a small screen with large text',
      (tester) async {
    await _mount(tester, _Adapter(),
        size: const Size(360, 800), textScale: 1.4);
    expect(find.text('Training'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
