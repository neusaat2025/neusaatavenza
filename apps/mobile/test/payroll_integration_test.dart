import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/field_day/payroll_integration_screen.dart';

class _Auth extends AuthNotifier {
  _Auth(this.role);
  final String role;
  @override
  Future<AuthState> build() async => AuthState(
      user: AppUser(
          id: 'user',
          email: 'test@example.invalid',
          name: 'Test',
          role: role,
          tenantId: 'tenant'));
}

class _Permissions extends PermissionsNotifier {
  _Permissions(this.level);
  final AccessLevel level;
  @override
  Future<PermissionState> build() async =>
      PermissionState(loaded: true, permissions: {'integrations': level});
}

class _Adapter implements HttpClientAdapter {
  int calls = 0;
  bool fail = false;
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
      Future<void>? cancel) async {
    calls++;
    return ResponseBody.fromString(
        jsonEncode(fail
            ? {'message': 'unavailable'}
            : {
                'total': 1,
                'items': [
                  {
                    'id': 'incident',
                    'sourceType': 'workday',
                    'sourceId': 'day-1',
                    'reasonCode': 'workday_preparation_failed',
                    'status': 'open'
                  }
                ]
              }),
        fail ? 503 : 200,
        headers: {
          Headers.contentTypeHeader: ['application/json']
        });
  }

  @override
  void close({bool force = false}) {}
}

Future<void> _mount(WidgetTester tester, _Adapter adapter,
    {String role = 'admin', AccessLevel level = AccessLevel.full}) async {
  final dio = Dio(BaseOptions(baseUrl: 'http://localhost'))
    ..httpClientAdapter = adapter;
  addTearDown(dio.close);
  await tester.pumpWidget(ProviderScope(
      overrides: [
        authNotifierProvider.overrideWith(() => _Auth(role)),
        permissionsProvider.overrideWith(() => _Permissions(level)),
        apiClientProvider.overrideWithValue(dio)
      ],
      child: MaterialApp(
          theme: AppTheme.light(), home: const PayrollIntegrationScreen())));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('authorized admin sees reconciliation rather than payment claims',
      (tester) async {
    final adapter = _Adapter();
    await _mount(tester, adapter);
    expect(find.text('workday preparation failed'), findsOneWidget);
    expect(find.textContaining('not attendance approval or payment'),
        findsOneWidget);
    expect(adapter.calls, greaterThan(0));
  });
  testWidgets('representative cannot load technical incidents', (tester) async {
    final adapter = _Adapter();
    await _mount(tester, adapter, role: 'mr');
    expect(adapter.calls, 0);
    expect(find.textContaining('administrator account'), findsOneWidget);
  });
  testWidgets('read-only administrator cannot load technical incidents',
      (tester) async {
    final adapter = _Adapter();
    await _mount(tester, adapter, level: AccessLevel.read);
    expect(adapter.calls, 0);
  });
  testWidgets('failed load can be retried', (tester) async {
    final adapter = _Adapter()..fail = true;
    await _mount(tester, adapter);
    expect(find.textContaining('Could not load'), findsOneWidget);
    adapter.fail = false;
    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();
    expect(find.text('workday preparation failed'), findsOneWidget);
  });
}
