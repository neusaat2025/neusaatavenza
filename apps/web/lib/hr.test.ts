import { describe, expect, it } from "vitest";
import { latestPhoto } from "./hrTools";
import { canRestoreSignIn, changedFields, fmtDay, isIfsc, signInLabel, toForm } from "./hr";

const keys = ["name", "city", "joiningDate", "noticePeriodDays", "aadhaar", "pan"];
const record = { name: "Asha", city: null, joiningDate: "2026-01-05T00:00:00.000Z", noticePeriodDays: 30, aadhaar: "••••9012", pan: null };

describe("employee form", () => {
  it("never puts a masked number in the form", () => {
    expect(toForm(record, keys)).toEqual({ name: "Asha", city: "", joiningDate: "2026-01-05", noticePeriodDays: "30", aadhaar: "", pan: "" });
  });

  it("sends only changed fields, so encrypted numbers are left alone", () => {
    const before = toForm(record, keys);
    expect(changedFields(before, before)).toEqual({});
    expect(changedFields(before, { ...before, city: "Chennai" })).toEqual({ city: "Chennai" });
    expect(changedFields(before, { ...before, aadhaar: "123456789012" })).toEqual({ aadhaar: "123456789012" });
  });

  it("clears optional fields, keeps required ones, and converts numbers", () => {
    const before = { ...toForm(record, keys), city: "Chennai" };
    expect(changedFields(before, { ...before, city: " ", name: "", noticePeriodDays: "60" })).toEqual({ city: null, noticePeriodDays: 60 });
  });
});

describe("fmtDay", () => {
  it("shows the stored calendar day in any time zone", () => {
    expect(fmtDay("2026-01-05T00:00:00.000Z")).toMatch(/^05/);
    expect(fmtDay(null)).toBe("—");
  });
});

describe("sign-in on the employee record", () => {
  const person = (status: "active" | "inactive", state: "on" | "off" | "review" | "none") => ({ status, signIn: { state, caseId: state === "review" ? "PR-2026-000001" : null } });

  it("names each sign-in state, with the case for a compliance review", () => {
    expect(signInLabel({ state: "on", caseId: null })).toBe("Can sign in");
    expect(signInLabel({ state: "off", caseId: null })).toBe("Sign-in off");
    expect(signInLabel({ state: "review", caseId: "PR-2026-000001" })).toBe("Compliance review PR-2026-000001");
    expect(signInLabel({ state: "none", caseId: null })).toBe("No sign-in");
  });

  it("offers Restore sign-in only when the record is active and sign-in is simply off", () => {
    expect(canRestoreSignIn(person("active", "off"))).toBe(true);
    expect(canRestoreSignIn(person("active", "on"))).toBe(false);
    // Decided in Access Reviews.
    expect(canRestoreSignIn(person("active", "review"))).toBe(false);
    // Comes back through Change status, which restores sign-in with it.
    expect(canRestoreSignIn(person("inactive", "off"))).toBe(false);
    expect(canRestoreSignIn(person("active", "none"))).toBe(false);
  });
});

describe("isIfsc", () => {
  it("accepts 4 letters, a zero and 6 letters or digits, in any case", () => {
    expect(isIfsc("HDFC0001234")).toBe(true);
    expect(isIfsc(" sbin0000abc ")).toBe(true);
    expect(isIfsc("HDFC1001234")).toBe(false);
    expect(isIfsc("HDFC000123")).toBe(false);
    expect(isIfsc("")).toBe(false);
  });
});

describe("latestPhoto", () => {
  const doc = (category: string, mimeType: string, createdAt: string) => ({ category, mimeType, createdAt });
  it("picks the newest passport photo that is an image", () => {
    const items = [doc("photo", "image/png", "2026-01-01"), doc("identity", "image/jpeg", "2026-06-01"), doc("photo", "image/jpeg", "2026-03-01"), doc("photo", "application/pdf", "2026-05-01")];
    expect(latestPhoto(items)).toEqual(items[2]);
    expect(latestPhoto([doc("other", "image/png", "2026-01-01")])).toBeNull();
  });
});
