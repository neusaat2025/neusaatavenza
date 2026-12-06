"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Role = "super_admin" | "admin" | "manager" | "mr" | "employee";

export interface AuthUser {
  id: string;
  name: string;
  designation?: string | null;
  departmentName?: string | null;
  roleDashboardEnabled?: boolean;
  accessScopeRevision?: string;
  email: string;
  avatarUrl?: string;
  role: Role;
  tenantId: string;
  tenantName: string;
  permissions: string[];
  effectiveAccess?: "full" | "restricted";
  complianceStatus?: string;
}

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  setSession: (user: AuthUser, accessToken: string) => void;
  clear: () => void;
}

/** Mirrors the refresh-token lifetime on the API (REFRESH_TOKEN_TTL_DAYS). */
const SESSION_HINT_MAX_AGE = 60 * 60 * 24 * 7;

function cookieSuffix(): string {
  const secure = typeof location !== "undefined" && location.protocol === "https:";
  return `Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * Two cookies with different jobs.
 *
 * `pr_at` mirrors the 15-minute access token. `pr_sess` is a *session hint*
 * that lives as long as the refresh token does — it carries no credential, it
 * only tells `middleware.ts` that a session is worth trying to restore.
 *
 * Gating the router on `pr_at` was the bug: the access token expires after 15
 * minutes, so reloading a tab redirected to /login even though the refresh
 * token was still valid for days. The redirect happens in middleware, server
 * side, before any client JS runs — so the silent-refresh path in apiClient
 * never got a chance.
 */
function writeCookie(token: string | null) {
  if (typeof document === "undefined") return;
  if (token) {
    document.cookie = `pr_at=${token}; Max-Age=900; ${cookieSuffix()}`;
    document.cookie = `pr_sess=1; Max-Age=${SESSION_HINT_MAX_AGE}; ${cookieSuffix()}`;
  } else {
    document.cookie = `pr_at=; Max-Age=0; ${cookieSuffix()}`;
    document.cookie = `pr_sess=; Max-Age=0; ${cookieSuffix()}`;
  }
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      setSession: (user, accessToken) => {
        writeCookie(accessToken);
        set({ user, accessToken });
      },
      clear: () => {
        writeCookie(null);
        set({ user: null, accessToken: null });
      },
    }),
    {
      name: "pr_auth",
      partialize: (state) => ({ user: state.user, accessToken: null }),
    },
  ),
);
