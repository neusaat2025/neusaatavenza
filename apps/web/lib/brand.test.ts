import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POWERED_BY, VENDOR_NAME } from "./brand";

describe("Neusaat credit", () => {
  it("is spelled the one way", () => {
    expect(VENDOR_NAME).toBe("Neusaat Technologies");
    expect(POWERED_BY).toBe("Powered by Neusaat Technologies");
  });

  // Where it sits: under the menus and on the sign-in page — never in a header,
  // which belongs to the client's own brand. A refactor of any of these files
  // should not be able to drop it without a test noticing.
  it.each([
    "components/layout/Sidebar.tsx",
    "components/layout/MobileNav.tsx",
    "components/layout/AppHeader.tsx",
    "app/(auth)/login/page.tsx",
  ])("is shown by %s", (file) => {
    expect(readFileSync(file, "utf8")).toContain("<PoweredBy");
  });

  it("is plain text, not a link", () => {
    const source = readFileSync("components/layout/PoweredBy.tsx", "utf8");
    expect(source).not.toMatch(/<a\b|<Link\b|href=/);
  });
});
