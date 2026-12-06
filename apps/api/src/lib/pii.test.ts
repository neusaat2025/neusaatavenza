import { afterEach, describe, expect, it, vi } from "vitest";
import { PiiKeyMissingError, decryptPii, encryptPii } from "./pii.js";

const ctx = { tenantId: "t1", userId: "u1", field: "pan" as const };
afterEach(() => vi.unstubAllEnvs());

describe("identity number encryption", () => {
  it("round-trips, and never gives the same output twice", () => {
    const a = encryptPii("ABCDE1234F", ctx);
    expect(a).not.toContain("ABCDE1234F");
    expect(encryptPii("ABCDE1234F", ctx)).not.toBe(a);
    expect(decryptPii(a, ctx)).toBe("ABCDE1234F");
  });

  it("does not open for another company, person or field, or after tampering", () => {
    const v = encryptPii("ABCDE1234F", ctx);
    for (const other of [{ ...ctx, tenantId: "t2" }, { ...ctx, userId: "u2" }, { ...ctx, field: "aadhaar" as const }]) {
      expect(() => decryptPii(v, other)).toThrow();
    }
    const parts = v.split(".");
    expect(() => decryptPii([parts[0], parts[1], parts[2], "AAAA"].join("."), ctx)).toThrow();
    expect(() => decryptPii([parts[0], parts[1], parts[2]!.slice(0, 6), parts[3]].join("."), ctx)).toThrow();
    expect(() => decryptPii("plain text", ctx)).toThrow();
  });

  it("refuses to work in production without a proper key", () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const bad of ["", "short", "z".repeat(64)]) {
      vi.stubEnv("HR_DATA_ENCRYPTION_KEY", bad);
      expect(() => encryptPii("x", ctx)).toThrow(PiiKeyMissingError);
    }
    vi.stubEnv("HR_DATA_ENCRYPTION_KEY", "ab".repeat(32));
    expect(decryptPii(encryptPii("x", ctx), ctx)).toBe("x");
  });
});
