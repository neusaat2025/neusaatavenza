/// Field formats, mirroring the rules the API enforces.
///
/// The authority is `apps/api/src/lib/client-validation.ts`, which is the only
/// copy that can refuse a write; `apps/web/lib/fieldValidators.ts` is the third.
/// Keeping one copy per platform, each naming the others, means mobile cannot
/// drift into accepting a value the server rejects — which surfaces as an opaque
/// 400 after the rep has filled in a long form in the field, with no network to
/// spare for a second attempt.
///
/// Every function returns an error message or null, and **every one passes on an
/// empty string**. A blank is a missing value, not a malformed one, and the two
/// need different messages: requiredness is checked separately, by the form, on
/// save. Showing "not a valid GST number" on a field nobody has typed into yet
/// is noise.
library;

import 'package:flutter/services.dart';

/// Drug Licence format: `MH/R/2024/001234`.
String? drugLicenceError(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return null;
  return RegExp(r'^[A-Z]{2}/[RW]/\d{4}/\d{6}$').hasMatch(value.toUpperCase())
      ? null
      : 'Enter a valid drug licence number (e.g. MH/R/2024/001234).';
}

/// 15-character GSTIN.
String? gstinError(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return null;
  return RegExp(r'^\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}Z[A-Z\d]{1}$')
          .hasMatch(value.toUpperCase())
      ? null
      : 'Enter a valid 15-character GST number (e.g. 27AXXXX1234A1ZX).';
}

/// FSSAI licence *or* registration number — both are fourteen digits.
///
/// Separators are stripped first: the number is printed on the certificate in
/// groups, and someone reading it off will type the spaces they can see.
String? foodLicenceError(String raw) {
  final value = raw.trim().replaceAll(RegExp(r'[\s-]'), '');
  if (value.isEmpty) return null;
  return RegExp(r'^\d{14}$').hasMatch(value)
      ? null
      : 'Enter the 14-digit FSSAI number printed on the licence.';
}

/// A phone number reduced to what the column stores: ten bare digits.
///
/// `+91 98765 43210`, `+91-9876543210` and `09876543210` are one number typed
/// three ways. Stored verbatim they are three different strings, so a duplicate
/// check finds nothing and an SMS gateway expecting ten digits gets something
/// else. The API normalises the same way; doing it here as well means the value
/// the rep sees after saving is the value they sent.
String normalisePhone(String raw) {
  final digits = raw.replaceAll(RegExp(r'\D'), '');
  // A leading 91 is only a country code when there are ten digits behind it —
  // `9198765432` is itself a valid ten-digit number.
  if (digits.length == 12 && digits.startsWith('91')) return digits.substring(2);
  if (digits.length == 11 && digits.startsWith('0')) return digits.substring(1);
  return digits;
}

String? phoneError(String raw) {
  if (raw.trim().isEmpty) return null;
  return RegExp(r'^\d{10}$').hasMatch(normalisePhone(raw))
      ? null
      : 'Enter a 10-digit phone number';
}

/// The longest a phone input is allowed to get before it stops accepting.
///
/// The displayed value is always capped at the ten digits stored by the API.
/// The formatter sees the full paste first, so a `+91` or trunk prefix is
/// normalized before the cap is applied.
const kPhoneInputMaxDigits = 10;

/// What a phone field should hold after each keystroke or paste.
///
/// Digits only — a phone number has no letters in it, and a field that accepts
/// them only defers the complaint. Then [normalisePhone], so pasting
/// `+91 98765 43210` collapses to the ten digits the column stores rather than
/// sitting there as twelve and failing validation for a reason the rep did not
/// cause.
String sanitisePhoneInput(String raw) {
  final normalised = normalisePhone(raw);
  return normalised.length > kPhoneInputMaxDigits
      ? normalised.substring(0, kPhoneInputMaxDigits)
      : normalised;
}

/// Applies [sanitisePhoneInput] as the rep types.
///
/// A `TextInputType.phone` keyboard is a hint, not a constraint: on most
/// Android keyboards it still offers `+`, `-`, `,` and a space, and on a
/// hardware or third-party keyboard it offers everything. So the rule is
/// enforced here rather than left to the keyboard to suggest.
class PhoneInputFormatter extends TextInputFormatter {
  const PhoneInputFormatter();

  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final text = sanitisePhoneInput(newValue.text);
    if (text == newValue.text) return newValue;
    // The caret goes to the end rather than being mapped back through the
    // stripping: a paste lands at the end anyway, and an edit in the middle
    // that removes characters has no single right answer for where it should
    // sit. Clamped, so it can never point past the string.
    return TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  }
}

/// `name@domain.tld`, with a real top-level domain.
///
/// The two-character minimum on the last label is the part that matters: Zod's
/// `.email()` — which is what actually refuses the write — rejects both `a@b`
/// and `a@b.c`, and this pattern used to accept the second. A client that
/// accepts what the server rejects is the worse direction of drift: the rep
/// fills in a long form in the field, presses Save, and gets a 400 about
/// something they have already scrolled past.
///
/// Still not RFC-complete, deliberately. The server runs the real check; this
/// catches the typo at the field, while it is in view.
String? emailError(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return null;
  return RegExp(r'^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$').hasMatch(value)
      ? null
      : 'Enter a valid email address, like name@example.com.';
}
