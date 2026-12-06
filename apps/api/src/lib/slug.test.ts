import { describe, expect, it, vi } from "vitest";
vi.mock("../db.js", () => ({ prisma: { tenant: { findUnique: vi.fn() } } }));
const { derivePrefix, toSlug } = await import("./slug.js");

describe("toSlug", () => {
  it("lowercases, strips punctuation and joins words", () => {
    expect(toSlug("Apex Pharma Pvt. Ltd.")).toBe("apex-pharma-pvt-ltd");
    expect(toSlug("  Dr. Reddy's  Labs ")).toBe("dr-reddys-labs");
  });
});

describe("derivePrefix", () => {
  it("uses initials of the words", () => {
    expect(derivePrefix("Apex Pharma")).toBe("AP");
    expect(derivePrefix("Sun Pharma Labs India")).toBe("SPLI");
  });
  it("falls back to the first letters of a single word", () => {
    expect(derivePrefix("Cipla")).toBe("CIP");
  });
  it("falls back to AV when nothing usable is left", () => {
    expect(derivePrefix("123")).toBe("AV");
    expect(derivePrefix("")).toBe("AV");
  });
});
