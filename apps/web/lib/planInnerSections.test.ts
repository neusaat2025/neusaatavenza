import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A feature outside the company's plan must not appear inside other screens
// either (Core has no Samples, RCPA, e-Detailing or Orders). The menu is gated
// by /rbac/effective; these inner sections must ask the same permission.
const guards: Record<string, string[]> = {
  "app/(app)/tour-plan/page.tsx": ["can(\"samples\"", "can(\"detailing\""],
  "app/(app)/visits/[id]/page.tsx": ["can(\"samples\""],
  "components/visits/VisitDrawer.tsx": ["can(\"samples\""],
  "components/dcr/DCRDrawer.tsx": ["can(\"samples\"", "can(\"rcpa\"", "can(\"detailing\"", "can(\"orders\""],
  "app/(app)/daily-plan/page.tsx": ["can(\"samples\""],
};

describe("inner sections follow the company's plan", () => {
  for (const [file, checks] of Object.entries(guards)) {
    it(`${file} checks the plan before showing Pro sections`, () => {
      const source = readFileSync(join(__dirname, "..", file), "utf8");
      for (const check of checks) expect(source, `${file} is missing ${check}`).toContain(check);
    });
  }

  it("the visit form hint does not promise samples on every plan", () => {
    for (const file of ["app/(app)/visits/new/page.tsx", "app/(app)/visits/[id]/edit/page.tsx"]) {
      expect(readFileSync(join(__dirname, "..", file), "utf8")).not.toContain("sample plan");
    }
  });

  it("the tour plan e-detailing button has no stray character", () => {
    expect(readFileSync(join(__dirname, "..", "app/(app)/tour-plan/page.tsx"), "utf8")).not.toContain("Plan e-detailing ?");
  });
});
