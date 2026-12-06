import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pharmarep_mobile/features/profile/profile_screen.dart';

/// Tenant-disabled AI must also disappear from Profile.
void main() {
  testWidgets('ProfileScreen renders only non-AI tabs', (tester) async {
    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(home: ProfileScreen()),
      ),
    );

    expect(find.text('Profile'), findsWidgets);
    expect(find.text('Preferences'), findsOneWidget);
    expect(find.text('AI'), findsNothing);
    expect(find.text('Security'), findsOneWidget);
  });
}
