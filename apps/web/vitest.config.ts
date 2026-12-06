import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Unit tests for the web app's pure logic.
 *
 * Deliberately narrow: this is for the functions that decide something — how a
 * pasted spreadsheet column is read, which fields a reviewer sees, what a
 * subtotal comes to — not for rendering components. The app already has
 * Playwright for behaviour in a real browser, and the two are kept apart on
 * purpose:
 *
 *  - Playwright owns `e2e/` and matches `*.spec.ts`.
 *  - Vitest owns everything else and matches `*.test.ts`.
 *
 * Different suffixes *and* an explicit exclude, because relying on the suffix
 * alone would mean one carelessly-named file silently handing a Playwright test
 * to a runner with no browser — which fails in a way that reads as the test
 * being broken rather than the config being wrong.
 */
export default defineConfig({
  resolve: {
    alias: {
      // Mirrors the `@/*` path in tsconfig. Without it every import resolves
      // against node_modules and nothing under test can be found.
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
  test: {
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["node_modules/**", ".next/**", "e2e/**"],
  },
});
