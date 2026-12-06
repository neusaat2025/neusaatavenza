// The queue must send an unambiguous instant.
//
// Field report, 2026-08-15: logged visits stayed queued and never synced. The
// drain serialised `DateTime.fromMillisecondsSinceEpoch(...)` — which returns
// *local* time — through `toIso8601String()`, which appends `Z` only for a UTC
// instant. So the wire carried `2026-08-15T16:40:15.019`: a wall-clock reading
// with no zone. The server's `z.string().datetime()` requires one and rejected
// the entire envelope with a 400, stranding every queued mutation.
//
// Two things were wrong with that value, and both matter: it was unparseable,
// and at IST it was also 5h30m adrift from the instant it claimed to describe.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source = File('lib/core/db/offline_queue.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('what Dart actually produces', () {
    // Fixed instant, so this reads the same in every timezone CI runs in.
    final source0 = DateTime.fromMillisecondsSinceEpoch(1786792215019);

    test('a local instant carries no zone, which is what broke sync', () {
      expect(source0.toIso8601String(), isNot(endsWith('Z')));
    });

    test('converting to UTC produces the designator the server needs', () {
      expect(source0.toUtc().toIso8601String(), endsWith('Z'));
    });

    test('and it names the right instant, not the local wall clock', () {
      // The bug shifted the reported time by the device's offset as well.
      expect(
        DateTime.parse(source0.toUtc().toIso8601String()).millisecondsSinceEpoch,
        1786792215019,
      );
    });
  });

  group('what the drain sends', () {
    test('the queued timestamp is converted before serialising', () {
      expect(
        source,
        contains("DateTime.fromMillisecondsSinceEpoch(row['created_at'] as int)\n"
            '              .toUtc()\n'
            '              .toIso8601String()'),
      );
    });

    test('no timestamp is serialised straight from local time', () {
      // The precise defect: `fromMillisecondsSinceEpoch(...).toIso8601String()`
      // with nothing in between.
      expect(
        source.replaceAll(RegExp(r'\s+'), ''),
        isNot(contains('fromMillisecondsSinceEpoch(row[\'created_at\']asint).toIso8601String()')),
      );
    });
  });
}
