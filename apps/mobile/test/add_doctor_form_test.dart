// The add-doctor sheet, after three things reported from the field.
//
//   1. It asked for a full name *and* first/last name, so the same doctor could
//      be recorded two ways depending on which the rep filled.
//   2. Specialty was free text, so "Cardiology", "cardiology" and "Cardio" went
//      in as three specialties that no report could group. Web has offered a
//      fixed list here all along.
//   3. A malformed email was only caught by the API, which answers a bare 400 —
//      the sheet showed "Could not save doctor (400)", naming neither the field
//      nor the problem.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/doctors/add_doctor_sheet.dart';

void main() {
  group('the name is captured once', () {
    test('first and last make the display name', () {
      expect(
        resolveDoctorName(name: '', firstName: 'Anita', lastName: 'Rao'),
        'Anita Rao',
      );
    });

    test('the parts win over a stored name, so an edit actually takes effect',
        () {
      // The old order preferred `name`, which meant correcting a surname in the
      // edit sheet changed nothing: the stale full name was sent instead.
      expect(
        resolveDoctorName(
            name: 'Anita Rao', firstName: 'Anita', lastName: 'Sharma'),
        'Anita Sharma',
      );
    });

    test('a stored name still carries a record with no parts', () {
      // Not dead code: doctors created through other paths may have only a
      // display name, and saving must not blank it.
      expect(
          resolveDoctorName(name: 'Dr. V. Menon', firstName: '', lastName: ''),
          'Dr. V. Menon');
    });

    test('a first name alone is enough', () {
      expect(resolveDoctorName(name: '', firstName: 'Anita', lastName: ''),
          'Anita');
    });
  });

  group('an existing name is split so the edit sheet is not blank', () {
    test('an ordinary two-part name', () {
      final parts = splitDoctorName('Anita Rao');
      expect(parts.firstName, 'Anita');
      expect(parts.lastName, 'Rao');
    });

    test('everything after the first space is the surname', () {
      // "Sai Krishna Reddy" must not lose "Reddy".
      final parts = splitDoctorName('Sai Krishna Reddy');
      expect(parts.firstName, 'Sai');
      expect(parts.lastName, 'Krishna Reddy');
    });

    test('a single-word name goes to the first name', () {
      final parts = splitDoctorName('Menon');
      expect(parts.firstName, 'Menon');
      expect(parts.lastName, '');
    });

    test('splitting then rejoining is lossless', () {
      // The round trip is what guarantees an edit-and-save cannot rename a
      // doctor who was only ever opened and closed.
      for (final name in [
        'Anita Rao',
        'Sai Krishna Reddy',
        'Menon',
        'Dr. V. Menon'
      ]) {
        final parts = splitDoctorName(name);
        expect(
          resolveDoctorName(
              name: name, firstName: parts.firstName, lastName: parts.lastName),
          name,
          reason: '$name did not survive the round trip',
        );
      }
    });

    test('an empty or blank name produces empty parts, not a space', () {
      expect(splitDoctorName('').firstName, '');
      expect(splitDoctorName('   ').firstName, '');
    });
  });

  group('email is checked here, not by a 400', () {
    test('an address without an @ is rejected in words', () {
      final error = doctorEmailError('anita.rao');
      expect(error, isNotNull);
      expect(error, contains('valid email'));
      // The old failure said "Could not save doctor (400)".
      expect(error, isNot(contains('400')));
    });

    test('a domain with no dot is rejected', () {
      expect(doctorEmailError('anita@hospital'), isNotNull);
    });

    test('an address with no local part is rejected', () {
      expect(doctorEmailError('@hospital.com'), isNotNull);
    });

    test('a space anywhere is rejected', () {
      expect(doctorEmailError('anita rao@hospital.com'), isNotNull);
    });

    test('ordinary addresses pass', () {
      for (final address in [
        'anita@hospital.com',
        'anita.rao@apollo.co.in',
        'a.rao+clinic@sub.hospital.org',
      ]) {
        expect(doctorEmailError(address), isNull,
            reason: '$address should be accepted');
      }
    });

    test('empty is fine, because the field is optional', () {
      // The API declares it optional and drops an empty string, so rejecting
      // blank here would block a save the server would have accepted.
      expect(doctorEmailError(''), isNull);
      expect(doctorEmailError('   '), isNull);
    });
  });

  group('specialty is chosen, not typed', () {
    test('the list matches the one web offers', () {
      // Same list, same order — a doctor added on either platform should read
      // identically on the other.
      final web = File('../web/components/doctors/SpecialtyCombobox.tsx')
          .readAsStringSync();
      final listed = RegExp(r'"([^"]+)",')
          .allMatches(
            web.substring(web.indexOf('HUMAN_SPECIALTIES = ['),
                web.indexOf('];', web.indexOf('HUMAN_SPECIALTIES = ['))),
          )
          .map((m) => m.group(1)!)
          .toList();

      expect(listed, isNotEmpty, reason: 'could not read the web list');
      expect(kDoctorSpecialties, listed);
    });

    test('the common ones are there', () {
      expect(kDoctorSpecialties, contains('Cardiology'));
      expect(kDoctorSpecialties, contains('General Medicine'));
      expect(kDoctorSpecialties, contains('Orthopedics'));
    });

    test('no near-duplicates, which is the point of a list', () {
      final normalised = kDoctorSpecialties.map((s) => s.toLowerCase()).toSet();
      expect(normalised.length, kDoctorSpecialties.length);
    });

    test('veterinary practice has its own relevant specialties', () {
      final specialties = doctorSpecialtiesForDivision('veterinary');
      expect(specialties, contains('General Veterinary Practice'));
      expect(specialties, contains('Veterinary Surgery'));
      expect(specialties, contains('Poultry Science'));
      expect(specialties, isNot(contains('Cardiology')));
    });

    test('the veterinary list also matches web', () {
      final web = File('../web/components/doctors/SpecialtyCombobox.tsx')
          .readAsStringSync();
      final start = web.indexOf('VETERINARY_SPECIALTIES = [');
      final listed = RegExp(r'"([^"]+)",')
          .allMatches(web.substring(start, web.indexOf('];', start)))
          .map((m) => m.group(1)!)
          .toList();

      expect(kVeterinaryDoctorSpecialties, listed);
    });

    test('human remains the default specialty catalog', () {
      expect(doctorSpecialtiesForDivision('human'), kDoctorSpecialties);
    });
  });

  group('the form itself', () {
    final sheet =
        File('lib/features/doctors/add_doctor_sheet.dart').readAsStringSync();

    test('no longer asks for a full name', () {
      expect(sheet, isNot(contains("_field('name', 'Full name *')")));
    });

    test('marks first name as the required one', () {
      // The display name is built from it, so an empty first name means no name.
      expect(sheet, contains("_field('firstName', 'First name *')"));
    });

    test('names the missing field as the rep sees it', () {
      // "Required: name" pointed at a field that no longer exists. The check
      // goes through `need()` now — it also has to skip a field left empty on a
      // doctor that predates the rule — but the label the rep reads is the same.
      expect(sheet, contains("if (need('firstName', _c('firstName').text.trim(), 1)) 'first name'"));
    });

    test('phone and email are optional, while a new doctor still needs a pin', () {
      expect(sheet, isNot(contains("if (need('phone'")));
      expect(sheet, isNot(contains("if (need('email'")));
      expect(sheet, contains("if (needsPin) 'map location'"));
      expect(sheet, contains('final needsPin = !_isEdit && (_lat == null || _lng == null);'));
    });

    test('a doctor recorded before these rules can still be corrected', () {
      // `PatchDoctor` is fully partial for the same reason: the rep fixing a
      // misspelt name is rarely the person who can find an email address, so
      // demanding one would leave the misspelling in place.
      expect(sheet, contains('_grandfathered'));
      expect(sheet, contains("bool _enforced(String key) => !_grandfathered.contains(key);"));
    });

    test('no longer asks for a headquarters, because the territory says it', () {
      // A territory hangs off an area, an area off a region, a region off a
      // zone, a zone off the HQ. The typed box was a second answer that went
      // stale the moment a territory was re-hung.
      expect(sheet, isNot(contains("_field('headquarter'")));
      expect(sheet, isNot(contains("'headquarter',")));
    });

    test('sends a phone number the way the column stores it', () {
      expect(sheet, contains("'phone': normalisePhone("));
    });

    test('specialty is a dropdown rather than a text field', () {
      expect(sheet, isNot(contains("_field('specialty', 'Specialty *'),\n")));
      expect(sheet, contains('DropdownButtonFormField<String>'));
      expect(sheet, contains('_specialtyField()'));
    });

    test('a specialty off the list keeps its own field when editing', () {
      // Otherwise opening an existing doctor would silently retype their
      // specialty into whatever the dropdown defaulted to.
      expect(
          sheet,
          contains(
              '!doctorSpecialtiesForDivision(d.division).contains(d.specialty)'));
    });

    test('practice type is selected before specialty', () {
      expect(sheet.indexOf("_dropdown('Practice type'"),
          lessThan(sheet.indexOf('_specialtyField()')));
    });

    test('the email check runs before the request', () {
      expect(sheet, contains('doctorEmailError(_c(\'email\').text)'));
    });
  });
}
