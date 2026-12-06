"use client";

import { api } from "@/lib/apiClient";

import { PRESENCE, PRESENCE_FILTERS, presenceOf, type PresenceGroup } from "@/lib/repPresence";
import { travelSummary } from "@/lib/travelSummary";
import { ModuleGuard } from "@/components/auth/ModuleGuard";

import { type ReactNode, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  BatteryLow, CalendarDays, ChevronRight, Clock, Coffee,
  Crosshair, MapPin, Pause, Play, Radio, RotateCcw, Search, Timer, Wifi, WifiOff, X,
} from "lucide-react";
import {
  fetchLiveTracking, fetchDailyTrail, fetchTrackingSummary, fetchOperationalTerritories,
  type LiveRep, type TrailVisit,
} from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { SearchInput } from "@/components/ui/SearchInput";
import { cn } from "@/lib/utils";

const TrackingMap = dynamic(() => import("@/components/live/TrackingMap").then((m) => m.TrackingMap), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full" />,
});

function isoToday(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

/**
 * What a manager reads when a rep has no usable fix.
 *
 * The list previously showed an aged timestamp for everyone, so "checked in
 * thirty seconds ago, first GPS point still uploading" was indistinguishable
 * from a rep who was not working — in fact such a rep did not appear at all.
 */
const LIVE_STATE_LABEL: Record<LiveRep["liveState"], string> = {
  live: "Live",
  recent: "Recently active",
  stale: "Stale",
  awaiting_location: "Tracking active — waiting for location",
  checked_out: "Checked out",
};

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

function fmtTime(unixSec: number | null): string {
  if (!unixSec) return "—";
  return new Date(unixSec * 1000).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true }) + " IST";
}

/** An ISO instant as a local clock time. */
function fmtClock(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true }) + " IST";
}

/** Minutes as `4h 12m`. Raw minutes stop being readable past an hour or two. */
function fmtDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0m";
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

function dwellMinutes(arrive: number | null, depart: number | null): number | null {
  if (!arrive || !depart || depart <= arrive) return null;
  return Math.round((depart - arrive) / 60);
}


const VISIT_STATUS_TONE: Record<string, "success" | "info" | "brand" | "danger" | "neutral"> = {
  completed: "success",
  in_progress: "info",
  planned: "brand",
  missed: "danger",
};

export default function LiveTrackingPage() {
  return (
    <ModuleGuard module="live">
      <LiveTrackingPageInner />
    </ModuleGuard>
  );
}

function LiveTrackingPageInner() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [historyDate, setHistoryDate] = useState<string>(isoToday());
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<PresenceGroup | "all">("all");
  const [territoryId, setTerritoryId] = useState<string>("");
  const [routeMode, setRouteMode] = useState<"display" | "gps">("display");

  const transportConfig = useQuery({queryKey:['field-transport-config'], queryFn:()=>api<{managerPollSeconds?:number}>('/field-days/config', {query:{transportCapability:'field_transport_v1'}}), staleTime:900_000});
  const pollMs = transportConfig.data?.managerPollSeconds === 300 ? 300_000 : 30_000;
  const summaryQ = useQuery({
    queryKey: ["tracking-summary", territoryId],
    queryFn: () => fetchTrackingSummary(territoryId || undefined),
    refetchInterval: pollMs,
    refetchIntervalInBackground: false,
  });

  const liveQ = useQuery({
    queryKey: ["tracking-live", territoryId],
    queryFn: () => fetchLiveTracking(territoryId || undefined),
    refetchInterval: pollMs,
    refetchIntervalInBackground: false,
  });

  // Territory scoping is applied server-side, so the list is only fetched to
  // populate the picker.
  const territoriesQ = useQuery({
    queryKey: ["territories-operational"],
    queryFn: fetchOperationalTerritories,
    staleTime: 5 * 60_000,
  });

  const trailQ = useQuery({
    queryKey: ["tracking-daily", selectedId, historyDate],
    queryFn: () => fetchDailyTrail(selectedId!, historyDate === isoToday() ? undefined : historyDate),
    enabled: !!selectedId,
    staleTime: 30_000,
  });

  const allReps = useMemo(() => liveQ.data?.reps ?? [], [liveQ.data]);

  // Name/territory search and presence run on the loaded page; only the
  // territory filter is a server round-trip, because that is the only one the
  // endpoint understands.
  const reps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allReps.filter((r) => {
      if (statusFilter !== "all" && PRESENCE[presenceOf(r)].group !== statusFilter) return false;
      if (!q) return true;
      return r.name.toLowerCase().includes(q) || (r.territory?.name ?? "").toLowerCase().includes(q);
    });
  }, [allReps, search, statusFilter]);

  const summary = summaryQ.data;
  const selectedRep = reps.find((r) => r.mrId === selectedId) ?? null;
  const hasFilters = search.trim() !== "" || statusFilter !== "all" || territoryId !== "";

  // `undefined` means "show the whole route"; a number scrubs to that point.
  const [playbackIndex, setPlaybackIndex] = useState<number | undefined>(undefined);

  function handleRepSelect(id: string) {
    // A scrub position from the previous rep's route is meaningless on the
    // next one, so always reset it alongside the selection.
    setPlaybackIndex(undefined);
    setRouteMode("display");
    if (selectedId === id) { setSelectedId(null); return; }
    setSelectedId(id);
    setHistoryDate(isoToday());
  }

  return (
    <div className="space-y-4 h-[calc(100vh-180px)] min-h-130 flex flex-col">
      {/* Header */}
      <PageHeader
        eyebrow="Live field visibility"
        title="Live Tracking"
        description="Real-time rep positions and full day route history."
        actions={
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-5">
            <KpiPill icon={<Radio size={13} />} label="Online" value={summary ? String(summary.online) : "—"} color="var(--pr-success)" />
            <KpiPill icon={<Crosshair size={13} />} label="Away" value={summary ? String(summary.away) : "—"} color="var(--pr-warning)" />
            {/* Offline is the count a manager chases, and it was the one number
                the header never showed. */}
            <KpiPill icon={<WifiOff size={13} />} label="Offline" value={summary ? String(summary.offline) : "—"} color="var(--pr-danger)" />
            <KpiPill icon={<Coffee size={13} />} label="On break" value={summary ? String(summary.onBreak ?? 0) : "—"} color="var(--pr-info)" />
            <KpiPill icon={<MapPin size={13} />} label="Team" value={summary ? String(summary.totalMrs) : "—"} />
          </div>
        }
      />

      {/* Main layout */}
      <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-0">
        {/* Rep list sidebar */}
        <aside
          className="lg:w-[320px] rounded-(--pr-radius-lg) border overflow-hidden flex flex-col"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
        >
          <div className="px-4 py-3 border-b text-xs uppercase tracking-wider flex items-center justify-between"
            style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
            <span>Field Team ({reps.length}{reps.length !== allReps.length ? ` of ${allReps.length}` : ""})</span>
            <button onClick={() => liveQ.refetch()} title="Refresh" className="opacity-60 hover:opacity-100">
              <RotateCcw size={12} />
            </button>
          </div>

          {/* Filters — a 40-rep sidebar was previously an unsearchable scroll. */}
          <div className="px-3 py-2 border-b space-y-2" style={{ borderColor: "var(--pr-border)" }}>
            <SearchInput size="compact" placeholder="Search team member or Headquarter…" aria-label="Search field team" value={search} onChange={(e) => setSearch(e.target.value)} />
            {(territoriesQ.data?.length ?? 0) > 0 && (
              <select
                className="pr-input text-xs py-1.5"
                aria-label="Filter by territory"
                value={territoryId}
                onChange={(e) => { setTerritoryId(e.target.value); setSelectedId(null); }}
              >
                <option value="">All territories</option>
                {territoriesQ.data!.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
            <div className="flex flex-wrap gap-1">
              {PRESENCE_FILTERS.map(({ id, label }) => (
                <button
                  key={id}
                  onClick={() => setStatusFilter(id)}
                  className="rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors"
                  style={{
                    borderColor: statusFilter === id ? "var(--pr-brand-500)" : "var(--pr-border)",
                    background: statusFilter === id ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
                    color: statusFilter === id ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                  }}
                >
                  {label}
                </button>
              ))}
              {hasFilters && (
                <button
                  onClick={() => { setSearch(""); setStatusFilter("all"); setTerritoryId(""); }}
                  className="ml-auto text-xs underline"
                  style={{ color: "var(--pr-text-muted)" }}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {liveQ.isLoading ? (
            <div className="p-4 space-y-2">
              {[1, 2, 3].map(i => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : liveQ.isError ? (
            <div className="p-4">
              <EmptyState
                Icon={WifiOff}
                title="Couldn't load reps"
                description="We couldn't reach live tracking. Check your connection and try again."
                action={<Button variant="secondary" onClick={() => liveQ.refetch()}><RotateCcw size={14} /> Retry</Button>}
              />
            </div>
          ) : reps.length === 0 ? (
            hasFilters ? (
              <EmptyState
                Icon={Search}
                title="Nothing matches"
                description="Try a different search, status, or territory."
                action={<Button variant="secondary" onClick={() => { setSearch(""); setStatusFilter("all"); setTerritoryId(""); }}>Clear filters</Button>}
              />
            ) : (
              <EmptyState Icon={MapPin} title="No reps tracked" description="Reps appear once they start a field day from the mobile app." />
            )
          ) : (
            <ul className="flex-1 overflow-y-auto" role="list">
              {reps.map((r) => {
                const active = selectedId === r.mrId;
                return (
                  <li key={r.mrId} className="border-b" style={{ borderColor: "var(--pr-border)" }}>
                    <div className={cn("flex items-stretch", active && "bg-[var(--pr-surface-raised)]")}>
                    <button
                      type="button"
                      onClick={() => handleRepSelect(r.mrId)}
                      aria-pressed={active}
                      className={cn(
                        "min-w-0 flex-1 text-left px-4 py-3 transition-colors flex items-start gap-3 hover:bg-(--pr-surface-raised)",
                      )}
                    >
                      <span
                        className={cn("relative mt-1.5 inline-block w-2.5 h-2.5 rounded-full shrink-0", PRESENCE[presenceOf(r)].pulse && "pr-pulse-ring")}
                        style={{ background: PRESENCE[presenceOf(r)].dot }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate flex items-center gap-2">
                          {r.name}
                          {r.role === "manager" && <Badge tone="info">Manager</Badge>}
                          {r.battery != null && r.battery < 20 && (
                            <BatteryLow size={12} style={{ color: "var(--pr-danger)" }} />
                          )}
                        </div>
                        <div className="text-xs truncate" style={{ color: "var(--pr-text-secondary)" }}>
                          {r.territory?.name ?? "—"} · {r.todayVisits} visit{r.todayVisits === 1 ? "" : "s"}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge tone={PRESENCE[presenceOf(r)].tone}>{PRESENCE[presenceOf(r)].label}</Badge>
                          {/* The pill already says On break / Checked out; the
                              field-day badge only adds something otherwise. */}
                          {!["on_break", "checked_out"].includes(presenceOf(r)) && (
                            <Badge tone={r.fieldDay?.status === "active" ? "success" : r.fieldDay?.status === "auto_closed" ? "warning" : "neutral"}>
                              {!r.fieldDay ? "Field day not started" : r.fieldDay.status === "active" ? "Field day active" : r.fieldDay.status === "paused" ? "On break" : r.fieldDay.status.replaceAll("_", " ")}
                            </Badge>
                          )}
                          {r.fieldDay && <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.fieldDay.completedStops}/{r.fieldDay.plannedStops} stops</span>}
                          {(r.fieldDay?.sessionCount ?? 0) > 1 && <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.fieldDay!.sessionCount} check-ins</span>}
                        </div>
                        <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                          {/* "Waiting for location" beats a fabricated
                              timestamp for a rep who has checked in but whose
                              first fix has not landed. */}
                          {r.lastSeen ? `${relativeTime(r.lastSeen)} · ${fmtClock(r.lastSeen)}` : LIVE_STATE_LABEL[r.liveState]}
                          {r.battery != null && ` · 🔋${r.battery}%`}
                          {r.speed != null && r.speed > 2 && ` · ${r.speed.toFixed(0)} km/h`}
                        </div>
                      </div>
                      {active && <ChevronRight size={14} className="mt-1 shrink-0" style={{ color: "var(--pr-text-muted)" }} />}
                    </button>
                    {(r.fieldDay?.openAlerts.length ?? 0) > 0 && (
                      <Link
                        href={`/field-days?session=${encodeURIComponent(r.fieldDay!.id)}&alert=${encodeURIComponent(r.fieldDay!.openAlerts[0]!.id)}`}
                        className="m-2 ml-0 self-center rounded-(--pr-radius-md) px-2 py-1 text-xs font-semibold"
                        style={{ color: "var(--pr-danger)", background: "color-mix(in srgb, var(--pr-danger) 10%, transparent)" }}
                        aria-label={`View ${r.fieldDay!.openAlerts.length} Field Day alert${r.fieldDay!.openAlerts.length === 1 ? "" : "s"} for ${r.name}`}
                      >
                        {r.fieldDay!.openAlerts.length} alert{r.fieldDay!.openAlerts.length === 1 ? "" : "s"}
                      </Link>
                    )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Map */}
        <div
          className="flex-1 rounded-(--pr-radius-lg) border overflow-hidden min-h-100"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
        >
          {liveQ.isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : liveQ.isError ? (
            <EmptyState
              Icon={WifiOff}
              title="Live map unavailable"
              description="We couldn't load GPS data. Check your connection and try again."
              action={<Button variant="secondary" onClick={() => liveQ.refetch()}><RotateCcw size={14} /> Retry</Button>}
            />
          ) : reps.length === 0 ? (
            <EmptyState Icon={MapPin} title="No GPS data yet" description="Reps appear on map after check-in from the mobile app." />
          ) : (
            <TrackingMap
              reps={reps}
              selectedId={selectedId}
              onSelect={handleRepSelect}
              trail={trailQ.data?.verifiedTrail ?? trailQ.data?.trail}
              segments={trailQ.data?.segments}
              trailVisits={trailQ.data?.visits}
              playbackIndex={playbackIndex}
              routeMode={routeMode}
              gaps={trailQ.data?.stats.travelDiagnostics?.gaps}
            />
          )}
        </div>

        {/* History panel — appears when a rep is selected */}
        {selectedId && (
          <div
            className="lg:w-90 rounded-(--pr-radius-lg) border flex flex-col overflow-hidden"
            style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
          >
            {/* Panel header */}
            <div className="px-4 py-3 border-b flex items-center justify-between gap-2" style={{ borderColor: "var(--pr-border)" }}>
              <div className="min-w-0">
                <div className="text-sm font-semibold truncate" style={{ color: "var(--pr-text-primary)" }}>
                  {selectedRep?.name ?? "Rep"}
                </div>
                {selectedRep && (
                  <Badge tone={PRESENCE[presenceOf(selectedRep)].tone}>
                    {PRESENCE[presenceOf(selectedRep)].group === "online" && <Wifi size={10} className="inline mr-1" />}
                    {presenceOf(selectedRep) === "offline" && <WifiOff size={10} className="inline mr-1" />}
                    {PRESENCE[presenceOf(selectedRep)].label}
                  </Badge>
                )}
              </div>
              <button onClick={() => setSelectedId(null)} className="p-1 rounded-lg opacity-60 hover:opacity-100" style={{ border: "1px solid var(--pr-border)" }}>
                <X size={14} />
              </button>
            </div>

            {/* Date picker */}
            <div className="px-4 py-2 border-b flex items-center gap-2" style={{ borderColor: "var(--pr-border)" }}>
              <CalendarDays size={13} style={{ color: "var(--pr-text-muted)" }} />
              <input
                type="date"
                max={isoToday()}
                value={historyDate}
                onChange={(e) => { setHistoryDate(e.target.value); setPlaybackIndex(undefined); }}
                className="pr-input text-xs flex-1 py-1"
              />
            </div>

            {/* Stats bar */}
            {trailQ.isLoading ? (
              <div className="p-4 space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : trailQ.data ? (
              <div className="flex-1 overflow-y-auto">
                {trailQ.data.fieldDay && (
                  <div className="border-b px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase" style={{ color: "var(--pr-text-muted)" }}>Field day</span>
                      <Badge tone={trailQ.data.fieldDay.requiresReview ? "warning" : trailQ.data.fieldDay.status === "active" ? "success" : "neutral"}>
                        {trailQ.data.fieldDay.status === "active" ? "Field day active" : trailQ.data.fieldDay.status === "paused" ? "On break" : trailQ.data.fieldDay.status.replaceAll("_", " ")}
                      </Badge>
                    </div>
                    <div className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                      GPS {trailQ.data.fieldDay.captureState?.replaceAll("_", " ") ?? trailQ.data.fieldDay.trackingHealth}
                      {` · Upload ${trailQ.data.fieldDay.uploadState?.replaceAll("_", " ") ?? "unknown"}`}
                      {(trailQ.data.fieldDay.pendingPoints ?? 0) > 0 && ` · ${trailQ.data.fieldDay.pendingPoints} pending`}
                      {trailQ.data.fieldDay.effectiveCheckoutAt && ` | effective checkout ${fmtClock(trailQ.data.fieldDay.effectiveCheckoutAt)}`}
                    </div>
                    <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      Last captured: {trailQ.data.fieldDay.clientLastCapturedAt || trailQ.data.fieldDay.lastEvidenceAt
                        ? relativeTime(trailQ.data.fieldDay.clientLastCapturedAt ?? trailQ.data.fieldDay.lastEvidenceAt!)
                        : "not available"}
                      {trailQ.data.fieldDay.lastEvidenceReceivedAt && ` · Last received: ${relativeTime(trailQ.data.fieldDay.lastEvidenceReceivedAt)}`}
                    </div>
                    {trailQ.data.displaySource === "road_matched" && (
                      <div className="mt-2 flex items-center gap-2">
                        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {routeMode === "display" ? "Estimated road path" : "Verified GPS evidence"}
                        </span>
                        <button
                          type="button"
                          className="rounded-full border px-2 py-0.5 text-xs font-medium"
                          style={{ borderColor: "var(--pr-border)", color: "var(--pr-brand-600)" }}
                          onClick={() => setRouteMode((mode) => mode === "display" ? "gps" : "display")}
                        >
                          {routeMode === "display" ? "Show GPS evidence" : "Show road path"}
                        </button>
                      </div>
                    )}
                    {trailQ.data.fieldDay.alerts.length > 0 && (
                      <Link
                        href={`/field-days?session=${encodeURIComponent(trailQ.data.fieldDay.id)}&alert=${encodeURIComponent(trailQ.data.fieldDay.alerts[0]!.id)}`}
                        className="mt-2 inline-block text-xs font-medium underline"
                        style={{ color: "var(--pr-danger)" }}
                      >
                        {trailQ.data.fieldDay.alerts.length} evidence alert{trailQ.data.fieldDay.alerts.length === 1 ? "" : "s"} require attention
                      </Link>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-4 gap-px border-b" style={{ borderColor: "var(--pr-border)", background: "var(--pr-border)" }}>
                  {[
                    { label: "Distance", value: `${trailQ.data.stats.distanceKm.toFixed(1)} km` },
                    // Summed across check-ins, so a lunch break is not counted
                    // as time on the road.
                    { label: "Active", value: fmtDuration(trailQ.data.stats.activeMin) },
                    { label: "Check-ins", value: String(trailQ.data.segments.length || 1) },
                    { label: "Visits", value: String(trailQ.data.visits.length) },
                  ].map(({ label, value }) => (
                    <div key={label} className="py-3 px-2 text-center" style={{ background: "var(--pr-surface)" }}>
                      <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
                      <div className="text-sm font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
                    </div>
                  ))}
                </div>

                {/* Work sessions. A day used to be one unbroken block, so a rep
                    who checked out for lunch looked identical to one who
                    worked straight through. */}
                {trailQ.data.segments.length > 1 && (
                  <div className="border-b px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
                    <div className="text-xs font-semibold uppercase" style={{ color: "var(--pr-text-muted)" }}>Work sessions</div>
                    <ol className="mt-2 space-y-1">
                      {trailQ.data.segments.map((segment) => (
                        <li key={segment.id} className="flex items-baseline justify-between gap-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                          <span className="tabular-nums">
                            {fmtClock(segment.startedAt)} &ndash; {segment.endedAt ? fmtClock(segment.effectiveEndAt ?? segment.endedAt) : "now"}
                          </span>
                          <span className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>
                            {fmtDuration(segment.activeMin)} &middot; {segment.distanceKm.toFixed(1)} km
                          </span>
                          {segment.status === "auto_closed" && <Badge tone="warning">no checkout</Badge>}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Route playback — the day's trail was static before, so
                    "where were they at 3pm?" could only be answered by
                    counting pins. */}
                {(trailQ.data.verifiedTrail ?? trailQ.data.trail).length > 1 && (
                  <RoutePlayback
                    trail={trailQ.data.verifiedTrail ?? trailQ.data.trail}
                    index={playbackIndex}
                    onIndexChange={setPlaybackIndex}
                  />
                )}

                {/* Speed row */}
                {trailQ.data.stats.avgSpeed > 0 && (
                  <div className="px-4 py-2 border-b text-xs flex gap-4" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                    <span>Avg speed: <strong style={{ color: "var(--pr-text-primary)" }}>{trailQ.data.stats.avgSpeed} km/h</strong></span>
                    <span>Max: <strong style={{ color: "var(--pr-text-primary)" }}>{trailQ.data.stats.maxSpeed} km/h</strong></span>
                  </div>
                )}

                {trailQ.data.stats.travelDiagnostics && (() => {
                  const summary = travelSummary(trailQ.data.stats.travelDiagnostics);
                  return (
                    <div className="border-b px-4 py-2 text-xs space-y-1" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                      {summary.estimatedLine && <div style={{ color: "var(--pr-text-secondary)" }}>{summary.estimatedLine}</div>}
                      {summary.gapLines.length > 0 && (
                        <ul className="space-y-0.5">
                          {summary.gapLines.slice(0, 5).map((line) => (
                            <li key={line} className="flex items-center gap-1.5">
                              <span aria-hidden className="inline-block h-0 w-4 border-t-2 border-dashed" style={{ borderColor: "var(--pr-warning-500)" }} />
                              {line}
                            </li>
                          ))}
                          {summary.gapLines.length > 5 && <li>and {summary.gapLines.length - 5} more</li>}
                        </ul>
                      )}
                      <div>{summary.pointsLine}</div>
                      {summary.skippedLine && <div>{summary.skippedLine}</div>}
                      {summary.legacyLine && <div>{summary.legacyLine}</div>}
                    </div>
                  );
                })()}

                {/* Visit timeline */}
                {trailQ.data.visits.length === 0 ? (
                  <div className="py-8 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>
                    No visits on this date.
                  </div>
                ) : (
                  <div className="p-3 space-y-2">
                    <div className="text-xs uppercase tracking-wide px-1" style={{ color: "var(--pr-text-muted)" }}>
                      Visit Timeline
                    </div>
                    {trailQ.data.visits.map((v: TrailVisit, idx: number) => {
                      const dwell = dwellMinutes(v.arriveTs, v.departTs);
                      return (
                        <div
                          key={v.id}
                          className="rounded-(--pr-radius-md) p-3 space-y-1.5"
                          style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="flex items-center justify-center w-5 h-5 rounded-full text-xs font-bold text-white shrink-0"
                                style={{ background: "var(--pr-brand)" }}>{idx + 1}</span>
                              <span className="text-xs font-semibold truncate" style={{ color: "var(--pr-text-primary)" }}>{v.doctorName}</span>
                            </div>
                            <Badge tone={VISIT_STATUS_TONE[v.status] ?? "neutral"}>
                              {v.status.replace("_", " ")}
                            </Badge>
                          </div>
                          {(v.arriveTs || v.scheduledAt) && (
                            <div className="flex items-center gap-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                              <span className="flex items-center gap-1">
                                <Clock size={10} />
                                {v.arriveTs ? fmtTime(v.arriveTs) : fmtClock(v.scheduledAt!)}
                                {v.departTs && v.departTs !== v.arriveTs && ` → ${fmtTime(v.departTs)}`}
                              </span>
                              {dwell && (
                                <span className="flex items-center gap-1">
                                  <Timer size={10} />
                                  {dwell} min
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Trail info */}
                {trailQ.data.stats.pointCount === 0 && trailQ.data.visits.length === 0 && (
                  <div className="py-10 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>
                    No trail data for this date.
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Scrub through a day's route.
 *
 * Playback advances one trail point per tick rather than in real time — a
 * nine-hour day at wall-clock speed is unwatchable, and the points are the
 * only resolution the data actually has.
 */
function RoutePlayback({ trail, index, onIndexChange }: {
  trail: [number, number, number, number, number?][];
  index: number | undefined;
  onIndexChange: (next: number | undefined) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const last = trail.length - 1;
  const current = index ?? last;

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      onIndexChange(current >= last ? 0 : current + 1);
    }, 240);
    return () => clearInterval(timer);
  }, [playing, current, last, onIndexChange]);

  // Reaching the end stops playback rather than looping silently forever.
  useEffect(() => {
    if (playing && index === last) setPlaying(false);
  }, [playing, index, last]);

  const point = trail[current];

  return (
    <div className="border-b px-4 py-2.5 space-y-1.5" style={{ borderColor: "var(--pr-border)" }}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={playing ? "Pause playback" : "Play route"}
          onClick={() => {
            if (!playing && (index == null || index >= last)) onIndexChange(0);
            setPlaying((p) => !p);
          }}
          className="rounded-full p-1.5"
          style={{ border: "1px solid var(--pr-border)", color: "var(--pr-brand-600)" }}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          value={current}
          aria-label="Route playback position"
          onChange={(e) => { setPlaying(false); onIndexChange(Number(e.target.value)); }}
          className="flex-1"
        />
        <button
          type="button"
          onClick={() => { setPlaying(false); onIndexChange(undefined); }}
          className="text-xs underline shrink-0"
          style={{ color: "var(--pr-text-muted)" }}
        >
          Full route
        </button>
      </div>
      {point && (
        <div className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
          {fmtTime(point[2])} · {Math.round(point[3])} km/h · point {current + 1} of {trail.length}
        </div>
      )}
    </div>
  );
}

function KpiPill({ icon, label, value, color }: { icon: ReactNode; label: string; value: string; color?: string }) {
  return (
    <div className="rounded-(--pr-radius-md) border px-3 py-2 min-w-25"
      style={{ borderColor: "color-mix(in oklab, white 20%, var(--pr-border))", background: "color-mix(in oklab, white 74%, transparent)" }}>
      <div className="inline-flex items-center gap-1 text-xs uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
        {icon}{label}
      </div>
      <div className="mt-1 text-lg font-semibold" style={{ color: color ?? "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}
