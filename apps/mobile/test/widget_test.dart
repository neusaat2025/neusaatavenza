// Smoke test: the app boots without crashing inside ProviderScope.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pharmarep_mobile/main.dart';

void main() {
  testWidgets('PharmaRepApp builds', (WidgetTester tester) async {
    await tester.pumpWidget(const ProviderScope(child: PharmaRepApp()));
    await tester.pump(const Duration(seconds: 2));
    expect(find.byType(MaterialApp), findsWidgets);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
  });
}
