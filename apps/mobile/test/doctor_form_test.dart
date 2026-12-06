// Web requires firstName + specialty + city and lets the API derive `name`;
// mobile required `name` while also offering first/last, so the same doctor was
// recorded differently depending on which client created them. The full-name
// field has since been removed — see add_doctor_form_test.dart. Web also has a
// single "Category" control that it sends as both `tier` and `category`, while
// mobile had two independent controls that could disagree.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/doctors/add_doctor_sheet.dart';

void main() {
  group('name derivation', () {
    test('the name parts win over a stored full name', () {
      // Reversed deliberately. The form no longer offers a full-name field —
      // it duplicated first/last, so one doctor could be recorded two ways —
      // and `name` now only ever holds what was already saved. Preferring it
      // would mean correcting a surname in the edit sheet changed nothing,
      // because the stale display name was sent instead.
      expect(
        resolveDoctorName(name: 'Dr Priya Rao', firstName: 'Priya', lastName: 'Sharma'),
        'Priya Sharma',
      );
    });

    test('a stored name still carries a record that has no parts', () {
      // Doctors created elsewhere may have only a display name, and saving
      // must not blank it. `splitDoctorName` fills the fields on open; this is
      // the guard for anything it cannot rebuild.
      expect(resolveDoctorName(name: 'Dr V Menon', firstName: '', lastName: ''), 'Dr V Menon');
    });

    test('derives from first + last', () {
      expect(
        resolveDoctorName(name: '', firstName: 'Priya', lastName: 'Rao'),
        'Priya Rao',
      );
    });

    test('handles a first name alone', () {
      // Web requires only firstName, so lastName is frequently empty.
      expect(resolveDoctorName(name: '', firstName: 'Priya', lastName: ''), 'Priya');
    });

    test('is empty when nothing was given, so validation can catch it', () {
      expect(resolveDoctorName(name: '', firstName: '', lastName: ''), isEmpty);
    });
  });

  group('phone validation', () {
    test('accepts a valid Indian mobile', () {
      expect(doctorPhoneError('9876543210'), isNull);
    });

    test('accepts an empty field — phone is optional on both platforms', () {
      expect(doctorPhoneError(''), isNull);
    });

    test('rejects the wrong number of digits', () {
      expect(doctorPhoneError('987654321'), contains('10-digit'));
      expect(doctorPhoneError('98765432101'), contains('10-digit'));
    });

    test('accepts any exactly ten-digit client phone', () {
      expect(doctorPhoneError('5876543210'), isNull);
    });

    test('ignores separators the user typed', () {
      // Web formats as "98765 43210", so a pasted number often has a space.
      expect(doctorPhoneError('98765 43210'), isNull);
      expect(doctorPhoneError('+91 98765 43210'), isNull);
    });
  });

  group('DoctorDraft.fromJson', () {
    test('reads the full record so editing cannot silently drop fields', () {
      final draft = DoctorDraft.fromJson({
        'id': 'd1',
        'name': 'Dr Priya Rao',
        'specialty': 'Cardiology',
        'city': 'Pune',
        'street1': '12 MG Road',
        'street2': 'Near Clinic Lane',
        'pincode': '411001',
        'division': 'veterinary',
        'doctorType': 'non_prescriber',
        'tier': 'A',
        'dateOfBirth': '1975-03-12T00:00:00.000Z',
      });

      expect(draft.street1, '12 MG Road');
      expect(draft.street2, 'Near Clinic Lane');
      expect(draft.pincode, '411001');
      expect(draft.division, 'veterinary');
      expect(draft.doctorType, 'non_prescriber');
      expect(draft.tier, 'A');
      expect(draft.dateOfBirth?.year, 1975);
    });

    test('falls back to the API defaults for division and doctor type', () {
      final draft = DoctorDraft.fromJson({'id': 'd1', 'name': 'X'});
      expect(draft.division, 'human');
      expect(draft.doctorType, 'prescriber');
      expect(draft.tier, 'B');
    });
  });
}
