// The web half of the field rules, against the same inputs the API's copy is
// tested with.
//
// These are mirrors of `apps/api/src/lib/client-validation.ts`, and the failure
// that matters is the two drifting apart. Drift in one direction wastes
// someone's time — the form refuses a number the server would have taken. Drift
// in the other is worse and silent: the form accepts, the person fills in the
// rest of a long record, presses Save, and gets a 400 naming a field they have
// already scrolled past.
//
// So the cases below are deliberately the same cases as the API test, including
// the awkward ones: the ten-digit number that starts with 91, the GSTIN whose
// fixed Z is not a Z, the FSSAI number copied off a certificate with spaces in
// it.
import { describe, expect, it } from "vitest";
import {
  PHONE_INPUT_MAX_DIGITS,
  drugLicenceError,
  emailError,
  foodLicenceError,
  gstError,
  normalisePhone,
  phoneError,
  requiredError,
  sanitisePhoneInput,
} from "./fieldValidators";

describe("phone", () => {
  it("accepts a number however it was typed", () => {
    for (const typed of ["9876543210", "+91 9876543210", "+91-98765-43210", "09876543210"]) {
      expect(phoneError(typed), typed).toBeNull();
      expect(normalisePhone(typed), typed).toBe("9876543210");
    }
  });

  it("keeps a ten-digit number that happens to start with 91", () => {
    // Not a country code with eight digits behind it.
    expect(normalisePhone("9198765432")).toBe("9198765432");
    expect(phoneError("9198765432")).toBeNull();
  });

  it("flags anything that is not ten digits", () => {
    for (const bad of ["98765", "98765432101", "+1 415 555 0100"]) {
      expect(phoneError(bad), bad).not.toBeNull();
    }
  });

  it("says nothing about a blank, because that is the required check's job", () => {
    // Otherwise every untouched field on a fresh form shows a format error.
    expect(phoneError("")).toBeNull();
    expect(phoneError("   ")).toBeNull();
  });
});

describe("what a phone field accepts as it is typed", () => {
  it("keeps digits and drops everything else", () => {
    // A phone number has no letters in it, and a field that accepts them only
    // defers the complaint to the save.
    expect(sanitisePhoneInput("98a76b54c32d10")).toBe("9876543210");
    expect(sanitisePhoneInput("98765 43210")).toBe("9876543210");
  });

  it("collapses a pasted country code instead of truncating it", () => {
    // The failure this exists to prevent: a field capped at ten digits turns
    // `+919876543210` into `9198765432`, which is itself a valid ten-digit
    // number — so nothing complains and the wrong person gets the SMS.
    expect(sanitisePhoneInput("+91 98765 43210")).toBe("9876543210");
    expect(sanitisePhoneInput("+919876543210")).toBe("9876543210");
    expect(sanitisePhoneInput("09876543210")).toBe("9876543210");
  });

  it("stops at a length no real entry exceeds", () => {
    // Twelve is country code plus number. Anything past it is a mis-key.
    expect(sanitisePhoneInput("1234567890123456").length)
      .toBeLessThanOrEqual(PHONE_INPUT_MAX_DIGITS);
  });

  it("lets a half-typed number through, so the field can be typed into", () => {
    // Every prefix of a valid entry has to survive, or the person cannot reach
    // the tenth digit.
    for (const partial of ["", "9", "98", "987654321"]) {
      expect(sanitisePhoneInput(partial), partial).toBe(partial);
    }
  });

  it("leaves a ten-digit number beginning 91 alone", () => {
    // `9198765432` is a real number, not a country code with eight digits
    // behind it.
    expect(sanitisePhoneInput("9198765432")).toBe("9198765432");
  });
});

describe("email", () => {
  it("catches the typos a person actually makes", () => {
    for (const bad of ["agency", "agency@", "@example.com", "agency example.com"]) {
      expect(emailError(bad), bad).not.toBeNull();
    }
    expect(emailError("agency@example.com")).toBeNull();
  });

  it("insists on a real top-level domain, as the server does", () => {
    // Zod's `.email()` rejects both of these, and this pattern used to accept
    // the second. A client that accepts what the server rejects sends someone
    // back to a field they have already scrolled past.
    expect(emailError("a@b")).not.toBeNull();
    expect(emailError("a@b.c")).not.toBeNull();
    expect(emailError("a@localhost")).not.toBeNull();
    expect(emailError("a@.com")).not.toBeNull();
  });

  it("accepts the shapes a real address comes in", () => {
    for (const good of [
      "a@b.co",
      "a.rao@apollo.co.in",
      "a+clinic@sub.hospital.org",
      "AGENCY@EXAMPLE.COM",
    ]) {
      expect(emailError(good), good).toBeNull();
    }
  });

  it("stays silent when left blank — email is optional", () => {
    expect(emailError("")).toBeNull();
  });
});

describe("GST", () => {
  it("accepts a real GSTIN in either case", () => {
    expect(gstError("27AXXXX1234A1ZX")).toBeNull();
    expect(gstError("29aabcu9603r1zm")).toBeNull();
  });

  it("rejects the near-misses, which is the whole point of checking", () => {
    for (const bad of [
      "27AXXXX1234A1Z",   // fourteen
      "27AXXXX1234A1ZXX", // sixteen
      "2AAXXXX1234A1ZX",  // one-digit state code
      "27AXXXX1234A1YX",  // the fixed Z is not a Z
    ]) {
      expect(gstError(bad), bad).not.toBeNull();
    }
  });
});

describe("drug licence", () => {
  it("accepts the state format", () => {
    expect(drugLicenceError("MH/R/2024/001234")).toBeNull();
    expect(drugLicenceError("mh/w/2024/001234")).toBeNull();
  });

  it("rejects licence-shaped strings that are not licences", () => {
    for (const bad of ["MH/X/2024/001234", "MH/R/24/001234", "MH-R-2024-001234"]) {
      expect(drugLicenceError(bad), bad).not.toBeNull();
    }
  });
});

describe("FSSAI", () => {
  it("accepts fourteen digits as printed, spaces and hyphens included", () => {
    for (const typed of ["10012345678901", "100 1234 5678 901", "100-1234-5678-901"]) {
      expect(foodLicenceError(typed), typed).toBeNull();
    }
  });

  it("rejects the wrong length", () => {
    for (const bad of ["1001234567890", "100123456789012", "ABCDEFGHIJKLMN"]) {
      expect(foodLicenceError(bad), bad).not.toBeNull();
    }
  });
});

describe("requiredError", () => {
  it("says nothing until a submit has been attempted", () => {
    // Marking a field red before the person has reached it tells them they did
    // something wrong when they have not yet done anything.
    expect(requiredError("", { attempted: false })).toBeNull();
    expect(requiredError("", { attempted: true })).toBe("Required");
  });

  it("treats whitespace as empty", () => {
    expect(requiredError("   ", { attempted: true })).toBe("Required");
  });

  it("names the minimum when there is one", () => {
    expect(requiredError("A", { attempted: true, minLength: 2 })).toContain("min 2");
    expect(requiredError("AB", { attempted: true, minLength: 2 })).toBeNull();
  });
});
