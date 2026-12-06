import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/orders/quick_customer_order.dart';
import 'package:pharmarep_mobile/features/pob/pob_screen.dart';

class _Permissions extends PermissionsNotifier {
  _Permissions(this.level);
  final AccessLevel level;
  @override
  Future<PermissionState> build() async => PermissionState(
      loaded: true, permissions: {'secondary_orders': level});
}

void main() {
  for (final level in AccessLevel.values) {
    testWidgets('quick order visibility respects ${level.name} access', (tester) async {
      await tester.pumpWidget(ProviderScope(overrides: [
        permissionsProvider.overrideWith(() => _Permissions(level)),
      ], child: const MaterialApp(home: Scaffold(body: QuickCustomerOrder(
        customerType: 'doctor', customerId: 'doctor-1', customerName: 'Dr Kumar',
      )))));
      await tester.pumpAndSettle();
      expect(find.text('Quick order'), level.index >= AccessLevel.write.index ? findsOneWidget : findsNothing);
    });
  }
  testWidgets('Doctor opens the existing form preselected and closing retains the visit', (tester) async {
    await tester.pumpWidget(ProviderScope(overrides: [
      permissionsProvider.overrideWith(() => _Permissions(AccessLevel.write)),
    ], child: const MaterialApp(home: Scaffold(body: Column(children: [
      TextField(key: Key('visit-notes')),
      QuickCustomerOrder(customerType: 'doctor', customerId: 'doctor-1', customerName: 'Dr Kumar', duringVisit: true),
    ])))));
    await tester.enterText(find.byKey(const Key('visit-notes')), 'Patient discussion still in progress');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Take order for Dr Kumar'));
    await tester.pumpAndSettle();
    final form = tester.widget<CreatePobSheet>(find.byType(CreatePobSheet));
    expect(form.customerType, 'doctor');
    expect(form.customerId, 'doctor-1');
    expect(find.text('Dr Kumar'), findsOneWidget);
    Navigator.of(tester.element(find.byType(CreatePobSheet))).pop();
    await tester.pumpAndSettle();
    expect(find.text('Patient discussion still in progress'), findsOneWidget);
  });
  testWidgets('a Stockist is not offered the secondary booking shortcut', (tester) async {
    await tester.pumpWidget(ProviderScope(overrides: [
      permissionsProvider.overrideWith(() => _Permissions(AccessLevel.full)),
    ], child: const MaterialApp(home: Scaffold(body: QuickCustomerOrder(
      customerType: 'stockist', customerId: 'stockist-1', customerName: 'Stockist',
    )))));
    await tester.pumpAndSettle(); expect(find.text('Quick order'), findsNothing);
  });
  test('Doctor detail and visit log/detail use the shared permission-aware shortcut', () {
    for (final path in ['doctors/doctor_detail_screen.dart', 'visits/visit_logging_screen.dart', 'visits/visit_detail_screen.dart']) {
      expect(File('lib/features/$path').readAsStringSync(), contains('QuickCustomerOrder('));
    }
  });
}
