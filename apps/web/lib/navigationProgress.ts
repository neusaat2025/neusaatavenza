/**
 * Whether a link click is an in-app page change the top progress bar should
 * show.
 *
 * The bar starts on the click and only finishes when the pathname changes. So
 * any click that is *not* going to change the pathname leaves it stuck at 70 %
 * forever. That is exactly what every file download did: `downloadReport`,
 * the Excel exports and the booking copy all click a hidden
 * `<a href="blob:…" download>`, and `blob:` passed the old "doesn't start with
 * http" test.
 */
export function startsPageNavigation(
  link: { href: string; download?: boolean; target?: string | null },
  current: { href: string },
  click: { button: number; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean },
): boolean {
  // A file, not a page.
  if (link.download) return false;
  // New tab or window: this page stays where it is.
  if (link.target && link.target !== "_self") return false;
  if (click.button !== 0 || click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return false;

  let to: URL;
  let from: URL;
  try {
    from = new URL(current.href);
    to = new URL(link.href, from);
  } catch {
    return false;
  }
  // blob:, data:, mailto:, tel: — none of these load an app page.
  if (to.protocol !== "http:" && to.protocol !== "https:") return false;
  if (to.origin !== from.origin) return false;
  // Same path — a hash jump or a query-only change never changes the pathname,
  // which is the only thing that completes the bar.
  if (to.pathname === from.pathname) return false;
  return true;
}

/** Longest the bar may stay up if a navigation never lands (aborted, errored). */
export const NAVIGATION_PROGRESS_TIMEOUT_MS = 10_000;
