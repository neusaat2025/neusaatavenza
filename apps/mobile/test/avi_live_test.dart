import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/db/sync_notifier.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/companion/avi_dashboard_header.dart';
import 'package:pharmarep_mobile/features/companion/avi_header.dart';
import 'package:pharmarep_mobile/features/companion/avi_live_model.dart';
import 'package:pharmarep_mobile/features/companion/avi_model.dart';
import 'package:pharmarep_mobile/features/companion/avi_preferences.dart';

final now = DateTime.parse('2026-09-13T08:00:00Z');
final permissions = PermissionState(loaded: true, permissions: {
  for (final key in [
    'dashboard',
    'daily_plan',
    'my_day',
    'dcr',
    'expenses',
    'tour_plan',
    'stock_requests',
    'doctors',
    'ai_agent'
  ])
    key: AccessLevel.full
});
Map<String, dynamic> wire({DateTime? at}) {
  final time = at ?? now;
  return {
    'version': 1,
    'enabled': true,
    'freshAt': time.toIso8601String(),
    'effectiveDate': time
        .toUtc()
        .add(const Duration(hours: 5, minutes: 30))
        .toIso8601String()
        .substring(0, 10),
    'progress': {'known': true, 'planned': 7, 'completed': 5},
    'completedVisits': 5,
    'activeVisit': false,
    'fieldDay': 'ended',
    'dayComplete': false,
    'unavailable': <String>[],
    'actionable': <Map<String, dynamic>>[],
    'reviews': <Map<String, dynamic>>[],
    'waiting': <Map<String, dynamic>>[],
    'planAction': {
      'path': '/daily-plan',
      'module': 'daily_plan',
      'level': 'read'
    },
    'fieldAction': {'path': '/my-day', 'module': 'my_day', 'level': 'write'},
    'completionEvent': 'visit:1',
  };
}

Map<String, dynamic> queue(String label, String path, String module,
        {int count = 2}) =>
    {
      'label': label,
      'count': count,
      'destination': {'path': path, 'module': module, 'level': 'write'}
    };
AviGuidance guidance(Map<String, dynamic> data,
        {SyncState sync = const SyncState(),
        PermissionState? access,
        bool failed = false}) =>
    aviGuidance(
        snapshot: AviSnapshot(data),
        permissions: access ?? permissions,
        sync: sync,
        name: 'Sudi PK',
        now: now,
        fetchFailed: failed);

class _Auth extends AuthNotifier {
  void switchTenant() => state = const AsyncData(AuthState(
      user: AppUser(
          id: 'other-user',
          tenantId: 'other-tenant',
          name: 'Another',
          email: 'another@example.test',
          role: 'mr')));
  @override
  Future<AuthState> build() async => const AuthState(
      user: AppUser(
          id: 'user',
          tenantId: 'tenant',
          name: 'Sudi',
          email: 'rep@example.test',
          role: 'mr'));
}

class _Permissions extends PermissionsNotifier {
  void change(PermissionState value) => state = AsyncData(value);
  @override
  Future<PermissionState> build() async => permissions;
}

class _Adapter implements HttpClientAdapter {
  Map<String, dynamic> response = wire(at: DateTime.now());
  int requests = 0;
  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    requests++;
    return ResponseBody.fromString(jsonEncode(response), 200, headers: {
      Headers.contentTypeHeader: ['application/json']
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));
  test('sync errors outrank active work and waiting items', () {
    final data = wire()..['activeVisit'] = true;
    final result = guidance(data,
        sync: const SyncState(status: SyncStatus.error, failed: 1));
    expect(result.destination?.path, '/sync-issues');
    expect(result.presentation.eventId, isNull);
  });
  test('offline, old-date, stale and failed fetch cannot claim completion', () {
    final data = wire()..['dayComplete'] = true;
    for (final result in [
      guidance(data, sync: const SyncState(status: SyncStatus.offline)),
      guidance({
        ...data,
        'freshAt': now.subtract(const Duration(minutes: 6)).toIso8601String()
      }),
      guidance({...data, 'effectiveDate': '2026-09-12'}),
      guidance(data, failed: true),
    ]) {
      expect(result.presentation.mood, AviMood.offline);
      expect(result.presentation.progress, isNull);
      expect(result.presentation.eventId, isNull);
    }
  });
  test('active field work then returned work then assigned reviews', () {
    final data = wire()
      ..['actionable'] = [
        queue('client changes returned', '/client-approvals?request=1',
            'client_approvals')
      ]
      ..['reviews'] = [queue('reports to review', '/dcr', 'dcr')];
    expect(
        guidance({...data, 'activeVisit': true}).destination?.path, '/my-day');
    expect(guidance(data).presentation.mood, AviMood.attention);
    data['actionable'] = [];
    expect(guidance(data).presentation.mood, AviMood.review);
  });
  test('waiting for others is never an actionable task', () {
    final data = wire()
      ..['progress'] = {'known': false}
      ..['waiting'] = [
        queue('stock requests awaiting approval', '/stock-requests?request=x',
            'stock_requests')
      ];
    final result = guidance(data);
    expect(result.presentation.mood, AviMood.waiting);
    expect(result.presentation.message, contains('No action needed from you'));
  });
  test('empty, unknown, incomplete and partially failed plans never celebrate',
      () {
    for (final progress in [
      {'known': false},
      {'known': true, 'planned': 0, 'completed': 0},
      {'known': true, 'planned': 7, 'completed': 5}
    ]) {
      expect(
          guidance(wire()
                ..['progress'] = progress
                ..['dayComplete'] = true)
              .presentation
              .mood,
          isNot(AviMood.complete));
    }
    final data = wire()
      ..['progress'] = {'known': true, 'planned': 7, 'completed': 7}
      ..['dayComplete'] = true;
    expect(guidance(data).presentation.mood, AviMood.complete);
    expect(
        guidance({
          ...data,
          'unavailable': ['dcrAction']
        }).presentation.mood,
        isNot(AviMood.complete));
    expect(guidance(data, sync: const SyncState(pending: 1)).presentation.mood,
        AviMood.waiting);
  });
  test('destinations reject arbitrary routes and recheck permissions', () {
    expect(
        AviDestination.parse(
            {'path': 'https://evil.test', 'module': 'dcr', 'level': 'read'}),
        isNull);
    expect(
        AviDestination.parse(
            {'path': '/users', 'module': 'dcr', 'level': 'read'}),
        isNull);
    final data = wire()
      ..['reviews'] = [queue('reports to review', '/dcr', 'dcr')];
    expect(
        guidance(data,
            access: const PermissionState(
                loaded: true,
                permissions: {'dashboard': AccessLevel.read})).destination,
        isNull);
  });
  test('seen confirmations survive new instances and remain tenant/user scoped',
      () async {
    final store = AviPreferencesStore(tenantId: 'a', userId: 'rep');
    expect(await store.claimEvent('event1'), isTrue);
    expect(
        await AviPreferencesStore(tenantId: 'a', userId: 'rep')
            .claimEvent('event1'),
        isFalse);
    expect(
        await AviPreferencesStore(tenantId: 'b', userId: 'rep')
            .claimEvent('event1'),
        isTrue);
    expect(
        await AviPreferencesStore(tenantId: 'a', userId: 'manager')
            .claimEvent('event1'),
        isTrue);
  });
  for (final enabled in [false, true]) {
    testWidgets('live header rollout=$enabled, tracking link and refresh',
        (tester) async {
      final adapter = _Adapter();
      adapter.response['enabled'] = enabled;
      final dio = Dio()..httpClientAdapter = adapter;
      final container = ProviderContainer(overrides: [
        authNotifierProvider.overrideWith(_Auth.new),
        permissionsProvider.overrideWith(_Permissions.new),
        apiClientProvider.overrideWithValue(dio),
        aviSyncProvider.overrideWithValue(const SyncState()),
      ]);
      final router = GoRouter(initialLocation: '/dashboard', routes: [
        GoRoute(
            path: '/dashboard',
            builder: (_, __) => const Scaffold(
                body: SingleChildScrollView(
                    child: AviDashboardHeader(
                        fallback: Text('Original dashboard'))))),
        GoRoute(
            path: '/daily-plan',
            builder: (_, __) =>
                const Scaffold(body: Text('Real plan destination'))),
      ]);
      await tester.pumpWidget(UncontrolledProviderScope(
          container: container,
          child: MaterialApp.router(routerConfig: router)));
      // Idle character intentionally animates; pumpAndSettle would never end.
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(find.byType(AviHeader), enabled ? findsOneWidget : findsNothing);
      expect(find.text('Original dashboard'),
          enabled ? findsNothing : findsOneWidget);
      if (enabled) {
        expect(
            find.text('5 of 7 approved-plan stops complete'), findsOneWidget);
        await tester.tap(find.text('Today’s plan'));
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('Real plan destination'), findsOneWidget);
        router.pop();
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(adapter.requests, greaterThan(1));
        (container.read(permissionsProvider.notifier) as _Permissions)
            .change(const PermissionState(loaded: true));
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('Original dashboard'), findsOneWidget);
        (container.read(permissionsProvider.notifier) as _Permissions)
            .change(permissions);
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.byType(AviHeader), findsOneWidget);
        adapter.response['progress'] = {
          'known': true,
          'planned': 2,
          'completed': 1
        };
        (container.read(authNotifierProvider.notifier) as _Auth).switchTenant();
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('5 of 7 approved-plan stops complete'), findsNothing);
        expect(
            find.text('1 of 2 approved-plan stops complete'), findsOneWidget);
        adapter.response = {'version': 1, 'enabled': false};
        container.read(aviRefreshProvider.notifier).state++;
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('Original dashboard'), findsOneWidget);
      }
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      router.dispose();
      container.dispose();
      dio.close();
    });
  }
}
