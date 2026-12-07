import { NextResponse, type NextRequest } from "next/server";

/**
 * Auth routing gate for the dashboard. Requires the `pr_sess` cookie — a
 * credential-free session hint written alongside the token on `setSession()`,
 * living as long as the refresh token. JWT verification happens on the API;
 * this is a routing gate only.
 *
 * It deliberately does NOT gate on `pr_at`. That cookie mirrors the 15-minute
 * access token, so gating on it meant reloading a tab after 15 minutes
 * redirected to /login despite a refresh token still valid for days. Because
 * middleware runs server-side before any client JS, the silent-refresh path in
 * apiClient never got the chance to restore the session.
 *
 * A stale hint is harmless: the page loads, the first API call 401s, and
 * apiClient either refreshes successfully or clears the session and redirects.
 *
 * The matcher below runs on everything except Next internals and static files,
 * so new authenticated pages are protected automatically without having to be
 * added to an allow-list.
 */

// Public route prefixes that must remain reachable without a session.
// /platform has its own client-side session (see app/platform/layout.tsx), separate from tenant users.
const PUBLIC_PREFIXES = ["/login", "/setup", "/welcome", "/doctor", "/platform", "/reset-password", "/forgot-password", "/careers", "/support-session", "/support-ended"];

function isPublic(pathname: string): boolean {
  if (pathname === "/") return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (isPublic(pathname)) return NextResponse.next();

  // `pr_at` is still accepted so sessions established before this change keep
  // working until their next login.
  const hasSession =
    !!req.cookies.get("pr_sess")?.value || !!req.cookies.get("pr_at")?.value;
  if (!hasSession) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Run on all paths except API routes, Next internals, and files with an
  // extension (static assets like images, fonts, manifest).
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.[\\w]+$).*)"],
};

