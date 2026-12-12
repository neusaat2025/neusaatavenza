// HR test 2026-12-11: the payroll page warned about the built-in tax slabs for
// every company, even ones with their tax settings in place. It warns only
// when the server says the company has no tax settings yet.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(join(__dirname, "../../app/(app)/people/payroll/page.tsx"), "utf8");

describe("payroll page: tax slab warning", () => {
  it("is shown only when tax is not set up", () => {
    const at = page.indexOf("2025-26 new-regime slabs");
    expect(at).toBeGreaterThan(0);
    expect(page.slice(Math.max(0, at - 300), at)).toMatch(/taxSetUp === false/);
  });
});
