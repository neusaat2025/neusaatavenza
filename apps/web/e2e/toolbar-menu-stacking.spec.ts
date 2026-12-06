import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A filter menu opened from a `.pr-toolbar` must paint above the table's
 * sticky header.
 *
 * Reported on Doctors: opening "All tiers" showed "All tiers", a blank row,
 * "Tier B", "Tier C" — "Tier A" was missing. It was rendering; the sticky
 * table header was painting an opaque band across the menu and covering it.
 *
 * The cause is a stacking context, not a z-index that is merely too low.
 * `.pr-toolbar` sets `backdrop-filter`, which makes it a stacking context, so
 * the menu's `z-50` only ordered it inside the toolbar. The toolbar itself then
 * competed at `z-index: auto` against `.pr-table-sticky-header th` at 12, and
 * lost. Raising the menu's z-index could never have fixed it — the fix has to
 * raise the toolbar.
 *
 * This runs against the real declarations in globals.css, in a page built to
 * mirror the Doctors layout, so it needs no dev server or login. It asserts
 * what the browser actually paints via elementFromPoint rather than trusting
 * the z-index numbers.
 */

const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");

/** Pull one rule's body out of globals.css so the test uses the real values. */
function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`${selector} not found in globals.css`);
  return css.slice(at, css.indexOf("}", at) + 1);
}

/** The Doctors layout in miniature: toolbar with an open menu, table below. */
function page(): string {
  return `<!doctype html>
<style>
  :root {
    --pr-surface: #fff; --pr-surface-raised: #f6f7f9; --pr-border: #e3e6ea;
    --pr-radius-lg: 12px; --pr-radius-sm: 8px; --pr-shadow-lg: 0 8px 24px rgba(0,0,0,.18);
  }
  body { margin: 0; font: 14px system-ui; }
  ${rule(".pr-toolbar")}
  ${rule(".pr-table-sticky-header th")}
  .menu {
    position: absolute; z-index: 50; top: 100%; left: 0; width: 160px;
    background: var(--pr-surface); border: 1px solid var(--pr-border);
  }
  .menu li { list-style: none; height: 38px; line-height: 38px; padding: 0 12px; margin: 0; }
  .scroll { max-height: 300px; overflow: auto; }
  table { width: 100%; border-collapse: collapse; }
  td, th { height: 38px; text-align: left; padding: 0 12px; }
</style>
<div class="pr-toolbar">
  <div style="position: relative">
    <button>All tiers</button>
    <ul class="menu">
      <li id="opt-all">All tiers</li>
      <li id="opt-a">Tier A</li>
      <li id="opt-b">Tier B</li>
      <li id="opt-c">Tier C</li>
    </ul>
  </div>
</div>
<div class="scroll">
  <table>
    <thead class="pr-table-sticky-header"><tr><th>Doctor</th><th>Specialty</th></tr></thead>
    <tbody>${"<tr><td>Dr. Someone</td><td>Cardio</td></tr>".repeat(20)}</tbody>
  </table>
</div>`;
}

test.describe("toolbar filter menus paint above the sticky table header", () => {
  test("every option in an open menu is the topmost element at its own position", async ({ page: browserPage }) => {
    await browserPage.setContent(page());

    for (const id of ["opt-all", "opt-a", "opt-b", "opt-c"]) {
      const covering = await browserPage.evaluate((optionId) => {
        const li = document.getElementById(optionId)!;
        const box = li.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        // The option itself, or something inside it, means nothing covers it.
        return li.contains(hit) ? null : (hit?.tagName ?? "nothing").toLowerCase();
      }, id);

      expect(
        covering,
        `"${id}" is covered by <${covering}>. A sticky table header painting over ` +
          `the menu is what hid "Tier A" on Doctors — the toolbar must out-rank it.`,
      ).toBeNull();
    }
  });

  test("the toolbar out-ranks the sticky header, since the menu inside it cannot", async () => {
    const toolbar = rule(".pr-toolbar");
    const header = rule(".pr-table-sticky-header th");

    // The solid toolbar no longer needs glass blur. Its positioned z-index
    // still creates a stacking context that must outrank the table header.
    expect(toolbar).toContain("position: relative");

    const toolbarZ = Number(/z-index:\s*(\d+)/.exec(toolbar)?.[1] ?? "0");
    const headerZ = Number(/z-index:\s*(\d+)/.exec(header)?.[1] ?? "0");

    expect(toolbarZ).toBeGreaterThan(headerZ);
    // Positioned, or z-index is ignored entirely and the number above is a lie.
    expect(toolbar).toMatch(/position:\s*(relative|sticky|absolute|fixed)/);
  });
});
