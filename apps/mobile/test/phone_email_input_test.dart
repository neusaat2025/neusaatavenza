// What a phone field accepts as it is typed, and what counts as an email.
//
// Both rules are mirrors of `apps/api/src/lib/client-validation.ts`, and both
// had the same kind of gap: the rule was checked on save but not enforced at the
// input, so a rep could type something the server would refuse and only find out
// after filling in the rest of a long form — in the field, often with no network
// to spare for a second attempt.
//
// The phone case has a second, quieter failure that this pins specifically. A
// field capped at ten digits turns a pasted `+919876543210` into `9198765432`,
// which is itself a perfectly valid ten-digit number — so nothing complains,
// nothing looks wrong, and the wrong person gets the SMS.
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/format_validators.dart';

void main() {
  group('what a phone field accepts as it is typed', () {
    test('keeps digits and drops everything else', () {
      // `TextInputType.phone` is a hint to the keyboard, not a constraint: most
      // Android keyboards still offer `+`, `-` and a space on it, and a
      // hardware or third-party keyboard offers everything.
      expect(sanitisePhoneInput('98a76b54c32d10'), '9876543210');
      expect(sanitisePhoneInput('98765 43210'), '9876543210');
      expect(sanitisePhoneInput('98765-43210'), '9876543210');
    });

    test('collapses a pasted country code instead of truncating it', () {
      expect(sanitisePhoneInput('+91 98765 43210'), '9876543210');
      expect(sanitisePhoneInput('+919876543210'), '9876543210');
      expect(sanitisePhoneInput('09876543210'), '9876543210');
    });

    test('stops at a length no real entry exceeds', () {
      expect(sanitisePhoneInput('1234567890123456').length,
          lessThanOrEqualTo(kPhoneInputMaxDigits));
    });

    test('lets a half-typed number through, so the field can be typed into', () {
      // Every prefix of a valid entry has to survive, or the rep cannot reach
      // the tenth digit.
      for (final partial in ['', '9', '98', '987654321']) {
        expect(sanitisePhoneInput(partial), partial, reason: partial);
      }
    });

    test('leaves a ten-digit number beginning 91 alone', () {
      // `9198765432` is a real number, not a country code with eight digits
      // behind it.
      expect(sanitisePhoneInput('9198765432'), '9198765432');
    });
  });

  group('the formatter that applies it', () {
    const formatter = PhoneInputFormatter();

    TextEditingValue typed(String text) => TextEditingValue(
          text: text,
          selection: TextSelection.collapsed(offset: text.length),
        );

    TextEditingValue apply(String before, String after) =>
        formatter.formatEditUpdate(typed(before), typed(after));

    test('rejects a character the rule does not allow', () {
      expect(apply('98765', '98765a').text, '98765');
    });

    test('rewrites a paste rather than refusing it', () {
      expect(apply('', '+91 98765 43210').text, '9876543210');
    });

    test('leaves an already-clean value untouched, caret included', () {
      // Returning a rebuilt value on every keystroke would move the caret even
      // when nothing changed, which makes editing mid-number impossible.
      final before = typed('98765');
      final after = typed('987654');
      final result = formatter.formatEditUpdate(before, after);
      expect(result, same(after));
    });

    test('never leaves the caret past the end of the text', () {
      // The crash this guards: a selection offset beyond the string throws in
      // the text layout, taking the whole sheet down rather than the field.
      final result = apply('', '+91 98765 43210');
      expect(result.selection.baseOffset, lessThanOrEqualTo(result.text.length));
      expect(result.selection.baseOffset, greaterThanOrEqualTo(0));
    });
  });

  group('email', () {
    test('insists on a real top-level domain, as the server does', () {
      // Zod's `.email()` — which is what actually refuses the write — rejects
      // all of these, and this pattern used to accept `a@b.c`.
      for (final bad in ['a@b', 'a@b.c', 'a@localhost', 'a@.com', 'a b@c.com']) {
        expect(emailError(bad), isNotNull, reason: bad);
      }
    });

    test('accepts the shapes a real address comes in', () {
      for (final good in [
        'a@b.co',
        'a.rao@apollo.co.in',
        'a+clinic@sub.hospital.org',
        'AGENCY@EXAMPLE.COM',
      ]) {
        expect(emailError(good), isNull, reason: good);
      }
    });

    test('says what a good one looks like, rather than that this one is bad', () {
      expect(emailError('anita.rao'), contains('name@example.com'));
    });

    test('stays silent on a blank, which the required check speaks for', () {
      expect(emailError(''), isNull);
      expect(emailError('   '), isNull);
    });
  });
}
