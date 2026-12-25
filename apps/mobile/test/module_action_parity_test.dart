// Action-level parity for the transactional screens that had gaps.
//
// Mobile wired a subset of each module's API: tour plans could be created and
// submitted but not withdrawn or decided; secondary orders could be created but
// not amended or cancelled; events could be RSVP'd to but not organised. These
// pin the request each new method issues, so a path or verb drifting from the
// API surfaces here rather than as a 404 in the field.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/events_api.dart';
import 'package:pharmarep_mobile/core/api/pob_api.dart';
import 'package:pharmarep_mobile/core/api/tour_plan_api.dart';

/// Records the request and replies with [body].
class _RecordingAdapter implements HttpClientAdapter {
  _RecordingAdapter(this.body);
  final String body;
  final calls = <(String method, String path, String? payload)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream, Future<void>? cancelFuture) async {
    calls.add((options.method, options.path, options.data?.toString()));
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

Dio _dioWith(_RecordingAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.httpClientAdapter = adapter;
  return dio;
}

void main() {
  group('tour plan approval workflow', () {
    const planJson = '{"id":"tp1","month":"2026-08","status":"submitted","days":[]}';

    test('withdraw pulls back a submitted plan', () async {
      final adapter = _RecordingAdapter(planJson);
      await TourPlanApi(_dioWith(adapter)).withdraw('tp1');
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$2, '/tour-plan/tp1/withdraw');
    });

    test('request-revision reopens an approved plan', () async {
      final adapter = _RecordingAdapter(planJson);
      await TourPlanApi(_dioWith(adapter)).requestRevision('tp1', comment: 'Territory changed');
      expect(adapter.calls.single.$2, '/tour-plan/tp1/request-revision');
      expect(adapter.calls.single.$3, contains('Territory changed'));
    });

    test('approve and reject carry the manager comment', () async {
      for (final (call, path) in [
        ((TourPlanApi a) => a.approve('tp1', comment: 'ok'), '/tour-plan/tp1/approve'),
        ((TourPlanApi a) => a.reject('tp1', comment: 'redo'), '/tour-plan/tp1/reject'),
      ]) {
        final adapter = _RecordingAdapter(planJson);
        await call(TourPlanApi(_dioWith(adapter)));
        expect(adapter.calls.single.$2, path);
      }
    });

    test('an empty comment is omitted rather than sent blank', () async {
      final adapter = _RecordingAdapter(planJson);
      await TourPlanApi(_dioWith(adapter)).approve('tp1');
      expect(adapter.calls.single.$3, isNot(contains('comment')));
    });
  });

  group('secondary orders', () {
    const line = PobLineItem(
      productId: 'p1',
      productName: 'Amoxil 500',
      quantity: 3,
      ptr: 42.5,
    );

    test('update amends the order in place', () async {
      final adapter = _RecordingAdapter('{"id":"o1","chemist":{"id":"c1"},"items":[]}');
      await PobApi(_dioWith(adapter))
          .update('o1', chemistId: 'c1', items: [line], notes: 'revised qty');
      expect(adapter.calls.single.$1, 'PATCH');
      // Not /o1/status — that endpoint only moves the workflow state.
      expect(adapter.calls.single.$2, '/secondary-orders/o1');
      expect(adapter.calls.single.$3, contains('revised qty'));
    });

    test('update sends the full order, because the API revalidates it', () async {
      // PATCH /secondary-orders/:id parses with the *same* schema as create,
      // so the customer and a non-empty items array are mandatory. This used
      // to send `{notes}` alone, which the API rejected with a 400 every time —
      // "Edit notes" could never have worked. The customer is now sent as
      // `customerId` + `customerType`, since an order can be for a stockist.
      final adapter = _RecordingAdapter('{"id":"o1","chemist":{"id":"c1"},"items":[]}');
      await PobApi(_dioWith(adapter))
          .update('o1', chemistId: 'c1', items: [line], notes: 'x');
      final body = adapter.calls.single.$3;
      expect(body, contains('customerId: c1'));
      expect(body, contains('customerType: chemist'));
      expect(body, contains('items'));
      // Omitted optionals stay omitted rather than being sent as null.
      expect(body, isNot(contains('schemeId')));
    });

    test('delete removes a draft', () async {
      final adapter = _RecordingAdapter('{}');
      await PobApi(_dioWith(adapter)).delete('o1');
      expect(adapter.calls.single.$1, 'DELETE');
      expect(adapter.calls.single.$2, '/secondary-orders/o1');
    });

    test('cancelling goes through /status and carries the required reason', () async {
      // Cancel is a status transition, not a delete: the record survives with
      // a reason, and the API rejects the call without one.
      final adapter = _RecordingAdapter('{"id":"o1","chemist":{"id":"c1"},"items":[]}');
      await PobApi(_dioWith(adapter))
          .updateStatus('o1', 'cancelled', cancelReason: 'chemist closed');
      expect(adapter.calls.single.$1, 'PATCH');
      expect(adapter.calls.single.$2, '/secondary-orders/o1/status');
      expect(adapter.calls.single.$3, contains('chemist closed'));
    });
  });

  group('events', () {
    test('create posts the fields EventBody validates', () async {
      final adapter = _RecordingAdapter('{"id":"e1","title":"CME","registrations":[]}');
      await EventsApi(_dioWith(adapter)).create(
        title: 'Cardiology CME',
        type: EventType.cme,
        startsAt: DateTime.utc(2026, 9, 1, 10),
        venue: 'Hotel Grand',
      );
      final call = adapter.calls.single;
      expect(call.$1, 'POST');
      expect(call.$2, '/events');
      expect(call.$3, allOf(contains('Cardiology CME'), contains('cme'), contains('Hotel Grand')));
    });

    test('offers exactly the types the API enum accepts', () {
      expect(EventType.values.map((t) => t.wire).toList(),
          ['cme', 'camp', 'conference', 'rcpa_meet']);
    });

    test('delete removes an event', () async {
      final adapter = _RecordingAdapter('{}');
      await EventsApi(_dioWith(adapter)).delete('e1');
      expect(adapter.calls.single.$1, 'DELETE');
      expect(adapter.calls.single.$2, '/events/e1');
    });
  });
}
