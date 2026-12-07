// Pages opened from the menu stayed invisible until a reload (2026-12-07):
// the motion exit-then-enter transition (AnimatePresence mode="wait") often
// never finished after a Next.js page change and left the new page at
// opacity 0. The page change must not depend on a JavaScript animation.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./PageTransition.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../app/globals.css", import.meta.url)), "utf8");

describe("PageTransition", () => {
  it("never waits for the old page to animate out", () => {
    expect(source).not.toMatch(/AnimatePresence/);
    expect(source).not.toMatch(/motion\/react|framer-motion/);
  });

  it("uses a CSS fade that ends fully visible", () => {
    expect(source).toMatch(/pr-page-enter/);
    const keyframes = css.match(/@keyframes pr-page-enter\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(keyframes).toMatch(/to\s*\{[^}]*opacity:\s*1/);
    // Only the start is hidden; "both"/"backwards" would be fine, "forwards" alone is not needed.
    expect(css).toMatch(/\.pr-page-enter\s*\{[^}]*animation:\s*pr-page-enter/);
  });
});
