// The field rules, and the shapes people actually type.
//
// These are pure schemas, so they can be exercised on the real input instead of
// on a mocked request: `+91-98765 43210` is what someone pastes out of a
// WhatsApp contact, and either it is accepted and stored as ten digits or the
// rule is wrong.
//
// Worth testing separately from the route because the interesting failures are
// asymmetric. Rejecting a valid number is visible immediately — someone cannot
// save. *Accepting* a bad one is invisible until the day an invoice is raised
// against a malformed GST number, or an OTP is sent to a number with eleven
// digits in it.
import { describe, expect, it } from "vitest";
import {
  drugLicenceNumber,
  foodLicenceNumber,
  gstNumber,
  normalisePhone,
  optionalEmail,
  optionalPhoneNumber,
  phoneNumber,
} from "./client-validation.js";

const ok = <T>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T } }, v: unknown) => {
  const r = schema.safeParse(v);
  if (!r.success) throw new Error(`expected ${JSON.stringify(v)} to be accepted`);
  return r.data as T;
};
const rejected = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success === false;

describe("phone numbers", () => {
  it("stores ten digits whatever was typed", () => {
    // All four are one number. Stored verbatim they are four different strings,
    // and a duplicate check across them finds nothing.
    for (const typed of [
      "9876543210",
      "+91 9876543210",
      "+91-98765-43210",
      "09876543210",
    ]) {
      expect(phoneNumber.parse(typed), typed).toBe("9876543210");
    }
  });

  it("keeps a ten-digit number that happens to start with 91", () => {
    // `9198765432` is a real ten-digit number, not a country code with eight
    // digits behind it. Stripping a leading "91" unconditionally would eat two
    // digits of it.
    expect(phoneNumber.parse("9198765432")).toBe("9198765432");
  });

  it("refuses anything that is not ten digits", () => {
    for (const bad of ["98765", "98765432101", "", "   ", "abcdefghij", "+1 415 555 0100"]) {
      expect(rejected(phoneNumber, bad), bad).toBe(true);
    }
  });

  it("says what to do, rather than that the input was invalid", () => {
    const result = phoneNumber.safeParse("98765");
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]!.message).toContain("10-digit");
    }
  });

  it("treats a blank alternate number as not given", () => {
    // Different from the primary, which is required: an empty second number is
    // the normal case and must not read as a validation failure.
    expect(ok(optionalPhoneNumber, "")).toBeUndefined();
    expect(ok(optionalPhoneNumber, undefined)).toBeUndefined();
    expect(ok(optionalPhoneNumber, "+91 9876543210")).toBe("9876543210");
    expect(rejected(optionalPhoneNumber, "98765")).toBe(true);
  });

  it("normalises on its own, for callers that are not parsing", () => {
    expect(normalisePhone("+91 (98765) 43210")).toBe("9876543210");
    expect(normalisePhone("no digits here")).toBe("");
  });
});

describe("GST numbers", () => {
  it("accepts a well-formed GSTIN and upper-cases it", () => {
    expect(gstNumber.parse("27axxxx1234a1zx")).toBe("27AXXXX1234A1ZX");
    expect(gstNumber.parse(" 29AABCU9603R1ZM ")).toBe("29AABCU9603R1ZM");
  });

  it("refuses the near-misses", () => {
    for (const bad of [
      "27AXXXX1234A1Z",        // fourteen characters
      "27AXXXX1234A1ZXX",      // sixteen
      "2AAXXXX1234A1ZX",       // state code is one digit
      "27AXXXX1234A1YX",       // the fixed Z is not a Z
      "",
    ]) {
      expect(rejected(gstNumber, bad), bad).toBe(true);
    }
  });
});

describe("drug licence numbers", () => {
  it("accepts the state format, in either case", () => {
    expect(drugLicenceNumber.parse("MH/R/2024/001234")).toBe("MH/R/2024/001234");
    expect(drugLicenceNumber.parse("mh/w/2024/001234")).toBe("MH/W/2024/001234");
  });

  it("refuses a licence that is merely licence-shaped", () => {
    for (const bad of ["MH/X/2024/001234", "MH/R/24/001234", "MH-R-2024-001234", ""]) {
      expect(rejected(drugLicenceNumber, bad), bad).toBe(true);
    }
  });
});

describe("FSSAI numbers", () => {
  it("accepts fourteen digits, spaced or hyphenated as printed", () => {
    expect(foodLicenceNumber.parse("10012345678901")).toBe("10012345678901");
    expect(foodLicenceNumber.parse("100 1234 5678 901")).toBe("10012345678901");
    expect(foodLicenceNumber.parse("100-1234-5678-901")).toBe("10012345678901");
  });

  it("refuses the wrong length, which is the whole check", () => {
    for (const bad of ["1001234567890", "100123456789012", "ABCDEFGHIJKLMN", ""]) {
      expect(rejected(foodLicenceNumber, bad), bad).toBe(true);
    }
  });
});

describe("email", () => {
  it("stays optional, because plenty of stockists have none", () => {
    // A required email is a field people fill with `na@na.com`, which is worse
    // than blank: it looks like an address and mail sent to it disappears.
    expect(ok(optionalEmail, "")).toBeUndefined();
    expect(ok(optionalEmail, undefined)).toBeUndefined();
  });

  it("is checked when it is given", () => {
    expect(ok(optionalEmail, "agency@example.com")).toBe("agency@example.com");
    for (const bad of ["agency", "agency@", "@example.com", "agency example.com"]) {
      expect(rejected(optionalEmail, bad), bad).toBe(true);
    }
  });
});
