/**
 * Field rules for master-data clients, in one place because there are three
 * copies of them.
 *
 * A stockist is entered on web, on mobile, and validated here. Each layer needs
 * the same answer to "is this a phone number", and until now each held its own
 * regex: `validateGST` was written twice in `apps/web` alone, a third time in
 * `apps/mobile/lib/shared/format_validators.dart`, and the API had no format
 * check at all — so a GST number both clients would reject was accepted by the
 * server if anything posted it directly.
 *
 * The API copy is the one that matters, because it is the only one that can
 * refuse. The client copies exist so the person is told at the field rather than
 * by a 400 with a joined error string. They are mirrors and must stay mirrors;
 * `client-validation.test.ts` pins the shapes, and the Dart file names this one.
 *
 * Only `stockists.ts` uses these today. Doctors, chemists and farms have the
 * same columns and looser rules, and tightening those is a separate decision
 * about data already in the database — see the note on `foodLicence`.
 */

import { z } from "zod";

/**
 * A phone number as it should be stored: ten digits, nothing else.
 *
 * Input is deliberately forgiving and storage deliberately is not. People type
 * `+91 98765 43210`, `+91-9876543210` and `09876543210`, and all three are the
 * same number — but stored verbatim they are three different strings, so a
 * duplicate check misses, a click-to-call link breaks, and an SMS gateway that
 * wants a bare ten digits gets something else. Normalising on the way in means
 * the column holds one shape.
 *
 * The country code is stripped rather than kept: every number in this system is
 * Indian, and a `+91` on some rows and not others is the same inconsistency in
 * a different place.
 */
export function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  // `+91XXXXXXXXXX` / `91XXXXXXXXXX`, and the trunk-prefixed `0XXXXXXXXXX`.
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export const TEN_DIGITS = /^\d{10}$/;
/** 15-character GSTIN: `27AXXXX1234A1ZX`. */
export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
/** State drug licence: `MH/R/2024/001234`. */
export const DRUG_LICENCE = /^[A-Z]{2}\/[RW]\/\d{4}\/\d{6}$/;
/** FSSAI licence or registration number — 14 digits, both kinds. */
export const FSSAI = /^\d{14}$/;

/**
 * Ten digits, however they were typed.
 *
 * `.transform` before `.refine` so the check runs on what will be *stored*.
 * Checking the raw string and normalising afterwards would accept a number the
 * normaliser then turns into something else.
 */
export const phoneNumber = z
  .string()
  .trim()
  .transform(normalisePhone)
  .refine((v) => TEN_DIGITS.test(v), {
    message: "Enter a 10-digit phone number",
  });

export const gstNumber = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => GSTIN.test(v), {
    message: "Enter a valid 15-character GST number (e.g. 27AXXXX1234A1ZX).",
  });

export const drugLicenceNumber = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => DRUG_LICENCE.test(v), {
    message: "Enter a valid drug licence number (e.g. MH/R/2024/001234).",
  });

/**
 * FSSAI licence number.
 *
 * Fourteen digits covers both a full licence and a basic registration — FSSAI
 * numbers a registration the same way it numbers a licence — so this does not
 * refuse the smaller traders a looser rule was presumably protecting. The
 * separator characters people paste from a certificate are stripped first, for
 * the same reason phone numbers are.
 */
export const foodLicenceNumber = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .refine((v) => FSSAI.test(v), {
    message: "Enter the 14-digit FSSAI number printed on the licence.",
  });

/**
 * An email address, or nothing at all.
 *
 * Kept optional deliberately: plenty of stockists genuinely have no email, and a
 * required field with no real value is a field people fill with `na@na.com`,
 * which is worse than blank because it looks like an address. The blank is
 * normalised to `undefined` here so nothing downstream has to decide whether
 * `""` means "not given" or "cleared".
 */
export const optionalEmail = z
  .string()
  .trim()
  .email("Enter a valid email address, or leave it blank.")
  .optional()
  .or(z.literal("").transform(() => undefined));

/** The same rule as [phoneNumber], for a field that may be left blank. */
export const optionalPhoneNumber = phoneNumber
  .optional()
  .or(z.literal("").transform(() => undefined));

/**
 * An email address that must be present.
 *
 * The counterpart to [optionalEmail], and the difference is a real one rather
 * than an inconsistency: a stockist, chemist or farm is a business that
 * genuinely trades without an email, and requiring one there produces
 * `na@na.com` — worse than blank, because it looks like an address. A doctor is
 * a person the company communicates with directly, so the field is asked for.
 */
export const requiredEmail = z
  .string()
  .trim()
  .min(1, "Email is required.")
  .email("Enter a valid email address.");
