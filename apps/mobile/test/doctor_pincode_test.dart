// TC08 — the doctor form's Pincode field accepted anything.
//
// `keyboardType: TextInputType.number` is only a hint: a physical keyboard, a
// paste, or a stock Android keypad can all put letters or a 12-digit string
// into the field. The API declares `pincode: z.string().optional()` with no
// length rule, so nothing downstream rejected it either.
//
// Restricting input rather than validating on submit narrows what the app sends
// without contradicting the backend contract, and the rep finds out at the
// keypress rather than after a failed save.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final source =
      File('lib/features/doctors/add_doctor_sheet.dart').readAsStringSync();

  group('the field is wired to the rule', () {
    test('pincode passes the formatters', () {
      expect(source, contains("_field('pincode'"));
      final call = source.substring(
        source.indexOf("_field('pincode'"),
        source.indexOf("_field('pincode'") + 160,
      );
      expect(call, contains('formatters: _pincodeFormatters'));
    });

    test('the generic field builder actually applies them', () {
      // A `formatters` parameter that never reaches `inputFormatters` would
      // leave the field unrestricted while looking restricted at the call site.
      expect(source, contains('inputFormatters: formatters'));
    });

    test('the rule is digits only, capped at six', () {
      expect(source, contains('FilteringTextInputFormatter.digitsOnly'));
      expect(source, contains('LengthLimitingTextInputFormatter(6)'));
    });
  });

  group('the rule behaves as intended', () {
    // Exercise the same two formatters the field uses, in order.
    String apply(String input) {
      var value = TextEditingValue(
        text: input,
        selection: TextSelection.collapsed(offset: input.length),
      );
      for (final formatter in <TextInputFormatter>[
        FilteringTextInputFormatter.digitsOnly,
        LengthLimitingTextInputFormatter(6),
      ]) {
        value = formatter.formatEditUpdate(TextEditingValue.empty, value);
      }
      return value.text;
    }

    test('keeps a valid six-digit PIN', () => expect(apply('560001'), '560001'));

    test('strips letters', () => expect(apply('56OOO1'), '561'));

    test('truncates beyond six digits', () => expect(apply('5600012345'), '560001'));

    test('drops spaces and punctuation', () => expect(apply('560 001'), '560001'));

    test('leaves an empty field empty, because pincode is optional', () {
      expect(apply(''), '');
    });
  });
}
