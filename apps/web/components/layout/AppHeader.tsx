"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Menu, Bell, Search, LogOut, ChevronDown, Settings,
  AlertCircle, CheckCircle2, Info, CalendarClock, ClipboardList, CheckCheck,
} from "lucide-react";
import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavStore } from "@/stores/navStore";
import { useAuthStore } from "@/stores/authStore";
import { useSearchStore } from "@/stores/searchStore";
import { AppearanceMenu } from "./AppearanceMenu";
import { TenantBrand } from "./TenantBrand";
import { logout as logoutApi, fetchAlertCount, fetchAlerts, markAlertRead, markAllAlertsRead, type AlertItem } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/ui/Toast";
import { PoweredBy } from "@/components/layout/PoweredBy";
import { notificationHref } from "@/lib/notification-routes";

function roleLabel(role: string | undefined) {
  if (!role) return "";
  return role === "super_admin" ? "Super Admin"
    : role === "admin" ? "Admin"
    : role === "manager" ? "Manager"
    : role === "employee" ? "Employee"
    : "Rep";
}

function AlertIcon({ type, severity }: { type?: string | null; severity: string }) {
  const alertType = type ?? "";
  const s = severity;
  const color = s === "critical" ? "var(--pr-danger-500)" : s === "warning" ? "var(--pr-warning-500)" : "var(--pr-brand-500)";
  if (alertType.startsWith("tour_plan")) return <CalendarClock size={14} style={{ color }} />;
  if (alertType.startsWith("dcr"))       return <ClipboardList size={14} style={{ color }} />;
  if (s === "critical")             return <AlertCircle size={14} style={{ color }} />;
  if (s === "warning")              return <AlertCircle size={14} style={{ color }} />;
  return <Info size={14} style={{ color }} />;
}

function relTime(d: string): string {
  const diff = Math.max(0, Date.now() - new Date(d).getTime());
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/* ── Notification panel ───────────────────────────────────────────────── */
function NotifPanel({
  alerts, loading, onMarkAllRead, onOpen, onClose,
}: {
  alerts: AlertItem[];
  loading: boolean;
  onMarkAllRead: () => void;
  onOpen: (alert: AlertItem) => void;
  onClose: () => void;
}) {
  const unreadCount = alerts.filter((a) => !a.isRead).length;
  return (
    <div
      className="absolute right-0 top-[calc(100%+10px)] z-50 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-(--pr-radius-sm) border shadow-(--pr-shadow-lg)"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: "var(--pr-border)" }}>
        <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
          Notifications {unreadCount > 0 && <span className="ml-1.5 rounded-full px-1.5 py-0.5 text-xs font-bold" style={{ background: "var(--pr-danger-500)", color: "white" }}>{unreadCount}</span>}
        </div>
        {unreadCount > 0 && (
          <button type="button" onClick={onMarkAllRead} className="flex items-center gap-1 text-xs font-medium" style={{ color: "var(--pr-brand-600)" }}>
            <CheckCheck size={12} /> Mark all read
          </button>
        )}
      </div>
      <div className="max-h-96 overflow-auto">
        {loading && (
          <div className="p-8 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading…</div>
        )}
        {!loading && alerts.length === 0 && (
          <div className="p-8 text-center">
            <CheckCircle2 size={28} className="mx-auto mb-2" style={{ color: "var(--pr-success-500)" }} />
            <div className="text-sm" style={{ color: "var(--pr-text-muted)" }}>All caught up!</div>
          </div>
        )}
        {!loading && alerts.map((a) => (
          <Link
            key={a.id}
            href={notificationHref(a)}
            onClick={(event) => { event.preventDefault(); onOpen(a); }}
            className="flex gap-3 px-5 py-3.5 border-b last:border-b-0 hover:bg-(--pr-surface-raised) transition-colors"
            style={{ borderColor: "var(--pr-border)" }}
          >
            <div className="mt-0.5 shrink-0 h-7 w-7 flex items-center justify-center rounded-xl" style={{ background: "var(--pr-surface-raised)" }}>
              <AlertIcon type={a.type} severity={a.severity} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold" style={{ color: "var(--pr-text-primary)" }}>{a.title}</span>
                {!a.isRead && <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: "var(--pr-brand-500)" }} />}
              </div>
              <div className="mt-0.5 text-sm leading-snug" style={{ color: "var(--pr-text-secondary)" }}>{a.body}</div>
              <div className="mt-1 text-[10px]" style={{ color: "var(--pr-text-muted)" }}>{relTime(a.createdAt)}</div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function AppHeader() {
  const setMobileOpen = useNavStore((s) => s.setMobileOpen);
  const navMode = useNavStore(s => s.navMode);
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clear);
  const setSearchOpen = useSearchStore((s) => s.setOpen);
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [dropOpen, setDropOpen]   = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const dropRef  = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);


  const { data: countData } = useQuery({
    queryKey: ["alerts", "count"],
    queryFn: fetchAlertCount,
    enabled: !!user,
    refetchInterval: 60_000,
  });

  const { data: alertsData, isLoading: alertsLoading } = useQuery({
    queryKey: ["alerts"],
    queryFn: fetchAlerts,
    enabled: !!user && notifOpen,
  });

  const markAllMut = useMutation({
    mutationFn: markAllAlertsRead,
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ["alerts"] });
      const previous = qc.getQueryData<AlertItem[]>(["alerts"]);
      const previousCount = qc.getQueryData<{ unread: number }>(["alerts", "count"]);
      qc.setQueryData<AlertItem[]>(["alerts"], rows => rows?.map(row => ({ ...row, isRead: true })) ?? []);
      qc.setQueryData(["alerts", "count"], { unread: 0 });
      return { previous, previousCount };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) qc.setQueryData(["alerts"], context.previous);
      if (context?.previousCount) qc.setQueryData(["alerts", "count"], context.previousCount);
      toast({ tone: "danger", title: "Could not mark notifications as read", description: "Please try again." });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["alerts"] });
    },
  });
  const markOneMut = useMutation({
    mutationFn: markAlertRead,
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["alerts"] });
      const previous = qc.getQueryData<AlertItem[]>(["alerts"]);
      const previousCount = qc.getQueryData<{ unread: number }>(["alerts", "count"]);
      const wasUnread = previous?.some(row => row.id === id && !row.isRead) ?? false;
      qc.setQueryData<AlertItem[]>(["alerts"], rows => rows?.map(row => row.id === id ? { ...row, isRead: true } : row) ?? []);
      if (wasUnread && previousCount) qc.setQueryData(["alerts", "count"], { unread: Math.max(0, previousCount.unread - 1) });
      return { previous, previousCount };
    },
    onError: (_error, _id, context) => {
      if (context?.previous) qc.setQueryData(["alerts"], context.previous);
      if (context?.previousCount) qc.setQueryData(["alerts", "count"], context.previousCount);
      toast({ tone: "danger", title: "Could not mark notification as read", description: "Please try again." });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["alerts"] });
    },
  });

  const unread = countData?.unread ?? 0;

  useEffect(() => {
    if (!dropOpen) return;
    const h = (e: MouseEvent) => { if (!dropRef.current?.contains(e.target as Node)) setDropOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [dropOpen]);

  useEffect(() => {
    if (!notifOpen) return;
    const h = (e: MouseEvent) => { if (!notifRef.current?.contains(e.target as Node)) setNotifOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [notifOpen]);

  useEffect(() => {
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (dropOpen) dropRef.current?.querySelector("button")?.focus();
        if (notifOpen) notifRef.current?.querySelector("button")?.focus();
        setDropOpen(false); setNotifOpen(false);
      }
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [dropOpen, notifOpen]);

  async function handleLogout() {
    setDropOpen(false);
    try { await logoutApi(); } catch { /* ignore */ }
    clearAuth();
    router.replace("/login");
  }

  const initials = user?.name
    .split(" ")
    .map((segment) => segment[0])
    .slice(0, 2)
    .join("") ?? "?";

  return (
    <header
      className="sticky top-0 z-40 border-b"
      style={{
        background: "var(--pr-nav)",
        borderColor: "var(--pr-border)",
      }}
    >
      <div className="flex h-16 items-center gap-3 px-4 lg:px-6">
        <div className="lg:hidden">
        <button
          type="button"
          className="pr-icon-button -ml-2"
          aria-label="Open menu"
          onClick={() => setMobileOpen(true)}
        >
          <Menu size={20} />
        </button>
        </div>

        <TenantBrand compactOnMobile className={cn("shrink-0 max-w-48", navMode === "sidebar" && "lg:hidden")} />

        {/* Search — desktop full bar, mobile icon */}
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          aria-label="Search pages and features"
          className="hidden min-h-10 max-w-lg flex-1 items-center gap-2.5 rounded-(--pr-radius-sm) border px-3 text-sm transition-colors hover:bg-(--pr-surface-raised) md:flex"
          style={{
            background: "var(--pr-bg)",
            borderColor: "var(--pr-border)",
            color: "var(--pr-text-muted)",
          }}
        >
          <Search size={14} aria-hidden style={{ flexShrink: 0 }} />
          <span className="flex-1 text-left text-sm" style={{ color: "var(--pr-text-muted)" }}>
            Search pages and features…
          </span>
          <span className="hidden lg:flex items-center gap-1 shrink-0">
            <kbd className="inline-flex h-5 items-center rounded border px-1.5 text-[10px] font-medium"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)" }}>
              ⌘
            </kbd>
            <kbd className="inline-flex h-5 items-center rounded border px-1.5 text-[10px] font-medium"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)" }}>
              K
            </kbd>
          </span>
        </button>

        <div className="md:hidden">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          aria-label="Search"
          className="pr-icon-button border-(--pr-border)"
          style={{ borderColor: "var(--pr-border)" }}
        >
          <Search size={17} />
        </button>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <AppearanceMenu />

          {/* Notification bell */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ""}`}
              aria-expanded={notifOpen}
              onClick={() => setNotifOpen((v) => !v)}
              className="pr-icon-button relative border-(--pr-border)"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <Bell size={17} />
              {unread > 0 && (
                <>
                  <span
                    className="absolute top-2 right-2 h-2 w-2 rounded-full"
                    style={{ background: "var(--pr-danger-500)" }}
                    aria-hidden
                  />
                  <span className="absolute top-1.5 right-1.5 min-w-3.5 h-3.5 rounded-full flex items-center justify-center text-[9px] font-bold text-white px-0.5"
                    style={{ background: "var(--pr-danger-500)" }}>
                    {unread > 99 ? "99+" : unread}
                  </span>
                </>
              )}
            </button>

            {notifOpen && (
              <NotifPanel
                alerts={alertsData ?? []}
                loading={alertsLoading}
                onMarkAllRead={() => markAllMut.mutate()}
                onOpen={(alert) => {
                  const open = () => {
                    const href = notificationHref(alert);
                    const target = new URL(href, window.location.origin);
                    const reportId = target.pathname === "/dcr" ? target.searchParams.get("report") : null;
                    if (reportId) {
                      void qc.invalidateQueries({ queryKey: ["dcr", reportId], exact: true });
                      void qc.invalidateQueries({ queryKey: ["dcr"] });
                    }
                    setNotifOpen(false);
                    router.push(href);
                  };
                  if (alert.isRead) open();
                  else void markOneMut.mutateAsync(alert.id).then(open).catch(() => {});
                }}
                onClose={() => setNotifOpen(false)}
              />
            )}
          </div>



          {/* User menu */}
          <div className="relative" ref={dropRef}>
            <button
              type="button"
              onClick={() => setDropOpen((v) => !v)}
              aria-label="Account menu"
              className="ml-1 flex items-center gap-2.5 rounded-(--pr-radius-sm) border py-1 pl-1 pr-2.5 transition-colors hover:bg-(--pr-surface-raised)"
              style={{ borderColor: "var(--pr-border)" }}
              aria-expanded={dropOpen}
              aria-haspopup="menu"
            >
              <div
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xs text-xs font-bold text-(--pr-on-brand-500)"
                style={{ background: "var(--pr-brand-500)" }}
                aria-hidden
              >
                {initials}
              </div>
              <div className="leading-tight text-left hidden md:block">
                <div className="text-sm font-medium leading-tight" style={{ color: "var(--pr-text-primary)" }}>
                  {user?.name ?? "—"}
                </div>
                <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                  {roleLabel(user?.role)}
                </div>
              </div>
              <ChevronDown
                size={13}
                className="hidden md:block transition-transform"
                style={{
                  color: "var(--pr-text-muted)",
                  transform: dropOpen ? "rotate(180deg)" : "rotate(0deg)",
                }}
              />
            </button>

            {dropOpen && (
              <div
                className="absolute right-0 top-[calc(100%+10px)] z-50 w-60 overflow-hidden rounded-(--pr-radius-sm) border shadow-(--pr-shadow-lg)"
                style={{
                  background: "var(--pr-surface)",
                  borderColor: "var(--pr-border)",
                }}
                role="menu"
              >
                <div className="px-5 py-4 border-b" style={{ borderColor: "var(--pr-border)" }}>
                  <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                    {user?.name}
                  </div>
                  <div className="text-xs mt-1" style={{ color: "var(--pr-text-muted)" }}>
                    {user?.email}
                  </div>
                </div>
                <div className="py-2">
                  <Link
                    href="/profile"
                    role="menuitem"
                    onClick={() => setDropOpen(false)}
                    className="flex items-center gap-2.5 px-5 py-2.5 text-sm hover:bg-(--pr-surface-raised) transition-colors"
                    style={{ color: "var(--pr-text-secondary)" }}
                  >
                    <Settings size={14} />
                    Profile &amp; Settings
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="w-full flex items-center gap-2.5 px-5 py-2.5 text-sm hover:bg-(--pr-surface-raised) transition-colors"
                    style={{ color: "var(--pr-danger-500)" }}
                  >
                    <LogOut size={14} />
                    Sign out
                  </button>
                </div>
                <div className="border-t px-5 py-2.5" style={{ borderColor: "var(--pr-border)" }}>
                  <PoweredBy />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
