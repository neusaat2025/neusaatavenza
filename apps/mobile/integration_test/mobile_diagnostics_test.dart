import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

// Native store/channel test only: no login, backend, GPS or business mutations.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('com.neusaat.avenza/diagnostics');
  testWidgets(
      'native diagnostics sampling, ownership, exact acknowledgements and leases',
      (tester) async {
    final stamp = DateTime.now().microsecondsSinceEpoch.toString();
    final a = {'tenant': 'diagnostic-test-$stamp', 'user': 'a'};
    final b = {'tenant': 'diagnostic-test-$stamp', 'user': 'b'};
    Future<dynamic> call(String method, Map<String, dynamic> args) =>
        channel.invokeMethod<dynamic>(method, args);
    try {
      await call(
          'configure', {...a, 'enabled': true, 'timezone': 'Asia/Kolkata'});
      for (var i = 0; i < 30; i++) {
        await call('event', {
          ...a,
          'values': {'httpCount': 1},
          'requestId': 'req-$i',
          'code': 'http',
          'network': 'wifi',
          'feature': 'orders'
        });
      }
      final first =
          jsonDecode(await call('pending', {...a, 'flush': true}) as String)
              as Map;
      final rows = first['buckets'] as List;
      expect(rows, isNotEmpty);
      final summary = (rows.last as Map)['summary'] as Map;
      expect((summary['counters'] as Map)['httpCount'], 30);
      expect((summary['counters'] as Map)['memorySamples'], 1);
      expect((summary['battery'] as List).length, 1);
      expect((summary['examples'] as List).length, 20);
      // Fixed network labels, process-wide transition deduplication and max
      // gauges survive multiple event sources. No connectivity/GPS requests.
      await call('event', {
        ...a,
        'network': 'wifi',
        'values': {
          'httpCount': 1,
          'connectionMeasured': 1,
          'connectionObservations': 1,
          'transportFailure': 1,
          'receiveTimeout': 1,
          'businessDeliveryCount': 1,
          'businessDeliveryMs': 9000,
          'businessDeliveryMaxMs': 9000,
        }
      });
      await call('event', {
        ...a,
        'network': 'cellular',
        'values': {
          'httpCount': 1,
          'connectionMeasured': 1,
          'connectionObservations': 1,
          'httpSuccess': 1,
          'businessDeliveryCount': 1,
          'businessDeliveryMs': 1000,
          'businessDeliveryMaxMs': 1000,
        }
      });
      await call('event', {
        ...a,
        'network': 'cellular',
        'values': {'connectionObservations': 1}
      });
      final measured =
          jsonDecode(await call('pending', {...a, 'flush': true}) as String)
              as Map;
      final measuredSummary =
          ((measured['buckets'] as List).last as Map)['summary'] as Map;
      expect(
          (measuredSummary['counters'] as Map)['businessDeliveryMaxMs'], 9000);
      expect((measuredSummary['counters'] as Map)['connectionChanges'], 1);
      expect((measuredSummary['counters'] as Map)['observedRecoveries'], 1);
      expect(
          ((measuredSummary['networks'] as Map)['wifi']
              as Map)['receiveTimeout'],
          1);
      expect(
          ((measuredSummary['networks'] as Map)['cellular']
              as Map)['httpSuccess'],
          1);
      final lease = await call('lease', {...a, 'checkout': true});
      expect(lease, isA<String>());
      expect(await call('lease', {...a, 'checkout': true}), isNull);
      await call(
          'release', {...a, 'lease': lease, 'success': false, 'retryAt': 0});
      await call('ack', {
        ...a,
        'acknowledged': (measured['buckets'] as List)
            .map((r) => {'id': r['id'], 'revision': r['revision']})
            .toList()
      });
      final acked =
          jsonDecode(await call('pending', {...a, 'flush': false}) as String)
              as Map;
      expect(acked['buckets'], isEmpty);
      await call(
          'configure', {...b, 'enabled': true, 'timezone': 'Asia/Kolkata'});
      await call('event', {
        ...a,
        'values': {'httpCount': 999}
      });
      final other =
          jsonDecode(await call('pending', {...b, 'flush': true}) as String)
              as Map;
      expect(other['buckets'], isEmpty);
      await call(
          'configure', {...b, 'enabled': false, 'timezone': 'Asia/Kolkata'});
      await call('event', {
        ...b,
        'values': {'httpCount': 1}
      });
      expect(await call('pending', {...b, 'flush': true}), isNull);
    } finally {
      await call('configure', {'enabled': false, 'timezone': 'Asia/Kolkata'});
    }
  });
}
