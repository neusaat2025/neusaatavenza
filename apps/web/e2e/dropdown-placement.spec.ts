import { expect, test } from "@playwright/test";
import { panelHeightFor, placeDropdown } from "../lib/dropdownPosition";

/**
 * A portalled dropdown must stay inside the viewport.
 *
 * Reported on "Add org unit → Parent (Region)": the options list opened below
 * an input sitting near the bottom of a tall modal and ran off the screen, so
 * the options were rendered and unreachable. The panel is `position: fixed`, so
 * it is placed against the viewport — nothing scrolls it back into view, and
 * whatever lands past the edge is simply gone.
 *
 * The same picker is copy-pasted into Territories, so both pages had it.
 *
 * These run the real placement, with the viewport passed in so no browser is
 * needed.
 */

const viewport = { width: 1900, height: 875 };

/**
 * The reported case: the parent input sits low inside a tall modal, with more
 * options than fit beneath it. Under the old code the panel was pinned at
 * `bottom + 4` with a fixed 220px height, putting its lower half past the
 * viewport edge where nothing could reach it.
 */
const lowTrigger = { top: 700, bottom: 740, left: 660, width: 576 };

test.describe("a dropdown near the bottom of the viewport", () => {
  test("does not extend past the bottom edge", () => {
    const place = placeDropdown(lowTrigger, panelHeightFor(12), viewport);
    expect(place.top + place.maxHeight).toBeLessThanOrEqual(viewport.height);

    // What the old code produced, for contrast: 740 + 4 + 220 = 964, well past
    // an 875px viewport.
    expect(lowTrigger.bottom + 4 + 220).toBeGreaterThan(viewport.height);
  });

  test("flips above the input, since that is where the room is", () => {
    const place = placeDropdown(lowTrigger, panelHeightFor(12), viewport);
    expect(place.flipped).toBe(true);
    // Above the trigger, not overlapping it.
    expect(place.top + place.maxHeight).toBeLessThanOrEqual(lowTrigger.top);
  });

  test("and still starts on screen", () => {
    // A flip that puts `top` negative trades one unreachable end for the other.
    const place = placeDropdown(lowTrigger, panelHeightFor(40), viewport);
    expect(place.top).toBeGreaterThanOrEqual(0);
  });
});

test.describe("a dropdown with room below is left alone", () => {
  const highTrigger = { top: 120, bottom: 160, left: 660, width: 576 };

  test("opens downward", () => {
    const place = placeDropdown(highTrigger, panelHeightFor(12), viewport);
    expect(place.flipped).toBe(false);
    expect(place.top).toBeGreaterThanOrEqual(highTrigger.bottom);
  });

  test("a short list does not jump upward just because 220px would not fit", () => {
    // The flip test used to compare against the 220px maximum rather than the
    // panel's own height, so a three-item list flipped whenever there was less
    // than 220px below it — despite fitting comfortably.
    const trigger = { top: 600, bottom: 640, left: 660, width: 576 };
    const place = placeDropdown(trigger, panelHeightFor(3), viewport);

    expect(place.flipped).toBe(false);
    expect(place.top + place.maxHeight).toBeLessThanOrEqual(viewport.height);
  });
});

test.describe("the panel is capped to the space it has", () => {
  test("a long list scrolls internally rather than overflowing", () => {
    const trigger = { top: 450, bottom: 490, left: 660, width: 576 };
    const place = placeDropdown(trigger, panelHeightFor(50), viewport);

    expect(place.maxHeight).toBeLessThanOrEqual(220);
    expect(place.top + place.maxHeight).toBeLessThanOrEqual(viewport.height);
  });

  test("a short list is not padded out to the maximum", () => {
    const trigger = { top: 120, bottom: 160, left: 660, width: 576 };
    const place = placeDropdown(trigger, panelHeightFor(2), viewport);
    expect(place.maxHeight).toBeLessThan(220);
  });
});

test.describe("horizontal placement", () => {
  test("a trigger near the right edge does not push the panel off the side", () => {
    const trigger = { top: 200, bottom: 240, left: 1700, width: 400 };
    const place = placeDropdown(trigger, panelHeightFor(5), viewport);
    expect(place.left + place.width).toBeLessThanOrEqual(viewport.width);
    expect(place.left).toBeGreaterThanOrEqual(0);
  });

  test("an ordinary trigger keeps its own left edge, so the panel lines up", () => {
    const trigger = { top: 200, bottom: 240, left: 660, width: 576 };
    expect(placeDropdown(trigger, panelHeightFor(5), viewport).left).toBe(660);
  });
});

test("both copies of the picker go through this placement", async () => {
  // The picker is duplicated across Org and Territories, which is how one bug
  // became two. If a third copy appears, it should use this too.
  const { readFileSync } = await import("node:fs");
  for (const page of ["app/(app)/org/page.tsx", "app/(app)/territories/page.tsx"]) {
    const source = readFileSync(page, "utf8");
    expect(source, `${page} positions its dropdown by hand`).toContain("placeDropdown(rect");
    expect(source, `${page} still hardcodes a panel height`).not.toContain("maxHeight: 220,");
  }
});
