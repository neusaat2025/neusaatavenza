/**
 * Low-level fetch client with:
 *  - Bearer-token injection from authStore (in-memory)
 *  - Single retry on 401 via /auth/refresh
 *  - Typed ApiError on every failure
 */
import { useAuthStore, type AuthUser } from "@/stores/authStore";
import { isSupportTab, readSupportSession } from "@/lib/supportSession";

function resolveBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL ?? process.env.NEXT_PUBLIC_API_BASE;
  if (configured) return configured;
  // In production the API URL must be supplied at build time. Falling back to
  // localhost would silently break every request, so surface the misconfig loudly.
  if (process.env.NODE_ENV === "production") {
    console.error(
      "[config] NEXT_PUBLIC_API_URL is not set. API requests will fail. " +
        "Set it as a build arg before building the production image.",
    );
  }
  return "http://localhost:4000/api/v1";
}

/** Resolved API base URL (e.g. https://api.example.com/api/v1). */
export const API_BASE_URL = resolveBaseUrl();
const BASE_URL = API_BASE_URL;

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status?: number,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface ApiOpts {
  submissionKey?: string;
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  signal?: AbortSignal;
  /** Internal flag: prevents recursion on the retry path. */
  _retried?: boolean;
}

function buildUrl(path: string, query?: ApiOpts["query"]): string {
  const url = new URL(`${BASE_URL}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/**
 * In-flight refresh, shared by every caller.
 *
 * The access token is deliberately not persisted, so on a tab reload it is
 * null and *every* query 401s at the same moment — the app shell alone fires
 * five. Without this guard each one issued its own `POST /auth/refresh`, and
 * that route is capped at 10/minute: two reloads exhausted the budget, the
 * refresh 429'd, the session was cleared, and the user was bounced to /login.
 * That is the "log in, reload, back to login" loop.
 *
 * Refresh tokens also rotate on every use, so concurrent refreshes race to
 * invalidate each other's token and can trip the reuse detection that revokes
 * the whole family.
 */
let refreshInFlight: Promise<string | null> | null = null;
/** Set when a renewal was refused because the company is suspended or its plan ended. */
let companyInactive = false;
const signInPage = () => (companyInactive ? "/login?inactive=1" : "/login");

async function requestRefresh(): Promise<string | null> {
  // A Neusaat Support session never renews; it ends with its one-hour token.
  if (isSupportTab()) return null;
  try {
    const res = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    if (!res.ok) {
      // The company was suspended or its plan ended: a reload cannot renew the
      // session, and the sign-in page should say why rather than nothing.
      if (res.status === 403 && typeof window !== "undefined") {
        const denial = (await res.json().catch(() => null)) as { code?: string } | null;
        if (denial?.code === "TENANT_INACTIVE") {
          // The caller then sends the browser to sign-in too; signInPage() keeps the reason.
          companyInactive = true;
          useAuthStore.getState().clear();
          if (!window.location.pathname.startsWith("/login")) window.location.href = signInPage();
        }
      }
      return null;
    }
    const data = (await res.json()) as { accessToken?: string };
    if (!data.accessToken) return null;
    const state = useAuthStore.getState();
    if (state.user) state.setSession(state.user, data.accessToken);
    return data.accessToken;
  } catch {
    return null;
  }
}

export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = requestRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** Routes that must never wait on, or trigger, a token refresh. */
function isAuthRoute(path: string): boolean {
  return path === "/auth/login" || path === "/auth/refresh" || path === "/auth/branding" || path === "/auth/forgot-password" || path === "/auth/reset-password";
}

/**
 * Restore the access token before the first request rather than after a wave
 * of 401s. On a reload the persisted store rehydrates `user` but never the
 * token, so this is the normal path, not an edge case — going through 401s
 * would cost every request an extra round trip and put load on a route capped
 * at 10/minute.
 */
/**
 * Exported so the XHR-based upload can use the same token the fetch client
 * does — including its refresh-on-expiry behaviour. An upload that minted its
 * own header would drift from the rest of the client.
 */
export async function ensureAccessToken(path: string): Promise<string | null> {
  const state = useAuthStore.getState();
  if (state.accessToken) return state.accessToken;
  // A support tab after a reload: its token and user are in sessionStorage.
  const support = readSupportSession();
  if (support?.user) {
    state.setSession(support.user as AuthUser, support.token);
    return support.token;
  }
  if (!state.user || isAuthRoute(path)) return null;
  return refreshAccessToken();
}

/** `contactName` → `Contact name`. */
function fieldLabel(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim();
  if (!spaced) return key;
  return spaced[0]!.toUpperCase() + spaced.slice(1).toLowerCase();
}

/**
 * The server's own explanation of a failure, if it sent one we can render.
 *
 * Two shapes come back from the API and the previous code handled neither well:
 *
 *   * **A business rule** — `{ error: "not_empty", message: "Reassign child
 *     units and members first." }`. The old code read `error` *before*
 *     `message`, so the user was shown the machine code `not_empty` rather than
 *     the sentence written for them.
 *   * **A Zod rejection** — `{ error: { formErrors, fieldErrors } }`. That is an
 *     object, not a string, so it failed the `typeof === "string"` test and fell
 *     through to `res.statusText`. Every validation failure therefore surfaced
 *     as a bare "Request failed" naming no field — which is what the tester hit
 *     saving a doctor.
 *
 * Mirrors `ApiFailure._message` in the mobile client, which had the same defect.
 */
export function explainApiError(details: unknown): string | undefined {
  if (!details || typeof details !== "object") return undefined;
  const body = details as Record<string, unknown>;

  // Human sentence first: `message` is written for a person, `error` is a code.
  if (typeof body.message === "string" && body.message.trim()) return body.message;
  if (typeof body.error === "string" && body.error.trim()) return body.error;

  const zod = body.error;
  if (!zod || typeof zod !== "object") return undefined;
  const flat = zod as { formErrors?: unknown; fieldErrors?: unknown };

  const parts: string[] = [];
  if (flat.fieldErrors && typeof flat.fieldErrors === "object") {
    for (const [field, issues] of Object.entries(flat.fieldErrors as Record<string, unknown>)) {
      if (!Array.isArray(issues) || issues.length === 0) continue;
      const first = String(issues[0] ?? "").trim();
      if (!first) continue;
      parts.push(`${fieldLabel(field)}: ${first}`);
      // Two named fields is enough to act on; a wall of text is not.
      if (parts.length >= 2) break;
    }
  }
  if (parts.length === 0 && Array.isArray(flat.formErrors) && flat.formErrors.length > 0) {
    const first = String(flat.formErrors[0] ?? "").trim();
    if (first) parts.push(first);
  }

  return parts.length > 0 ? parts.join(". ") : undefined;
}

export async function api<T = unknown>(path: string, opts: ApiOpts = {}): Promise<T> {
  if (opts.method && opts.method !== "GET") opts.submissionKey ??= crypto.randomUUID();
  const { method = "GET", body, query, signal, _retried } = opts;
  const token = await ensureAccessToken(path);

  const headers: Record<string, string> = { Accept: "application/json", "x-client-approval-version": "1" };
  if (opts.submissionKey) headers["idempotency-key"] = opts.submissionKey;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token && token !== "demo-token") headers["Authorization"] = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers,
      credentials: "include",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new ApiError("network_error", (err as Error).message);
  }

  if (res.status === 401 && !_retried && !isAuthRoute(path)) {
    const fresh = await refreshAccessToken();
    if (fresh) return api<T>(path, { ...opts, _retried: true });
    // Refresh failed — clear session
    if (typeof window !== "undefined" && isSupportTab()) {
      useAuthStore.getState().clear();
      if (!window.location.pathname.startsWith("/support-ended")) window.location.href = "/support-ended";
      throw new ApiError("unauthorized", "Support session ended", 401);
    }
    if (typeof window !== "undefined") {
      useAuthStore.getState().clear();
      if (!window.location.pathname.startsWith("/login")) {
        window.location.href = signInPage();
      }
    }
    throw new ApiError("unauthorized", "Session expired", 401);
  }

  if (!res.ok) {
    let details: unknown;
    try { details = await res.json(); } catch { /* ignore */ }
    const denial = details as { code?: string; error?: string } | undefined;
    if (res.status === 423 && (denial?.code === "COMPLIANCE_RESTRICTED" || denial?.error === "COMPLIANCE_RESTRICTED")) {
      const state = useAuthStore.getState();
      if (state.user && state.accessToken) {
        state.setSession({ ...state.user, effectiveAccess: "restricted", complianceStatus: "UNDER_REVIEW" }, state.accessToken);
      }
      if (typeof window !== "undefined" && window.location.pathname !== "/access-status") {
        window.location.href = "/access-status";
      }
    }
    // The organisation was suspended or its subscription ended while signed in:
    // end the session and say why on the sign-in page.
    if (res.status === 403 && denial?.code === "TENANT_INACTIVE" && !isAuthRoute(path) && typeof window !== "undefined") {
      useAuthStore.getState().clear();
      if (!window.location.pathname.startsWith("/login")) window.location.href = "/login?inactive=1";
    }
    const msg = explainApiError(details) ?? res.statusText ?? "Request failed";
    throw new ApiError(`http_${res.status}`, msg, res.status, details);
  }

  if (typeof window !== 'undefined' && method !== 'GET' && !isAuthRoute(path) && useAuthStore.getState().user?.roleDashboardEnabled) {
    window.dispatchEvent(new Event('avenza:accepted-mutation'));
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Upload a FormData payload (multipart). Does NOT JSON-encode — lets the browser set Content-Type with boundary. */
export async function apiForm<T = unknown>(path: string, formData: FormData, method: "POST" | "PUT" | "PATCH" = "POST"): Promise<T> {
  // Same bootstrap as api(): after a reload the token is gone until refreshed.
  const token = await ensureAccessToken(path);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token && token !== "demo-token") headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(buildUrl(path), { method, headers, credentials: "include", body: formData });

  if (!res.ok) {
    let details: unknown;
    try { details = await res.json(); } catch { /* ignore */ }
    // The message first: HR routes send a code in `error` and the words in `message`.
    const serverMsg =
      (details as Record<string, unknown> | null)?.message ??
      (details as Record<string, unknown> | null)?.error;
    const msg = typeof serverMsg === "string" ? serverMsg : (res.statusText || "Upload failed");
    throw new ApiError(`http_${res.status}`, msg, res.status, details);
  }
  return (await res.json()) as T;
}

/**
 * Fetch a binary resource (a file served through an auth-gated API route,
 * e.g. course material or a receipt image) as a Blob, with the same bearer
 * auth as api()/apiForm(). A plain <a href>/<img src> can't be used for
 * these routes — the browser wouldn't attach the Authorization header.
 */
export async function apiBlob(path: string, opts: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<Blob> {
  const token = await ensureAccessToken(path);
  const headers: Record<string, string> = {};
  if (token && token !== "demo-token") headers["Authorization"] = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(buildUrl(path), {
    method: opts.method ?? "GET", headers, credentials: "include", body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  if (!res.ok) {
    let details: unknown;
    try { details = await res.json(); } catch { /* ignore */ }
    // `message` first: routes send `{ error: "file_unavailable", message:
    // "Could not load this asset right now." }`, and preferring `error` put
    // the machine slug in front of the human sentence written for exactly
    // this situation.
    const serverMsg =
      (details as Record<string, unknown> | null)?.message ??
      (details as Record<string, unknown> | null)?.error;
    const msg = typeof serverMsg === "string" ? serverMsg : (res.statusText || "Failed to load file");
    throw new ApiError(`http_${res.status}`, msg, res.status, details);
  }
  return res.blob();
}
