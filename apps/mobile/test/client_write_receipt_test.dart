import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:pharmarep_mobile/core/api/client_changes.dart';

Widget receiptApp({required bool accessibleNavigation}) {
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => Scaffold(
          body: Builder(builder: (context) => FilledButton(
            onPressed: () => showClientWriteReceipt(context, const {
              'outcome': 'pending_approval', 'requestId': 'request-42',
            }),
            child: const Text('Submit'),
          )),
        ),
      ),
      GoRoute(
        path: '/client-approvals',
        builder: (context, state) => Text('Approval ${state.uri.queryParameters['request']}'),
      ),
    ],
  );
  return MaterialApp.router(
    routerConfig: router,
    builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(accessibleNavigation: accessibleNavigation),
      child: child!,
    ),
  );
}

void main() {
  for (final accessible in [false, true]) {
    testWidgets('submission receipt closes after five seconds (accessible=$accessible)', (tester) async {
      await tester.pumpWidget(receiptApp(accessibleNavigation: accessible));
      await tester.tap(find.text('Submit'));
      await tester.pump();
      expect(find.textContaining('Awaiting approval'), findsOneWidget);

      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.textContaining('Awaiting approval'), findsNothing);
    });
  }

  testWidgets('Track closes the receipt and opens the exact approval', (tester) async {
    await tester.pumpWidget(receiptApp(accessibleNavigation: true));
    await tester.tap(find.text('Submit'));
    await tester.pump();
    await tester.tap(find.text('Track'));
    await tester.pumpAndSettle();

    expect(find.text('Approval request-42'), findsOneWidget);
    expect(find.textContaining('Awaiting approval'), findsNothing);
  });
}
