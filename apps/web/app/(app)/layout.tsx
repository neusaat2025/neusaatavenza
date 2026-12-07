"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { AppHeader } from "@/components/layout/AppHeader";
import { Sidebar } from "@/components/layout/Sidebar";
import { TabNav } from "@/components/layout/TabNav";
import { MobileNav } from "@/components/layout/MobileNav";
import { PageTransition } from "@/components/layout/PageTransition";
import { NavigationProgress } from "@/components/layout/NavigationProgress";
import { AppBrandingTitle } from "@/components/layout/AppBrandingTitle";
import { IdleTimeout } from "@/components/layout/IdleTimeout";
import { GlobalSearch } from "@/components/ui/GlobalSearch";
import { useNavStore } from "@/stores/navStore";
import { usePermStore } from "@/stores/permStore";
import { useAuthStore } from "@/stores/authStore";
import { useSearchStore } from "@/stores/searchStore";
import { fetchEffectivePermissions } from "@/lib/api";
import { RenewalBanner } from "@/components/layout/RenewalBanner";
import { SupportBanner } from "@/components/layout/SupportBanner";
import { useRenewalStore } from "@/stores/renewalStore";
import { usePlanStore } from "@/stores/planStore";
import { isAiPage, planBlockFor } from "@/lib/nav";
import { EmptyState } from "@/components/ui/EmptyState";
import { Lock } from "lucide-react";
import { subscribeAccessRefresh } from "@/lib/accessRefresh";

export default function AppShellLayout({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const router = useRouter();
  const workspace = usePermStore(s => s.workspace);
  const aiEnabled = usePermStore(s => s.aiEnabled);
  const loaded = usePermStore(s => s.loaded);
  const warehouseAllowed = ["/notices", "/warehouse", "/warehouse-reports", "/order-fulfilment", "/inventory", "/samples", "/batches", "/stock-requests", "/expenses", "/payroll-status", "/profile", "/notifications", "/people/me", "/people/leave", "/people/my-attendance", "/people/overtime", "/people/payslips", "/people/my-tax", "/people/my-appraisal", "/people/org-chart", "/people/dashboard"].some(path => pathname === path || pathname.startsWith(path + "/"));
  useEffect(() => { if (loaded && workspace === "warehouse" && !warehouseAllowed) router.replace("/warehouse"); }, [loaded, workspace, warehouseAllowed, router]);
  // Office staff have self-service only; the field screens would just show errors.
  // The API enforces this (employeeGuard); here it only picks a useful page.
  const employeeOnly = useAuthStore((s) => s.user?.role) === "employee" && workspace !== "warehouse";
  // Every People page: office staff may hold a custom HR role, and each page checks its own module.
  const employeeAllowed = ["/people", "/notices", "/profile", "/notifications"].some(path => pathname === path || pathname.startsWith(path + "/"));
  // Without HR in the plan an office employee has no HR pages; Company Updates is what they have.
  const hasHrSelf = usePermStore((s) => s.can)("hr_self");
  const employeeHome = hasHrSelf ? "/people/dashboard" : "/notices";
  useEffect(() => { if (loaded && employeeOnly && !employeeAllowed) router.replace(employeeHome); }, [loaded, employeeOnly, employeeAllowed, employeeHome, router]);
  useEffect(() => { if (loaded && employeeOnly && !hasHrSelf && pathname === "/people/dashboard") router.replace("/notices"); }, [loaded, employeeOnly, hasHrSelf, pathname, router]);
  // A page whose module the plan leaves out, opened by its address.
  const notInPlan = usePlanStore((s) => s.notInPlan);
  const planBlock = loaded ? planBlockFor(pathname, notInPlan) : null;
  // AI pages: Insights, Predictions and the AI setting are hidden while AI is not offered.
  useEffect(() => { if (loaded && !aiEnabled && isAiPage(pathname)) router.replace("/dashboard"); }, [loaded, aiEnabled, pathname, router]);
  const navMode = useNavStore((s) => s.navMode);
  const setPermissions = usePermStore((s) => s.setPermissions);
  const clearPerms = usePermStore((s) => s.clear);
  const user = useAuthStore((s) => s.user);
  const restricted = user?.effectiveAccess === "restricted";
  const accessStatusRoute = pathname === "/access-status";
  const searchOpen = useSearchStore((s) => s.open);
  const setSearchOpen = useSearchStore((s) => s.setOpen);

  // Bootstrap permissions once after login (re-fetches if user changes).
  // Retries a couple of times so a transient blip doesn't empty the nav, then
  // fails closed (no permissions) — server-side guards remain authoritative.
  useEffect(() => {
    if (!user) { clearPerms(); return; }
    if (restricted) { clearPerms(); return; }
    clearPerms();
    let cancelled = false;
    async function load(attempt = 0): Promise<void> {
      if (cancelled) return;
      try {
        const r = await fetchEffectivePermissions();
        if (!cancelled) {
          if (usePermStore.getState().workspace !== (r.workspace ?? "standard")) {
            await queryClient.cancelQueries();
            queryClient.clear();
          }
          if (!cancelled) {
            setPermissions(r.permissions, r.workspace, r.ai?.enabled === true, r.companyHr ?? []);
            const sub = r.subscription;
            useRenewalStore.getState().set(sub ? { daysLeft: sub.daysLeft ?? null, validUntil: sub.validUntil, planName: sub.planName } : null);
            usePlanStore.getState().set(r.notInPlan ?? []);
          }
        }
      } catch {
        if (cancelled) return;
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
          await load(attempt + 1);
          return;
        }
        // Give up: fail closed (deny). The user can refresh to retry.
        clearPerms();
      }
    }
    const unsubscribe = subscribeAccessRefresh(() => load());
    return () => { cancelled = true; unsubscribe(); };
  }, [user?.tenantId, user?.id, restricted]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (restricted && !accessStatusRoute) router.replace("/access-status");
  }, [restricted, accessStatusRoute, router]);

  // Global keyboard shortcut: Ctrl+K / Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [setSearchOpen]);

  if (restricted || accessStatusRoute) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-(--pr-page-bg) p-4 outline-none sm:p-8">
        {accessStatusRoute ? children : <p role="status">Opening your access case…</p>}
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col pr-page-shell">
      <NavigationProgress />
      <AppBrandingTitle />
      <IdleTimeout />
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
      <MobileNav />
      <div className="flex flex-1 min-h-0">
        {navMode === "sidebar" && <Sidebar />}
        <div className="min-w-0 flex-1">
          <AppHeader />
          {navMode === "tabbar" && <TabNav />}
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 outline-none"
        >
          <div className="pr-shell-grid pr-shell-content">
            <SupportBanner />
            <RenewalBanner />
            <PageTransition>
              {planBlock ? (
                <EmptyState
                  Icon={Lock}
                  title="Not in your plan"
                  description={`${planBlock.label} is not part of your company's plan. An administrator can ask for it under Settings > My plan.`}
                />
              ) : loaded && (workspace !== "warehouse" || warehouseAllowed) && (!employeeOnly || employeeAllowed) ? children : <p role="status">Loading workspace…</p>}
            </PageTransition>
          </div>
        </main>
        </div>
      </div>
    </div>
  );
}
