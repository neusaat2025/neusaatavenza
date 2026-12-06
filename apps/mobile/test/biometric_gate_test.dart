import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/widgets/biometric_gate.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({'biometric_lock': true});
  });

  testWidgets(
    'the native prompt lifecycle does not relock after successful authentication',
    (tester) async {
      final result = Completer<bool>();
      var authenticationCalls = 0;

      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: BiometricGate(
              authenticateOverride: () {
                authenticationCalls += 1;
                return result.future;
              },
              child: const Text('Inside app'),
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(authenticationCalls, 1);

      // local_auth opens native UI, which can pause and resume the Flutter
      // activity before its Future completes.
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      result.complete(true);
      await tester.pump();
      await tester.pump();

      expect(find.text('Inside app'), findsOneWidget);
      expect(authenticationCalls, 1);

      // A resume without a corresponding real background event must not be
      // interpreted as having exceeded the grace period.
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(find.text('Inside app'), findsOneWidget);
      expect(authenticationCalls, 1);
    },
  );
}
