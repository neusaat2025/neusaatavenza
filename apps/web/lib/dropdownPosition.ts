/**
 * Where to put a portalled dropdown panel so it stays on screen.
 *
 * The parent pickers on Org and Territories placed their panel at
 * `rect.bottom + 4` with a fixed 220px height and no check for available space.
 * Inside a tall modal the input sits low in the viewport, so the panel opened
 * below it and ran off the bottom of the screen — the options were rendered,
 * on top, and simply unreachable. Reported on "Add org unit → Parent (Region)".
 *
 * A panel is positioned with `position: fixed`, so it is placed against the
 * viewport, not the page: there is no scroll container to rescue it, and any
 * part that lands past the edge is gone.
 *
 * The rule is the usual one for menus: open downward when there is room,
 * otherwise flip above the input, and in both cases cap the height to the space
 * actually there so the panel scrolls internally instead of overflowing.
 */

/** Gap between the input and the panel. */
const GAP = 4;

/** Breathing room kept between the panel and the viewport edge. */
const MARGIN = 8;

/**
 * Below this a panel is too short to be worth showing, so it is better to
 * overflow slightly than to render a two-row slit. Only reachable when the
 * input nearly fills the viewport.
 */
const MIN_HEIGHT = 96;

export interface DropdownPlacement {
  top: number;
  left: number;
  width: number;
  /** Cap for the panel, so a long list scrolls rather than overflowing. */
  maxHeight: number;
  /** True when the panel was flipped above the input. */
  flipped: boolean;
}

/** Roughly one option row: `px-3 py-2.5 text-sm` plus its border. */
const ROW_HEIGHT = 42;

/** The tallest a panel is allowed to get before it scrolls internally. */
const MAX_HEIGHT = 220;

/**
 * How tall a panel with [rowCount] rows wants to be.
 *
 * An estimate, and only used to decide whether the panel needs flipping — a
 * few pixels out changes nothing. Without it the flip test compares against the
 * 220px maximum, so a three-item list would jump above the input whenever there
 * was less than 220px below it, despite fitting comfortably.
 */
export function panelHeightFor(rowCount: number): number {
  return Math.min(MAX_HEIGHT, Math.max(ROW_HEIGHT, rowCount * ROW_HEIGHT + 8));
}

/** Just the parts of a DOMRect this needs, so a test can hand it a plain object. */
export interface TriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

/**
 * @param rect      the trigger's `getBoundingClientRect()`
 * @param preferred the height the panel would like, when there is room for it
 * @param viewport  overridable so the placement can be checked without a browser
 */
export function placeDropdown(
  rect: TriggerRect,
  preferred = MAX_HEIGHT,
  viewport?: { width: number; height: number },
): DropdownPlacement {
  const viewportHeight = viewport?.height ?? (typeof window === "undefined" ? 0 : window.innerHeight);
  const viewportWidth = viewport?.width ?? (typeof window === "undefined" ? 0 : window.innerWidth);

  const spaceBelow = viewportHeight - rect.bottom - GAP - MARGIN;
  const spaceAbove = rect.top - GAP - MARGIN;

  // Flip only when below genuinely cannot fit the panel *and* above is the
  // roomier side. Flipping toward an equally cramped side just moves the
  // problem, and a menu that jumps upward for no visible reason is worse than
  // one that is slightly short.
  const flipped = spaceBelow < preferred && spaceAbove > spaceBelow;
  const available = flipped ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(MIN_HEIGHT, Math.min(preferred, available));

  // Horizontal clamp too: a trigger near the right edge on a narrow window
  // would otherwise push a full-width panel off the side.
  const left = Math.max(
    MARGIN,
    Math.min(rect.left, Math.max(MARGIN, viewportWidth - rect.width - MARGIN)),
  );

  return {
    top: flipped ? Math.max(MARGIN, rect.top - GAP - maxHeight) : rect.bottom + GAP,
    left,
    width: rect.width,
    maxHeight,
    flipped,
  };
}
