"use client";

import { usePermStore } from "@/stores/permStore";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays, MapPin, Pill, Receipt, CheckCircle2, ChevronLeft, ChevronRight,
  Circle, XCircle, GripVertical, Lightbulb, Route, Clock, StickyNote, Users, RotateCw, Plus,
} from "lucide-react";
import {
  fetchDailyPlan, fetchPlannerToday, savePlannerOrder, fetchPlannerSuggestions, fetchTeam,
  type PlannerSlot,
} from "@/lib/api";
import { quantityText, quantitySummary } from "@/lib/product-units";
import Link from "next/link";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { useAuthStore } from "@/stores/authStore";
import { workTypeLabel } from "@/lib/workType";

/* ── helpers ──────────────────────────────────────────────────────────── */
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function shiftDay(date: string, delta: number) {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(y!, (m ?? 1) - 1, (d ?? 1) + delta);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}
function fmtCurrency(n: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);
}
function fmtDate(date: string) {
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}
function fmtTime(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

const TYPE_LABEL: Record<string, string> = {
  doctor: "Doctor", chemist: "Chemist", stockist: "Stockist", farm: "Farm",
};
// Leaflet touches `window` at module scope, so the map may only load in the
// browser — same treatment RoutePlannerMap and NearbyStopsMap get.
const DayStopsMap = dynamic(
  () => import("@/components/daily-plan/DayStopsMap").then((m) => m.DayStopsMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[420px] w-full animate-pulse rounded-xl" style={{ background: "var(--pr-surface-raised)" }} />
    ),
  },
);

const TYPE_TONE: Record<string, "brand" | "info" | "warning" | "success"> = {
  doctor: "brand", chemist: "info", stockist: "warning", farm: "success",
};

/* ── date navigator ───────────────────────────────────────────────────── */
function DateNav({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  const today = todayStr();
  return (
    <div className="flex items-center gap-1 rounded-(--pr-radius-md) border px-1 py-1"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <button type="button" onClick={() => onChange(shiftDay(date, -1))}
        className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)" aria-label="Previous day">
        <ChevronLeft size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      <input
        type="date"
        className="pr-input border-0 bg-transparent text-sm font-semibold shadow-none"
        value={date}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        aria-label="Pick a date"
      />
      <button type="button" onClick={() => onChange(shiftDay(date, 1))}
        className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)" aria-label="Next day">
        <ChevronRight size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      {date !== today && (
        <button type="button" onClick={() => onChange(today)}
          className="ml-1 rounded-lg px-2 py-1 text-xs font-medium"
          style={{ color: "var(--pr-brand-600)", background: "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
          Today
        </button>
      )}
    </div>
  );
}

/* ── progress dial ────────────────────────────────────────────────────── */
function ProgressDial({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.min(100, Math.round((done / total) * 100));
  const R = 26;
  const C = 2 * Math.PI * R;
  return (
    <div className="flex items-center gap-3">
      <svg width={64} height={64} viewBox="0 0 64 64" className="shrink-0 -rotate-90">
        <circle cx={32} cy={32} r={R} fill="none" strokeWidth={6}
          stroke="color-mix(in srgb, var(--pr-text-muted) 18%, transparent)" />
        <circle cx={32} cy={32} r={R} fill="none" strokeWidth={6} strokeLinecap="round"
          stroke={pct >= 100 ? "var(--pr-success-500)" : "var(--pr-brand-500)"}
          strokeDasharray={C} strokeDashoffset={C - (C * pct) / 100}
          style={{ transition: "stroke-dashoffset var(--pr-dur-xslow) var(--pr-ease)" }} />
      </svg>
      <div>
        <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{pct}%</div>
        <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{done} of {total} done</div>
      </div>
    </div>
  );
}

/* ── stat tile ────────────────────────────────────────────────────────── */
function Stat({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <div className="text-xs uppercase tracking-widest font-semibold" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums" style={{ color: tone ?? "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}

/* ── suggested slate (today only) ─────────────────────────────────────── */
function SuggestedRoute({ slots, onReorder, saving }: {
  slots: PlannerSlot[];
  onReorder: (ordered: PlannerSlot[]) => void;
  saving: boolean;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  // Stops are laid on the clock from 09:00, each preceded by its travel leg.
  const timed = useMemo(() => {
    let cursor = 9 * 60;
    return slots.map((s, i) => {
      if (i > 0) cursor += 15;
      const at = cursor;
      cursor += s.estimatedMinutes;
      return { slot: s, startMinutes: at };
    });
  }, [slots]);

  function label(mins: number) {
    const h = Math.floor(mins / 60) % 24;
    const m = mins % 60;
    const suffix = h >= 12 ? "pm" : "am";
    const hh = h % 12 === 0 ? 12 : h % 12;
    return `${hh}:${String(m).padStart(2, "0")} ${suffix}`;
  }

  function drop(target: number) {
    if (dragIndex === null || dragIndex === target) { setDragIndex(null); setOverIndex(null); return; }
    const next = [...slots];
    const [moved] = next.splice(dragIndex, 1);
    next.splice(target, 0, moved!);
    setDragIndex(null);
    setOverIndex(null);
    onReorder(next);
  }

  return (
    <section className="pr-panel p-5">
      <div className="mb-4 flex items-center justify-between gap-3 flex-wrap">
        <SectionEyebrow label={`Suggested route · ${slots.length} stops`} />
        <span className="flex items-center gap-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {saving && <RotateCw size={12} className="animate-spin" />}
          Drag to reorder — saved for today
        </span>
      </div>

      <ol className="space-y-1">
        {timed.map(({ slot, startMinutes }, i) => (
          <li
            key={slot.doctorId}
            draggable
            onDragStart={() => setDragIndex(i)}
            onDragOver={(e) => { e.preventDefault(); setOverIndex(i); }}
            onDragLeave={() => setOverIndex((v) => (v === i ? null : v))}
            onDrop={() => drop(i)}
            onDragEnd={() => { setDragIndex(null); setOverIndex(null); }}
            className="flex items-center gap-3 rounded-(--pr-radius-md) border p-3 transition-colors"
            style={{
              borderColor: overIndex === i ? "var(--pr-brand-500)" : "var(--pr-border)",
              background: dragIndex === i ? "var(--pr-surface-raised)" : "var(--pr-surface)",
              opacity: dragIndex === i ? 0.5 : 1,
              cursor: "grab",
            }}
          >
            <GripVertical size={14} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold"
              style={{
                background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
                color: "var(--pr-brand-600)",
              }}>
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium" style={{ color: "var(--pr-text-primary)" }}>{slot.doctorName}</div>
              <div className="truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                {[slot.specialty, slot.clinicName ?? slot.city].filter(Boolean).join(" · ") || "—"}
                {slot.daysSinceLastVisit != null && ` · last seen ${slot.daysSinceLastVisit}d ago`}
                {slot.daysSinceLastVisit == null && " · never visited"}
              </div>
            </div>
            <span className="hidden shrink-0 items-center gap-1 text-xs tabular-nums sm:flex" style={{ color: "var(--pr-text-muted)" }}>
              <Clock size={11} /> {label(startMinutes)} · {slot.estimatedMinutes}m
            </span>
            <Badge tone={slot.tier === "A" ? "success" : slot.tier === "B" ? "brand" : "neutral"}>
              {slot.tier}
            </Badge>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ── page ─────────────────────────────────────────────────────────────── */
export default function DailyPlanPage() {
  const role = useAuthStore((s) => s.user?.role);
  // Samples is a Pro feature: no card when the company's plan leaves it out.
  const canSamples = usePermStore((s) => s.can("samples"));
  const isManager = role === "manager" || role === "admin" || role === "super_admin";
  const qc = useQueryClient();
  const { toast } = useToast();

  const [date, setDate] = useState(todayStr());
  const [repId, setRepId] = useState<string>("");
  const isToday = date === todayStr();
  const isOwnToday = isToday && !repId;

  const planQ = useQuery({
    queryKey: ["daily-plan", date, repId],
    queryFn: () => fetchDailyPlan(date, repId || undefined),
  });
  // Route planning is driven only by the immutable approved field revision.
  // Non-field and missing-plan days must not query or display a fallback slate.
  const showPlanner = isOwnToday
    && planQ.data?.approvalStatus === "approved"
    && planQ.data?.workType === "field";
  const teamQ = useQuery({ queryKey: ["team"], queryFn: fetchTeam, enabled: isManager });
  const plannerQ = useQuery({
    queryKey: ["planner", "today"],
    queryFn: fetchPlannerToday,
    enabled: showPlanner,
    retry: false,
  });
  const suggestQ = useQuery({
    queryKey: ["planner", "suggestions"],
    queryFn: fetchPlannerSuggestions,
    enabled: showPlanner,
    retry: false,
  });

  // Optimistic local order so a drag feels instant; the server call only
  // persists it.
  const [localOrder, setLocalOrder] = useState<PlannerSlot[] | null>(null);
  const reorderMut = useMutation({
    mutationFn: (ordered: PlannerSlot[]) => savePlannerOrder(ordered.map((s) => s.doctorId)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["planner", "today"] }),
    onError: () => toast({ title: "Could not save that order", tone: "danger" }),
  });

  const plan = planQ.data;
  const slate = localOrder ?? plannerQ.data?.slots ?? [];
  const suggestions = suggestQ.data?.suggestions ?? [];

  // Each stop carries its own status now, resolved server-side by matching the
  // stop to its visit on target id.
  //
  // This used to correlate them by *name*: two chemists in a town share a name
  // often enough that the wrong stop was struck through — showing a client as
  // visited who had not been, and one who had been as still pending.
  const missedCount = plan?.missedCount ?? 0;
  const plannedDone = plan?.plannedCompletedCount ?? 0;
  const additionalIds = useMemo(
    () => new Set((plan?.additionalVisits ?? []).map((v) => v.id)),
    [plan],
  );
  const progressTotal = plan ? (plan.plannedCount > 0 ? plan.plannedCount : plan.completedVisits.length) : 0;
  const sampleUnits = (plan?.samplesGiven ?? []).reduce((s, x) => s + x.quantity, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Field"
        title="Daily Plan"
        description="What's on for the day, and what actually happened."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isManager && (
              <select
                className="pr-input text-sm"
                value={repId}
                onChange={(e) => setRepId(e.target.value)}
                aria-label="View a rep's day"
              >
                <option value="">My day</option>
                {(teamQ.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            )}
            <DateNav date={date} onChange={setDate} />
            {/* Add Visit, as mobile has (TC04). Only on your own day: a
                manager viewing a rep's plan would otherwise be logging a
                visit against themselves, which is not what the button reads
                as. The date carries through so the visit lands on the day
                being looked at, not today. */}
            {showPlanner && (
              <Link href={`/visits/new?date=${date}`}>
                <Button magnetic shine><Plus size={14} /> Add visit</Button>
              </Link>
            )}
          </div>
        }
      />

      <div className="flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        <CalendarDays size={14} style={{ color: "var(--pr-text-muted)" }} />
        {fmtDate(date)}
        {plan?.workType && <Badge tone="neutral">{workTypeLabel(plan.workType)}</Badge>}
        {repId && <Badge tone="info"><Users size={11} /> {(teamQ.data ?? []).find((m) => m.id === repId)?.name ?? "Rep"}</Badge>}
      </div>

      {planQ.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)}
        </div>
      ) : planQ.isError ? (
        <EmptyState Icon={CalendarDays} title="Couldn't load this day"
          description="Something went wrong fetching the plan. Try again in a moment." />
      ) : !plan ? (
        <EmptyState Icon={CalendarDays} title="No data" description="Nothing recorded for this day." />
      ) : (
        <>
          <section className="pr-panel p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="flex items-center gap-2 font-semibold"><Clock size={16} /> Attendance requirement</h2>
                <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {plan.workType == null
                    ? "No approved plan exists for this date."
                    : ["leave", "holiday"].includes(plan.workType)
                      ? `Approved ${workTypeLabel(plan.workType)}: no attendance is required.`
                      : ["office", "meeting", "training", "travel"].includes(plan.workType)
                        ? `${workTypeLabel(plan.workType)} requires one verified mobile check-in, checkout, and a short activity confirmation.`
                        : "Approved field day: mobile check-in and checkout are required."}
                </p>
                {(plan.attendance.checkedInAt || plan.attendance.checkedOutAt) && (
                  <p className="mt-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {plan.attendance.checkedInAt && `Checked in ${fmtTime(plan.attendance.checkedInAt)}`}
                    {plan.attendance.checkedOutAt && ` · Checked out ${fmtTime(plan.attendance.checkedOutAt)}`}
                  </p>
                )}
                {plan.plannedActivity && (
                  <p className="mt-2 text-sm"><strong>Planned activity:</strong> {plan.plannedActivity}</p>
                )}
                {plan.completedOutcome && (
                  <p className="mt-2 text-sm"><strong>Completed outcome:</strong> {plan.completedOutcome}</p>
                )}
                {plan.attendance.reviewReasons.length > 0 && (
                  <p className="mt-2 text-xs" style={{ color: "var(--pr-warning-600)" }}>
                    Review: {plan.attendance.reviewReasons.map((reason) => reason.replaceAll("_", " ")).join(", ")}
                  </p>
                )}
                {plan.attendance.review && (
                  <p className="mt-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {plan.attendance.review.currentReviewerName
                      ? `With ${plan.attendance.review.currentReviewerName}`
                      : plan.attendance.review.decidedByName
                        ? `${plan.attendance.review.status} by ${plan.attendance.review.decidedByName}`
                        : `Review ${plan.attendance.review.status}`}
                    {plan.attendance.review.decisionComment ? ` · ${plan.attendance.review.decisionComment}` : ""}
                  </p>
                )}
              </div>
              <Badge tone={plan.attendance.state === "completed" ? "success" : plan.attendance.state === "review_required" ? "warning" : "info"}>
                {plan.attendance.state.replaceAll("_", " ")}
              </Badge>
            </div>
          </section>

          {/* At-a-glance */}
          <section className="pr-panel p-5">
            <div className="flex flex-wrap items-center gap-6">
              {/* Progress is against the *plan*: `completedCount` includes
                  unplanned calls, so using it here showed a rep who worked
                  entirely off-plan as fully done. */}
              <ProgressDial done={plan.plannedCount > 0 ? plannedDone : plan.completedCount} total={progressTotal} />
              <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-5">
                <Stat label="Planned" value={plan.plannedCount} />
                <Stat label="Completed" value={plan.plannedCount > 0 ? plannedDone : plan.completedCount} tone="var(--pr-success-500)" />
                <Stat label="Missed" value={missedCount} tone={missedCount > 0 ? "var(--pr-warning-500)" : undefined} />
                <Stat label="Additional" value={plan.additionalVisits.length} tone={plan.additionalVisits.length > 0 ? "var(--pr-info-500)" : undefined} />
                <Stat label="Expenses" value={fmtCurrency(plan.totalExpense)} />
              </div>
            </div>
            {plan.estimatedKm != null && (
              <p className="mt-3 flex items-center gap-1.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                <Route size={12} /> Planned route approx {plan.estimatedKm} km
              </p>
            )}
          </section>

          {/* Nudges */}
          {showPlanner && suggestions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <span key={s.doctorId}
                  className="inline-flex items-center gap-1.5 rounded-(--pr-radius-md) border px-3 py-1.5 text-xs font-medium"
                  style={{
                    borderColor: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)",
                    background: "color-mix(in srgb, var(--pr-warning-500) 8%, transparent)",
                    color: "var(--pr-text-secondary)",
                  }}
                  title={s.subtitle ?? undefined}
                >
                  <Lightbulb size={12} style={{ color: "var(--pr-warning-500)" }} />
                  {s.title}
                </span>
              ))}
            </div>
          )}

          {/* Suggested route — only for your own day, today */}
          {showPlanner && slate.length > 0 && (
            <SuggestedRoute
              slots={slate}
              saving={reorderMut.isPending}
              onReorder={(ordered) => { setLocalOrder(ordered); reorderMut.mutate(ordered); }}
            />
          )}

          {/* The day on a map: bigger than mobile's, because web is for
              monitoring a route rather than walking it. Pins are numbered in
              plan order and coloured by status, so adherence reads at a glance. */}
          {plan.workType === "field" && <section className="pr-panel p-5">
            <h2 className="mb-3 flex items-center gap-2 font-semibold">
              <Route size={16} /> Route overview
            </h2>
            <DayStopsMap stops={plan.plannedStops} />
          </section>}

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Planned stops */}
            <div className="pr-card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold"><MapPin size={16} /> Planned stops</h2>
                <Badge tone="info">{plan.plannedCount}</Badge>
              </div>
              {plan.plannedStops.length === 0 ? (
                <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {plan.workType && ["office", "meeting", "training", "travel", "leave", "holiday"].includes(plan.workType)
                    ? `No client route is required for this approved ${workTypeLabel(plan.workType)} day.`
                    : "No approved route stops exist for this day."}
                </p>
              ) : (
                <ol className="space-y-2 text-sm">
                  {plan.plannedStops.map((s, i) => {
                    const done = s.status === "completed";
                    const missed = s.status === "missed";
                    // The payload has carried `in_progress` since per-stop status
                    // was resolved server-side, but this list rendered only
                    // completed and missed — so the stop a rep is standing at
                    // looked exactly like one they had not reached. Mobile locks
                    // the day to that stop; a manager watching on web could not
                    // see which one it was.
                    const active = s.status === "in_progress";
                    return (
                      <li key={`${s.type}-${s.id}`} className="flex items-center gap-2.5">
                        <span className="w-4 shrink-0 text-right text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{i + 1}</span>
                        {done ? (
                          <CheckCircle2 size={14} className="shrink-0" style={{ color: "var(--pr-success-500)" }} />
                        ) : missed ? (
                          <XCircle size={14} className="shrink-0" style={{ color: "var(--pr-danger-500)" }} />
                        ) : active ? (
                          <Circle size={14} className="shrink-0" style={{ color: "var(--pr-brand-600)", fill: "var(--pr-brand-500)" }} />
                        ) : (
                          <Circle size={14} className="shrink-0" style={{ color: "var(--pr-text-muted)", opacity: 0.5 }} />
                        )}
                        <span className="flex-1 truncate" style={{ textDecoration: done || missed ? "line-through" : undefined, opacity: done || missed ? 0.65 : 1 }}>
                          {s.name}
                          {s.code && <span className="ml-1 font-mono text-xs opacity-60">· {s.code}</span>}
                        </span>
                        {active && <Badge tone="brand">In progress</Badge>}
                        <Badge tone={TYPE_TONE[s.type] ?? "neutral"}>{TYPE_LABEL[s.type] ?? s.type}</Badge>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            {/* Visits */}
            <div className="pr-card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold"><CheckCircle2 size={16} /> Visits</h2>
                <Badge tone="success">{plan.completedCount} done</Badge>
              </div>
              {plan.completedVisits.length === 0 ? (
                <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No visits logged.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {plan.completedVisits.map((v) => (
                    <li key={v.id} className="flex items-center gap-2">
                      {v.status === "completed"
                        ? <CheckCircle2 size={13} className="shrink-0" style={{ color: "var(--pr-success-500)" }} />
                        : v.status === "missed"
                          ? <XCircle size={13} className="shrink-0" style={{ color: "var(--pr-warning-500)" }} />
                          : <Circle size={13} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />}
                      <span className="flex-1 truncate">
                        {v.name}
                        <span className="ml-1 text-xs opacity-60">· {TYPE_LABEL[v.visitType] ?? v.visitType}</span>
                        {/* An unplanned call is the difference an approver reads
                            a deviation for: without the label, a rep who worked
                            entirely off-plan looks like one who followed it. */}
                        {additionalIds.has(v.id) && (
                          <Badge tone="info" className="ml-2">Additional</Badge>
                        )}
                      </span>
                      {fmtTime(v.completedAt ?? v.scheduledAt) && (
                        <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                          {fmtTime(v.completedAt ?? v.scheduledAt)}
                        </span>
                      )}
                      <Badge tone={v.status === "completed" ? "success" : v.status === "missed" ? "warning" : "neutral"}>{v.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Samples recorded against today's field visits. Monthly generated
                doctor budgets are intentionally kept in Samples, not presented
                here as today's activity or usable territory stock. */}
            {plan.workType === "field" && canSamples && <div className="pr-card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold"><Pill size={16} /> Samples given today</h2>
                {sampleUnits > 0 && <Badge tone="brand">{quantitySummary(plan.samplesGiven.map(s => ({quantity:s.quantity, product:s.unitSnapshot})))}</Badge>}
              </div>
              {plan.samplesGiven.length === 0 ? (
                <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No samples handed out.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {plan.samplesGiven.map((s) => (
                    <li key={`${s.productId ?? s.product}:${JSON.stringify(s.unitSnapshot)}`} className="flex items-center justify-between">
                      <span className="truncate">{s.product}</span>
                      <span className="font-medium tabular-nums">{quantityText(s.quantity,s.unitSnapshot)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>}

            {/* Expenses */}
            <div className="pr-card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold"><Receipt size={16} /> Expenses</h2>
                <span className="font-semibold tabular-nums">{fmtCurrency(plan.totalExpense)}</span>
              </div>
              {plan.expenses.length === 0 ? (
                <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No expenses claimed.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {plan.expenses.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-2">
                      <span className="capitalize truncate">
                        {e.category}
                        {e.isAllowance && <span className="ml-1 text-xs opacity-60">(allowance)</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums">{fmtCurrency(e.amount)}</span>
                        <Badge tone={e.status === "approved" ? "success" : e.status === "rejected" ? "warning" : "neutral"}>{e.status}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {plan.notes && (
            <div className="pr-card p-5">
              <h2 className="mb-2 flex items-center gap-2 font-semibold"><StickyNote size={16} /> Notes</h2>
              <p className="text-sm whitespace-pre-wrap" style={{ color: "var(--pr-text-secondary)" }}>{plan.notes}</p>
            </div>
          )}

          {/* Nothing at all for a past day */}
          {!plan.workType && plan.plannedCount === 0 && plan.completedVisits.length === 0
            && plan.expenses.length === 0 && plan.samplesGiven.length === 0 && !showPlanner && (
            <EmptyState
              Icon={CalendarDays}
              title="Nothing recorded"
              description="No plan, visits or expenses for this day."
              action={date !== todayStr()
                ? <Button variant="secondary" onClick={() => setDate(todayStr())}>Go to today</Button>
                : undefined}
            />
          )}
        </>
      )}
    </div>
  );
}
