// Territory is a reference to the master, required, and chosen from a list.
//
// All four entity forms used to let a person type a territory. Doctors and
// chemists had a plain text field; farms and stockists had a dropdown of
// territory *names* that fell back to free text whenever the lookup was slow or
// failed, and offered "— None —" on top of that. So a record could carry a
// territory that existed nowhere, or none at all — and matching a record to a
// rep then meant comparing strings and falling back to comparing cities, which
// pulls a neighbouring rep's clients in wherever two territories share a city.
//
// These pin the three properties that fix costs nothing to lose by accident:
// the id is what gets sent, there is no free-text escape hatch left, and the
// forms refuse to save without one.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Source with `//` comments blanked, so a rule that scans for a call is not
/// tripped by prose describing it. Blanks rather than removes, so reported line
/// numbers stay right.
String _stripComments(String source) {
  return source.split('\n').map((line) {
    final at = line.indexOf('//');
    if (at < 0) return line;
    return line.substring(0, at) + ' ' * (line.length - at);
  }).join('\n');
}

String _read(String path) => _stripComments(File(path).readAsStringSync());

void main() {
  const doctorSheet = 'lib/features/doctors/add_doctor_sheet.dart';
  const chemistScreen = 'lib/features/chemists/chemists_screen.dart';
  const moduleForm = 'lib/features/modules/module_form_sheet.dart';

  // farms and stockists are driven by the generic module form.
  const forms = [doctorSheet, chemistScreen, moduleForm];

  group('the id is what gets sent', () {
    for (final path in forms) {
      test('$path sends territoryId', () {
        expect(_read(path), contains("'territoryId'"),
            reason: 'The API resolves the id against the territory master and '
                'writes the master spelling into the legacy column itself.');
      });
    }

    test('no form still sends the free-text territory name', () {
      final offenders = <String>[];
      for (final path in forms) {
        // The payload builders forward a `const [...]` of keys. `'territory'`
        // in that list means the typed name is still being sent as
        // authoritative.
        //
        // Lines mentioning `_territoryId` are skipped: the required-field check
        // uses `'territory'` as the label a person reads in "Required: …", and
        // matching that made this rule fail on its own fix.
        final offending = _read(path)
            .split('\n')
            .where((line) => line.contains("'territory',"))
            .where((line) => !line.contains('_territoryId'));
        if (offending.isNotEmpty) offenders.add(path);
      }
      expect(offenders, isEmpty,
          reason: 'Sending the name lets the API fall back to resolving it, '
              'which is the spreadsheet path, not the form path:\n'
              '${offenders.join('\n')}');
    });
  });

  group('there is no free-text escape hatch', () {
    test('the module form no longer degrades to a text field', () {
      final source = _read(moduleForm);
      expect(source, isNot(contains('Loading territories…')),
          reason: 'The old territory case fell back to _textInput whenever the '
              'lookup was slow or failed, so a bad network was enough to put '
              'an unmatchable territory on a record.');
      expect(source, isNot(contains('— None —')),
          reason: 'Territory is required; there is no "none" option.');
      expect(source, contains('TerritoryPicker'));
    });

    test('doctors and chemists no longer render a territory text field', () {
      for (final path in [doctorSheet, chemistScreen]) {
        expect(_read(path), isNot(contains("_field('territory'")),
            reason: '$path still has the free-text territory input.');
        expect(_read(path), contains('TerritoryPicker'));
      }
    });

    test('the picker itself offers no way to enter a territory that is not on the list', () {
      final picker = _read('lib/shared/widgets/territory_picker.dart');
      // It has a TextField — the search box — so the check is that nothing
      // turns typed text into a value. Selection only ever pops an id.
      expect(picker, contains('Navigator.of(context).pop(t.id)'));
      expect(picker, isNot(contains('onSubmitted')),
          reason: 'Submitting the search box must not create a territory.');
    });
  });

  group('the forms refuse to save without one', () {
    test('the doctor sheet lists territory as required', () {
      expect(
        _read(doctorSheet),
        contains("if (_territoryId == null || _territoryId!.isEmpty) 'territory'"),
      );
    });

    test('the chemist sheet lists territory as required', () {
      // The sheet's required check is a table now — every field the API
      // insists on, territory included — rather than a hand-written list of
      // three. What has to stay true is that a missing territory reaches
      // `missing` and puts an error on the picker.
      final source = _read(chemistScreen);
      expect(source, contains("if (_territoryId == null || _territoryId!.isEmpty) {"));
      expect(source, contains("missing.add('Headquarter')"));
      expect(source, contains("errors['territory'] = 'Pick a Headquarter from the list.'"));
    });

    test('the module form reports a missing territory as a missing field', () {
      final source = _read(moduleForm);
      expect(source, contains('case ModuleFieldKind.territory:'));
      expect(source, contains('missing.add(field.label)'));
    });
  });

  group('the list is scoped to the caller', () {
    test('the picker reads the assignable endpoint, not the management list', () {
      // `/territories` returns the whole tenant and computes a visit count and
      // an active-doctor aggregate per row. A rep must only be offered the
      // territories they hold, or the form invites a choice the write refuses.
      final api = _read('lib/core/api/territories_api.dart');
      expect(api, contains("'/territories/assignable'"));
      expect(_read('lib/shared/widgets/territory_picker.dart'),
          contains('assignableTerritoriesProvider'));
    });

    test('no form fetches the unscoped territory list for its picker', () {
      final offenders = <String>[];
      for (final path in forms) {
        if (_read(path).contains("get<dynamic>('/territories')")) offenders.add(path);
      }
      expect(offenders, isEmpty,
          reason: 'The module form used to fetch /territories itself and build '
              'a name dropdown from it:\n${offenders.join('\n')}');
    });
  });
}
