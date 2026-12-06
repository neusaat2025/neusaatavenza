import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webRoot = fileURLToPath(new URL("../../", import.meta.url));

function tsxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return extname(entry.name) === ".tsx" ? [path] : [];
  });
}

describe("SearchInput usage", () => {
  it("does not position Search icons over pr-input fields outside the shared component", () => {
    const manualOverlay = /<Search\b[\s\S]{0,500}?className=["'][^"']*\babsolute\b[^"']*["'][\s\S]{0,500}?<input\b[\s\S]{0,300}?\bpr-input\b/;
    const offenders = [...tsxFiles(join(webRoot, "app")), ...tsxFiles(join(webRoot, "components"))]
      .filter((path) => !path.endsWith(join("ui", "SearchInput.tsx")))
      .filter((path) => manualOverlay.test(readFileSync(path, "utf8")))
      .map((path) => relative(webRoot, path));

    expect(offenders).toEqual([]);
  });
});
