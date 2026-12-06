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
import 'package:pharmarep_mobile/features/field_day/payroll_status_screen.dart';

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async => const AuthState(
      user: AppUser(
          id: 'rep',
          tenantId: 'tenant',
          email: 'rep@example.invalid',
          name: 'Rep',
          role: 'mr'));
}

class _Permissions extends PermissionsNotifier {
  _Permissions(this.allowed);
  final bool allowed;
  @override
  Future<PermissionState> build() async =>
      PermissionState(loaded: true, permissions: {
        'expenses': AccessLevel.write,
        'payroll_status': allowed ? AccessLevel.read : AccessLevel.none
      });
}

class _Adapter implements HttpClientAdapter {
  int calls = 0;
  bool fail = false;
  bool corrected = false;
  final row = {
    'id': 'outbox',
    'sourceId': 'claim',
    'sourceType': 'expense',
    'revision': 1,
    'status': 'accepted',
    'financialState': {
      'state': 'paid',
      'totalAmount': '123.45',
      'paidAmount': '123.45'
    }
  };
  Map<String, dynamic> get summary => {
        'hrmsLinked': true,
        'periods': [
          {
            'period': '2026-10', 'status': 'paid',
            'eligibleAmount': 123.45, 'includedAmount': 123.45,
            'paidAmount': 123.45, 'outstandingAmount': 0,
            'amountPendingCount': 0, 'issueCount': 0,
            'contributions': [
              {'id': 'outbox', 'kind': 'expense', 'label': 'meals',
                'sourceDate': '2026-10-10', 'state': 'paid',
                'totalAmount': 123.45, 'paidAmount': 123.45,
                'outstandingAmount': 0, 'paidAt': '2026-10-11',
                'paymentReference': 'PAY-101', 'canCorrect': !corrected}
            ]
          }
        ]
      };
  @override
  Future<ResponseBody> fetch(
      RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    calls++;
    if (o.method == 'POST') corrected = true;
    final data = o.method == 'POST'
        ? {}
        : o.path.endsWith('/payments/outbox')
            ? {
                'item': row,
                'history': [
                  {
                    'id': 'event',
                    'receivedAt': '2026-09-16T10:00:00Z',
                    'payload': {
                      'state': 'paid',
                      'totalAmount': '123.45',
                      'entries': []
                    }
                  }
                ],
                'correction':
                    corrected ? null : {'expectedRevision': 1, 'amount': 123.45}
              }
            : summary;
    return ResponseBody.fromString(jsonEncode(data), fail ? 503 : 200,
        headers: {
          Headers.contentTypeHeader: ['application/json']
        });
  }

  @override
  void close({bool force = false}) {}
}

Future<void> _mount(WidgetTester t, _Adapter a,
    {bool allowed = true, String? requestId, bool accessible = false}) async {
  final dio = Dio(BaseOptions(baseUrl: 'http://localhost'))
    ..httpClientAdapter = a;
  addTearDown(dio.close);
  await t.pumpWidget(ProviderScope(
      overrides: [
        authNotifierProvider.overrideWith(_Auth.new),
        permissionsProvider.overrideWith(() => _Permissions(allowed)),
        apiClientProvider.overrideWithValue(dio)
      ],
      child: MaterialApp(
          theme: accessible ? AppTheme.dark() : AppTheme.light(),
          builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(
                  textScaler: TextScaler.linear(accessible ? 1.6 : 1)),
              child: child!),
          home: PayrollStatusScreen(requestId: requestId))));
  await t.pumpAndSettle();
}

void main() {
  testWidgets('expense correction is explicitly submitted for manager review',
      (t) async {
    final a = _Adapter();
    await _mount(t, a, requestId: 'outbox');
    await t.ensureVisible(find.text('Request amount correction'));
    await t.tap(find.text('Request amount correction'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).at(0), '80.00');
    await t.enterText(
        find.byType(TextFormField).at(1), 'Correct duplicate meal amount');
    await t.tap(find.text('Submit for approval'));
    await t.pumpAndSettle();
    expect(a.corrected, true);
    expect(find.text('Correction sent to your reporting manager.'),
        findsOneWidget);
    expect(t.takeException(), isNull);
  });
  testWidgets('shows a user-focused monthly payment statement', (t) async {
    final a = _Adapter();
    await _mount(t, a, requestId: 'outbox');
    expect(find.text('October 2026'), findsOneWidget);
    expect(find.text('Expenses'), findsOneWidget);
    expect(find.text('Reference: PAY-101'), findsOneWidget);
    expect(find.textContaining('Paid'), findsWidgets);
    expect(t.takeException(), isNull);
  });
  testWidgets('does not fetch when payroll access is denied despite expense access', (t) async {
    final a = _Adapter();
    await _mount(t, a, allowed: false);
    expect(a.calls, 0);
    expect(find.textContaining('access is required'), findsOneWidget);
  });
  testWidgets('failed refresh can retry without showing paid prematurely',
      (t) async {
    final a = _Adapter()..fail = true;
    await _mount(t, a);
    expect(find.textContaining('Could not load'), findsOneWidget);
    a.fail = false;
    await t.tap(find.byIcon(Icons.refresh).last);
    await t.pumpAndSettle();
    expect(find.textContaining('123.45'), findsWidgets);
  });
  testWidgets('small dark screen with larger text renders without overflow',
      (t) async {
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final a = _Adapter();
    await _mount(t, a, requestId: 'outbox', accessible: true);
    expect(t.takeException(), isNull);
  });
}
