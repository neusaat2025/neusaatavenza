// Editing master data must reach every screen that caches it.
//
// This is the cross-module check the tester report asks for at the end:
// "when a master value is changed, verify that all dependent screens receive
// the updated value."
//
// The failure found was in doctors. `doctorsQueryProvider` is a
// `FutureProvider.family` keyed by **search string**, and ten screens watch it —
// visit logging, the tour-plan day editor and stop picker, RCPA's form and
// filters, samples, DCR, expenses, detailing and events. Nearly all of them read
// the unfiltered `''` key. Saving a doctor invalidated only
// `doctorsQueryProvider(_search)` — the one key the doctors screen happened to
// be showing — so a newly added doctor was missing from every picker in the app
// until it was restarted.
//
// `ref.invalidate(family)` without an argument invalidates every instance; with
// one, exactly one. The difference is a single pair of parentheses, it analyses
// clean either way, and nothing fails at runtime — the data is just quietly old.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Source of a screen, with comments stripped so a code assertion cannot be
/// satisfied by prose that merely mentions the call.
String sourceOf(String path) {
  final raw = File(path).readAsStringSync();
  return raw
      .split('\n')
      .where((line) => !line.trimLeft().startsWith('//'))
      .join('\n');
}

void main() {
  group('doctor writes propagate to every consumer', () {
    const screens = [
      'lib/features/doctors/doctors_screen.dart',
      'lib/features/doctors/doctor_detail_screen.dart',
    ];

    test('the save handler invalidates the whole family', () {
      // Scoped to the write path. A *view* refresh — pull-to-refresh, a retry
      // button — may legitimately target just the key on screen; it is only
      // after a write that other screens' cached keys become wrong.
      for (final path in screens) {
        final source = sourceOf(path);
        final saved = source.indexOf('onSaved:');
        expect(saved, isNot(-1), reason: '$path has no save handler');
        // The handler runs until the sheet call closes; a generous window is
        // fine because we are asserting presence, not absence.
        final handler = source.substring(saved, (saved + 500).clamp(0, source.length));
        expect(handler, contains('ref.invalidate(doctorsQueryProvider)'),
            reason: '$path must refresh every cached query key after a save');
      }
    });

    test('both write paths do it — list and detail', () {
      // A doctor can be edited from the directory or from their own page. Only
      // one of those refreshing the pickers is arguably worse than neither,
      // because the behaviour then depends on how the user got there.
      for (final path in screens) {
        expect(sourceOf(path), contains('doctorsQueryProvider'), reason: path);
      }
    });
  });

  group('chemist writes propagate', () {
    test('refresh both the filtered list and the unfiltered picker list', () {
      // `chemistsListProvider` feeds the RCPA and POB pickers;
      // `chemistsFilteredProvider` feeds the chemist screen itself. A save has
      // to move both, or the new chemist appears in one and not the other.
      final source = sourceOf('lib/features/chemists/chemists_screen.dart');
      expect(source, contains('ref.invalidate(chemistsFilteredProvider)'));
      expect(source, contains('ref.invalidate(chemistsListProvider)'));
    });
  });

  group('the rule generalises', () {
    test('every save handler in the app refreshes a family, not one key', () {
      // Catches the same mistake in a screen added later.
      //
      // Deliberately scoped to `onSaved:` handlers. Everywhere else,
      // invalidating a single key is the correct thing to do — a list
      // refreshing its own page (batches by filter, coverage by month, a DCR by
      // id) should not discard every sibling key. It is only after a *write*
      // that other screens' cached keys become wrong.
      final offenders = <String>[];
      for (final entity in Directory('lib/features').listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        final source = sourceOf(entity.path);
        var at = source.indexOf('onSaved:');
        while (at != -1) {
          final handler = source.substring(at, (at + 500).clamp(0, source.length));
          final bad = RegExp(r'ref\.invalidate\(\w+Provider\(').firstMatch(handler);
          if (bad != null) {
            offenders.add('${entity.path.replaceAll(r'\', '/')} — ${bad.group(0)}…)');
          }
          at = source.indexOf('onSaved:', at + 1);
        }
      }
      expect(offenders, isEmpty,
          reason: 'A save must refresh the family, not one key:\n  ${offenders.join('\n  ')}');
    });
  });
}
