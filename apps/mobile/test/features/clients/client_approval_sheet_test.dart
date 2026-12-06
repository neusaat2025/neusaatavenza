import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/clients/client_approval_sheet.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_button.dart';

/// A request as `/client-change-requests/:id` returns it.
Map<String, dynamic> request({
  List<String> actions = const ['approve', 'reject'],
  String status = 'pending',
  String operation = 'update',
}) =>
    {
      'id': 'req_1',
      'reference': 'CR-req_1',
      'clientType': 'doctor',
      'operation': operation,
      'status': status,
      'revision': 1,
      'submitterName': 'R Selvam',
      'approverName': 'K Manager',
      'submittedAt': '2026-09-01T04:00:00.000Z',
      'permittedActions': actions,
      'proposed': {
        'id': 'doc_1',
        'tenantId': 't1',
        'name': 'Dr A Kumar',
        'specialty': 'Cardiology',
        'city': 'Erode',
        'phone': '9876543210',
        'qualification': null,
        'latitude': null,
        'longitude': null,
      },
      'current': {
        'id': 'doc_1',
        'tenantId': 't1',
        'name': 'Dr A Kumar',
        'specialty': 'Cardiology',
        'city': 'Coimbatore',
        'phone': '9876543210',
        'qualification': null,
        'latitude': null,
        'longitude': null,
      },
      'history': const [],
    };

Future<void> pumpSheet(
  WidgetTester tester, {
  required Map<String, dynamic> detail,
  required Future<void> Function(String, Map<String, dynamic>, String, String?) onAct,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => ElevatedButton(
            onPressed: () =>
                ClientApprovalSheet.show(context, request: detail, onAct: onAct),
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

PrButton buttonNamed(String text) =>
    find.widgetWithText(PrButton, text).evaluate().single.widget as PrButton;

void main() {
  testWidgets('action buttons are live the moment the sheet opens', (tester) async {
    // The regression this exists for: the sheet took the screen's `isBusy` flag,
    // which was still true when the screen opened the sheet from inside its own
    // try block. A modal sheet is a separate route and does not rebuild when the
    // screen behind it does, so that flag stayed true for the life of the sheet
    // and every button sat spinning and untappable.
    await pumpSheet(
      tester,
      detail: request(),
      onAct: (_, __, ___, ____) async {},
    );

    for (final action in ['Approve', 'Reject']) {
      final button = buttonNamed(action);
      expect(button.loading, isFalse, reason: '$action must not open in a loading state');
      expect(button.onPressed, isNotNull, reason: '$action must be tappable');
    }
  });

  testWidgets('shows whichever actions the server permits, and no others',
      (tester) async {
    await pumpSheet(
      tester,
      detail: request(actions: ['withdraw', 'resubmit'], status: 'returned'),
      onAct: (_, __, ___, ____) async {},
    );

    expect(find.widgetWithText(PrButton, 'Withdraw'), findsOne);
    expect(find.widgetWithText(PrButton, 'Resubmit'), findsOne);
    expect(find.widgetWithText(PrButton, 'Approve'), findsNothing);
  });

  testWidgets('a request nobody may act on shows no action buttons', (tester) async {
    await pumpSheet(
      tester,
      detail: request(actions: const [], status: 'approved'),
      onAct: (_, __, ___, ____) async {},
    );

    expect(find.byType(PrButton), findsNothing);
    // The standing line still says where it landed, so opening it was not
    // pointless.
    expect(find.textContaining('Decided by'), findsOne);
  });

  testWidgets('reads the record as grouped fields, not a list to expand',
      (tester) async {
    await pumpSheet(
      tester,
      detail: request(),
      onAct: (_, __, ___, ____) async {},
    );

    // The one field that moved, with what it moved from.
    expect(find.text('Erode'), findsOne);
    expect(find.text('Coimbatore'), findsOne);
    expect(find.text('1 change'), findsOne);

    // Groups, not a flat dump.
    expect(find.text('IDENTITY'), findsOne);
    expect(find.text('ADDRESS'), findsOne);

    // Machine columns and empties never reach the reviewer, and nothing offers
    // to reveal a count of hidden fields.
    expect(find.text('t1'), findsNothing);
    expect(find.text('doc_1'), findsNothing);
    expect(find.text('Qualification'), findsNothing);
    expect(find.textContaining('unchanged field'), findsNothing);
  });

  testWidgets('a create reads as proposed details with nothing marked changed',
      (tester) async {
    final detail = request(operation: 'create', actions: ['approve'])
      ..remove('current');
    await pumpSheet(tester, detail: detail, onAct: (_, __, ___, ____) async {});

    expect(find.text('Proposed details'), findsOne);
    expect(find.textContaining('change'), findsNothing);
  });

  testWidgets('the standing line tells an approver the request is theirs',
      (tester) async {
    await pumpSheet(
      tester,
      detail: request(),
      onAct: (_, __, ___, ____) async {},
    );

    expect(find.textContaining('Waiting on you'), findsOne);
    expect(find.textContaining('R Selvam'), findsOne);
  });

  testWidgets('the standing line tells a submitter who holds it', (tester) async {
    await pumpSheet(
      tester,
      // No approve/reject: this is the rep's own view of their submission.
      detail: request(actions: const []),
      onAct: (_, __, ___, ____) async {},
    );

    expect(find.textContaining('Waiting on K Manager'), findsOne);
  });
}
