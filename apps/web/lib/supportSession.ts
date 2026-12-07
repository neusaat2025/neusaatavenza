/**
 * A platform admin's "Neusaat Support" session inside a company (API:
 * POST /platform/tenants/:id/support-session). It lives in the browser tab that
 * opened it (sessionStorage), survives a reload, never renews and ends when its
 * one-hour token does. Other tabs keep their own sign-in.
 */
export interface SupportSession {
  token: string;
  expiresAt: string;
  tenantName: string;
  /** The signed-in user (Neusaat Support), kept here because a support tab never writes the shared sign-in store. */
  user?: unknown;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = "pr_support";

function tabStorage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** True for the whole life of a support tab, even after its token expired. */
export function isSupportTab(store: Store | null = tabStorage()): boolean {
  return !!store?.getItem(KEY);
}

export function readSupportSession(store: Store | null = tabStorage(), now = Date.now()): SupportSession | null {
  const raw = store?.getItem(KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as SupportSession;
    if (!s.token || !s.expiresAt || Date.parse(s.expiresAt) <= now) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSupportSession(s: SupportSession, store: Store | null = tabStorage()): void {
  store?.setItem(KEY, JSON.stringify(s));
}

export function clearSupportSession(store: Store | null = tabStorage()): void {
  store?.removeItem(KEY);
}

/** Where the console sends the new tab. The token travels in the fragment, which browsers never send to a server. */
export function supportHandoffUrl(s: SupportSession): string {
  const p = new URLSearchParams({ token: s.token, expires: s.expiresAt, company: s.tenantName });
  return `/support-session#${p.toString()}`;
}

export function parseSupportHandoff(hash: string): SupportSession | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const token = p.get("token"), expiresAt = p.get("expires"), tenantName = p.get("company");
  return token && expiresAt && tenantName ? { token, expiresAt, tenantName } : null;
}
