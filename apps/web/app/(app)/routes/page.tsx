"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Map as MapIcon, Plus, Play, CheckCircle2, Circle, Search,
  Loader2, Route as RouteIcon, Lightbulb, AlertTriangle, Edit3,
  Flag, Trash2, ChevronLeft, ChevronRight, CalendarDays, AlertCircle,
  XCircle, Package,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  fetchRoutes, fetchDoctors, planRoute, startRoute, completeRoute,
  updateRoute, approveRoute, rejectRoute, deleteRoute,
  fetchDoctorInventoryAlerts, fetchRouteInventorySuggestions, type Route,
} from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import type { RouteMapWaypoint } from "@/components/routes/RoutePlannerMap";

const RoutePlannerMap = dynamic(
  () => import("@/components/routes/RoutePlannerMap").then((m) => m.RoutePlannerMap),
  { ssr: false, loading: () => <Skeleton className="h-full w-full" /> },
);

const TIER_TONE: Record<string, "success" | "warning" | "neutral"> = {
  A: "success", B: "warning", C: "neutral",
};

const STATUS_TONE: Record<Route["status"], "success" | "warning" | "neutral" | "info"> = {
  planned: "neutral", approved: "info", active: "warning", completed: "success", rejected: "warning",
};

const STATUS_LABEL: Record<Route["status"], string> = {
  planned: "Planned", approved: "Approved", active: "Active", completed: "Completed", rejected: "Sent back",
};

const STATUS_FILTERS = ["all", "planned", "approved", "active", "completed", "rejected"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const ITEMS_PER_PAGE = 8;

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}
function currentMonthISO(): string {
  return new Date().toISOString().slice(0, 7);
}
function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export default function RoutesPage() {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const role = user?.role;
  const userId = user?.id;
  const can = usePermStore((s) => s.can);
  const canManage = can("routes", "write");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [editRoute, setEditRoute] = useState<Route | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [monthFilter, setMonthFilter] = useState(currentMonthISO());
  const [page, setPage] = useState(0);
  const [hoveredWpId, setHoveredWpId] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState("");

  const routesQ = useQuery({ queryKey: ["routes"], queryFn: fetchRoutes });
  const routes = routesQ.data ?? [];

  const filteredRoutes = useMemo(() => {
    return routes.filter((r) => {
      const matchMonth = !monthFilter || r.date.slice(0, 7) === monthFilter;
      const matchStatus = statusFilter === "all" || r.status === statusFilter;
      return matchMonth && matchStatus;
    });
  }, [routes, statusFilter, monthFilter]);

  const totalPages = Math.ceil(filteredRoutes.length / ITEMS_PER_PAGE);
  const clampedPage = totalPages > 0 ? Math.min(page, totalPages - 1) : 0;
  const pageRoutes = useMemo(
    () => filteredRoutes.slice(clampedPage * ITEMS_PER_PAGE, (clampedPage + 1) * ITEMS_PER_PAGE),
    [filteredRoutes, clampedPage],
  );

  const selected = useMemo(() => routes.find((r) => r.id === selectedId) ?? null, [routes, selectedId]);

  const visitedCount = selected?.waypoints.filter((w) => w.visited).length ?? 0;
  const totalCount = selected?.waypoints.length ?? 0;
  const isOwner = selected?.mrId === userId;
  const canEdit = isOwner && selected?.status !== "active" && selected?.status !== "completed";
  const canDelete = isOwner && (selected?.status === "planned" || selected?.status === "approved" || selected?.status === "rejected");

  const routeSuggestionsQ = useQuery({
    queryKey: ["route-inventory-suggestions", selected?.id],
    queryFn: () => fetchRouteInventorySuggestions(selected!.id),
    enabled: Boolean(selected?.id) && can("samples"),
  });

  const inventoryAlertsQ = useQuery({
    queryKey: ["doctor-inventory-alerts"],
    queryFn: () => fetchDoctorInventoryAlerts(),
    enabled: can("samples"),
  });

  const mapWaypoints: RouteMapWaypoint[] = useMemo(() => {
    if (!selected) return [];
    return selected.waypoints
      .filter((w): w is typeof w & { lat: number; lng: number } => w.lat != null && w.lng != null)
      .map((w) => ({
        id: w.id,
        order: w.order + 1,
        doctorName: w.doctorName,
        specialty: w.specialty,
        tier: w.tier,
        lat: w.lat,
        lng: w.lng,
        visited: w.visited,
      }));
  }, [selected]);

  const startMut = useMutation({
    mutationFn: (id: string) => startRoute(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["routes"] }),
  });
  const completeMut = useMutation({
    mutationFn: (id: string) => completeRoute(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["routes"] }),
  });
  const approveMut = useMutation({
    mutationFn: (id: string) => approveRoute(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["routes"] }); setRejectOpen(false); setRejectNote(""); },
  });
  const rejectMut = useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => rejectRoute(id, note),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["routes"] }); setRejectOpen(false); setRejectNote(""); },
  });
  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteRoute(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["routes"] });
      setSelectedId(null);
      setDeleteConfirm(false);
    },
  });

  function handleFilterChange(sf: StatusFilter) { setStatusFilter(sf); setPage(0); }
  function handleMonthChange(m: string) { setMonthFilter(m); setPage(0); }
  function selectRoute(id: string) { setSelectedId(id); setDeleteConfirm(false); setRejectOpen(false); setRejectNote(""); }

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Route intelligence
            <span className="pr-eyebrow-dot" aria-hidden />
            Daily planning
          </div>
          <h1 className="pr-page-title">Route Planner</h1>
          <p className="pr-page-copy text-sm mt-1" style={{ color: "var(--pr-text-secondary)" }}>
            Plan optimized daily routes using nearest-neighbor TSP across your doctor universe.
          </p>
        </div>
        <Button magnetic shine size="lg" onClick={() => setPlanOpen(true)}>
          <Plus size={14} />
          Plan new route
        </Button>
      </div>

      {/* Filter bar */}
      <div className="pr-panel p-3 sm:p-4 space-y-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 shrink-0">
            <CalendarDays size={13} style={{ color: "var(--pr-text-muted)" }} />
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Month</span>
          </div>
          <input
            type="month"
            value={monthFilter}
            onChange={(e) => handleMonthChange(e.target.value)}
            className="pr-input h-10 w-40 text-xs"
          />
          <div className="pr-segmented">
            <button
              onClick={() => handleMonthChange(currentMonthISO())}
              aria-pressed={monthFilter === currentMonthISO()}
              className={`pr-segment ${monthFilter === currentMonthISO() ? "pr-segment-active" : ""}`}
            >
              This month
            </button>
            <button
              onClick={() => handleMonthChange("")}
              aria-pressed={!monthFilter}
              className={`pr-segment ${!monthFilter ? "pr-segment-active" : ""}`}
            >
              All time
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="pr-segmented">
            {STATUS_FILTERS.map((s) => {
            const count = routes.filter((r) =>
              (s === "all" || r.status === s) && (!monthFilter || r.date.slice(0, 7) === monthFilter)
            ).length;
            return (
              <button
                key={s}
                onClick={() => handleFilterChange(s)}
                aria-pressed={statusFilter === s}
                className={`pr-segment ${statusFilter === s ? "pr-segment-active" : ""}`}
              >
                {s === "all" ? "All" : STATUS_LABEL[s as Route["status"]]} ({count})
              </button>
            );
            })}
          </div>
          <span className="ml-auto text-xs" style={{ color: "var(--pr-text-muted)" }}>
            {filteredRoutes.length} route{filteredRoutes.length !== 1 ? "s" : ""}
          </span>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(320px,38%)_1fr]">

        {/* LEFT: route list + inventory */}
        <section className="space-y-4">
          <div className="pr-panel p-4 sm:p-5 space-y-3">
            <SectionEyebrow label="My Routes" />
            {routesQ.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-18 w-full" />
                <Skeleton className="h-18 w-full" />
                <Skeleton className="h-18 w-full" />
              </div>
            ) : routes.length === 0 ? (
              <EmptyState
                Icon={RouteIcon}
                title="No routes yet"
                description="Plan your first optimized route — we'll order the stops by haversine distance."
                action={
                  <Button magnetic shine onClick={() => setPlanOpen(true)}>
                    <Plus size={14} />
                    Plan new route
                  </Button>
                }
              />
            ) : filteredRoutes.length === 0 ? (
              <div className="py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>
                No routes match the selected filters.
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {pageRoutes.map((r) => {
                    const isActive = selected?.id === r.id;
                    const isToday = r.date.slice(0, 10) === todayISO();
                    const routeVisited = r.waypoints.filter((w) => w.visited).length;
                    const pct = r.waypoints.length > 0 ? Math.round((routeVisited / r.waypoints.length) * 100) : 0;
                    return (
                      <button
                        key={r.id}
                        onClick={() => selectRoute(r.id)}
                        aria-pressed={isActive}
                        aria-label={`Route on ${new Date(r.date).toLocaleDateString("en-IN")}`}
                        className="w-full text-left p-3.5 rounded-(--pr-radius-lg) border transition-all"
                        style={{
                          cursor: "pointer",
                          background: isActive ? "color-mix(in srgb, var(--pr-brand-500) 7%, var(--pr-surface))" : "var(--pr-surface)",
                          borderColor: isActive ? "var(--pr-brand-500)" : r.status === "rejected" ? "color-mix(in srgb, var(--pr-warning-500) 40%, var(--pr-border))" : isToday ? "color-mix(in srgb, var(--pr-brand-500) 35%, var(--pr-border))" : "var(--pr-border)",
                          boxShadow: isActive ? "var(--pr-shadow-md)" : "var(--pr-shadow-sm)",
                        }}
                        onMouseEnter={(e) => { if (!isActive) (e.currentTarget as HTMLElement).style.background = "var(--pr-surface-raised)"; }}
                        onMouseLeave={(e) => { if (!isActive) (e.currentTarget as HTMLElement).style.background = r.status === "rejected" ? "color-mix(in srgb, var(--pr-warning-500) 4%, var(--pr-surface))" : "var(--pr-surface)"; }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-sm truncate" style={{ color: "var(--pr-text-primary)" }}>
                              {new Date(r.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                            </span>
                            {isToday && (
                              <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)", color: "var(--pr-brand-600)" }}>
                                Today
                              </span>
                            )}
                          </div>
                          <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1.5 text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                          <span>{routeVisited}/{r.waypoints.length} visited</span>
                          <span>·</span>
                          <span>{r.estimatedKm ?? "—"} km{r.estimatedMinutes ? ` · ~${r.estimatedMinutes} min` : ""}</span>
                          {canManage && <><span>·</span><span className="truncate">{r.mrName}</span></>}
                        </div>
                        {r.waypoints.length > 0 && (
                          <div className="mt-2 h-1 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${pct}%`, background: r.status === "completed" ? "var(--pr-success-500)" : "var(--pr-brand-500)" }}
                            />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      Page {clampedPage + 1} of {totalPages} · {filteredRoutes.length} routes
                    </span>
                    <div className="flex gap-1">
                      <button
                        onClick={() => setPage((p) => Math.max(0, p - 1))}
                        disabled={clampedPage === 0}
                        className="h-7 w-7 rounded-lg flex items-center justify-center border disabled:opacity-40 transition-colors"
                        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", cursor: "pointer" }}
                        aria-label="Previous page"
                      >
                        <ChevronLeft size={13} />
                      </button>
                      <button
                        onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                        disabled={clampedPage >= totalPages - 1}
                        className="h-7 w-7 rounded-lg flex items-center justify-center border disabled:opacity-40 transition-colors"
                        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", cursor: "pointer" }}
                        aria-label="Next page"
                      >
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Inventory alerts */}
          <div className="pr-panel p-4 sm:p-5 space-y-3">
            <SectionEyebrow label="Low Stock Alerts" />
            {inventoryAlertsQ.isLoading ? (
              <Skeleton className="h-8 w-full" />
            ) : (inventoryAlertsQ.data?.alerts?.length ?? 0) === 0 ? (
              <div className="text-xs py-1" style={{ color: "var(--pr-text-muted)" }}>No low-stock alerts right now.</div>
            ) : (
              <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
                {inventoryAlertsQ.data!.alerts.slice(0, 6).map((a) => (
                  <div key={a.productId} className="flex items-center justify-between gap-2 py-2 text-xs">
                    <span className="font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>{a.productName}</span>
                    <span className="shrink-0 tabular-nums" style={{ color: "var(--pr-danger-500)" }}>
                      {a.stock} / {a.reorderThreshold} threshold
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT: map + detail + carry suggestions */}
        <section className="space-y-4">

          {/* Map */}
          <div className="pr-panel p-4 sm:p-5 space-y-3">
            <SectionEyebrow
              label={selected ? `Map · ${new Date(selected.date).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : "Map"}
            />
            <div
              className="rounded-(--pr-radius-lg) border overflow-hidden"
              style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", height: "480px" }}
            >
              {mapWaypoints.length === 0 ? (
                <div className="h-full flex items-center justify-center">
                  <EmptyState
                    Icon={MapIcon}
                    title="No waypoints to display"
                    description={selected ? "No GPS data available for these doctors yet — visits add coordinates." : "Select a route on the left to see it on the map."}
                  />
                </div>
              ) : (
                <RoutePlannerMap waypoints={mapWaypoints} selectedId={hoveredWpId} />
              )}
            </div>
          </div>

          {/* Route detail — appears below map once a route is selected */}
          {selected && (
            <div className="pr-panel p-4 sm:p-5 space-y-4">

              {/* Manager rejected this route — show the note */}
              {selected.status === "rejected" && (
                <div
                  className="flex items-start gap-3 rounded-xl border p-3"
                  style={{ background: "color-mix(in srgb, var(--pr-warning-500) 6%, var(--pr-surface))", borderColor: "color-mix(in srgb, var(--pr-warning-500) 35%, transparent)" }}
                >
                  <XCircle size={15} style={{ color: "var(--pr-warning-500)", marginTop: 1, flexShrink: 0 }} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold" style={{ color: "var(--pr-warning-500)" }}>Manager sent this route back</div>
                    {selected.managerNote && (
                      <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>"{selected.managerNote}"</div>
                    )}
                    <div className="text-xs mt-1" style={{ color: "var(--pr-text-muted)" }}>Edit the stops and the route will return to pending review.</div>
                  </div>
                </div>
              )}

              {/* Header */}
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="font-semibold text-[15px] leading-tight" style={{ color: "var(--pr-text-primary)" }}>
                    {new Date(selected.date).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                    <span>{totalCount} stops</span>
                    <span>·</span>
                    <span>{visitedCount} visited</span>
                    <span>·</span>
                    <span>{selected.estimatedKm ?? "—"} km{selected.estimatedMinutes ? ` (~${selected.estimatedMinutes} min)` : ""}</span>
                    {canManage && <><span>·</span><span>{selected.mrName}</span></>}
                  </div>
                </div>
                <Badge tone={STATUS_TONE[selected.status]}>{STATUS_LABEL[selected.status]}</Badge>
              </div>

              {/* Progress */}
              {totalCount > 0 && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                    <span>Completion</span>
                    <span className="font-semibold">{Math.round((visitedCount / totalCount) * 100)}%</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
                    <div
                      className="h-full rounded-full transition-all duration-(--pr-dur-slow)"
                      style={{
                        width: `${Math.round((visitedCount / totalCount) * 100)}%`,
                        background: selected.status === "completed" ? "var(--pr-success-500)" : "var(--pr-brand-500)",
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap gap-2">
                {canEdit && (
                  <Button variant="outline" onClick={() => setEditRoute(selected)}>
                    <Edit3 size={13} />
                    Edit stops
                  </Button>
                )}
                {canDelete && !deleteConfirm && (
                  <button
                    onClick={() => setDeleteConfirm(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors"
                    style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger-500)", cursor: "pointer", background: "transparent" }}
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                )}
                {canManage && (selected.status === "planned" || selected.status === "rejected") && !rejectOpen && (
                  <>
                    <Button variant="secondary" loading={approveMut.isPending} onClick={() => approveMut.mutate(selected.id)}>
                      <CheckCircle2 size={13} />
                      Approve
                    </Button>
                    <button
                      onClick={() => setRejectOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors"
                      style={{ borderColor: "var(--pr-border)", color: "var(--pr-warning-500)", cursor: "pointer", background: "transparent" }}
                    >
                      <XCircle size={13} />
                      Send back
                    </button>
                  </>
                )}
                {(selected.status === "planned" || selected.status === "approved") && isOwner && (
                  <Button variant="secondary" loading={startMut.isPending} onClick={() => startMut.mutate(selected.id)}>
                    <Play size={13} />
                    Start route
                  </Button>
                )}
                {selected.status === "active" && isOwner && (
                  <Button variant="secondary" loading={completeMut.isPending} onClick={() => completeMut.mutate(selected.id)}>
                    <Flag size={13} />
                    Complete route
                  </Button>
                )}
              </div>

              {/* Send back form */}
              {rejectOpen && (
                <div
                  className="rounded-xl border p-3 space-y-2"
                  style={{ background: "color-mix(in srgb, var(--pr-warning-500) 5%, var(--pr-surface))", borderColor: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)" }}
                >
                  <div className="text-sm font-medium" style={{ color: "var(--pr-warning-500)" }}>Send back for revision</div>
                  <textarea
                    value={rejectNote}
                    onChange={(e) => setRejectNote(e.target.value)}
                    placeholder="Reason for sending back (optional)…"
                    rows={2}
                    autoFocus
                    className="pr-input w-full resize-none text-sm"
                  />
                  <div className="flex gap-2 justify-end">
                    <Button variant="ghost" onClick={() => { setRejectOpen(false); setRejectNote(""); }}>Cancel</Button>
                    <Button
                      loading={rejectMut.isPending}
                      onClick={() => rejectMut.mutate({ id: selected.id, note: rejectNote.trim() || undefined })}
                    >
                      <XCircle size={13} />
                      Send back
                    </Button>
                  </div>
                </div>
              )}

              {/* Delete confirmation */}
              {deleteConfirm && (
                <div
                  className="flex items-start gap-3 rounded-xl border p-3"
                  style={{ background: "color-mix(in srgb, var(--pr-danger-500) 6%, var(--pr-surface))", borderColor: "color-mix(in srgb, var(--pr-danger-500) 30%, transparent)" }}
                >
                  <AlertCircle size={15} style={{ color: "var(--pr-danger-500)", marginTop: 1, flexShrink: 0 }} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium" style={{ color: "var(--pr-danger-500)" }}>Delete this route?</div>
                    <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>All {totalCount} waypoints will be permanently removed.</div>
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    <Button variant="ghost" onClick={() => setDeleteConfirm(false)}>Cancel</Button>
                    <Button variant="destructive" loading={deleteMut.isPending} onClick={() => deleteMut.mutate(selected.id)}>Delete</Button>
                  </div>
                </div>
              )}

              {/* Stops list — hovering highlights the map marker */}
              <SectionEyebrow label={`Stops · ${visitedCount}/${totalCount} visited`} />
              {selected.waypoints.length === 0 ? (
                <div className="py-3 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No stops on this route.</div>
              ) : (
                <ol className="space-y-1.5">
                  {selected.waypoints.map((w) => (
                    <li
                      key={w.id}
                      onMouseEnter={() => setHoveredWpId(w.id)}
                      onMouseLeave={() => setHoveredWpId(null)}
                      className="flex items-center gap-3 p-3 rounded-(--pr-radius-lg) border transition-colors"
                      style={{
                        cursor: "default",
                        background: hoveredWpId === w.id ? "var(--pr-surface-raised)" : "var(--pr-surface)",
                        borderColor: hoveredWpId === w.id ? "var(--pr-brand-500)" : "var(--pr-border)",
                      }}
                    >
                      <span
                        className="h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-[11px] font-bold text-white"
                        style={{ background: w.visited ? "var(--pr-success-500)" : "var(--pr-brand-500)" }}
                      >
                        {w.visited ? <CheckCircle2 size={12} /> : w.order + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>{w.doctorName}</div>
                        <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                          {w.specialty}{w.visited ? " · Visited ✓" : ""}
                        </div>
                      </div>
                      <Badge tone={TIER_TONE[w.tier] ?? "neutral"}>{w.tier}</Badge>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {/* Carry Suggestions */}
          {selected && (
            <div className="pr-panel p-4 sm:p-5 space-y-3">
              <div className="flex items-start gap-2">
                <Package size={14} style={{ color: "var(--pr-brand-600)", marginTop: 2, flexShrink: 0 }} />
                <div>
                  <div className="text-xs font-semibold" style={{ color: "var(--pr-text-primary)" }}>Carry Suggestions</div>
                  <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                    Based on each doctor's sample history, we suggest what to carry so you're never short at the clinic.
                  </div>
                </div>
              </div>
              {routeSuggestionsQ.isLoading ? (
                <Skeleton className="h-16 w-full" />
              ) : (routeSuggestionsQ.data?.suggestions?.length ?? 0) === 0 ? (
                <div className="text-xs py-1" style={{ color: "var(--pr-text-muted)" }}>No carry data yet — sample history builds after first visits.</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {routeSuggestionsQ.data!.suggestions.slice(0, 8).map((s) => (
                    <div
                      key={s.doctorId}
                      className="rounded-(--pr-radius-md) border p-3 space-y-0.5"
                      style={{
                        borderColor: s.suggestion === "ok" ? "var(--pr-border)" : "color-mix(in srgb, var(--pr-warning-500) 35%, var(--pr-border))",
                        background: s.suggestion === "ok" ? "transparent" : "color-mix(in srgb, var(--pr-warning-500) 4%, var(--pr-surface))",
                      }}
                    >
                      <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{s.doctorName}</div>
                      <div style={{ color: s.suggestion === "ok" ? "var(--pr-text-muted)" : "var(--pr-warning-500)" }}>
                        {s.suggestion === "starter_kit" ? "First visit — bring starter kit" : s.suggestion === "refill" ? "Running low — bring refill" : "Well stocked — no action needed"}
                      </div>
                      {s.items.length > 0 && (
                        <div className="mt-1 pt-1 border-t" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                          {s.items.map((it) => `${it.productName} ×${it.suggestQty ?? 0}`).join("  ·  ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <PlanRouteModal
        open={planOpen}
        onClose={() => setPlanOpen(false)}
        onPlanned={(id) => { setPlanOpen(false); setSelectedId(id); qc.invalidateQueries({ queryKey: ["routes"] }); }}
      />
      {editRoute && (
        <PlanRouteModal
          open
          route={editRoute}
          onClose={() => setEditRoute(null)}
          onPlanned={(id) => { setEditRoute(null); setSelectedId(id); qc.invalidateQueries({ queryKey: ["routes"] }); }}
        />
      )}
    </div>
  );
}

function PlanRouteModal({ open, onClose, onPlanned, route }: {
  open: boolean;
  onClose: () => void;
  onPlanned: (id: string) => void;
  route?: Route;
}) {
  const [date, setDate] = useState(route ? route.date.slice(0, 10) : todayISO());
  const [optimize, setOptimize] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(route?.waypoints.map((w) => w.doctorId) ?? []));

  const doctorsQ = useQuery({ queryKey: ["doctors"], queryFn: fetchDoctors, enabled: open });
  const doctors = doctorsQ.data ?? [];

  const selectedDoctors = useMemo(
    () => doctors.filter((d) => selectedIds.has(d.id) && d.latitude != null && d.longitude != null),
    [doctors, selectedIds],
  );

  const farOutliers = useMemo(() => {
    if (selectedDoctors.length < 3) return [] as Array<{ id: string; name: string; kmFromCentroid: number }>;
    const centroid = {
      lat: selectedDoctors.reduce((s, d) => s + (d.latitude ?? 0), 0) / selectedDoctors.length,
      lng: selectedDoctors.reduce((s, d) => s + (d.longitude ?? 0), 0) / selectedDoctors.length,
    };
    return selectedDoctors
      .map((d) => ({ id: d.id, name: d.name, kmFromCentroid: haversineKm(centroid, { lat: d.latitude!, lng: d.longitude! }) }))
      .filter((x) => x.kmFromCentroid > 20)
      .sort((a, b) => b.kmFromCentroid - a.kmFromCentroid)
      .slice(0, 5);
  }, [selectedDoctors]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const sel = doctors.filter((d) => selectedIds.has(d.id));
      const rest = doctors.filter((d) => !selectedIds.has(d.id)).slice(0, Math.max(0, 100 - sel.length));
      return [...sel, ...rest];
    }
    return doctors.filter((d) =>
      d.name.toLowerCase().includes(q) || (d.specialty ?? '').toLowerCase().includes(q) || (d.city ?? '').toLowerCase().includes(q)
    ).slice(0, 100);
  }, [doctors, query, selectedIds]);

  const planMut = useMutation({
    mutationFn: () =>
      route
        ? updateRoute(route.id, { date: new Date(date + "T09:00:00.000Z").toISOString(), doctorIds: Array.from(selectedIds), optimize }).then(() => ({ id: route.id }))
        : planRoute({ date: new Date(date + "T09:00:00.000Z").toISOString(), doctorIds: Array.from(selectedIds), optimize }),
    onSuccess: (res) => onPlanned(res.id),
  });

  function toggle(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 50) next.add(id);
      return next;
    });
  }

  function autoSuggestDoctors() {
    const scored = doctors
      .filter((d) => d.latitude != null && d.longitude != null)
      .map((d) => ({
        id: d.id,
        score: (d.potential === "A" ? 5 : d.potential === "B" ? 3 : 1) + (!d.lastVisit || d.lastVisit === "—" ? 3 : 1),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((x) => x.id);
    setSelectedIds(new Set(scored));
  }

  return (
    <Modal open={open} onClose={onClose} title={route ? "Edit route stops" : "Plan new route"} maxWidth={760}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider" htmlFor="plan-date" style={{ color: "var(--pr-text-muted)" }}>Date</label>
            <input id="plan-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="pr-input" />
          </div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Route order</label>
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={optimize} onChange={(e) => setOptimize(e.target.checked)} />
              Nearest-neighbor TSP
            </label>
            <div className="pt-1">
              <Button type="button" variant="secondary" onClick={autoSuggestDoctors}>
                <Lightbulb size={14} />
                Auto suggest
              </Button>
            </div>
          </div>
        </div>

        {farOutliers.length > 0 && (
          <div className="rounded-xl border px-3 py-2 text-xs" style={{ borderColor: "color-mix(in srgb, var(--pr-warning-500) 40%, transparent)", background: "color-mix(in srgb, var(--pr-warning-500) 8%, var(--pr-surface))", color: "var(--pr-warning-500)" }}>
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13} />
              Far-away doctors detected — consider splitting into a separate day
            </div>
            <div className="mt-1 opacity-80">{farOutliers.map((x) => `${x.name} (${x.kmFromCentroid.toFixed(1)} km)`).join(" · ")}</div>
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: "var(--pr-text-muted)" }} htmlFor="plan-search">
            <Search size={11} />
            Doctors ({selectedIds.size}/50)
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="ml-auto text-[10px] px-1.5 py-0.5 rounded"
                style={{ color: "var(--pr-danger-500)", background: "color-mix(in srgb, var(--pr-danger-500) 8%, transparent)" }}
              >
                Clear all
              </button>
            )}
          </label>
          <input id="plan-search" type="search" placeholder="Search by name, specialty, city…" value={query} onChange={(e) => setQuery(e.target.value)} className="pr-input" />
          <div className="max-h-64 overflow-auto rounded-(--pr-radius-lg) border divide-y" style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}>
            {doctorsQ.isLoading ? (
              <div className="p-3"><Skeleton className="h-4 w-full" /></div>
            ) : filtered.length === 0 ? (
              <div className="p-4 text-sm text-center" style={{ color: "var(--pr-text-muted)" }}>No matches.</div>
            ) : (
              filtered.map((d) => {
                const checked = selectedIds.has(d.id);
                return (
                  <label
                    key={d.id}
                    className="flex items-center gap-3 p-3 cursor-pointer transition-colors"
                    style={{ background: checked ? "color-mix(in srgb, var(--pr-brand-500) 5%, var(--pr-surface))" : "transparent" }}
                    onMouseEnter={(e) => { if (!checked) (e.currentTarget as HTMLElement).style.background = "var(--pr-surface-raised)"; }}
                    onMouseLeave={(e) => { if (!checked) (e.currentTarget as HTMLElement).style.background = "transparent"; }}
                  >
                    {checked
                      ? <CheckCircle2 size={16} style={{ color: "var(--pr-brand-600)", flexShrink: 0 }} />
                      : <Circle size={16} style={{ color: "var(--pr-text-muted)", flexShrink: 0 }} />
                    }
                    <input type="checkbox" checked={checked} onChange={() => toggle(d.id)} className="sr-only" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>{d.name}</div>
                      <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{d.specialty} · {d.city}</div>
                    </div>
                    <Badge tone={TIER_TONE[d.potential] ?? "neutral"}>{d.potential}</Badge>
                  </label>
                );
              })
            )}
          </div>
        </div>

        {planMut.error && (
          <div className="text-xs" style={{ color: "var(--pr-danger-500)" }}>{(planMut.error as Error).message}</div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button magnetic shine onClick={() => planMut.mutate()} disabled={selectedIds.size === 0 || planMut.isPending}>
            {planMut.isPending ? <Loader2 size={14} className="animate-spin" /> : <RouteIcon size={14} />}
            {route ? "Save changes" : "Plan route"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
