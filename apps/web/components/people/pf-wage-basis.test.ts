// PF under the Code on Social Security is each company's choice (2026-12-12):
// the Settings tab offers it, shows each person's PF before and after before
// saving, and the salary components page lets HR mark which earnings are wages.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const settings = readFileSync(join(__dirname, "payroll-settings.tsx"), "utf8");
const components = readFileSync(join(__dirname, "../../app/(app)/people/salary-components/page.tsx"), "utf8");
const client = readFileSync(join(__dirname, "../../lib/payroll.ts"), "utf8");

describe("PF wages under the Code", () => {
  it("lets the company choose basic or wages under the Code, saved with the PF rates", () => {
    expect(settings).toMatch(/setPf\(\{ wageBasis: "basic" \}\)/);
    expect(settings).toMatch(/setPf\(\{ wageBasis: "code" \}\)/);
    expect(settings).toContain("pf: form.pf");
  });

  it("shows each person's PF before and after, only when the basis changes", () => {
    expect(client).toContain("/hr-payroll/settings/pf-preview");
    expect(settings).toMatch(/form\.pf\.wageBasis !== \(saved\.pf\.wageBasis \?\? "basic"\)/);
    expect(settings).toContain("<PfPreview");
    expect(settings).toContain("preview.problems");
  });

  it("lets HR mark an earning as wages, not wages, or by its code", () => {
    expect(components).toMatch(/codeWages: form\.codeWages === "" \? null : form\.codeWages === "true"/);
    expect(components).toContain("c.countsAsWages");
  });
});
