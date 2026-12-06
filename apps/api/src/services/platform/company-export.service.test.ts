import { describe, expect, it, vi } from "vitest";

vi.mock("../../db.js", () => ({ prisma: {} }));
const { csvCell, EXPORT_SECRET_COLUMN, EXPORT_SKIPPED_TABLES } = await import("./company-export.service.js");

describe("company export cells and exclusions", () => {
  it("writes plain CSV cells, quoting only when needed", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell("Asha Rao")).toBe("Asha Rao");
    expect(csvCell('Rao, "Asha"')).toBe('"Rao, ""Asha"""');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell(new Date("2026-12-05T10:00:00Z"))).toBe("2026-12-05T10:00:00.000Z");
    expect(csvCell(12n)).toBe("12");
    expect(csvCell(-4.5)).toBe("-4.5");
    expect(csvCell({ toFixed: () => "", toString: () => "12.50" })).toBe("12.50");
    expect(csvCell(["a", "b"])).toBe('"[""a"",""b""]"');
  });

  it("keeps text that starts like a formula from running in a spreadsheet", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+91 98450")).toBe("'+91 98450");
    expect(csvCell("@sum")).toBe("'@sum");
    expect(csvCell("-cmd")).toBe("'-cmd");
    expect(csvCell("-12")).toBe("-12");
  });

  it("leaves out sign-in secrets and replay bookkeeping", () => {
    for (const c of ["passwordHash", "tokenHash", "token", "secret", "leaseToken", "nonceHash", "apiKeyHash", "keyHash"]) expect(EXPORT_SECRET_COLUMN.test(c), c).toBe(true);
    for (const c of ["name", "email", "aadhaarEnc", "panLast4", "payloadHash", "evidenceHash", "faceHash"]) expect(EXPORT_SECRET_COLUMN.test(c), c).toBe(false);
    expect(EXPORT_SKIPPED_TABLES.has("RefreshToken")).toBe(true);
    expect(EXPORT_SKIPPED_TABLES.has("User")).toBe(false);
  });
});
