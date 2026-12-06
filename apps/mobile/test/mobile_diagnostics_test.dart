import 'package:flutter/services.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/diagnostics/mobile_diagnostics.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
      'disabled policy produces no event writes; identity is captured per event',
      () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(MobileDiagnostics.channel, (call) async {
      calls.add(call);
      return null;
    });
    await MobileDiagnostics.configure({
      'id': 'a',
      'tenantId': 't',
      'mobileDiagnostics': {'enabled': false}
    });
    calls.clear();
    MobileDiagnostics.event({'httpCount': 1});
    await Future<void>.delayed(Duration.zero);
    expect(calls, isEmpty);
    await MobileDiagnostics.configure({
      'id': 'a',
      'tenantId': 't',
      'mobileDiagnostics': {'enabled': true}
    });
    final old = MobileDiagnostics.owner;
    await MobileDiagnostics.configure({
      'id': 'b',
      'tenantId': 't',
      'mobileDiagnostics': {'enabled': true}
    });
    MobileDiagnostics.event({'httpCount': 1}, identity: old);
    await Future<void>.delayed(Duration.zero);
    expect((calls.last.arguments as Map)['user'], 'a');
    await MobileDiagnostics.configure(null);
    debugDefaultTargetPlatformOverride = null;
  });
  test('missing native plugin cannot fail business work', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(MobileDiagnostics.channel, (call) async {
      throw PlatformException(code: 'disk_full');
    });
    await MobileDiagnostics.configure({
      'id': 'a',
      'tenantId': 't',
      'mobileDiagnostics': {'enabled': true}
    });
    MobileDiagnostics.event({'httpCount': 1});
    await Future<void>.delayed(Duration.zero);
    await MobileDiagnostics.configure(null);
    debugDefaultTargetPlatformOverride = null;
  });
}
