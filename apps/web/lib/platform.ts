/**
 * Client for the platform owner's console (`/api/v1/platform`).
 *
 * Deliberately separate from `apiClient.ts`: it has its own token (held in
 * sessionStorage, so closing the tab signs the owner out), no refresh flow, and
 * no knowledge of tenant sessions. A platform token is useless on tenant routes
 * and a tenant token is useless here.
 */
import { API_BASE_URL } from "./apiClient";

const TOKEN_KEY = "pf_token";
const ADMIN_KEY = "pf_admin";

export interface PlatformAdminInfo { id: string; email: string; name: string }

export class PlatformApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const platformSession = {
  token(): string | null {
    if (typeof window === "undefined") return null;
    return window.sessionStorage.getItem(TOKEN_KEY);
  },
  admin(): PlatformAdminInfo | null {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.sessionStorage.getItem(ADMIN_KEY);
      return raw ? (JSON.parse(raw) as PlatformAdminInfo) : null;
    } catch {
      return null;
    }
  },
  set(token: string, admin: PlatformAdminInfo) {
    window.sessionStorage.setItem(TOKEN_KEY, token);
    window.sessionStorage.setItem(ADMIN_KEY, JSON.stringify(admin));
  },
  clear() {
    window.sessionStorage.removeItem(TOKEN_KEY);
    window.sessionStorage.removeItem(ADMIN_KEY);
  },
};

/** POSTs to a console route that answers with a file, and saves it in the browser. */
export async function platformDownload(path: string, body: unknown, fallbackName: string): Promise<void> {
  const token = platformSession.token();
  const res = await fetch(`${API_BASE_URL.replace(/\/$/, "")}/platform${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new PlatformApiError(res.status, String(data?.code ?? data?.error ?? "ERROR"), String(data?.message ?? "Could not download."), data?.details);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export async function platformApi<T>(path: string, opts: { method?: string; body?: unknown; query?: Record<string, string | number | undefined> } = {}): Promise<T> {
  const url = new URL(`${API_BASE_URL.replace(/\/$/, "")}/platform${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const token = platformSession.token();
  const res = await fetch(url.toString(), {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/")) {
      platformSession.clear();
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/platform/login")) {
        window.location.assign("/platform/login");
      }
    }
    const code = (data && (data.code || (typeof data.error === "string" ? data.error : ""))) || "ERROR";
    const message = (data && data.message) || (res.status === 401 ? "Invalid credentials" : "Something went wrong. Please try again.");
    throw new PlatformApiError(res.status, String(code), String(message), data?.details);
  }
  return data as T;
}

/* ------------------------------------------------------------------ types */

export type TenantStatus = "trial" | "active" | "suspended" | "expired";
export type FeatureBadge = "in_plan" | "added" | "trial" | "removed" | "not_in_plan";

export interface TenantListItem {
  id: string; name: string; slug: string; status: TenantStatus;
  plan: { key: string; name: string } | null;
  activeUsers: number; maxUsers: number | null; minBillableUsers: number;
  validUntil: string | null; createdAt: string;
  /** Counted in the company's zone; 0 is the last paid day, below 0 has ended. */
  daysLeft: number | null;
}
export interface TenantList { total: number; page: number; pageSize: number; items: TenantListItem[] }

export interface BillingEstimate {
  activeUsers: number; freeUsers: number; usedBillable: number; billableUsers: number; atMinimum: boolean;
  rate: number; subtotal: number; gst: number; total: number;
}
export interface TenantDetail {
  tenant: {
    id: string; name: string; slug: string; status: TenantStatus; storedStatus: TenantStatus;
    plan: { id: string; key: string; name: string; listPrice: number } | null;
    minBillableUsers: number; maxUsers: number | null; freeWarehouseUsers: number; maxWageWorkers: number; ratePerUser: number | null;
    planStartsAt: string | null; validUntil: string | null; billingContact: string | null; gstin: string | null;
    createdAt: string; entitlementRevision: number;
    daysLeft: number | null;
  };
  usage: { activeUsers: number; totalUsers: number; doctors: number; visits30d: number; orders30d: number; warehouseUsers: number; wageWorkers: number };
  estimate: BillingEstimate;
  admins: Array<{ id: string; name: string; email: string; role: string }>;
  recentAudit: AuditRow[];
  /** Renewal reminders sent, newest first (services/platform/renewal-reminders.ts). */
  renewalNotices: Array<{ stage: string; validUntil: string; emailed: number; notified: number; createdAt: string }>;
}

export interface DescribedFeature {
  key: string; name: string; product: "sfa" | "hrms"; group: string; description: string;
  modules: string[]; dependsOn: string[]; mobile: boolean; wired: boolean;
  inPlan: boolean; effective: boolean; badge: FeatureBadge;
  override: { state: "on" | "off"; reason: string | null; expiresAt: string | null } | null;
}
export interface TenantFeatures { plan: string | null; features: DescribedFeature[]; problems: string[]; differences: number }

export interface PlanRow {
  id: string; key: string; name: string; listPrice: number; isActive: boolean; sortOrder: number;
  featureKeys: string[]; tenantCount: number;
}
export interface CatalogueFeature {
  key: string; name: string; product: "sfa" | "hrms"; group: string; description: string;
  modules: string[]; dependsOn: string[]; mobile: boolean; wired: boolean; tenantCount: number;
}
export interface AuditRow {
  id: string; adminId: string | null; tenantId: string | null; tenantName?: string | null; action: string; entity: string;
  entityId: string | null; before: unknown; after: unknown; reason: string | null; createdAt: string;
  admin?: { name: string; email: string } | null;
}
export interface AdminRow { id: string; email: string; name: string; isActive: boolean; lastLoginAt: string | null; createdAt: string }

export const BADGE_LABEL: Record<FeatureBadge, string> = {
  in_plan: "In plan", added: "Added", trial: "Trial", removed: "Removed", not_in_plan: "Not in plan",
};
export const BADGE_TONE: Record<FeatureBadge, "success" | "info" | "warning" | "neutral" | "danger"> = {
  in_plan: "success", added: "info", trial: "warning", removed: "danger", not_in_plan: "neutral",
};
export const STATUS_TONE: Record<TenantStatus, "success" | "info" | "warning" | "danger"> = {
  active: "success", trial: "info", suspended: "warning", expired: "danger",
};

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: n % 1 ? 2 : 0 })}`;
export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Mirror of the server's estimate, for the live preview while editing seats. Server figures are authoritative. */
export function previewEstimate(i: { activeUsers: number; warehouseUsers: number; minBillableUsers: number; freeWarehouseUsers: number; rate: number }) {
  const freeUsers = Math.max(0, Math.min(i.warehouseUsers, i.freeWarehouseUsers, i.activeUsers));
  const usedBillable = Math.max(0, i.activeUsers - freeUsers);
  const billableUsers = Math.max(usedBillable, Math.max(0, i.minBillableUsers));
  const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const subtotal = round(billableUsers * i.rate);
  const gst = round(subtotal * 0.18);
  return { freeUsers, usedBillable, billableUsers, atMinimum: usedBillable < i.minBillableUsers, subtotal, gst, total: round(subtotal + gst) };
}
