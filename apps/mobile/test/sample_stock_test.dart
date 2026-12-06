// Territory sample stock on mobile.
//
// The middle layer that did not exist: `Product.stock` was one tenant-wide
// number and a `Sample` row hung off a visit, with nothing in between saying
// which territory held what.
//
// Two things carry the design and both are easy to lose in a refactor:
// availability is `onHand` minus what is *planned*, and a plan deducts nothing
// — the units stay on the shelf until a visit hands them over.
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';

class _FakeAdapter implements HttpClientAdapter {
  _FakeAdapter(this.respond);
  final Future<ResponseBody> Function(RequestOptions options) respond;

  @override
  Future<ResponseBody> fetch(
          RequestOptions o, Stream<List<int>>? s, Future<void>? c) =>
      respond(o);

  @override
  void close({bool force = false}) {}
}

SamplesApi _apiThat(String body,
    {int status = 200, List<RequestOptions>? calls}) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.httpClientAdapter = _FakeAdapter((_) async => ResponseBody.fromString(
        body,
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType]
        },
      ));
  if (calls != null) {
    dio.interceptors.add(InterceptorsWrapper(onRequest: (o, h) {
      calls.add(o);
      h.next(o);
    }));
  }
  return SamplesApi(dio);
}

const _shelfJson = '''
{"items":[{"territoryId":"ter-1","territoryName":"North","territoryCity":"Pune",
"totalOnHand":100,"totalAvailable":90,
"lines":[{"productId":"p1","productName":"HeartGuard","batchId":"b1","batchNo":"BT1",
"expiryDate":"2030-01-01T00:00:00.000Z","onHand":100,"reserved":10,"available":90}]}]}
''';

void main() {
  group('reading a shelf', () {
    test('parses the territory and its lines', () async {
      final shelves = await _apiThat(_shelfJson).stock();

      expect(shelves, hasLength(1));
      expect(shelves.single.territoryName, 'North');
      expect(shelves.single.totalAvailable, 90);
      expect(shelves.single.lines.single.batchNo, 'BT1');
    });

    test('keeps reserved separate from on hand', () async {
      // The gap between them is what a rep has already planned for a doctor.
      // Collapsing the two would let a day be planned twice over.
      final line = (await _apiThat(_shelfJson).stock()).single.lines.single;

      expect(line.onHand, 100);
      expect(line.reserved, 10);
      expect(line.available, 90);
    });

    test('survives a response with no items rather than throwing', () async {
      expect(await _apiThat('{}').stock(), isEmpty);
    });

    test('tolerates a line with fields missing', () async {
      // A defensive parse, matching the rest of this client — a null in one
      // field should not take out the whole screen.
      final shelves =
          await _apiThat('{"items":[{"territoryId":"t","lines":[{}]}]}')
              .stock();
      expect(shelves.single.lines.single.onHand, 0);
    });
  });

  group('expiry on a shelf line', () {
    SampleShelfLine lineExpiring(Duration inFuture) => SampleShelfLine(
          productId: 'p1',
          productName: 'A',
          batchId: 'b1',
          batchNo: 'BT1',
          expiryDate: DateTime.now().add(inFuture),
          onHand: 10,
          reserved: 0,
          available: 10,
        );

    test('flags stock inside the 90-day horizon', () {
      expect(lineExpiring(const Duration(days: 30)).isNearExpiry, isTrue);
      expect(lineExpiring(const Duration(days: 200)).isNearExpiry, isFalse);
    });

    test('separates expired from merely near', () {
      // They call for opposite actions: use these first, versus write these off.
      final gone = lineExpiring(const Duration(days: -1));
      expect(gone.isExpired, isTrue);
      expect(lineExpiring(const Duration(days: 30)).isExpired, isFalse);
    });
  });

  group('planning', () {
    test('keeps released plans in history without treating them as open',
        () async {
      final plans = await _apiThat('''{"items":[{
        "id":"sp1","plannedDate":"2026-09-01T00:00:00.000Z",
        "plannedQty":3,"fulfilledAt":"2026-09-01T12:00:00.000Z",
        "doctorId":"d1","doctorName":"Dr One","productId":"p1",
        "productName":"CardioMax","batchId":"b1","batchNo":"B1"
      }]}''').plans();

      expect(plans.single.plannedQty, 3);
      expect(plans.single.fulfilledAt, isNotNull);
    });

    test('sends the date, so the server can normalise it to the day', () async {
      final calls = <RequestOptions>[];
      final api = _apiThat('{"ok":true}', calls: calls);

      await api.savePlan(
        doctorId: 'd1',
        date: DateTime.utc(2026, 9, 1, 14, 30),
        lines: [(productId: 'p1', batchId: 'b1', quantity: 5)],
      );

      final body = calls.single.data as Map;
      expect(body['doctorId'], 'd1');
      expect((body['lines'] as List).single,
          {'productId': 'p1', 'batchId': 'b1', 'quantity': 5});
    });

    test('a zero quantity is sent, not dropped', () async {
      // Zero is how unticking a product removes its line. Filtering it client
      // side would leave the old plan in place with nothing on screen to say so.
      final calls = <RequestOptions>[];
      await _apiThat('{"ok":true}', calls: calls).savePlan(
        doctorId: 'd1',
        date: DateTime.utc(2026, 9, 1),
        lines: [(productId: 'p1', batchId: 'b1', quantity: 0)],
      );

      expect(
          ((calls.single.data as Map)['lines'] as List).single['quantity'], 0);
    });

    test('an ambiguous territory comes back as false, not an exception',
        () async {
      // The rep holds several territories and none is set for the day. The
      // sheet turns this into a sentence telling them to set one on their tour
      // plan — a thrown error would surface as "something went wrong".
      final api = _apiThat('{"error":"territory_ambiguous"}', status: 409);

      expect(
        await api.savePlan(
          doctorId: 'd1',
          date: DateTime.utc(2026, 9, 1),
          lines: [(productId: 'p1', batchId: 'b1', quantity: 5)],
        ),
        isFalse,
      );
    });

    test('a real failure still throws', () async {
      // Swallowing a 500 would report a broken save as a successful one.
      final api = _apiThat('{"error":"boom"}', status: 500);

      await expectLater(
        api.savePlan(
          doctorId: 'd1',
          date: DateTime.utc(2026, 9, 1),
          lines: [(productId: 'p1', batchId: 'b1', quantity: 5)],
        ),
        throwsA(isA<DioException>()),
      );
    });
  });

  group('the screens are wired to it', () {
    test('the samples screen has a territory tab', () {
      final screen =
          File('lib/features/samples/samples_screen.dart').readAsStringSync();
      expect(screen, contains("Tab(text: 'Headquarter stock')"));
      expect(screen, contains('_TerritoryStockTab()'));
      expect(screen, contains('TabController(length: 4'));
    });

    test('the day editor offers planning per doctor', () {
      final editor = File('lib/features/tour_plan/day_editor_sheet.dart')
          .readAsStringSync();
      // Only doctors take samples; the other stop types must not get the line.
      expect(editor, contains("_selection.doctors.contains(id)"));
      expect(editor, contains('PlanSamplesSheet('));
    });

    test('visit logging starts from the doctor plan and labels extras', () {
      final visit = File('lib/features/visits/visit_logging_screen.dart')
          .readAsStringSync();
      expect(visit, contains('visitSamplePlansProvider'));
      expect(visit, contains('Planned quantities are prefilled'));
      expect(visit, contains('Add additional sample'));
      expect(visit, contains('sample.qty = 0'));
    });

    test('the plan sheet never deducts anything itself', () {
      // A plan is only a plan. If this ever calls a transfer or an issue, the
      // shelf and the derived reservation would both move and double-count.
      final sheet = File('lib/features/samples/plan_samples_sheet.dart')
          .readAsStringSync().replaceAll(RegExp(r'\s+'), ' ');
      expect(sheet, isNot(contains('transferSampleStock')));
      expect(sheet, isNot(contains('issueSamples')));
    });

    test('the plan sheet writes nothing at all — it returns a selection', () {
      // It used to call `savePlan` on close, which reserved stock the moment
      // the picker shut. The tour plan around it is a local draft persisted by
      // an explicit save, so a rep who picked ten units and then abandoned the
      // day left ten units held against a day nobody planned. The day editor
      // holds the selection now and the plan save writes it.
      final sheet = File('lib/features/samples/plan_samples_sheet.dart')
          .readAsStringSync();
      expect(sheet, isNot(contains('savePlan(')));
      expect(sheet, contains('Navigator.of(context).pop(['));
    });

    test('the day editor holds the selection until the plan is saved', () {
      final editor = File('lib/features/tour_plan/day_editor_sheet.dart')
          .readAsStringSync();
      // The picker's result goes into local state, not to the network.
      expect(editor, contains('onChanged: (lines) => setState('));
      expect(editor, isNot(contains('savePlan(')));

      final screen = File('lib/features/tour_plan/tour_plan_screen.dart')
          .readAsStringSync();
      // And the plan save is what persists it — after the plan exists, so each
      // line can be stamped with it.
      expect(screen, contains('tourPlanApiProvider).save('));
      expect(screen, contains('_days'));
    });

    test('the plan sheet lets a rep keep what they already planned', () {
      // Re-opening a plan for 5 when 3 are left must not clamp it to 3 — the 5
      // are already reserved by this very plan.
      //
      // The quantity added back is what was **saved**, not the live value. This
      // originally asserted `_qty`, which is the field the stepper writes to, so
      // the ceiling grew with every keystroke: 8 of 8 raised the limit to 16,
      // then 24, and a plan could be saved for far more than the shelf held.
      // The intent was always the saved figure; the expression was wrong.
      //
      // The base has since moved from `line.available` to `free` — the shelf
      // figure less what the rest of that day's draft is holding, which has not
      // reached the server yet. The rule is unchanged: add back what was
      // *saved*, never the live value.
      final sheet = File('lib/features/samples/plan_samples_sheet.dart')
          .readAsStringSync().replaceAll(RegExp(r'\s+'), ' ');
      expect(
          sheet,
          contains(
              'final ceiling = free + (_savedQty[product.productId] ?? 0)'));
      expect(
        sheet,
        isNot(
            contains('final ceiling = free + (_qty[product.productId] ?? 0)')),
        reason: 'The live value must not feed its own ceiling.',
      );
    });

    test('the stepper is shared rather than copied', () {
      // It carries two fixed bugs — reporting on every keystroke, and fitting
      // three digits — that a copy would not.
      expect(File('lib/shared/widgets/qty_stepper.dart').existsSync(), isTrue);
      final coverage = File('lib/features/coverage/coverage_targets_sheet.dart')
          .readAsStringSync();
      expect(coverage, contains('QtyStepper('));
      expect(coverage, isNot(contains('class _TargetStepper')));
    });
  });
}
