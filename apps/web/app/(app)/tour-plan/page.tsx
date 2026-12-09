"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { quantityText, quantitySummary } from '@/lib/product-units';
import dynamic from "next/dynamic";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle, CalendarRange, Check, CheckCircle2,
  ChevronLeft, ChevronRight, ClipboardList, Info, Send, Trash2, X,
  Users, CalendarClock, Plus, XCircle, MapPin, Navigation, Route, Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field } from "@/components/ui/Field";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { OrgRoutePlanner } from "@/components/tour-plan/OrgRoutePlanner";
import { PlanSamplesPanel } from "@/components/tour-plan/PlanSamplesPanel";
import { useToast } from "@/components/ui/Toast";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import {
  fetchMyTourPlan, saveTourPlan, submitTourPlan, deleteTourPlan, withdrawTourPlan, requestPlanRevision,
  fetchPendingTourPlans, fetchTourPlans, fetchTourPlan,
  approveTourPlan, rejectTourPlan, fetchMyCoverageGaps, fetchDoctors,
  fetchNearbyStops, geocodePlace, optimizeTourRoute,
  fetchOperationalTerritories, fetchTourPlanClientOptions,
  fetchDetailingAssets,
  submitTourPlanAddedDays, fetchTourPlanAmendments, fetchPendingTourPlanAmendments,
  approveTourPlanAmendment, returnTourPlanAmendment, withdrawTourPlanAmendment,
  resubmitTourPlanAmendment,
  type GeocodeResult,
  type TourPlanDay, type WorkType, type TourPlan, type Doctor, type NearbyStop,
  type TourPlanClientType,
  type TourPlanDetailingSelection,
  type TourPlanSampleSelection,
} from "@/lib/api";

/* ── constants ────────────────────────────────────────────────────────── */
// Leaflet touches `window` at module scope, so the map may only load in the
// browser — the same dynamic/ssr:false treatment RoutePlannerMap gets on the
// routes page.
const NearbyStopsMap = dynamic(
  () => import("@/components/tour-plan/NearbyStopsMap").then((m) => m.NearbyStopsMap),
  {
    ssr: false,
    loading: () => (
      <div
        className="h-[420px] w-full animate-pulse rounded-xl"
        style={{ background: "var(--pr-surface-raised)" }}
      />
    ),
  },
);

const WORK_TYPES: WorkType[] = ["field", "office", "meeting", "training", "travel"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const WTS: Record<WorkType, { bg: string; border: string; text: string; label: string }> = {
  meeting: { bg: "color-mix(in srgb, var(--pr-accent-500) 12%, transparent)", border: "color-mix(in srgb, var(--pr-accent-500) 30%, transparent)", text: "var(--pr-accent-500)", label: "Meeting" },
  training: { bg: "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)", border: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)", text: "var(--pr-warning-500)", label: "Training" },
  travel: { bg: "color-mix(in srgb, var(--pr-success-500) 10%, transparent)", border: "color-mix(in srgb, var(--pr-success-500) 25%, transparent)", text: "var(--pr-success-500)", label: "Travel" },
  field:   { bg: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",   border: "color-mix(in srgb, var(--pr-brand-500) 30%, transparent)",   text: "var(--pr-brand-600)",   label: "Field" },
  office:  { bg: "color-mix(in srgb, var(--pr-text-muted) 10%, transparent)",  border: "color-mix(in srgb, var(--pr-text-muted) 25%, transparent)",  text: "var(--pr-text-muted)",  label: "Admin Activity" },
  leave:   { bg: "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)", border: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)", text: "var(--pr-warning-500)", label: "Leave" },
  holiday: { bg: "color-mix(in srgb, var(--pr-success-500) 10%, transparent)", border: "color-mix(in srgb, var(--pr-success-500) 25%, transparent)", text: "var(--pr-success-500)", label: "Holiday" },
};

const statusTone = (s: TourPlan["status"]) =>
  s === "approved" ? "success" : s === "submitted" ? "info" : s === "revising" || s === "rejected" ? "warning"
  : s === "revision_requested" ? "warning" : "neutral";

function statusLabel(s: TourPlan["status"]): string {
  if (s === "revision_requested") return "Revision requested";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ── helpers ──────────────────────────────────────────────────────────── */
function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function fmtMonth(m: string) {
  const [y, mo] = m.split("-");
  return new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
function prevMonth(m: string) {
  const p = m.split("-");
  const d = new Date(Number(p[0]), Number(p[1]) - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function nextMonth(m: string) {
  const p = m.split("-");
  const d = new Date(Number(p[0]), Number(p[1]), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function mkDateStr(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
function dayKey(d: TourPlanDay): string {
  return (d.date ?? "").toString().slice(0, 10);
}

/* ── Month picker popup (portal) ──────────────────────────────────────── */
const MONTHS_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function MonthPickerPopup({
  anchorRef, month, onChange, onClose,
}: {
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  month: string;
  onChange: (m: string) => void;
  onClose: () => void;
}) {
  const [year, setYear] = useState(() => Number(month.split("-")[0]));
  const dropRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const nowM = currentMonth();

  useEffect(() => {
    if (!anchorRef.current) return;
    const r = anchorRef.current.getBoundingClientRect();
    setPos({ top: r.bottom + 8, left: r.left });
  }, [anchorRef]);

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (!dropRef.current?.contains(e.target as Node) && !anchorRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [anchorRef, onClose]);

  const curYear = Number(nowM.split("-")[0]);

  return createPortal(
    <div
      ref={dropRef}
      className="fixed z-9999 rounded-(--pr-radius-md) border shadow-2xl p-4 w-64"
      style={{ top: pos.top, left: pos.left, background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <div className="flex items-center justify-between mb-3">
        <button type="button" onClick={() => setYear((y) => y - 1)} className="rounded-lg p-1.5 hover:bg-(--pr-surface-raised)">
          <ChevronLeft size={14} style={{ color: "var(--pr-text-secondary)" }} />
        </button>
        <span className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>{year}</span>
        <button type="button" onClick={() => setYear((y) => y + 1)} disabled={year >= curYear + 1} className="rounded-lg p-1.5 hover:bg-(--pr-surface-raised) disabled:opacity-40">
          <ChevronRight size={14} style={{ color: "var(--pr-text-secondary)" }} />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {MONTHS_SHORT.map((label, i) => {
          const val = `${year}-${String(i + 1).padStart(2, "0")}`;
          const selected = val === month;
          const isNow = val === nowM;
          return (
            <button
              key={val}
              type="button"
              onClick={() => { onChange(val); onClose(); }}
              className="rounded-(--pr-radius-md) py-1.5 text-xs font-medium transition-colors"
              style={{
                background: selected ? "var(--pr-brand-500)" : isNow ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
                color: selected ? "white" : isNow ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                fontWeight: isNow ? 700 : undefined,
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}

/* ── MonthNav ─────────────────────────────────────────────────────────── */
function MonthNav({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  const today = currentMonth();
  const [pickerOpen, setPickerOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="flex items-center gap-1 rounded-(--pr-radius-md) border px-1 py-1" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <button type="button" onClick={() => onChange(prevMonth(month))} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)" aria-label="Previous month">
        <ChevronLeft size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setPickerOpen((v) => !v)}
        className="min-w-35 px-2 py-1 text-center text-sm font-semibold rounded-lg hover:bg-(--pr-surface-raised) transition-colors"
        style={{ color: "var(--pr-text-primary)" }}
        aria-label="Pick month"
      >
        {fmtMonth(month)}
      </button>
      {pickerOpen && (
        <MonthPickerPopup
          anchorRef={triggerRef}
          month={month}
          onChange={onChange}
          onClose={() => setPickerOpen(false)}
        />
      )}
      <button type="button" onClick={() => onChange(nextMonth(month))} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)" aria-label="Next month">
        <ChevronRight size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      {month !== today && (
        <button type="button" onClick={() => onChange(today)} className="ml-1 rounded-lg px-2 py-1 text-xs font-medium" style={{ color: "var(--pr-brand-600)", background: "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
          This month
        </button>
      )}
    </div>
  );
}

/* ── Status banner ────────────────────────────────────────────────────── */
function StatusBanner({ plan }: { plan: TourPlan }) {
  if (plan.status === "draft") return null;
  type Cfg = { iconColor: string; bg: string; border: string; icon: React.ReactNode; msg: string };
  const cfg: Record<string, Cfg> = {
    submitted: { iconColor: "var(--pr-brand-500)",   bg: "color-mix(in srgb, var(--pr-brand-500) 6%, var(--pr-surface))",   border: "color-mix(in srgb, var(--pr-brand-500) 22%, transparent)",   icon: <CalendarClock size={16} />, msg: "Your plan is submitted and awaiting manager approval. You cannot make changes until it's reviewed." },
    approved:           { iconColor: "var(--pr-success-500)", bg: "color-mix(in srgb, var(--pr-success-500) 6%, var(--pr-surface))", border: "color-mix(in srgb, var(--pr-success-500) 22%, transparent)", icon: <CheckCircle2 size={16} />, msg: `Plan approved${plan.approvedAt ? " on " + new Date(plan.approvedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : ""}. You're all set for ${fmtMonth(plan.month)}!` },
    revising:           { iconColor: "var(--pr-warning-500)", bg: "color-mix(in srgb, var(--pr-warning-500) 6%, var(--pr-surface))", border: "color-mix(in srgb, var(--pr-warning-500) 22%, transparent)", icon: <AlertCircle size={16} />,   msg: `Manager requested revision${plan.approverComment ? `: "${plan.approverComment}"` : ""}. Update your plan and resubmit.` },
    rejected:           { iconColor: "var(--pr-danger-500)",  bg: "color-mix(in srgb, var(--pr-danger-500) 6%, var(--pr-surface))",  border: "color-mix(in srgb, var(--pr-danger-500) 22%, transparent)",  icon: <AlertCircle size={16} />,   msg: plan.approverComment ?? "Plan was sent back for revision." },
    revision_requested: { iconColor: "var(--pr-warning-500)", bg: "color-mix(in srgb, var(--pr-warning-500) 6%, var(--pr-surface))", border: "color-mix(in srgb, var(--pr-warning-500) 22%, transparent)", icon: <AlertCircle size={16} />,   msg: `Revision request sent to your manager for ${plan.month}.${plan.repRevisionNote ? ` Your note: "${plan.repRevisionNote}"` : ""} You'll be notified once they respond.` },
  };
  const c = cfg[plan.status];
  if (!c) return null;
  return (
    <div className="flex items-start gap-3 rounded-(--pr-radius-md) border p-4 text-sm" style={{ background: c.bg, borderColor: c.border }}>
      <span className="shrink-0 mt-0.5" style={{ color: c.iconColor }}>{c.icon}</span>
      <span style={{ color: "var(--pr-text-secondary)" }}>{c.msg}</span>
    </div>
  );
}

/* ── Compliance summary ───────────────────────────────────────────────── */
function ComplianceSummary({ days, doctors }: { days: TourPlanDay[]; doctors: Doctor[] }) {
  const tierMap = useMemo(() => new Map(doctors.map((d) => [d.id, d.potential as string])), [doctors]);
  const fieldDays = days.filter((d) => d.workType === "field");
  const uniqueDocIds = new Set(fieldDays.flatMap((d) => d.doctorIds));
  const byTier = { A: 0, B: 0, C: 0 };
  for (const id of uniqueDocIds) {
    const t = tierMap.get(id);
    if (t === "A") byTier.A++;
    else if (t === "C") byTier.C++;
    else byTier.B++;
  }
  const otherWork = days.filter((d) => ["office", "meeting", "training", "travel"].includes(d.workType)).length;
  const stats = [
    { label: "Field days",      value: fieldDays.length,    color: "var(--pr-brand-600)" },
    { label: "Other work days", value: otherWork,           color: "var(--pr-warning-500)" },
    { label: "Doctors planned", value: uniqueDocIds.size,   color: "var(--pr-text-primary)" },
    { label: "Category A",      value: byTier.A,            color: "var(--pr-brand-600)" },
    { label: "Category B",      value: byTier.B,            color: "var(--pr-accent-500)" },
    { label: "Category C",      value: byTier.C,            color: "var(--pr-text-muted)" },
  ];
  return (
    <div className="grid grid-cols-3 sm:grid-cols-6 divide-x rounded-(--pr-radius-md) border overflow-hidden" style={{ borderColor: "var(--pr-border)" }}>
      {stats.map((s) => (
        <div key={s.label} className="p-3 text-center" style={{ background: "var(--pr-surface)" }}>
          <div className="text-xs uppercase tracking-widest font-semibold" style={{ color: "var(--pr-text-muted)" }}>{s.label}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums" style={{ color: s.color }}>{s.value}</div>
        </div>
      ))}
    </div>
  );
}

/* ── Calendar grid ────────────────────────────────────────────────────── */
function CalendarGrid({
  month, days, editable, editableFrom, onCellClick,
}: {
  month: string;
  days: TourPlanDay[];
  editable: boolean;
  editableFrom?: string;
  onCellClick: (date: string, existing?: TourPlanDay) => void;
}) {
  const [rawYear, rawMonth] = month.split("-").map(Number);
  const now = new Date();
  const year = typeof rawYear === "number" && Number.isFinite(rawYear) ? rawYear : now.getFullYear();
  const mo = typeof rawMonth === "number" && Number.isFinite(rawMonth) ? rawMonth : now.getMonth() + 1;
  const totalDays = new Date(year, mo, 0).getDate();
  const firstDow = new Date(year, mo - 1, 1).getDay();
  const startOffset = firstDow === 0 ? 6 : firstDow - 1;

  const today = new Date();
  const todayKey = mkDateStr(today.getFullYear(), today.getMonth() + 1, today.getDate());

  const dayMap = new Map(days.map((d) => [dayKey(d), d]));

  const cells: (number | null)[] = [
    ...Array<null>(startOffset).fill(null),
    ...Array.from({ length: totalDays }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div>
      <div className="grid grid-cols-7 mb-1.5">
        {WEEKDAYS.map((wd, i) => (
          <div key={wd} className="py-1 text-center text-xs font-semibold uppercase tracking-wider" style={{ color: i >= 5 ? "var(--pr-warning-500)" : "var(--pr-text-muted)" }}>
            {wd}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((day, idx) => {
          if (!day) return <div key={`b${idx}`} className="h-16 sm:h-20" />;
          const ds = mkDateStr(year, mo, day);
          const planned = dayMap.get(ds);
          const isToday = ds === todayKey;
          const colIdx = (startOffset + day - 1) % 7;
          const isWeekend = colIdx >= 5;
          const wts = planned ? WTS[planned.workType] : null;
          const canAdd = editable && (!editableFrom || ds >= editableFrom);
          const clickable = canAdd || !!planned;

          return (
            <button
              key={ds}
              type="button"
              onClick={() => clickable && onCellClick(ds, planned)}
              className="group relative h-16 sm:h-20 rounded-(--pr-radius-md) p-1.5 text-left transition-all"
              style={{
                background: wts ? wts.bg : isWeekend ? "color-mix(in srgb, var(--pr-text-muted) 4%, var(--pr-surface))" : "var(--pr-surface)",
                border: isToday ? `2px solid var(--pr-brand-500)` : wts ? `1px solid ${wts.border}` : `1px solid var(--pr-border)`,
                cursor: clickable ? "pointer" : "default",
                opacity: !clickable ? 0.45 : 1,
              }}
            >
              <span className="text-xs font-semibold" style={{ color: wts ? wts.text : isToday ? "var(--pr-brand-600)" : isWeekend ? "var(--pr-warning-500)" : "var(--pr-text-secondary)" }}>
                {day}
              </span>
              {planned && (
                <div className="mt-0.5 space-y-0.5">
                  <div className="text-xs font-bold uppercase tracking-wide leading-none" style={{ color: wts!.text }}>{wts!.label}</div>
                  {planned.doctorIds.length > 0 && (
                    <div className="text-xs leading-none" style={{ color: wts!.text }}>
                      {planned.doctorIds.length} doc{planned.doctorIds.length !== 1 ? "s" : ""}
                    </div>
                  )}
                </div>
              )}
              {!planned && canAdd && (
                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity rounded-(--pr-radius-md)" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 5%, transparent)" }}>
                  <Plus size={14} style={{ color: "var(--pr-brand-600)" }} />
                </div>
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>
        {(Object.entries(WTS) as [WorkType, typeof WTS[WorkType]][]).filter(([wt]) => WORK_TYPES.includes(wt) || days.some(d => d.workType === wt)).map(([wt, s]) => (
          <span key={wt} className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.bg, border: `1px solid ${s.border}` }} />
            {s.label}
          </span>
        ))}
        {editable && <span className="ml-1">· Click any day to plan it</span>}
      </div>
    </div>
  );
}

/* ── Day editor modal ─────────────────────────────────────────────────── */
function DayEditorModal({
  date, existing, doctors, editable, gapIds, alreadyPlannedIds, onClose, onSave, onDelete,
}: {
  date: string;
  existing?: TourPlanDay;
  doctors: Doctor[];
  editable: boolean;
  gapIds: Set<string>;
  alreadyPlannedIds: Set<string>;
  onClose: () => void;
  onSave: (d: TourPlanDay) => void;
  onDelete?: () => void;
}) {
  const [workType, setWorkType] = useState<WorkType>(existing?.workType ?? "field");
  // Sample and e-detailing planning are Pro features (Samples, e-Detailing).
  const can = usePermStore((s) => s.can);
  const canPlanSamples = can("samples");
  const canPlanDetailing = can("detailing");
  const historicalDay = existing?.workType === "leave" || existing?.workType === "holiday";
  editable = editable && !historicalDay;
  const [picked, setPicked] = useState<Set<string>>(new Set(existing?.doctorIds ?? []));
  const [pickedChemists, setPickedChemists] = useState<Set<string>>(new Set(existing?.chemistIds ?? []));
  const [pickedStockists, setPickedStockists] = useState<Set<string>>(new Set(existing?.stockistIds ?? []));
  const [pickedFarms, setPickedFarms] = useState<Set<string>>(new Set(existing?.farmIds ?? []));
  const [territoryId, setTerritoryId] = useState(existing?.territoryId ?? "");
  const [routeOrder, setRouteOrder] = useState<string[] | null>(existing?.routeOrder ?? null);
  const [estimatedKm, setEstimatedKm] = useState<number | null>(existing?.estimatedKm ?? null);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [search, setSearch] = useState("");
  const [tierFilter, setTierFilter] = useState<"all" | "A" | "B" | "C">("all");
  const [clientType, setClientType] = useState<TourPlanClientType>("doctor");
  const [planningMode, setPlanningMode] = useState<"browse" | "route" | "map">("browse");
  const [detailingSelections, setDetailingSelections] = useState<TourPlanDetailingSelection[]>(existing?.detailingSelections ?? []);
  const [sampleSelections, setSampleSelections] = useState<TourPlanSampleSelection[]>(existing?.sampleSelections ?? []);
  const [sampleTarget, setSampleTarget] = useState<{ id: string; name: string } | null>(null);
  const [detailingTarget, setDetailingTarget] = useState<{ type: TourPlanClientType; id: string; name: string } | null>(null);
  const [detailingSearch, setDetailingSearch] = useState("");
  const [detailingPage,setDetailingPage]=useState(1);
  useEffect(()=>setDetailingPage(1),[detailingSearch,detailingTarget?.id]);
  const suggestedProductIds=[...new Set(sampleSelections.filter(sample=>detailingTarget?.type==='doctor' && sample.doctorId===detailingTarget.id).map(sample=>sample.productId))].sort();
  const {data:suggestedDetailings=[]}=useQuery({
    queryKey:['detailing','planned-product-suggestions',suggestedProductIds],
    enabled:!!detailingTarget && suggestedProductIds.length>0 && usePermStore.getState().can('detailing'),
    queryFn:async()=>{
      const groups=await Promise.all(suggestedProductIds.map(async productId=>{
        const first=await fetchDetailingAssets({productId,limit:100});const items=[...first.items];
        for(let page=2;page<=(first.totalPages??1);page++)items.push(...(await fetchDetailingAssets({productId,limit:100,page})).items);
        return items;
      }));return [...new Map(groups.flat().map(asset=>[asset.id,asset])).values()];
    },
  });
  const { data: detailingLibrary, isFetching: detailingLoading } = useQuery({
    queryKey: ["detailing", "assets", "tour-plan", detailingSearch,detailingPage],
    queryFn: () => fetchDetailingAssets({ q: detailingSearch.trim() || undefined, limit: 100,page:detailingPage }),
    enabled: !!detailingTarget && usePermStore.getState().can("detailing"),
  });

  // Location-based (nearby) planning state
  const [showNearby, setShowNearby] = useState(true);
  const [geoQuery, setGeoQuery] = useState("");
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [centre, setCentre] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [radiusKm, setRadiusKm] = useState(10);
  const [nearbyStops, setNearbyStops] = useState<NearbyStop[]>([]);
  const [nearbyBusy, setNearbyBusy] = useState(false);
  const [nearbySelected, setNearbySelected] = useState<Set<string>>(new Set());
  // Typeahead results for the place search. Previously `runGeocode` took
  // `results[0]` and discarded the rest, so searching "MG Road" silently landed
  // on whichever of the many MG Roads Nominatim ranked first, with no way to
  // pick a different one.
  const [geoSuggestions, setGeoSuggestions] = useState<GeocodeResult[]>([]);
  const geoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [optimizeBusy, setOptimizeBusy] = useState(false);

  const { data: operationalTerritories = [] } = useQuery({
    queryKey: ["territories", "operational"],
    queryFn: fetchOperationalTerritories,
  });
  useEffect(() => {
    if (!territoryId) {
      const primary = operationalTerritories.find((territory) => territory.isPrimary);
      if (primary) setTerritoryId(primary.id);
    }
  }, [operationalTerritories, territoryId]);
  const { data: scopedClients = [], isLoading: clientsLoading, isError: clientsError, error: clientsFailure, refetch: retryClients } = useQuery({
    queryKey: ["tour-plan", "options", clientType, territoryId],
    queryFn: () => fetchTourPlanClientOptions(territoryId, clientType),
    enabled: !!territoryId,
  });

  const stopKey = (s: NearbyStop) => `${s.type}:${s.id}`;

  /**
   * Debounced place lookup.
   *
   * `/tour-plan/geocode` proxies Nominatim, whose usage policy asks for at most
   * one request per second, so this waits for a pause in typing rather than
   * firing per keystroke. Three characters minimum, matching the mobile
   * planner, so the two platforms search on the same terms.
   */
  function onGeoQueryChange(value: string) {
    setGeoQuery(value);
    setGeoError(null);
    clearTimeout(geoTimer.current);
    const query = value.trim();
    if (query.length < 3) { setGeoSuggestions([]); return; }
    geoTimer.current = setTimeout(async () => {
      setGeoBusy(true);
      try {
        const { results } = await geocodePlace(query);
        setGeoSuggestions(results);
        if (results.length === 0) setGeoError(`No places match "${query}".`);
      } catch {
        setGeoError("Location lookup failed. Try a more specific place.");
      } finally {
        setGeoBusy(false);
      }
    }, 600);
  }

  /** Centre on a chosen suggestion and load what is around it. */
  async function pickPlace(r: GeocodeResult) {
    setGeoSuggestions([]);
    setGeoQuery(r.displayName);
    setCentre({ lat: r.lat, lng: r.lng, label: r.displayName });
    await loadNearby(r.lat, r.lng, radiusKm);
  }

  // A timer that fires after unmount would setState on a dead component.
  useEffect(() => () => clearTimeout(geoTimer.current), []);

  function useCurrentLocation() {
    if (!navigator.geolocation) { setGeoError("Geolocation not available on this device."); return; }
    setGeoBusy(true); setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        setCentre({ lat: latitude, lng: longitude, label: "Current location" });
        await loadNearby(latitude, longitude, radiusKm);
        setGeoBusy(false);
      },
      () => { setGeoError("Could not get your location."); setGeoBusy(false); },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  async function loadNearby(lat: number, lng: number, radius: number) {
    setNearbyBusy(true);
    try {
      if (!territoryId) { setGeoError("Select a Headquarter first."); return; }
      const { stops } = await fetchNearbyStops({ lat, lng, radiusKm: radius, territoryId });
      setNearbyStops(stops);
    } catch {
      setGeoError("Could not load nearby clients.");
    } finally {
      setNearbyBusy(false);
    }
  }

  function toggleNearby(s: NearbyStop) {
    setNearbySelected((prev) => {
      const n = new Set(prev);
      n.has(stopKey(s)) ? n.delete(stopKey(s)) : n.add(stopKey(s));
      return n;
    });
    // Mirror into the type-specific picked sets.
    const apply = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) =>
      setter((prev) => { const n = new Set(prev); n.has(s.id) ? n.delete(s.id) : n.add(s.id); return n; });
    if (s.type === "doctor") apply(setPicked);
    else if (s.type === "chemist") apply(setPickedChemists);
    else if (s.type === "stockist") apply(setPickedStockists);
    else if (s.type === "farm") apply(setPickedFarms);
  }

  async function runOptimize() {
    const chosen = nearbyStops.filter((s) => nearbySelected.has(stopKey(s)));
    if (chosen.length < 2) { setGeoError("Select at least 2 nearby stops to optimize."); return; }
    if (chosen.length > 25) { setGeoError("Optimize supports up to 25 stops at a time."); return; }
    setOptimizeBusy(true); setGeoError(null);
    try {
      const res = await optimizeTourRoute(chosen.map((s) => ({ id: s.id, lat: s.lat, lng: s.lng })));
      const ordered = res.order.map((i) => chosen[i]!).map((s) => s.id);
      setRouteOrder(ordered);
      setEstimatedKm(res.estimatedKm);
      // Reorder the nearby list to reflect the optimized sequence.
      const ranked = new Map(res.order.map((origIdx, pos) => [chosen[origIdx]!.id, pos]));
      setNearbyStops((prev) => [...prev].sort((a, b) => (ranked.get(a.id) ?? 999) - (ranked.get(b.id) ?? 999)));
    } catch {
      setGeoError("Route optimization failed. Check the map service and try again.");
    } finally {
      setOptimizeBusy(false);
    }
  }

  const fmtDate = new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });

  // Sort: gap+unplanned first → gap+already-planned → unplanned → already-planned → rest
  const sortedClients = useMemo(() => {
    const base = scopedClients.filter((client) => {
      if (clientType === "doctor" && tierFilter !== "all" && client.tier !== tierFilter) return false;
      if (!search) return true;
      const term = search.toLowerCase();
      return client.name.toLowerCase().includes(term)
        || (client.city ?? "").toLowerCase().includes(term)
        || (client.ownerName ?? "").toLowerCase().includes(term)
        || (client.specialty ?? "").toLowerCase().includes(term);
    });
    if (clientType !== "doctor") return [...base].sort((a, b) => a.name.localeCompare(b.name));
    return [...base].sort((a, b) => {
      const aGap = gapIds.has(a.id) ? 0 : 1;
      const bGap = gapIds.has(b.id) ? 0 : 1;
      const aPlan = alreadyPlannedIds.has(a.id) ? 1 : 0;
      const bPlan = alreadyPlannedIds.has(b.id) ? 1 : 0;
      return (aGap + aPlan) - (bGap + bPlan) || a.name.localeCompare(b.name);
    });
  }, [scopedClients, clientType, tierFilter, search, gapIds, alreadyPlannedIds]);

  function changeTerritory(next: string) {
    if (next === territoryId) return;
    const hasSelections = picked.size || pickedChemists.size || pickedStockists.size || pickedFarms.size;
    if (hasSelections && !window.confirm("Changing Headquarter clears selected clients and their route. Continue?")) return;
    setTerritoryId(next);
    setPicked(new Set());
    setPickedChemists(new Set());
    setPickedStockists(new Set());
    setPickedFarms(new Set());
    setDetailingSelections([]);
    setDetailingTarget(null);
    setSampleSelections([]);
    setSampleTarget(null);
    setNearbySelected(new Set());
    setNearbyStops([]);
    setRouteOrder(null);
    setEstimatedKm(null);
  }

  function applyRouteSelection(next: Record<TourPlanClientType, Set<string>>) {
    const all = new Set([...next.doctor, ...next.chemist, ...next.stockist, ...next.farm]);
    if (routeOrder) {
      const retained = routeOrder.filter((id) => all.has(id));
      const ordered = [...retained, ...[...all].filter((id) => !retained.includes(id))];
      const changed = ordered.length !== routeOrder.length || ordered.some((id, index) => id !== routeOrder[index]);
      if (changed) {
        setRouteOrder(ordered.length > 1 ? ordered : null);
        setEstimatedKm(null);
      }
    } else {
      setEstimatedKm(null);
    }
    setPicked(next.doctor);
    setPickedChemists(next.chemist);
    setPickedStockists(next.stockist);
    setPickedFarms(next.farm);
    setDetailingSelections((current) => current.filter((item) => next[item.targetType].has(item.targetId)));
    setSampleSelections((current) => current.filter((sample) => next.doctor.has(sample.doctorId)));
  }

  function toggle(id: string) {
    if (!editable) return;
    const setter = clientType === "doctor" ? setPicked
      : clientType === "chemist" ? setPickedChemists
      : clientType === "stockist" ? setPickedStockists
      : setPickedFarms;
    setter((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
        setDetailingSelections((current) => current.filter((item) => !(item.targetType === clientType && item.targetId === id)));
        if (detailingTarget?.type === clientType && detailingTarget.id === id) setDetailingTarget(null);
        if (clientType === "doctor") {
          setSampleSelections((current) => current.filter((sample) => sample.doctorId !== id));
          if (sampleTarget?.id === id) setSampleTarget(null);
        }
      } else next.add(id);
      return next;
    });
  }

  function toggleDetailingAsset(asset: { id: string; title: string; version: number; productName?: string | null }) {
    if (!detailingTarget) return;
    setDetailingSelections((current) => {
      const exists = current.some((item) => item.targetType === detailingTarget.type
        && item.targetId === detailingTarget.id && item.assetId === asset.id);
      if (exists) return current.filter((item) => !(item.targetType === detailingTarget.type
        && item.targetId === detailingTarget.id && item.assetId === asset.id));
      return [...current, { targetType: detailingTarget.type, targetId: detailingTarget.id,
        assetId: asset.id, assetTitle: asset.title, assetVersion: asset.version, productName: asset.productName }];
    });
  }

  const selectedForType = clientType === "doctor" ? picked
    : clientType === "chemist" ? pickedChemists
    : clientType === "stockist" ? pickedStockists
    : pickedFarms;

  return (
    <Modal open onClose={onClose} title={existing ? (editable ? "Edit planned day" : "Planned day") : "Plan a working day"} description={fmtDate} maxWidth={560}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
          {historicalDay ? `${WTS[workType].label} — historical entry, read-only. ` : ""}
          Leave and holidays are managed in HRMS. Work plans still require approval; planning alone does not mark attendance.
        </p>
        {/* Work type */}
        <div className="flex gap-2 flex-wrap">
          {WORK_TYPES.map((wt) => {
            const s = WTS[wt];
            const active = workType === wt;
            return (
              <button
                key={wt}
                type="button"
                disabled={!editable}
                onClick={() => setWorkType(wt)}
                className="rounded-(--pr-radius-md) px-3 py-1.5 text-sm font-medium transition-colors capitalize disabled:opacity-60"
                style={{
                  background: active ? s.bg : "var(--pr-surface-raised)",
                  color: active ? s.text : "var(--pr-text-secondary)",
                  border: active ? `1.5px solid ${s.border}` : "1.5px solid transparent",
                }}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        {workType === "field" && (
          <div>
            <Field label="Headquarter *" htmlFor="td-territory">
              <select
                id="td-territory"
                className="pr-input mb-3"
                value={territoryId}
                disabled={!editable}
                onChange={(event) => changeTerritory(event.target.value)}
              >
                <option value="">Select Headquarter</option>
                {operationalTerritories.map((territory) => (
                  <option key={territory.id} value={territory.id}>
                    {territory.name}{territory.isPrimary ? " · Primary" : territory.isHead ? " · Head" : ""}
                  </option>
                ))}
              </select>
            </Field>
            {!territoryId && (
              <p className="mb-3 text-xs" style={{ color: "var(--pr-danger-500)" }}>
                Select a Headquarter before adding clients or searching the map.
              </p>
            )}
            {editable && territoryId && (
              <div className="mb-3 grid grid-cols-3 gap-1 rounded-(--pr-radius-md) border p-1" style={{ borderColor: "var(--pr-border)" }}>
                {([
                  ["browse", "Browse clients", ClipboardList],
                  ["route", "Plan by Route", Route],
                  ["map", "Plan by Map", MapPin],
                ] as const).map(([mode, label, Icon]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setPlanningMode(mode)}
                    className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition-colors"
                    style={{
                      background: planningMode === mode ? "var(--pr-brand-500)" : "transparent",
                      color: planningMode === mode ? "white" : "var(--pr-text-secondary)",
                    }}
                  >
                    <Icon size={14} /> {label}
                  </button>
                ))}
              </div>
            )}
            {editable && territoryId && planningMode === "route" && (
              <div className="mb-3 rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
                <OrgRoutePlanner
                  territoryId={territoryId}
                  selected={{ doctor: picked, chemist: pickedChemists, stockist: pickedStockists, farm: pickedFarms }}
                  onApply={applyRouteSelection}
                  renderPlanningActions={client => <div className="flex flex-wrap items-center gap-2">
                    {canPlanSamples && client.type === 'doctor' && <button type="button" className="pr-input text-xs" onClick={()=>{setDetailingTarget(null);setSampleTarget({id:client.id,name:client.name});}}>Plan samples · {sampleSelections.filter(sample=>sample.doctorId===client.id).length}</button>}
                    {canPlanDetailing && <button type="button" className="pr-input text-xs" onClick={()=>{setSampleTarget(null);setDetailingSearch("");setDetailingTarget({type:client.type,id:client.id,name:client.name});}}>Plan e-detailing · {detailingSelections.filter(item=>item.targetType===client.type && item.targetId===client.id).length}</button>}
                  </div>}
                />
              </div>
            )}
            {/* Location-based planning */}
            {editable && planningMode === "map" && (
              <div className="mb-3 rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
                <button
                  type="button"
                  onClick={() => setShowNearby((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium"
                  style={{ color: "var(--pr-text-primary)" }}
                >
                  <span className="flex items-center gap-2">
                    <MapPin size={14} style={{ color: "var(--pr-brand-600)" }} />
                    Location-based planning
                    {estimatedKm != null && (
                      <Badge tone="brand">{estimatedKm} km route</Badge>
                    )}
                  </span>
                  <ChevronRight size={15} style={{ transform: showNearby ? "rotate(90deg)" : "none", transition: "transform .15s", color: "var(--pr-text-muted)" }} />
                </button>

                {showNearby && (
                  <div className="border-t px-3 py-3 space-y-3" style={{ borderColor: "var(--pr-border)" }}>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      {/* The search is the map's control surface: results drop
                          down as you type and picking one recentres the map,
                          rather than a Find button jumping to a guess. */}
                      <div className="relative flex-1">
                        <input
                          placeholder="Search a place (area, city, landmark)…"
                          value={geoQuery}
                          onChange={(e) => onGeoQueryChange(e.target.value)}
                          className="pr-input w-full"
                          role="combobox"
                          aria-expanded={geoSuggestions.length > 0}
                          aria-controls="tp-place-suggestions"
                          autoComplete="off"
                        />
                        {geoBusy && (
                          <Loader2
                            size={14}
                            className="animate-spin absolute right-3 top-1/2 -translate-y-1/2"
                            style={{ color: "var(--pr-text-muted)" }}
                          />
                        )}
                        {geoSuggestions.length > 0 && (
                          <ul
                            id="tp-place-suggestions"
                            className="absolute z-1000 mt-1 max-h-64 w-full overflow-auto rounded-(--pr-radius-md) border shadow-lg"
                            style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
                          >
                            {geoSuggestions.map((r, i) => (
                              <li key={`${r.lat},${r.lng},${i}`}>
                                <button
                                  type="button"
                                  onClick={() => void pickPlace(r)}
                                  className="flex w-full items-start gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-(--pr-surface-raised)"
                                  style={{ color: "var(--pr-text-primary)" }}
                                >
                                  <MapPin size={13} className="mt-0.5 shrink-0" style={{ color: "var(--pr-brand-600)" }} />
                                  <span className="truncate">{r.displayName}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <Button variant="ghost" onClick={useCurrentLocation} disabled={geoBusy}>
                        <Navigation size={14} /> GPS
                      </Button>
                    </div>

                    {/* The map opens with the panel. Before a place is chosen it
                        explains what to do rather than showing an empty world
                        view centred on nothing. */}
                    {centre ? (
                      <NearbyStopsMap
                        centre={centre}
                        stops={nearbyStops}
                        selectedKeys={nearbySelected}
                        radiusKm={radiusKm}
                        onToggle={toggleNearby}
                      />
                    ) : (
                      <div
                        className="flex h-[220px] items-center justify-center rounded-xl border text-sm"
                        style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}
                      >
                        Search a place or use GPS to see clients on the map.
                      </div>
                    )}

                    {centre && (
                      <div className="flex items-center gap-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                        <MapPin size={12} style={{ color: "var(--pr-brand-600)" }} />
                        <span className="truncate">{centre.label}</span>
                      </div>
                    )}

                    {centre && (
                      <div className="flex items-center gap-2">
                        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Radius</span>
                        <input
                          type="range"
                          min={1}
                          max={50}
                          value={radiusKm}
                          onChange={(e) => setRadiusKm(Number(e.target.value))}
                          onMouseUp={() => centre && loadNearby(centre.lat, centre.lng, radiusKm)}
                          onTouchEnd={() => centre && loadNearby(centre.lat, centre.lng, radiusKm)}
                          className="flex-1 accent-(--pr-brand-500)"
                        />
                        <span className="text-xs font-medium tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{radiusKm} km</span>
                      </div>
                    )}

                    {geoError && (
                      <p className="text-xs" style={{ color: "var(--pr-danger-500)" }}>{geoError}</p>
                    )}

                    {nearbyBusy && (
                      <div className="flex items-center gap-2 py-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                        <Loader2 size={13} className="animate-spin" /> Loading nearby clients…
                      </div>
                    )}

                    {!nearbyBusy && nearbyStops.length > 0 && (
                      <>
                        <div className="max-h-48 overflow-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
                          {nearbyStops.map((s) => {
                            const checked = nearbySelected.has(stopKey(s));
                            return (
                              <label key={stopKey(s)} className="flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0" style={{ borderColor: "var(--pr-border)", cursor: "pointer", background: checked ? "color-mix(in srgb, var(--pr-brand-500) 6%, transparent)" : "transparent" }}>
                                <input type="checkbox" checked={checked} onChange={() => toggleNearby(s)} className="shrink-0" />
                                <span className="flex-1 font-medium" style={{ color: "var(--pr-text-primary)" }}>{s.name}</span>
                                <Badge tone={s.type === "doctor" ? "brand" : s.type === "chemist" ? "info" : s.type === "stockist" ? "warning" : "success"}>{s.type}</Badge>
                                <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{s.distanceKm} km</span>
                              </label>
                            );
                          })}
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{nearbySelected.size} selected</span>
                          <Button variant="secondary" onClick={runOptimize} disabled={optimizeBusy || nearbySelected.size < 2}>
                            {optimizeBusy ? <Loader2 size={14} className="animate-spin" /> : <Route size={14} />} Optimize route
                          </Button>
                        </div>
                        {estimatedKm != null && (
                          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            Optimized order set · approx <strong>{estimatedKm} km</strong>. Selected stops are added to this day.
                          </p>
                        )}
                      </>
                    )}
                    {!nearbyBusy && centre && nearbyStops.length === 0 && (
                      <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>No clients with saved locations within {radiusKm} km.</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {(!editable || planningMode === "browse") && <>
            <div className="mb-2 flex flex-wrap gap-1 rounded-(--pr-radius-md) border p-1" style={{ borderColor: "var(--pr-border)" }}>
              {(["doctor", "chemist", "stockist", "farm"] as TourPlanClientType[]).map((type) => {
                const selectedCount = type === "doctor" ? picked.size
                  : type === "chemist" ? pickedChemists.size
                  : type === "stockist" ? pickedStockists.size
                  : pickedFarms.size;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => { setClientType(type); setSearch(""); }}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium capitalize transition-colors"
                    style={{
                      background: clientType === type ? "color-mix(in srgb, var(--pr-brand-500) 10%, var(--pr-surface))" : "transparent",
                      color: clientType === type ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                    }}
                  >
                    {type === "farm" ? "Farms" : `${type}s`}{selectedCount ? ` · ${selectedCount}` : ""}
                  </button>
                );
              })}
            </div>

            {clientType === "doctor" && (
              <div className="mb-2 flex items-center gap-1.5 flex-wrap">
                {(["all", "A", "B", "C"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTierFilter(t)}
                    className="rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      background: tierFilter === t ? "var(--pr-brand-500)" : "var(--pr-surface-raised)",
                      color: tierFilter === t ? "white" : "var(--pr-text-secondary)",
                    }}
                  >
                    {t === "all" ? "All categories" : `Category ${t}`}
                  </button>
                ))}
                <span className="ml-auto flex items-center gap-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  <span className="inline-flex items-center gap-0.5"><span className="h-2 w-2 rounded-sm" style={{ background: "color-mix(in srgb, var(--pr-warning-500) 18%, transparent)", border: "1px solid var(--pr-warning-500)" }} />Gap</span>
                  <span className="inline-flex items-center gap-0.5"><span className="h-2 w-2 rounded-sm" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)", border: "1px solid var(--pr-brand-500)" }} />Planned</span>
                </span>
              </div>
            )}

            {editable && (
              <input
                placeholder={`Search ${clientType === "farm" ? "farms" : `${clientType}s`}…`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pr-input mb-2"
                disabled={!territoryId}
              />
            )}

            <div className="max-h-56 overflow-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
              {clientsLoading && territoryId && (
                <div className="flex items-center justify-center gap-2 p-4 text-sm" style={{ color: "var(--pr-text-muted)" }}>
                  <Loader2 size={14} className="animate-spin" /> Loading clients…
                </div>
              )}
              {!clientsLoading && clientsError && (
                <div role="alert" className="flex items-center justify-between gap-3 p-4 text-sm">
                  <span style={{ color: "var(--pr-danger-500)" }}>{clientsFailure instanceof Error ? clientsFailure.message : "Could not load clients."}</span>
                  <button type="button" className="shrink-0 font-semibold" style={{ color: "var(--pr-brand-600)" }} onClick={() => void retryClients()}>Retry</button>
                </div>
              )}
              {!clientsLoading && !clientsError && sortedClients.slice(0, 200).map((client) => {
                const isDoctor = clientType === "doctor";
                const isGap = isDoctor && gapIds.has(client.id);
                const isPlanned = isDoctor && alreadyPlannedIds.has(client.id);
                const isPicked = selectedForType.has(client.id);
                const placementPath = client.orgPlacement?.route?.name
                  ? `${client.headquarter?.name ?? "Headquarter"} · ${client.orgPlacement.route.name} · ${client.orgPlacement.area?.name ?? "Route level"}`
                  : null;
                return (
                  <label
                    key={client.id}
                    className="flex items-center gap-2.5 border-b px-3 py-2 text-sm last:border-b-0 transition-colors"
                    style={{
                      borderColor: "var(--pr-border)",
                      cursor: editable ? "pointer" : "default",
                      background: isPicked
                        ? "color-mix(in srgb, var(--pr-brand-500) 6%, transparent)"
                        : isGap
                        ? "color-mix(in srgb, var(--pr-warning-500) 4%, transparent)"
                        : "transparent",
                    }}
                  >
                    {editable
                      ? <input type="checkbox" checked={isPicked} onChange={() => toggle(client.id)} className="shrink-0" />
                      : isPicked && <Check size={13} className="shrink-0" style={{ color: "var(--pr-brand-600)" }} />
                    }
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" style={{ color: "var(--pr-text-primary)" }}>{client.name}</span>
                      {(client.ownerName || client.specialty || placementPath) && (
                        <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {[client.ownerName || client.specialty, placementPath].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{client.city}</span>
                    {isDoctor && client.tier && <Badge tone={client.tier === "A" ? "brand" : client.tier === "B" ? "info" : "neutral"}>{client.tier}</Badge>}
                    {isGap && <span className="rounded-md px-1.5 py-0.5 text-xs font-semibold" style={{ background: "color-mix(in srgb, var(--pr-warning-500) 14%, transparent)", color: "var(--pr-warning-500)" }}>Gap</span>}
                    {isPlanned && <span className="rounded-md px-1.5 py-0.5 text-xs font-semibold" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)", color: "var(--pr-brand-600)" }}>Planned</span>}
                    {isPicked && canPlanDetailing && (
                      <button type="button" className="rounded-md border px-2 py-1 text-xs font-semibold"
                        style={{ borderColor: "var(--pr-border)", color: "var(--pr-brand-600)" }}
                        onClick={(event) => { event.preventDefault(); event.stopPropagation();
                          setSampleTarget(null); setDetailingTarget({ type: clientType, id: client.id, name: client.name }); }}>
                        E-detailing · {detailingSelections.filter((item) => item.targetType === clientType && item.targetId === client.id).length}
                      </button>
                    )}
                    {isPicked && isDoctor && canPlanSamples && (
                      <button type="button" className="rounded-md border px-2 py-1 text-xs font-semibold"
                        style={{ borderColor: "var(--pr-border)", color: "var(--pr-brand-600)" }}
                        onClick={(event) => { event.preventDefault(); event.stopPropagation();
                          setDetailingTarget(null); setSampleTarget({ id: client.id, name: client.name }); }}>
                        Samples · {sampleSelections.filter((sample) => sample.doctorId === client.id).length}
                      </button>
                    )}
                  </label>
                );
              })}
              {!clientsLoading && !clientsError && sortedClients.length === 0 && (
                <div className="p-4 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>
                  {!territoryId ? "Select a Headquarter to load clients" : `No ${clientType === "farm" ? "farms" : `${clientType}s`} match`}
                </div>
              )}
            </div>
            {sampleTarget && canPlanSamples && (
              <PlanSamplesPanel
                date={date}
                doctor={sampleTarget}
                saved={existing?.sampleSelections ?? []}
                value={sampleSelections}
                onChange={setSampleSelections}
                onClose={() => setSampleTarget(null)}
              />
            )}
            {detailingTarget && (
              <div className="mt-3 rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">Plan e-detailing · {detailingTarget.name}</p>
                    <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Select multiple materials. Nothing is added automatically.</p>
                  </div>
                  <button type="button" onClick={() => setDetailingTarget(null)} aria-label="Close e-detailing picker"><X size={16} /></button>
                </div>
                <input
                  value={detailingSearch}
                  onChange={(event) => setDetailingSearch(event.target.value)}
                  className="pr-input mb-2"
                  placeholder="Search title, product, principal or type"
                  aria-label="Search e-detailing materials"
                />
                <div className="max-h-44 overflow-auto rounded-md border" style={{ borderColor: "var(--pr-border)" }}>
                  {[...new Map([...suggestedDetailings.filter(asset=>[asset.title,asset.productName,asset.principalName,asset.type].some(value=>value?.toLowerCase().includes(detailingSearch.trim().toLowerCase()))),...(detailingLibrary?.items??[])].map(asset=>[asset.id,asset])).values()].sort((a,b)=>Number(suggestedProductIds.includes(b.productId??''))-Number(suggestedProductIds.includes(a.productId??'')) || a.title.localeCompare(b.title)).map((asset) => {
                    const checked = detailingSelections.some((item) => item.targetType === detailingTarget.type
                      && item.targetId === detailingTarget.id && item.assetId === asset.id);
                    const suggestedProducts = new Set(sampleSelections
                      .filter((sample) => detailingTarget.type === "doctor" && sample.doctorId === detailingTarget.id)
                      .map((sample) => sample.productId));
                    const suggested = !!asset.productId && suggestedProducts.has(asset.productId);
                    return <label key={asset.id} className="flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0" style={{ borderColor: "var(--pr-border)" }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleDetailingAsset(asset)} />
                      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{asset.title}</span>
                        <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {[suggested ? "Suggested for planned products" : null, asset.productName, asset.principalName, asset.type.toUpperCase()].filter(Boolean).join(" · ")}
                        </span></span>
                    </label>;
                  })}
                  <div className="flex justify-between p-2">
                    <button type="button" disabled={detailingPage<=1} onClick={()=>setDetailingPage(page=>page-1)}>Previous</button>
                    <span>Page {detailingPage} of {detailingLibrary?.totalPages??1}</span>
                    <button type="button" disabled={detailingPage>=(detailingLibrary?.totalPages??1)} onClick={()=>setDetailingPage(page=>page+1)}>More materials</button>
                  </div>
                  {detailingLoading && !detailingLibrary && <div className="p-3 text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading materials…</div>}
                  {!detailingLoading && detailingLibrary?.items.length === 0 && <div className="p-3 text-sm" style={{ color: "var(--pr-text-muted)" }}>No matching active materials.</div>}
                </div>
              </div>
            )}
            </>}
          </div>
        )}

        <Field label={["office", "meeting", "training", "travel"].includes(workType) ? "Planned activity *" : "Notes"} htmlFor="td-notes">
          <textarea
            id="td-notes"
            rows={3}
            maxLength={workType === "field" ? 4000 : 1000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={!editable}
            className="pr-textarea disabled:opacity-60"
            placeholder={editable
              ? (["office", "meeting", "training", "travel"].includes(workType)
                ? "What work is planned? Required before approval."
                : "Optional notes for this day")
              : "—"}
          />
        </Field>

        <div className="flex items-center justify-between pt-1">
          {editable && existing && onDelete
            ? <button type="button" onClick={onDelete} className="flex items-center gap-1.5 text-sm font-medium" style={{ color: "var(--pr-danger-500)" }}><Trash2 size={14} /> Remove day</button>
            : <span />
          }
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>{editable ? "Cancel" : "Close"}</Button>
            {editable && (
              <Button disabled={workType === "field" && !territoryId} onClick={() => onSave({
                date,
                workType,
                territoryId: workType === "field" ? territoryId : null,
                doctorIds: workType === 'field' ? Array.from(picked) : [],
                chemistIds: workType === 'field' ? Array.from(pickedChemists) : [],
                stockistIds: workType === 'field' ? Array.from(pickedStockists) : [],
                farmIds: workType === 'field' ? Array.from(pickedFarms) : [],
                routeOrder: workType === 'field' && routeOrder?.length ? routeOrder : null,
                estimatedKm: workType === 'field' ? estimatedKm : null,
                jointWithId: existing?.jointWithId ?? null,
                notes: notes.trim() || null,
                // Only doctors still on the day keep their samples; removing a
                // doctor clears their selections in the atomic snapshot.
                sampleSelections: workType === 'field' && canPlanSamples
                  ? sampleSelections.filter((sample) => picked.has(sample.doctorId))
                  : [],
                detailingSelections: workType === 'field' && canPlanDetailing
                  ? detailingSelections.filter((item) => item.targetType === 'doctor' ? picked.has(item.targetId)
                    : item.targetType === 'chemist' ? pickedChemists.has(item.targetId)
                    : item.targetType === 'stockist' ? pickedStockists.has(item.targetId)
                    : pickedFarms.has(item.targetId))
                  : [],
              })}>
                {existing ? "Save changes" : "Add day"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ── Plan vs actual ───────────────────────────────────────────────────── */
function PlanVsActual({
  days, month, gapIds, loading, doctorName,
}: {
  days: TourPlanDay[];
  month: string;
  gapIds: Set<string>;
  loading: boolean;
  doctorName: (id: string) => string;
}) {
  const fieldDays = days.filter((d) => d.workType === "field" && d.doctorIds.length > 0);
  if (fieldDays.length === 0) return null;
  const isFuture = month > currentMonth();

  return (
    <section className="pr-panel p-5">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <SectionEyebrow label="Plan vs actual" />
        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {isFuture ? "Plan scheduled for a future month" : "Based on completed visits this calendar month"}
        </span>
      </div>
      {loading && <div className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading visit status…</div>}
      {!loading && (
        <div className="space-y-2">
          {fieldDays.map((d, i) => {
            const label = new Date(`${dayKey(d)}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
            return (
              <div key={dayKey(d) || i} className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                <div className="mb-2 text-xs font-semibold" style={{ color: "var(--pr-text-secondary)" }}>{label}</div>
                <div className="flex flex-wrap gap-1.5">
                  {d.doctorIds.map((id) => {
                    const visited = !isFuture && !gapIds.has(id);
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium"
                        style={{
                          background: isFuture
                            ? "var(--pr-surface-raised)"
                            : visited
                            ? "color-mix(in srgb, var(--pr-success-500) 10%, transparent)"
                            : "color-mix(in srgb, var(--pr-warning-500) 10%, transparent)",
                          color: isFuture
                            ? "var(--pr-text-muted)"
                            : visited
                            ? "var(--pr-success-500)"
                            : "var(--pr-warning-500)",
                        }}
                      >
                        {!isFuture && (visited
                          ? <Check size={10} />
                          : <XCircle size={10} />
                        )}
                        {doctorName(id)}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {!isFuture && (
        <p className="mt-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>
          <Check size={10} className="inline mr-0.5" style={{ color: "var(--pr-success-500)" }} /> = completed visit found this month ·{" "}
          <XCircle size={10} className="inline mr-0.5" style={{ color: "var(--pr-warning-500)" }} /> = not yet visited
        </p>
      )}
    </section>
  );
}

/* ── Review modal (manager) ───────────────────────────────────────────── */
function ReviewModal({
  plan, doctorName, canAct, onClose, onApprove, onReject, isSaving,
}: {
  plan: TourPlan;
  doctorName: (id: string) => string;
  canAct: boolean;
  onClose: () => void;
  onApprove: (comment: string) => void;
  onReject: (comment: string) => void;
  isSaving: boolean;
}) {
  const [comment, setComment] = useState("");
  const can = usePermStore((s) => s.can);
  const [mode, setMode] = useState<"view" | "reject">("view");

  const isRevisionRequest = plan.status === "revision_requested";
  const fieldDays = plan.days.filter((d) => d.workType === "field");
  const totalDocs = new Set(fieldDays.flatMap((d) => d.doctorIds)).size;
  const totalStops = plan.days.reduce(
    (sum, d) => sum + d.doctorIds.length + d.chemistIds.length + (d.stockistIds?.length ?? 0) + (d.farmIds?.length ?? 0),
    0,
  );
  const sampleSummary = quantitySummary((plan.review?.days.flatMap(d => d.samples) ?? plan.days.flatMap(d => d.sampleSelections ?? [])).map(sample => ({quantity:sample.quantity,product:sample.unitSnapshot})));
  const totalDetailingMaterials = plan.days.reduce((sum, d) => sum + (d.detailingSelections?.length ?? 0), 0);
  const review = plan.review;
  const reviewDays = review?.days ?? [];

  return (
    <Modal open onClose={onClose} title="Tour plan" description={`${plan.repName ?? "Rep"} · ${fmtMonth(plan.month)}`} maxWidth={680}>
      <div className="space-y-4">
        <div className="flex items-center gap-3 mb-1">
          <Badge tone={statusTone(plan.status)} withIcon>{statusLabel(plan.status)}</Badge>
          {plan.submittedAt && (
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              Submitted {new Date(plan.submittedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
          {[
            { label: "Planned days",    value: review?.totals.plannedDays ?? plan.days.length },
            { label: "Field days",      value: review?.totals.fieldDays ?? fieldDays.length },
            { label: "All stops",       value: review?.totals.stops ?? totalStops },
            { label: "Doctors",         value: review?.totals.doctors ?? totalDocs },
            // Pro features: no tile when the company's plan leaves them out.
            ...(can("samples") ? [{ label: "Samples", value: sampleSummary }] : []),
            ...(can("detailing") ? [{ label: "E-detailing", value: review?.totals.detailingMaterials ?? totalDetailingMaterials }] : []),
          ].map((s) => (
            <div key={s.label} className="rounded-(--pr-radius-md) border p-3 text-center" style={{ borderColor: "var(--pr-border)" }}>
              <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{s.label}</div>
              <div className="mt-1 text-2xl font-semibold">{s.value}</div>
            </div>
          ))}
        </div>

        <div className="max-h-[28rem] space-y-2 overflow-auto pr-1">
          {reviewDays.length > 0 ? reviewDays.map((d, i) => {
            const wts = WTS[d.workType];
            return (
              <details key={`${d.date}-${i}`} open={i === 0} className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: wts.border, background: wts.bg }}>
                <summary className="cursor-pointer list-none">
                <div className="flex items-center justify-between gap-3">
                  <div className="font-medium text-sm" style={{ color: "var(--pr-text-primary)" }}>
                    {new Date(`${String(d.date).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}
                  </div>
                  <span className="text-xs font-bold uppercase tracking-wider" style={{ color: wts.text }}>{wts.label}</span>
                </div>
                <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {d.territory?.name ?? "No Headquarter"} · {d.stops.length} stop{d.stops.length === 1 ? "" : "s"} · {quantitySummary(d.samples.map(sample => ({quantity:sample.quantity,product:sample.unitSnapshot})))} · {d.detailings.length} materials
                </div>
                </summary>
                <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: wts.border }}>
                  {d.stops.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs font-semibold" style={{ color: "var(--pr-text-secondary)" }}>Route and clients</div>
                      <div className="space-y-1">
                        {d.stops.map((stop) => (
                          <div key={`${stop.type}-${stop.id}`} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            {stop.sequence}. {stop.name} <span style={{ color: "var(--pr-text-muted)" }}>
                              · {stop.type}
                              {stop.orgPlacement?.route?.name ? ` · ${stop.headquarter?.name ?? d.territory?.name ?? "Headquarter"} · ${stop.orgPlacement.route.name} · ${stop.orgPlacement.area?.name ?? "Route level"}` : stop.city ? ` · ${stop.city}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {d.samples.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs font-semibold" style={{ color: "var(--pr-text-secondary)" }}>Planned samples</div>
                      <div className="space-y-1">
                        {d.samples.map((sample) => (
                          <div key={`${sample.doctorId}-${sample.productId}`} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            {sample.doctorName ?? "Doctor"}: {sample.productName ?? "Product"} · {quantityText(sample.quantity,sample.unitSnapshot)}
                            {sample.allocations?.length ? <span style={{ color: "var(--pr-text-muted)" }}> · {sample.allocations.map((allocation) => `${allocation.batchNo ?? allocation.batchId} × ${allocation.quantity}`).join(" + ")}</span> : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {d.detailings.length > 0 && (
                    <div>
                      <div className="mb-1 text-xs font-semibold" style={{ color: "var(--pr-text-secondary)" }}>Planned e-detailing</div>
                      <div className="space-y-1">
                        {d.detailings.map((detailing) => {
                          const target = d.stops.find((stop) => stop.type === detailing.targetType && stop.id === detailing.targetId);
                          return <div key={`${detailing.targetType}-${detailing.targetId}-${detailing.assetId}`} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            {target?.name ?? detailing.targetType}: {detailing.assetTitle ?? "Material"}
                            <span style={{ color: "var(--pr-text-muted)" }}> · v{detailing.assetVersion ?? 1}{detailing.productName ? ` · ${detailing.productName}` : ""}</span>
                          </div>;
                        })}
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {d.jointWith && <span>Joint with {d.jointWith.name}</span>}
                    {d.estimatedKm != null && <span>{d.estimatedKm} km estimated</span>}
                  </div>
                  {d.notes && <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{d.notes}</div>}
                </div>
              </details>
            );
          }) : plan.days.map((d, i) => {
            const wts = WTS[d.workType];
            return (
              <div key={d.id ?? `${d.date}-${i}`} className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: wts.border, background: wts.bg }}>
                <div className="flex items-center justify-between gap-3">
                  <div className="font-medium text-sm" style={{ color: "var(--pr-text-primary)" }}>{new Date(`${String(d.date).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</div>
                  <span className="text-xs font-bold uppercase tracking-wider" style={{ color: wts.text }}>{wts.label}</span>
                </div>
                {d.doctorIds.length > 0 && <div className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{d.doctorIds.map(doctorName).join(", ")}</div>}
                {d.notes && <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{d.notes}</div>}
              </div>
            );
          })}
          {plan.days.length === 0 && (
            <div className="py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No days in this plan.</div>
          )}
        </div>

        {/* Rep's revision note — shown to manager when plan is revision_requested */}
        {isRevisionRequest && plan.repRevisionNote && (
          <div className="rounded-(--pr-radius-md) border p-3" style={{ background: "color-mix(in srgb, var(--pr-warning-500) 6%, transparent)", borderColor: "color-mix(in srgb, var(--pr-warning-500) 25%, transparent)" }}>
            <div className="text-xs font-semibold uppercase tracking-wide mb-1" style={{ color: "var(--pr-warning-500)" }}>Rep's revision reason</div>
            <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{plan.repRevisionNote}</div>
          </div>
        )}

        {/* Normal submission: optional approval note / reject reason */}
        {canAct && !isRevisionRequest && mode === "reject" && (
          <Field label="Reason for revision (shown to rep)" htmlFor="review-comment">
            <textarea id="review-comment" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} className="pr-textarea" placeholder="Tell the rep what needs to be changed…" autoFocus />
          </Field>
        )}
        {canAct && !isRevisionRequest && mode === "view" && (
          <Field label="Approval note (optional)" htmlFor="approve-comment">
            <input id="approve-comment" value={comment} onChange={(e) => setComment(e.target.value)} className="pr-input" placeholder="Optional note for the rep" />
          </Field>
        )}

        {/* Revision request: manager's response note */}
        {canAct && isRevisionRequest && (
          <Field label="Note to rep (optional)" htmlFor="revision-note">
            <input id="revision-note" value={comment} onChange={(e) => setComment(e.target.value)} className="pr-input" placeholder="Explain your decision…" />
          </Field>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Close</Button>

          {/* Normal plan review actions */}
          {canAct && !isRevisionRequest && mode === "view" && (
            <>
              <Button variant="outline" onClick={() => { setMode("reject"); setComment(""); }}>
                <X size={14} /> Request revision
              </Button>
              <Button loading={isSaving} onClick={() => onApprove(comment)}>
                <Check size={14} /> Approve
              </Button>
            </>
          )}
          {canAct && !isRevisionRequest && mode === "reject" && (
            <>
              <Button variant="ghost" onClick={() => setMode("view")}>Back</Button>
              <Button variant="outline" loading={isSaving} disabled={!comment.trim()} onClick={() => onReject(comment)}>
                <X size={14} /> Send for revision
              </Button>
            </>
          )}

          {/* Revision request actions */}
          {canAct && isRevisionRequest && (
            <>
              <Button variant="outline" loading={isSaving} onClick={() => onReject(comment)}>
                <X size={14} /> Deny revision
              </Button>
              <Button loading={isSaving} onClick={() => onApprove(comment)}>
                <Check size={14} /> Grant revision
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* ── Page ─────────────────────────────────────────────────────────────── */
export default function TourPlanPage() {
  const role = useAuthStore((s) => s.user?.role);
  const isManager = role === "manager" || role === "admin" || role === "super_admin";
  const qc = useQueryClient();
  const { toast } = useToast();

  const [month, setMonth] = useState(currentMonth);
  const [linkedPlanId, setLinkedPlanId] = useState<string | null>(null);
  const [linkedMonth, setLinkedMonth] = useState<string | null>(null);
  const [days, setDays] = useState<TourPlanDay[]>([]);
  const [dirty, setDirty] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [editingDay, setEditingDay] = useState<{ date: string; existing?: TourPlanDay } | null>(null);
  const [reviewPlan, setReviewPlan] = useState<TourPlan | null>(null);
  const [historyPlanId, setHistoryPlanId] = useState<string | null>(null);
  const [editingAmendmentId, setEditingAmendmentId] = useState<string | null>(null);

  const planQ      = useQuery({ queryKey: ["tour-plan", "me", month],   queryFn: () => fetchMyTourPlan(month) });
  const plan = planQ.data?.plan ?? null;
  const editable = !plan || plan.status === "draft" || plan.status === "revising";
  const planId = plan?.id ?? null;
  const pendingQ   = useQuery({ queryKey: ["tour-plan", "pending"],      queryFn: fetchPendingTourPlans, enabled: isManager, retry: false });
  const amendmentsQ = useQuery({
    queryKey: ["tour-plan", "amendments", planId],
    queryFn: () => fetchTourPlanAmendments(planId!),
    enabled: !!planId,
    retry: false,
  });
  const pendingAmendmentsQ = useQuery({
    queryKey: ["tour-plan", "amendments", "pending"],
    queryFn: fetchPendingTourPlanAmendments,
    enabled: isManager,
    retry: false,
  });
  const covGapsQ   = useQuery({ queryKey: ["coverage", "gaps", month],  queryFn: () => fetchMyCoverageGaps(month) });
  const teamPlansQ = useQuery({ queryKey: ["tour-plan", "team", month], queryFn: () => fetchTourPlans({ month }), enabled: isManager });
  const historyPlanQ = useQuery({ queryKey: ["tour-plan", historyPlanId], queryFn: () => fetchTourPlan(historyPlanId!), enabled: !!historyPlanId });
  const doctorsQ   = useQuery({ queryKey: ["doctors", "all"],           queryFn: fetchDoctors });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("plan");
    const notificationMonth = params.get("month");
    setLinkedPlanId(id && /^[a-zA-Z0-9-]{1,100}$/.test(id) ? id : null);
    setLinkedMonth(notificationMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(notificationMonth)
      ? notificationMonth
      : null);
  }, []);

  // Notification links carry the exact plan and month. Invalidate first so a
  // cached list/status can never be shown as the result of opening an update.
  useEffect(() => {
    if (!linkedPlanId && !linkedMonth) return;
    if (linkedMonth) setMonth(linkedMonth);
    void qc.invalidateQueries({ queryKey: ["tour-plan"] });
    if (linkedPlanId && isManager) setHistoryPlanId(linkedPlanId);
  }, [isManager, linkedMonth, linkedPlanId, qc]);

  // Open ReviewModal once the history plan loads
  useEffect(() => {
    if (historyPlanQ.data) {
      setReviewPlan(historyPlanQ.data);
      setHistoryPlanId(null);
    }
  }, [historyPlanQ.data]);

  // Sync days from server on plan identity or version change. A notification
  // can refresh the same plan ID after a decision or revision, so ID alone
  // leaves the previously rendered day/sample snapshot on screen.
  useEffect(() => {
    if (!dirty) setDays(plan?.days ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, plan?.version]);
  useEffect(() => {
    setDays(plan?.days ?? []);
    setDirty(false);
    setDeleteConfirm(false);
    setEditingAmendmentId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const doctors = doctorsQ.data ?? [];

  const doctorName = useMemo(() => {
    const m = new Map(doctors.map((d) => [d.id, d.name]));
    return (id: string) => m.get(id) ?? `${id.slice(0, 6)}…`;
  }, [doctors]);

  const gapIds = useMemo(
    () => new Set((covGapsQ.data?.items ?? []).map((g) => g.doctorId)),
    [covGapsQ.data],
  );

  const alreadyPlannedIds = useMemo(() => {
    if (!editingDay) return new Set<string>();
    return new Set(
      days
        .filter((d) => d.workType === "field" && dayKey(d) !== editingDay.date)
        .flatMap((d) => d.doctorIds),
    );
  }, [days, editingDay]);

  const approvedDayKeys = useMemo(() => new Set((plan?.days ?? []).map(dayKey)), [plan?.days]);
  const addedDays = useMemo(
    () => plan?.status === "approved" ? days.filter((day) => !approvedDayKeys.has(dayKey(day))) : [],
    [approvedDayKeys, days, plan?.status],
  );
  const openAmendments = (amendmentsQ.data?.items ?? []).filter((item) => item.status === "submitted" || item.status === "returned");
  const amendmentsEnabled = amendmentsQ.data?.enabled === true;

  /* mutations */
  const saveMut = useMutation({
    mutationFn: () => saveTourPlan({ month, days, expectedVersion: plan?.version }),
    onSuccess: () => {
      setDirty(false);
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      toast({ title: "Draft saved", tone: "success" });
    },
    onError: (e) => toast({ title: "Save failed", description: (e as Error).message, tone: "danger" }),
  });

  const submitMut = useMutation({
    mutationFn: async () => {
      const saved = dirty || !plan
        ? await saveTourPlan({ month, days, expectedVersion: plan?.version })
        : plan;
      return submitTourPlan(saved.id);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "pending"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      toast({ title: "Plan submitted", description: "Your manager will review it shortly.", tone: "success" });
    },
    onError: (e) => toast({ title: "Submit failed", description: (e as Error).message, tone: "danger" }),
  });

  const submitAddedDaysMut = useMutation({
    mutationFn: async () => {
      if (editingAmendmentId) await resubmitTourPlanAmendment(editingAmendmentId, addedDays, plan?.version);
      else await submitTourPlanAddedDays(plan!.id, addedDays, plan?.version);
    },
    onSuccess: () => {
      setDays(plan?.days ?? []);
      setDirty(false);
      setEditingAmendmentId(null);
      void qc.invalidateQueries({ queryKey: ["tour-plan", "amendments"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      toast({ title: editingAmendmentId ? "Added days resubmitted" : "Added days submitted", description: "Only the new dates are awaiting manager approval.", tone: "success" });
    },
    onError: (e) => toast({ title: "Could not submit added days", description: (e as Error).message, tone: "danger" }),
  });

  const approveAmendmentMut = useMutation({
    mutationFn: (id: string) => approveTourPlanAmendment(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan"] });
      toast({ title: "Added days approved", tone: "success" });
    },
    onError: (e) => toast({ title: "Approval failed", description: (e as Error).message, tone: "danger" }),
  });
  const returnAmendmentMut = useMutation({
    mutationFn: (id: string) => returnTourPlanAmendment(id, "Please correct and resubmit these dates."),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "amendments"] });
      toast({ title: "Added days returned", tone: "success" });
    },
    onError: (e) => toast({ title: "Action failed", description: (e as Error).message, tone: "danger" }),
  });

  const withdrawAmendmentMut = useMutation({
    mutationFn: (id: string) => withdrawTourPlanAmendment(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "amendments"] });
      toast({ title: "Added-days request withdrawn", tone: "success" });
    },
    onError: (e) => toast({ title: "Withdraw failed", description: (e as Error).message, tone: "danger" }),
  });

  function correctReturnedAmendment(id: string) {
    const request = openAmendments.find((item) => item.id === id && item.status === "returned");
    if (!request || !plan) return;
    const approvedDates = new Set(plan.days.map(dayKey));
    const returnedDays = request.days.filter((day) => !approvedDates.has(dayKey(day)));
    setDays([...plan.days, ...returnedDays].sort((a, b) => dayKey(a).localeCompare(dayKey(b))));
    setEditingAmendmentId(id);
    setDirty(true);
    toast({ title: "Returned dates ready to correct", description: "Edit the highlighted dates, then resubmit only those added days.", tone: "info" });
  }

  const deleteMut = useMutation({
    mutationFn: () => deleteTourPlan(plan!.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      setDays([]);
      setDirty(false);
      setDeleteConfirm(false);
      toast({ title: "Plan deleted", tone: "success" });
    },
    onError: (e) => toast({ title: "Delete failed", description: (e as Error).message, tone: "danger" }),
  });

  const withdrawMut = useMutation({
    mutationFn: () => withdrawTourPlan(plan!.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "pending"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      toast({ title: "Submission withdrawn", description: "Plan is back to draft — make your changes and resubmit.", tone: "success" });
    },
    onError: (e) => toast({ title: "Withdraw failed", description: (e as Error).message, tone: "danger" }),
  });

  const [revNoteOpen, setRevNoteOpen] = useState(false);
  const [revNote, setRevNote] = useState("");

  const requestRevisionMut = useMutation({
    mutationFn: () => requestPlanRevision(plan!.id, revNote.trim()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "me", month] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "pending"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      setRevNoteOpen(false);
      setRevNote("");
      toast({ title: "Revision request sent", description: "Your manager will review and respond.", tone: "success" });
    },
    onError: (e) => toast({ title: "Request failed", description: (e as Error).message, tone: "danger" }),
  });

  const approveMut = useMutation({
    mutationFn: ({ id, comment }: { id: string; comment: string }) => approveTourPlan(id, comment || undefined),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "pending"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      setReviewPlan(null);
      toast({ title: "Plan approved", tone: "success" });
    },
    onError: (e) => toast({ title: "Approve failed", description: (e as Error).message, tone: "danger" }),
  });

  const rejectMut = useMutation({
    mutationFn: ({ id, comment }: { id: string; comment: string }) => rejectTourPlan(id, comment),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tour-plan", "pending"] });
      void qc.invalidateQueries({ queryKey: ["tour-plan", "team", month] });
      setReviewPlan(null);
      toast({ title: "Sent back for revision", tone: "success" });
    },
    onError: (e) => toast({ title: "Action failed", description: (e as Error).message, tone: "danger" }),
  });

  /* day editing */
  function handleCellClick(date: string, existing?: TourPlanDay) {
    if (plan?.approvedRevision && plan.editableFrom && date < plan.editableFrom) {
      if (!existing) toast({ title: "Past date is locked", description: `Approved dates before ${plan.editableFrom} cannot be changed.`, tone: "warning" });
      else setEditingDay({ date, existing });
      return;
    }
    if (plan?.status === "approved" && existing) {
      setEditingDay({ date, existing });
      return;
    }
    setEditingDay({ date, existing });
  }
  function handleDaySave(day: TourPlanDay) {
    if (editingDay?.existing) {
      setDays((prev) => prev.map((d) => dayKey(d) === editingDay.date ? day : d));
    } else {
      setDays((prev) => [...prev, day].sort((a, b) => a.date.localeCompare(b.date)));
    }
    setDirty(true);
    setEditingDay(null);
  }
  function handleDayDelete() {
    if (!editingDay) return;
    setDays((prev) => prev.filter((d) => dayKey(d) !== editingDay.date));
    setDirty(true);
    setEditingDay(null);
  }

  const pending = pendingQ.data?.items ?? [];
  const pendingIds = new Set(pending.map((p) => p.id));
  const teamHistory = (teamPlansQ.data?.items ?? []).filter((p) => !pendingIds.has(p.id));

  const isSavingReview = approveMut.isPending || rejectMut.isPending;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Monthly tour programme"
        title="Tour Plan"
        description="Plan your working days for the month, then submit for manager approval."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <MonthNav month={month} onChange={setMonth} />
            {plan && <Badge tone={statusTone(plan.status)} withIcon>{statusLabel(plan.status)}</Badge>}
          </div>
        }
      />

      {/* Status banner */}
      {plan && <StatusBanner plan={plan} />}

      {/* Withdraw action — shown when awaiting review so MR can pull back and edit */}
      {plan?.status === "submitted" && (
        <div className="flex items-center gap-3 rounded-(--pr-radius-md) border px-4 py-3 text-sm flex-wrap" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
          <Info size={14} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />
          <span className="flex-1" style={{ color: "var(--pr-text-secondary)" }}>
            Need to make changes before the manager reviews? Withdraw the submission to edit, then resubmit.
          </span>
          <Button variant="outline" size="sm" loading={withdrawMut.isPending} onClick={() => withdrawMut.mutate()}>
            Withdraw &amp; edit
          </Button>
        </div>
      )}

      {/* Post-approval: MR can raise a revision request with a comment */}
      {plan?.status === "approved" && (
        <div className="rounded-(--pr-radius-md) border p-4 space-y-3" style={{ borderColor: "color-mix(in srgb, var(--pr-success-500) 22%, transparent)", background: "color-mix(in srgb, var(--pr-success-500) 4%, var(--pr-surface))" }}>
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={14} className="shrink-0" style={{ color: "var(--pr-success-500)" }} />
            <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              Approved days are locked. You can add blank dates from today onward and submit only those dates; use a revision request to change an existing day.
            </span>
            {!revNoteOpen && (
              <button type="button" onClick={() => setRevNoteOpen(true)} className="ml-auto shrink-0 text-xs font-semibold rounded-lg px-3 py-1.5 transition-colors" style={{ color: "var(--pr-brand-600)", background: "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
                Request revision
              </button>
            )}
          </div>
          {revNoteOpen && (
            <div className="space-y-2">
              <textarea
                rows={3}
                value={revNote}
                onChange={(e) => setRevNote(e.target.value)}
                className="pr-textarea"
                placeholder="Explain what you need to change and why…"
                autoFocus
              />
              <div className="flex gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={() => { setRevNoteOpen(false); setRevNote(""); }}>Cancel</Button>
                <Button size="sm" loading={requestRevisionMut.isPending} disabled={!revNote.trim()} onClick={() => requestRevisionMut.mutate()}>
                  <Send size={12} /> Send request
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compliance summary */}
      {days.length > 0 && <ComplianceSummary days={days} doctors={doctors} />}

      {/* Calendar + actions */}
      <section className="pr-panel p-5">
        <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
          <SectionEyebrow label={`${fmtMonth(month)} · ${days.length} day${days.length !== 1 ? "s" : ""} planned`} />
          {(editable || (plan?.status === "approved" && addedDays.length > 0)) && (
            <div className="flex flex-wrap items-center gap-2">
              {editable && plan && (plan.status === "draft" || plan.status === "revising") && (
                <button
                  type="button"
                  onClick={() => setDeleteConfirm((v) => !v)}
                  className="flex items-center gap-1.5 rounded-(--pr-radius-md) px-3 py-2 text-xs font-medium transition-colors"
                  style={{ color: "var(--pr-danger-500)", background: "color-mix(in srgb, var(--pr-danger-500) 8%, transparent)" }}
                >
                  <Trash2 size={13} /> Delete draft
                </button>
              )}
              {editable ? <>
                <Button variant="secondary" loading={saveMut.isPending} disabled={!dirty} onClick={() => saveMut.mutate()}>
                  Save draft
                </Button>
                <Button loading={submitMut.isPending} disabled={days.length === 0} onClick={() => submitMut.mutate()}>
                  <Send size={14} /> Submit for approval
                </Button>
              </> : (
                <Button loading={submitAddedDaysMut.isPending} disabled={addedDays.length === 0} onClick={() => submitAddedDaysMut.mutate()}>
                  <Send size={14} /> {editingAmendmentId ? "Resubmit" : "Submit"} {addedDays.length} added day{addedDays.length === 1 ? "" : "s"} for approval
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Delete confirmation */}
        {deleteConfirm && (
          <div className="mb-4 flex items-start gap-3 rounded-(--pr-radius-md) border p-4" style={{ background: "color-mix(in srgb, var(--pr-danger-500) 6%, var(--pr-surface))", borderColor: "color-mix(in srgb, var(--pr-danger-500) 25%, transparent)" }}>
            <AlertCircle size={16} className="shrink-0 mt-0.5" style={{ color: "var(--pr-danger-500)" }} />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold" style={{ color: "var(--pr-danger-500)" }}>Delete this draft plan?</div>
              <div className="text-sm mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>All planned days will be permanently removed.</div>
              <div className="mt-3 flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDeleteConfirm(false)}>Cancel</Button>
                <Button variant="destructive" size="sm" loading={deleteMut.isPending} onClick={() => deleteMut.mutate()}>
                  Yes, delete plan
                </Button>
              </div>
            </div>
          </div>
        )}

        {days.length === 0 && !editable ? (
          <EmptyState Icon={CalendarRange} title="No plan for this month" description="No tour plan was filed for this period." />
        ) : (
          <CalendarGrid
            month={month}
            days={days}
            editable={editable || (plan?.status === "approved" && amendmentsEnabled)}
            editableFrom={plan?.approvedRevision ? plan.editableFrom : undefined}
            onCellClick={handleCellClick}
          />
        )}

        {openAmendments.length > 0 && (
          <div className="mt-4 space-y-3 rounded-(--pr-radius-md) border px-4 py-3 text-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="font-semibold">Added-day requests</div>
            {openAmendments.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                <Badge tone={item.status === "returned" ? "warning" : "info"}>{item.status === "returned" ? "Returned for correction" : "Awaiting approval"}</Badge>
                <span className="flex-1" style={{ color: "var(--pr-text-secondary)" }}>
                  {item.days.map((day) => dayKey(day)).sort().join(", ")}
                  {item.reviewerComment ? ` · ${item.reviewerComment}` : ""}
                </span>
                {item.status === "returned" && (
                  <Button variant="outline" size="sm" onClick={() => correctReturnedAmendment(item.id)}>Correct</Button>
                )}
                <Button variant="ghost" size="sm" loading={withdrawAmendmentMut.isPending} onClick={() => withdrawAmendmentMut.mutate(item.id)}>Withdraw</Button>
              </div>
            ))}
          </div>
        )}

        {days.length === 0 && editable && (
          <div className="mt-4 flex items-center gap-2 rounded-(--pr-radius-md) border border-dashed p-4 text-sm" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
            <Info size={15} className="shrink-0" />
            Click any day on the calendar above to add it to your plan.
          </div>
        )}
      </section>

      {/* Plan vs actual */}
      {plan && plan.status !== "draft" && (
        <PlanVsActual
          days={days}
          month={month}
          gapIds={gapIds}
          loading={covGapsQ.isLoading}
          doctorName={doctorName}
        />
      )}

      {/* Manager: pending approvals */}
      {isManager && pending.length > 0 && (
        <section className="pr-panel p-5">
          <SectionEyebrow label={`Pending approvals · ${pending.length}`} />
          <div className="mt-3 space-y-2">
            {pending.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setHistoryPlanId(p.id)}
                className="flex w-full cursor-pointer items-center gap-4 rounded-(--pr-radius-md) border p-3 text-left transition hover:bg-(--pr-surface-raised)"
                style={{ borderColor: "var(--pr-border)" }}
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" }}>
                  <Users size={15} style={{ color: "var(--pr-brand-600)" }} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{p.repName ?? "Rep"}</div>
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {fmtMonth(p.month)} · {p.days.length} day{p.days.length !== 1 ? "s" : ""}
                    {p.submittedAt ? ` · submitted ${new Date(p.submittedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}
                  </div>
                </div>
                <Badge tone="info">Submitted</Badge>
                <ChevronRight size={14} style={{ color: "var(--pr-text-muted)" }} />
              </button>
            ))}
          </div>
        </section>
      )}

      {isManager && (pendingAmendmentsQ.data?.items.length ?? 0) > 0 && (
        <section className="pr-panel p-5">
          <SectionEyebrow label={`Added-day approvals · ${pendingAmendmentsQ.data!.items.length}`} />
          <div className="mt-3 space-y-2">
            {pendingAmendmentsQ.data!.items.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
                <CalendarClock size={16} style={{ color: "var(--pr-brand-600)" }} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{item.tourPlan?.rep.name ?? "Representative"} · {item.month}</div>
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{item.days.map((day) => dayKey(day)).join(", ")}</div>
                </div>
                <Button size="sm" variant="outline" loading={returnAmendmentMut.isPending} onClick={() => returnAmendmentMut.mutate(item.id)}>Return</Button>
                <Button size="sm" loading={approveAmendmentMut.isPending} onClick={() => approveAmendmentMut.mutate(item.id)}>Approve</Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Manager: team plan history */}
      {isManager && teamHistory.length > 0 && (
        <section className="pr-panel p-5">
          <div className="flex items-center justify-between mb-3">
            <SectionEyebrow label={`Team plans · ${fmtMonth(month)}`} />
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Click to view</span>
          </div>
          <div className="space-y-1.5">
            {teamHistory.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setHistoryPlanId(p.id)}
                className="flex w-full cursor-pointer items-center gap-3 rounded-(--pr-radius-md) border px-3 py-2.5 text-left transition hover:bg-(--pr-surface-raised)"
                style={{ borderColor: "var(--pr-border)" }}
              >
                <ClipboardList size={14} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />
                <span className="flex-1 font-medium text-sm" style={{ color: "var(--pr-text-primary)" }}>{p.repName ?? "Rep"}</span>
                <Badge tone={statusTone(p.status)}>{statusLabel(p.status)}</Badge>
                {p.approvedAt && (
                  <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {new Date(p.approvedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                  </span>
                )}
                <ChevronRight size={13} style={{ color: "var(--pr-text-muted)" }} />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Day editor modal */}
      {editingDay && (
        <DayEditorModal
          date={editingDay.date}
          existing={editingDay.existing}
          doctors={doctors}
          editable={(editable && !(plan?.approvedRevision && plan.editableFrom && editingDay.date < plan.editableFrom))
            || (amendmentsEnabled && plan?.status === "approved" && !editingDay.existing && (!plan.editableFrom || editingDay.date >= plan.editableFrom))}
          gapIds={gapIds}
          alreadyPlannedIds={alreadyPlannedIds}
          onClose={() => setEditingDay(null)}
          onSave={handleDaySave}
          onDelete={editingDay.existing ? handleDayDelete : undefined}
        />
      )}

      {/* Review modal */}
      {reviewPlan && (
        <ReviewModal
          plan={reviewPlan}
          doctorName={doctorName}
          canAct={reviewPlan.status === "submitted" || reviewPlan.status === "revision_requested"}
          onClose={() => setReviewPlan(null)}
          onApprove={(comment) => approveMut.mutate({ id: reviewPlan.id, comment })}
          onReject={(comment) => rejectMut.mutate({ id: reviewPlan.id, comment })}
          isSaving={isSavingReview}
        />
      )}

      {/* History plan loading indicator */}
      {historyPlanId && historyPlanQ.isLoading && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-(--pr-radius-md) px-5 py-3 text-sm font-medium shadow-2xl" style={{ background: "var(--pr-surface)", border: "1px solid var(--pr-border)", color: "var(--pr-text-secondary)" }}>
          Loading plan…
        </div>
      )}
    </div>
  );
}
