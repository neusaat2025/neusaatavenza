// The mobile chemist module had no view, no edit and no delete — the list's
// `onTap` was an empty callback and the sheet was create-only. The model also
// carried 11 of the record's fields, including a `creditLimitDays` key the API
// never returns, so both real credit values were invisible.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/chemists_api.dart';
import 'package:pharmarep_mobile/features/chemists/chemists_screen.dart';

void main() {
  group('Drug Licence validation', () {
    test('accepts the format web enforces', () {
      expect(chemistDlError('MH/R/2024/001234'), isNull);
      expect(chemistDlError('KA/W/2019/987654'), isNull);
    });

    test('accepts an empty value — the field is optional', () {
      expect(chemistDlError(''), isNull);
      expect(chemistDlError('   '), isNull);
    });

    test('rejects a malformed licence', () {
      expect(chemistDlError('MH-R-2024-001234'), isNotNull);
      expect(chemistDlError('MH/X/2024/001234'), isNotNull, reason: 'only R or W');
      expect(chemistDlError('MH/R/2024/1234'), isNotNull, reason: 'needs six digits');
    });

    test('is case-insensitive on input', () {
      // Reps type in whatever case; web upper-cases before testing.
      expect(chemistDlError('mh/r/2024/001234'), isNull);
    });
  });

  group('GSTIN validation', () {
    test('accepts a well-formed GSTIN', () {
      expect(chemistGstError('27AAPFU0939F1ZV'), isNull);
    });

    test('accepts an empty value', () {
      expect(chemistGstError(''), isNull);
    });

    test('rejects the wrong length or shape', () {
      expect(chemistGstError('27AAPFU0939F1Z'), isNotNull);
      expect(chemistGstError('AAPFU093927F1ZV'), isNotNull);
    });

    test('is case-insensitive, since the value is upper-cased on save', () {
      expect(chemistGstError('27aapfu0939f1zv'), isNull);
    });
  });

  group('Chemist.fromJson', () {
    test('reads credit limit and days as separate values', () {
      // The model had one `creditLimitDays` field read from a key the API does
      // not return, so it was always null and both real values were lost.
      final chemist = Chemist.fromJson({
        'id': 'c1',
        'name': 'Sunrise Medicals',
        'creditLimit': '25000.00', // Prisma Decimal arrives as a string
        'creditDays': 30,
      });
      expect(chemist.creditLimit, 25000.0);
      expect(chemist.creditDays, 30);
    });

    test('carries every field the edit form needs to pre-fill', () {
      final chemist = Chemist.fromJson({
        'id': 'c1',
        'name': 'Sunrise Medicals',
        'ownerName': 'A. Kulkarni',
        'contactPerson': 'R. Patil',
        'contactName': 'Front desk',
        'phone': '9876543210',
        'phone2': '9876500000',
        'email': 'sunrise@example.com',
        'territory': 'Pune West',
        'gstNo': '27AAPFU0939F1ZV',
        'foodLicenseNo': 'FSSAI-123',
        'tier': 'A',
      });

      expect(chemist.ownerName, 'A. Kulkarni');
      expect(chemist.contactPerson, 'R. Patil');
      expect(chemist.contactName, 'Front desk');
      expect(chemist.phone2, '9876500000');
      expect(chemist.email, 'sunrise@example.com');
      expect(chemist.territory, 'Pune West');
      expect(chemist.gstNo, '27AAPFU0939F1ZV');
      expect(chemist.foodLicenseNo, 'FSSAI-123');
      expect(chemist.tier, 'A');
    });

    test('defaults isActive to true, and reads a soft delete', () {
      // DELETE flips isActive rather than removing the row.
      expect(Chemist.fromJson({'id': 'c1', 'name': 'X'}).isActive, isTrue);
      expect(Chemist.fromJson({'id': 'c1', 'name': 'X', 'isActive': false}).isActive, isFalse);
    });

    test('treats empty strings as absent so blank rows are not rendered', () {
      final chemist = Chemist.fromJson({'id': 'c1', 'name': 'X', 'email': '', 'city': ''});
      expect(chemist.email, isNull);
      expect(chemist.city, isNull);
    });

    test('reads the stockist name from either shape', () {
      expect(
        Chemist.fromJson({'id': 'c1', 'name': 'X', 'stockistName': 'Metro'}).stockistName,
        'Metro',
      );
      expect(
        Chemist.fromJson({'id': 'c1', 'name': 'X', 'stockist': {'name': 'Metro'}}).stockistName,
        'Metro',
      );
    });
  });
}
