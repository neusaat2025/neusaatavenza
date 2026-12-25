// What the mobile chemist sheet insists on before it will send anything.
//
// The sheet is bespoke rather than spec-driven, so unlike farms and stockists
// there is no `ModuleFormSpec` to assert against — the rules live in the widget.
// These read the source, which is enough to catch the two failures that
// actually matter here and have both happened before:
//
//   * a required field on the API that the form does not ask for, so the rep
//     fills in a long form in the field and gets an opaque 400; and
//   * a value written under the wrong key, which the server drops silently.
//
// That second one is not hypothetical. This sheet wrote the contact into
// `contactPerson` while web's list column and detail drawer read `contactName`,
// so every contact entered on a phone was invisible on a desk — the same defect
// that had already been found and fixed on the stockist form.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source = File('lib/features/chemists/chemists_screen.dart').readAsStringSync();

  group('the fields a chemist cannot be useful without', () {
    test('only the shop name is required', () {
      // Since 1.3.22 CreateChemist requires only the name (territory comes
      // from the rep); everything else is optional on every client, so the
      // sheet must not block a save the API would accept.
      expect(source, contains("'name': (label:"));
      for (final key in [
        'ownerName', 'contactName', 'address', 'city',
        'phone', 'gstNo', 'dlNo', 'foodLicenseNo',
      ]) {
        expect(source, isNot(contains("'$key': (label:")), reason: '$key is optional on the API');
      }
    });

    test('email and the alternate number are deliberately not in it', () {
      // A required email is a field people fill with `na@na.com`, which is
      // worse than blank because it looks like an address.
      expect(source, isNot(contains("'email': (label:")));
      expect(source, isNot(contains("'phone2': (label:")));
    });

    test('the pin is required on a create and never on an edit', () {
      // A chemist with no coordinates is invisible to `/tour-plan/nearby`,
      // which needs both — but one recorded before the map was mandatory has to
      // stay editable without someone being made to guess where it is.
      expect(source, contains('if (!_isEdit && (_lat == null || _lng == null))'));
      expect(source, contains("errors['location']"));
    });
  });

  group('what gets sent', () {
    test('the contact goes into the column web actually reads', () {
      // `contactName`, not `contactPerson`. Getting this backwards is silent:
      // the API accepts both columns, and the value simply never appears.
      expect(source, contains("_c('contactName').text = c.contactName"));
      expect(source, isNot(contains("_c('contactPerson').text")));
      expect(source, contains("_field('contactName', 'Contact person')"));
    });

    test('phone numbers are reduced to the ten digits the column stores', () {
      // The API normalises `+91 9876543210` on the way in, so sending the raw
      // string means the value that comes back is not the one the rep typed.
      expect(source, contains('normalisePhone'));
    });

    test('licence numbers are upper-cased, so two rows never differ only in case', () {
      expect(source, contains("'dlNo': text('dlNo')!.toUpperCase()"));
      expect(source, contains("'gstNo': text('gstNo')!.toUpperCase()"));
    });

    test('every format the API checks is checked here first', () {
      for (final key in ['phone', 'phone2', 'email', 'gstNo', 'dlNo', 'foodLicenseNo']) {
        expect(source, contains("'$key': "), reason: '$key needs a validator');
      }
      for (final validator in [
        'phoneError', 'emailError', 'gstinError', 'drugLicenceError', 'foodLicenceError',
      ]) {
        expect(source, contains(validator));
      }
    });
  });

  group('records that predate these rules', () {
    test('are not forced complete before they can be corrected', () {
      // The rep fixing a wrong phone number is rarely the person who can go and
      // find a licence number. `UpdateChemist` is `.partial()` for the same
      // reason; a form that blocks where the API would accept is a form
      // inventing a rule of its own.
      expect(source, contains('_grandfathered'));
      expect(source, contains('bool _enforced(String key) => !_grandfathered.contains(key);'));
      expect(source, contains('if (!_enforced(entry.key)) continue;'));
    });

    test('and a grandfathered field is not marked with an asterisk either', () {
      // Marking a field required and then not insisting on it is the worst of
      // both: the person hunts for a value nothing actually wants.
      expect(source, contains('_requiredFields.containsKey(key) && _enforced(key)'));
    });
  });

  group('the map', () {
    test('is drawn before the address it fills in', () {
      final location = source.indexOf('_locationTile(),');
      final address = source.indexOf("_field('address',");
      final name = source.indexOf("_field('name',");
      expect(location, greaterThan(-1));
      expect(location, lessThan(address), reason: 'the pin fills the address');
      expect(address, lessThan(name), reason: 'checking the filled-in address comes next');
    });

    test('replaces what it wrote itself, and never what a person typed', () {
      // Without the first half, moving the pin leaves the first pin's address
      // sitting under the second pin's coordinates. Without the second, a
      // carefully typed shop number is wiped out by a nudge of the marker.
      expect(source, contains('_fromMap'));
      expect(source, contains("if (controller.text.trim().isNotEmpty && !_fromMap.contains(key)) return;"));
    });
  });
}
