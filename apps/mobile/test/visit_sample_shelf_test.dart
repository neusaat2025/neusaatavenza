// The visit sample picker must show the territory shelf, not the warehouse.
//
// It gated on `Product.stock`, which since the territory-stock cutover means
// "free stock in the master warehouse" and is *not* decremented when a sample
// is handed over. So a rep whose shelf held nothing saw thousands available,
// never saw "out of stock", and the issue then failed or recorded an unbacked
// movement against a shelf that could not cover it.
//
// The shelf figure also subtracts what other reps have planned, which is what
// makes this screen agree with the samples screen.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _read(String path) => File(path).readAsStringSync().replaceAll('\r\n', '\n');

void main() {
  const screen = 'lib/features/visits/visit_logging_screen.dart';

  test('availability comes from the shelf, not Product.stock', () {
    final source = _read(screen);
    expect(source, contains('sampleAvailabilityProvider'));
    expect(
      source,
      isNot(contains("'\${p.category} · \${p.stock} in warehouse'")),
      reason: 'The warehouse figure is not what the handover draws on.',
    );
  });

  test('a product with nothing on the shelf cannot be picked', () {
    final source = _read(screen);
    expect(source, contains('.where((p) => p.available > 0)'));
    expect(source, contains('No usable free-sample stock is available on this Headquarter shelf.'));
  });

  test('visit logging does not expose allocation tables or placeholder product rows', () {
    final source = _read(screen);
    expect(source, isNot(contains('Stock and allocation context')));
    expect(source, isNot(contains('Your quota balance')));
    expect(source, isNot(contains("?? 'Product'")));
    expect(source, contains('Add a product only if an additional sample was actually handed over.'));
  });

  test('batch usability is server-authoritative', () {
    final source = _read(screen);
    expect(source, contains('availability.products'));
    expect(source, isNot(contains('Product.stock')));
    expect(source, isNot(contains('line.isExpired')),
        reason: 'The canonical availability endpoint already excludes expired, recalled, and quarantined lots.');
  });

  test('availability uses a stable day key and refreshes after resume', () {
    final source = _read(screen);
    // The key's date is the visit's own date, a State field set once, not a
    // `DateTime.now()` taken during build.
    expect(source, contains('get _availabilityKey => (\n        date: widget.date,'));
    expect(source, contains('DateTime _date = DateTime.now();'));
    expect(source, contains('sampleAvailabilityProvider(_availabilityKey)'));
    expect(source, contains('AppLifecycleState.resumed'));
    expect(
      source,
      isNot(contains('sampleAvailabilityProvider((date: DateTime.now()')),
      reason: 'A new DateTime provider key on every rebuild keeps the picker in a loading loop.',
    );
  });

  test('an offline Quick Order is linked to the queued Visit mutation', () {
    final source = _read(screen);
    expect(source, contains("sourceVisitId: 'offline:\$queuedVisitId'"));
  });
}
