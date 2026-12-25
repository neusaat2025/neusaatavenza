// Every timestamp the API layer parses is converted to device time.
//
// `DateTime.tryParse('…Z')` returns a *UTC* instant, and `DateFormat` then
// prints that zone's wall clock. Reported 2026-08-15: a visit logged at 5:15 pm
// IST displayed as 11:45 am. It was not one screen's bug — the same omission
// ran through the whole client layer, so DCR, Visits, Live and Compliance were
// all showing times 5h30m adrift.
//
// This is a guard, not a demonstration: the fix was a sweep, and a sweep only
// stays done if the next parse added is caught.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final files = Directory('lib/core/api')
      .listSync()
      .whereType<File>()
      .where((f) => f.path.endsWith('.dart'))
      .toList();

  test('the API directory is actually being scanned', () {
    // A guard that silently matches nothing is worse than no guard.
    expect(files.length, greaterThan(20));
  });

  test('no parsed timestamp is left in UTC', () {
    final offenders = <String>[];
    for (final f in files) {
      final lines = f.readAsStringSync().replaceAll('\r\n', '\n').split('\n');
      for (var i = 0; i < lines.length; i++) {
        final line = lines[i];
        if (!line.contains('DateTime.tryParse(')) continue;
        // `_dateOnly` in tour_plan_api slices to `YYYY-MM-DD` deliberately: it
        // is a calendar key, not an instant, and parses as local already.
        if (line.contains('s.substring(0, 10)')) continue;
        // The conversion may sit on the following line when the call wraps.
        // Up to two following lines, because a wrapped call puts the argument
        // on its own line. An explicit `.toUtc()` is a deliberate choice for
        // an instant that is compared or stored rather than shown (the
        // evidence upload expiry round-trips through `toIso8601String`); the
        // bug this guards against is a parse that converts nothing.
        final window = lines.skip(i).take(3).join(' ');
        if (!window.contains('toLocal()') && !window.contains('toUtc()')) {
          offenders.add('${f.uri.pathSegments.last}:${i + 1}  ${line.trim()}');
        }
      }
    }
    expect(offenders, isEmpty,
        reason: 'these parse a server timestamp but never convert it:\n'
            '${offenders.join('\n')}');
  });

  test('a calendar date is not shifted by the conversion', () {
    // The reason `_dateOnly` is exempt, and the reason the sweep was safe to
    // apply to `date`-named fields: a bare date already parses as local, so
    // `.toLocal()` cannot move it.
    final bare = DateTime.parse('2026-08-15');
    expect(bare.isUtc, isFalse);
    expect(bare.toLocal(), bare);
  });

  test('conversion preserves the instant', () {
    final utc = DateTime.parse('2026-08-15T11:45:00.000Z');
    expect(utc.toLocal().millisecondsSinceEpoch, utc.millisecondsSinceEpoch);
  });
}
