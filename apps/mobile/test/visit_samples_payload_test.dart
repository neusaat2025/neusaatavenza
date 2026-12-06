// Samples handed out on a visit used to be POSTed to /samples, a route that
// does not exist. The 404 was swallowed by a `.catchError((_) => false)`, so
// reps saw a successful visit while the samples were discarded — which is why
// the web samples page stayed empty despite saying distributions come from
// mobile. They now ride inside the POST /visits payload, which the API already
// validates (visits.ts:66) and persists (:363).
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/visits/visit_logging_screen.dart';

void main() {
  test('maps samples to the field the visits API expects', () {
    expect(
      buildVisitSamplesPayload([
        (productId: 'prod_1', qty: 2),
        (productId: 'prod_2', qty: 1),
      ]),
      [
        {'productId': 'prod_1', 'qty': 2},
        {'productId': 'prod_2', 'qty': 1},
      ],
    );
  });

  test('drops rows with no product id', () {
    // The API filters on productId, so these would be silently ignored server
    // side. The old call sent the product *name* in their place, which could
    // never match a row.
    expect(
      buildVisitSamplesPayload([
        (productId: '', qty: 3),
        (productId: 'prod_1', qty: 1),
      ]),
      [
        {'productId': 'prod_1', 'qty': 1},
      ],
    );
  });

  test('drops non-positive quantities', () {
    // `qty` is `z.number().int().min(1)` on the API; sending 0 would fail the
    // whole visit payload validation, losing the visit as well as the sample.
    expect(buildVisitSamplesPayload([(productId: 'prod_1', qty: 0)]), isEmpty);
  });

  test('no samples means the key is omitted entirely', () {
    expect(buildVisitSamplesPayload(const []), isEmpty);
  });
}
