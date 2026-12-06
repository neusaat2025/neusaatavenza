// Samples logged from the quick-log sheet actually reach the server.
//
// They did not. The sheet held a hardcoded `_topProducts = ['HeartGuard',
// 'NeuroEase', 'DiabeTrol']` and sent `{'product': <name>, 'qty': n}`, while
// `POST /visits` filters on `productId` (`visits.ts:484`). Every sample handed
// out through this sheet was accepted with a 201 and then silently dropped —
// no Sample row, no stock movement, and nothing on screen to suggest it.
//
// `visit_logging_screen` had already found this and written the fix; the sheet
// never got it. These tests pin that both now go through one builder.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/visits/visit_logging_screen.dart';

void main() {
  group('the shared payload builder', () {
    test('sends productId, which is the field the API reads', () {
      expect(
        buildVisitSamplesPayload([(productId: 'p1', qty: 3)]),
        [
          {'productId': 'p1', 'qty': 3},
        ],
      );
    });

    test('never sends a bare product name', () {
      final payload = buildVisitSamplesPayload([(productId: 'p1', qty: 3)]);
      expect(payload.single.containsKey('product'), isFalse,
          reason: 'the API ignores `product`; sending it is how samples vanished');
    });

    test('drops a line with no product id rather than substituting a name', () {
      expect(buildVisitSamplesPayload([(productId: '', qty: 3)]), isEmpty);
    });

    test('drops a zero quantity', () {
      expect(buildVisitSamplesPayload([(productId: 'p1', qty: 0)]), isEmpty);
    });
  });

  group('the quick-log sheet', () {
    final sheet = File('lib/features/visits/quick_log_sheet.dart').readAsStringSync();

    test('no longer carries a hardcoded product list', () {
      // Three product names compiled into the app, which had to match rows in
      // the database by luck.
      // Declaration and use, not the bare name — the comment above the
      // `_samples` map explains the old design and mentions it.
      expect(sheet, isNot(contains('_topProducts = [')));
      expect(sheet, isNot(contains('in _topProducts)')));
    });

    test('builds its payload with the shared builder', () {
      expect(sheet, contains('buildVisitSamplesPayload('));
      // The map literal that was silently discarded, matched as code so the
      // comment describing it does not count as a match.
      expect(sheet, isNot(contains("{'product': e.key")));
    });

    test('keys its tally by product id', () {
      // The map key is what ends up in the payload, so this is the fix.
      expect(sheet, contains('_samples[p.id]'));
      expect(sheet, contains('_incSample(p.id'));
    });

    test('draws real products rather than constants', () {
      expect(sheet, contains("ref.watch(productsProvider('')"));
    });

    test('shows an out-of-stock product but will not let it be added', () {
      // Hiding it would leave a rep wondering where a product went; offering it
      // would queue a visit that cannot be satisfied.
      expect(sheet, contains('outOfStock'));
      expect(sheet, contains('p.stock > 0 ? () => _incSample(p.id, 1) : null'));
    });

    test('the dead DCR auto-fill is gone, not left keyed on ids', () {
      // It formatted `'${qty}× ${key}'`, and once the key became a product id
      // that would have read "3× cmk3x9abc". It was unreachable — private and
      // `unused_element` — so it went rather than being fixed in place.
      expect(sheet, isNot(contains('_autoCreateDcr')));
    });
  });
}
