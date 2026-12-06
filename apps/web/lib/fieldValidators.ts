/**
 * Client-side mirrors of the API's field rules.
 *
 * The mirror of `apps/api/src/lib/client-validation.ts`, which is the copy that
 * actually refuses a write. Nothing here is a security boundary — it exists so a
 * badly-typed GST number is flagged under the field while the person is looking
 * at it, rather than coming back as a 400 whose message is every failing field
 * joined with semicolons.
 *
 * Each returns an error string or `null`, which is the shape `Field`'s `error`
 * prop takes directly.
 *
 * The blank rule differs per function and is deliberate: a format check should
 * pass on an empty value, because "you have not filled this in" is a different
 * message from "this is not a GST number", and showing the format error while
 * someone is still typing the first character is noise. Requiredness is checked
 * separately, on submit, by `missingRequired`.
 *
 * Two copies of `validateGST` and `validateDL` already exist inline in
 * `app/(app)/chemists/page.tsx`, predating this file. They are not rewired here
 * — chemist validation was not part of this change and tightening it is a
 * decision about chemist records already in the database — but this is where
 * they belong when that happens.
 */

/** Strip a country code or trunk prefix; the API stores ten bare digits. */
export function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

/**
 * The longest a phone input is allowed to get before it stops accepting.
 *
 * The displayed value is always capped at the ten digits stored by the API.
 * Paste handlers pass the complete clipboard value to [sanitisePhoneInput]
 * before an HTML maxLength can truncate a `+91` prefix.
 */
export const PHONE_INPUT_MAX_DIGITS = 10;

/**
 * What a phone field should hold after each keystroke or paste.
 *
 * Digits only — a phone number has no letters in it, and a field that accepts
 * them only defers the complaint. Then [normalisePhone], so pasting
 * `+91 98765 43210` collapses to the ten digits the column stores rather than
 * sitting there as twelve and failing validation for a reason the person did
 * not cause.
 *
 * Typing the prefix by hand works the same way: the value is eleven or twelve
 * digits for a keystroke or two, which the validator flags, and collapses to ten
 * as soon as it is complete.
 */
export function sanitisePhoneInput(raw: string): string {
  return normalisePhone(raw).slice(0, PHONE_INPUT_MAX_DIGITS);
}

export function phoneError(raw: string): string | null {
  if (!raw.trim()) return null;
  return /^\d{10}$/.test(normalisePhone(raw))
    ? null
    : "Enter a 10-digit phone number";
}

/**
 * `name@domain.tld`, with a real top-level domain.
 *
 * The two-character minimum on the last label is the part that matters: Zod's
 * `.email()` — which is what actually refuses the write — rejects both `a@b` and
 * `a@b.c`, and this pattern used to accept the second. A client that accepts
 * what the server rejects is the worse direction of drift: the person fills in
 * the rest of a long form, presses Save, and gets a 400 about a field they have
 * already scrolled past.
 *
 * Still not RFC-complete, deliberately. The server runs the real check; this
 * catches the typo at the field, while it is in view.
 */
export function emailError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/.test(value)
    ? null
    : "Enter a valid email address, like name@example.com.";
}

export function gstError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  return /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(value.toUpperCase())
    ? null
    : "Enter a valid 15-character GST number (e.g. 27AXXXX1234A1ZX).";
}

export function drugLicenceError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  return /^[A-Z]{2}\/[RW]\/\d{4}\/\d{6}$/.test(value.toUpperCase())
    ? null
    : "Enter a valid drug licence number (e.g. MH/R/2024/001234).";
}

/** FSSAI licence *or* registration — both are fourteen digits. */
export function foodLicenceError(raw: string): string | null {
  const value = raw.trim().replace(/[\s-]/g, "");
  if (!value) return null;
  return /^\d{14}$/.test(value)
    ? null
    : "Enter the 14-digit FSSAI number printed on the licence.";
}

/**
 * The "you have not filled this in" half, kept apart from the format checks.
 *
 * Returns a message only once the person has tried to submit. Marking a field
 * red before they have reached it tells them they did something wrong when they
 * have not yet done anything.
 */
export function requiredError(
  value: string,
  { attempted, minLength = 1 }: { attempted: boolean; minLength?: number },
): string | null {
  if (!attempted) return null;
  const trimmed = value.trim();
  if (!trimmed) return "Required";
  return trimmed.length < minLength ? `Required (min ${minLength} characters)` : null;
}
