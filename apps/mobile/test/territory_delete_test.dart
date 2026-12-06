// Deleting a territory from mobile.
//
// There was no delete anywhere — the screen even carried a comment saying not
// to add one, because the API had no DELETE route. It has one now, and it is
// deliberately awkward: it refuses the first time and reports what still points
// at the territory, because the schema detaches those things silently.
//
//   RepTerritoryAssignment  cascades  → assignments vanish
//   User.territoryId        SetNull   → reps unassigned
//   TourPlanDay.territoryId SetNull   → plans lose the territory
//
// So the client must ask twice: once plainly, then again with the counts on
// screen. Only the second can destroy anything.
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/territories_api.dart';

/// A Dio whose responses are scripted, so the API client can be driven without
/// a server.
class _FakeAdapter implements HttpClientAdapter {
  _FakeAdapter(this.respond);
  final Future<ResponseBody> Function(RequestOptions options) respond;

  final List<RequestOptions> calls = [];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream, Future<void>? cancelFuture) {
    calls.add(options);
    return respond(options);
  }

  @override
  void close({bool force = false}) {}
}

TerritoriesApi _apiThat(Future<ResponseBody> Function(RequestOptions) respond, {List<RequestOptions>? calls}) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  final adapter = _FakeAdapter(respond);
  dio.httpClientAdapter = adapter;
  if (calls != null) {
    // Share the list so a test can inspect what was actually requested.
    dio.interceptors.add(InterceptorsWrapper(onRequest: (o, h) {
      calls.add(o);
      h.next(o);
    }));
  }
  return TerritoriesApi(dio);
}

ResponseBody _json(Map<String, dynamic> body, int status) =>
    ResponseBody.fromString(
      '{"usage":${_encodeUsage(body["usage"])},"message":${_quote(body["message"])}}',
      status,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
    );

String _encodeUsage(dynamic usage) {
  final u = usage as Map<String, dynamic>;
  return '{"assignedReps":${u["assignedReps"]},"legacyReps":${u["legacyReps"]},'
      '"tourPlanDays":${u["tourPlanDays"]},"total":${u["total"]}}';
}

String _quote(dynamic value) => value == null ? 'null' : '"$value"';

void main() {
  group('a territory nothing depends on', () {
    test('is deleted on the first attempt', () async {
      final api = _apiThat((_) async => ResponseBody.fromString(
            '{"ok":true}', 200,
            headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
          ));

      // Null means gone — there was nothing to confirm.
      expect(await api.delete('ter-1'), isNull);
    });
  });

  group('a territory something depends on', () {
    test('comes back with the counts instead of being deleted', () async {
      final api = _apiThat((_) async => _json({
            'usage': {'assignedReps': 3, 'legacyReps': 1, 'tourPlanDays': 7, 'total': 11},
            'message': '4 reps are assigned to it and 7 tour plan days reference it.',
          }, 409));

      final usage = await api.delete('ter-1');

      expect(usage, isNotNull);
      expect(usage!.assignedReps, 3);
      expect(usage.legacyReps, 1);
      expect(usage.tourPlanDays, 7);
      // Both kinds of rep assignment, since either way the rep loses it.
      expect(usage.reps, 4);
    });

    test('carries the server\'s own wording, so mobile and web agree', () async {
      final api = _apiThat((_) async => _json({
            'usage': {'assignedReps': 2, 'legacyReps': 0, 'tourPlanDays': 0, 'total': 2},
            'message': '2 reps are assigned to it.',
          }, 409));

      expect((await api.delete('ter-1'))!.message, '2 reps are assigned to it.');
    });

    test('force is sent only when asked for', () async {
      final calls = <RequestOptions>[];
      final api = _apiThat(
        (_) async => ResponseBody.fromString('{"ok":true}', 200,
            headers: {Headers.contentTypeHeader: [Headers.jsonContentType]}),
        calls: calls,
      );

      await api.delete('ter-1');
      expect(calls.single.queryParameters, isEmpty,
          reason: 'the first attempt must be refusable, or the guard is bypassed');

      calls.clear();
      await api.delete('ter-1', force: true);
      expect(calls.single.queryParameters['force'], 'true');
    });
  });

  group('failures that are not the guard', () {
    test('a 500 is thrown, not mistaken for "in use"', () async {
      // Swallowing this would report a broken server as a successful delete.
      final api = _apiThat((_) async => ResponseBody.fromString('{"error":"boom"}', 500,
          headers: {Headers.contentTypeHeader: [Headers.jsonContentType]}));

      await expectLater(api.delete('ter-1'), throwsA(isA<DioException>()));
    });

    test('a 409 with no usage body is thrown rather than parsed into zeroes', () async {
      // A usage of all-zeroes would render a confirmation saying nothing is
      // attached, on a request that was just refused.
      final api = _apiThat((_) async => ResponseBody.fromString('{"error":"conflict"}', 409,
          headers: {Headers.contentTypeHeader: [Headers.jsonContentType]}));

      await expectLater(api.delete('ter-1'), throwsA(isA<DioException>()));
    });
  });

  group('the screen offers it, and asks twice', () {
    final screen = File('lib/features/territories/territories_screen.dart').readAsStringSync();

    test('the action exists and is marked destructive', () {
      expect(screen, contains("label: 'Delete Headquarter'"));
      expect(screen, contains('destructive: true'));
    });

    test('the stale "do not add one" note is gone', () {
      // It described an API that no longer exists, and a reader following it
      // would remove this feature.
      expect(screen, isNot(contains('do not add one')));
    });

    test('the first delete call is unforced, so the guard can fire', () {
      // Going straight to force would skip the only warning a user ever sees.
      final first = screen.indexOf('.delete(t.id)');
      final forced = screen.indexOf('force: true');
      expect(first, greaterThan(0), reason: 'no unforced attempt found');
      expect(forced, greaterThan(first), reason: 'the forced call must come second');
    });

    test('the second dialog is worded as an override, not a retry', () {
      expect(screen, contains("confirmLabel: 'Delete anyway'"));
    });

    test('only admins see it', () {
      // The action sits inside the same `canAdd` block as Edit and Manage reps,
      // and the route is admin-only besides.
      final actions = screen.substring(screen.indexOf('if (canAdd) ...['));
      expect(actions.indexOf("label: 'Delete Headquarter'"), greaterThan(0));
    });
  });
}
