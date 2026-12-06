"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Pencil,
  RotateCcw,
  Settings2,
  Target,
  TrendingUp,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import {
  fetchMyCoverage,
  fetchMyCoverageGaps,
  fetchRepCoverage,
  fetchRepGaps,
  fetchTeamCoverage,
  fetchMyEntityCoverage,
  fetchTeamEntityCoverage,
  saveCoveragePlan,
  type CoverageGap,
  type CoveragePlan,
  type RepCoverageDetail,
  type TeamCoverageRow,
  type TeamEntityCoverageRow,
} from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { useToast } from "@/components/ui/Toast";
import { duration, seconds } from "@/lib/tokens";

/* ── helpers ───────────────────────────────────────────────────────────── */
function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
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

const tierTone = (t: string): "brand" | "info" | "neutral" =>
  t === "A" ? "brand" : t === "B" ? "info" : "neutral";

/**
 * Placeholder targets used only until a rep's stored plan loads.
 *
 * These were previously written inline at the two manager entry points, which
 * made them look like the rep's real targets: the form opened showing 2/1/1/80
 * whatever was saved, so a successful save appeared not to persist — and worse,
 * editing one field and saving wrote these three values over the rest of the
 * rep's actual plan. `EditTargetsModal` now fetches the stored plan and only
 * falls back to this while that request is in flight.
 *
 * Mirrors `DEFAULT_PLAN` in `apps/api/src/routes/coverage.ts`, which the server
 * already substitutes for a rep who has no plan row.
 */
const PLAN_SEED = { tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80 } as const;

/* ── MonthPickerPopup ─────────────────────────────────────────────────── */
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function MonthPickerPopup({
  anchorRef,
  month,
  onChange,
  onClose,
}: {
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  month: string;
  onChange: (m: string) => void;
  onClose: () => void;
}) {
  const [year, setYear] = useState(() => Number(month.split("-")[0]));
  const dropRef = useRef<HTMLDivElement>(null);
  const today = new Date();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth() + 1;
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    const el = anchorRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ top: r.bottom + window.scrollY + 4, left: r.left + window.scrollX });
    }
  }, [anchorRef]);

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (
        dropRef.current && !dropRef.current.contains(e.target as Node) &&
        anchorRef.current && !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [anchorRef, onClose]);

  const isFuture = (mo: number) => year > todayYear || (year === todayYear && mo > todayMonth);
  const isSelected = (mo: number) => month === `${year}-${String(mo).padStart(2, "0")}`;

  if (!pos) return null;

  return createPortal(
    <div
      ref={dropRef}
      className="fixed z-9999 rounded-2xl p-4 shadow-2xl"
      style={{ top: pos.top, left: pos.left, background: "var(--pr-surface)", border: "1px solid var(--pr-border)", minWidth: 236 }}
    >
      <div className="flex items-center justify-between mb-3">
        <button type="button" onClick={() => setYear((y) => y - 1)} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)">
          <ChevronLeft size={14} style={{ color: "var(--pr-text-secondary)" }} />
        </button>
        <span className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>{year}</span>
        <button type="button" onClick={() => setYear((y) => y + 1)} disabled={year >= todayYear} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised) disabled:opacity-30">
          <ChevronRight size={14} style={{ color: "var(--pr-text-secondary)" }} />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {MONTH_NAMES.map((name, idx) => {
          const mo = idx + 1;
          const disabled = isFuture(mo);
          const selected = isSelected(mo);
          return (
            <button
              key={name}
              type="button"
              disabled={disabled}
              onClick={() => { onChange(`${year}-${String(mo).padStart(2, "0")}`); onClose(); }}
              className="rounded-xl py-1.5 text-sm font-medium transition-colors disabled:opacity-30 hover:bg-(--pr-surface-raised)"
              style={{ background: selected ? "var(--pr-brand-500)" : undefined, color: selected ? "white" : "var(--pr-text-primary)" }}
            >
              {name}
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
    <div className="flex items-center gap-1 rounded-xl border px-1 py-1" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <button type="button" onClick={() => onChange(prevMonth(month))} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised)" aria-label="Previous month">
        <ChevronLeft size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setPickerOpen((v) => !v)}
        className="min-w-35 px-2 py-0.5 text-center text-sm font-semibold rounded-lg transition-colors hover:bg-(--pr-surface-raised) inline-flex items-center justify-center gap-1"
        style={{ color: "var(--pr-text-primary)" }}
        aria-label="Select month"
        aria-expanded={pickerOpen}
      >
        <CalendarDays size={12} style={{ color: "var(--pr-brand-600)", flexShrink: 0 }} />
        {fmtMonth(month)}
      </button>
      {pickerOpen && (
        <MonthPickerPopup
          anchorRef={triggerRef}
          month={month}
          onChange={(m) => { onChange(m); setPickerOpen(false); }}
          onClose={() => setPickerOpen(false)}
        />
      )}
      <button type="button" onClick={() => onChange(nextMonth(month))} disabled={month >= today} className="rounded-lg p-1.5 transition-colors hover:bg-(--pr-surface-raised) disabled:opacity-30" aria-label="Next month">
        <ChevronRight size={14} style={{ color: "var(--pr-text-secondary)" }} />
      </button>
      {month !== today && (
        <button type="button" onClick={() => onChange(today)} className="ml-1 flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors" style={{ color: "var(--pr-brand-600)", background: "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
          <RotateCcw size={11} /> Today
        </button>
      )}
    </div>
  );
}

/* ── KPI stat card ────────────────────────────────────────────────────── */
function Stat({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-(--pr-radius-lg) border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>{label}</span>
        <span style={{ color: tone ?? "var(--pr-brand-600)" }}>{icon}</span>
      </div>
      <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
      {sub && <div className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sub}</div>}
    </div>
  );
}

/* ── Entity coverage (chemists / farms) ───────────────────────────────── */
function EntityCoverage({ entity, month, canSeeTeam }: {
  entity: "chemists" | "farms";
  month: string;
  canSeeTeam: boolean;
}) {
  const label = entity === "chemists" ? "Chemists" : "Farms";
  const meQ = useQuery({
    queryKey: ["coverage", "me", entity, month],
    queryFn: () => fetchMyEntityCoverage(entity, month),
  });
  const teamQ = useQuery({
    queryKey: ["coverage", "team", entity, month],
    queryFn: () => fetchTeamEntityCoverage(entity, month),
    enabled: canSeeTeam,
  });
  const m = meQ.data?.metrics;

  const teamColumns: Column<TeamEntityCoverageRow>[] = [
    { id: "rep", header: "Rep", accessor: (r) => <span className="font-medium">{r.repName}</span>, sortValue: (r) => r.repName },
    { id: "coverage", header: "Coverage", accessor: (r) => <Badge tone={r.coveragePct >= 80 ? "success" : r.coveragePct >= 60 ? "warning" : "danger"}>{r.coveragePct}%</Badge>, sortValue: (r) => r.coveragePct },
    { id: "visited", header: `${label} met`, accessor: (r) => `${r.visited}/${r.universe}`, sortValue: (r) => r.visited },
    { id: "calls", header: "Calls", accessor: (r) => r.totalCalls, sortValue: (r) => r.totalCalls },
    { id: "overdue", header: "Overdue", accessor: (r) => <Badge tone={r.overdueCount > 5 ? "danger" : r.overdueCount > 0 ? "warning" : "success"}>{r.overdueCount}</Badge>, sortValue: (r) => r.overdueCount },
  ];

  return (
    <div className="space-y-6">
      {meQ.isLoading || !m ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat icon={<Target size={16} />} label="Coverage" value={`${m.coveragePct}%`} sub={`${m.visited} of ${m.universe} ${label.toLowerCase()}`} tone={m.coveragePct >= 80 ? "var(--pr-success-500)" : "var(--pr-warning-500)"} />
          <Stat icon={<TrendingUp size={16} />} label="Call average" value={`${m.callAverage}×`} sub={`${m.totalCalls} total calls`} />
          <Stat icon={<UserCheck size={16} />} label={`${label} met`} value={`${m.visited}`} sub={`universe ${m.universe}`} />
          <Stat icon={<XCircle size={16} />} label="Overdue" value={`${m.overdueCount}`} sub="not met this month" tone="var(--pr-danger-500)" />
        </div>
      )}

      {canSeeTeam && (
        <section className="pr-panel p-5">
          <div className="flex items-center justify-between mb-3">
            <SectionEyebrow label={`${label} coverage by rep`} />
          </div>
          <DataTable
            columns={teamColumns}
            data={teamQ.data?.items ?? []}
            isLoading={teamQ.isLoading}
            rowKey={(r) => r.repId}
            emptyIcon={Target}
            emptyTitle="No team coverage"
            emptyDescription={`Assign reps to see their ${label.toLowerCase()} coverage here.`}
          />
        </section>
      )}
    </div>
  );
}

/* ── TierCard — with frequency compliance ─────────────────────────────── */
function TierCard({ tier, data, freqTarget }: {
  tier: "A" | "B" | "C";
  data: { universe: number; visited: number; totalCalls: number };
  freqTarget: number;
}) {
  const tone = tierTone(tier);
  const pct = data.universe ? Math.round((data.visited / data.universe) * 100) : 0;
  const avgCalls = data.visited ? Math.round((data.totalCalls / data.visited) * 10) / 10 : 0;
  const freqMet = avgCalls >= freqTarget;
  return (
    <div className="rounded-(--pr-radius-md) border p-4 space-y-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <div className="flex items-center justify-between">
        <Badge tone={tone} withIcon>Category {tier}</Badge>
        <span className="text-lg font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{pct}%</span>
      </div>

      {/* Coverage bar */}
      <div>
        <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--pr-surface-raised)" }}>
          <div className="h-full rounded-full transition-all duration-(--pr-dur-slow)" style={{ width: `${pct}%`, background: "var(--pr-brand-500)" }} />
        </div>
        <div className="mt-1.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {data.visited} of {data.universe} doctors met
        </div>
      </div>

      {/* Frequency compliance */}
      <div className="flex items-center justify-between rounded-lg px-2.5 py-2" style={{ background: "var(--pr-surface-raised)" }}>
        <div>
          <div className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>Call frequency</div>
          <div className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>
            {data.visited > 0 ? `${avgCalls}×` : "—"}
            <span className="ml-1 text-xs font-normal" style={{ color: "var(--pr-text-muted)" }}>/ {freqTarget}× target</span>
          </div>
        </div>
        <Badge tone={data.visited === 0 ? "neutral" : freqMet ? "success" : "warning"}>
          {data.visited === 0 ? "No data" : freqMet ? "On track" : "Below target"}
        </Badge>
      </div>

      <div className="text-[11px] tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
        {data.totalCalls} total call{data.totalCalls !== 1 ? "s" : ""} this month
      </div>
    </div>
  );
}

/* ── Gaps table columns ───────────────────────────────────────────────── */
function buildGapColumns(withPlanAction: boolean): Column<CoverageGap>[] {
  return [
    {
      id: "name", header: "Doctor",
      sortValue: (r) => r.name,
      accessor: (r) => (
        <div>
          <div className="flex items-center gap-1.5">
            <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.name}</span>
            {r.hasOverduePlan && (
              <span className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold" style={{ background: "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)", color: "var(--pr-warning-500)" }}>
                <CalendarClock size={9} /> Overdue plan
              </span>
            )}
          </div>
          <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.specialty} · {r.city}</div>
        </div>
      ),
    },
    { id: "tier", header: "Category", sortValue: (r) => r.tier, accessor: (r) => <Badge tone={tierTone(r.tier)} withIcon>Category {r.tier}</Badge> },
    {
      id: "last", header: "Last visit", sortValue: (r) => r.lastVisitAt ?? "",
      accessor: (r) => r.lastVisitAt
        ? new Date(r.lastVisitAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
        : <span style={{ color: "var(--pr-text-muted)" }}>Never</span>,
    },
    {
      id: "gap", header: "Gap", sortValue: (r) => r.gapDays ?? 9999,
      accessor: (r) => (
        <Badge tone={(r.gapDays ?? 0) > 30 ? "danger" : (r.gapDays ?? 0) > 14 ? "warning" : "neutral"} withIcon>
          {r.gapDays != null ? `${r.gapDays}d` : "—"}
        </Badge>
      ),
    },
    ...(withPlanAction ? [{
      id: "action", header: "Action",
      sortValue: () => "",
      accessor: (r: CoverageGap) => (
        <Link href={`/visits/new?doctorId=${r.doctorId}`} onClick={(e) => e.stopPropagation()}>
          {r.hasOverduePlan ? (
            <button type="button" className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer hover:opacity-80 active:opacity-60" style={{ color: "var(--pr-warning-500)", background: "color-mix(in srgb, var(--pr-warning-500) 10%, transparent)" }}>
              <CalendarClock size={11} /> Reschedule
            </button>
          ) : (
            <button type="button" className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer hover:opacity-80 active:opacity-60" style={{ color: "var(--pr-brand-600)", background: "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
              <CalendarPlus size={11} /> Plan visit
            </button>
          )}
        </Link>
      ),
    }] as Column<CoverageGap>[] : []),
  ];
}

/* ── Edit Targets Modal ───────────────────────────────────────────────── */
function EditTargetsModal({
  plan,
  repId,
  repName,
  onClose,
}: {
  plan: CoveragePlan;
  repId?: string;
  repName?: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    tierAFreq: plan.tierAFreq,
    tierBFreq: plan.tierBFreq,
    tierCFreq: plan.tierCFreq,
    coverageTargetPct: plan.coverageTargetPct,
  });

  // Load the rep's stored plan rather than trusting what opened this modal.
  //
  // Both manager entry points used to pass a hardcoded literal —
  // `{tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80}` — so
  // the form showed invented defaults no matter what was saved. That looked
  // like "the save did not persist" (it did), but the real damage was on
  // write: editing one field and saving wrote the three placeholder values
  // over the rep's actual targets.
  //
  // `GET /coverage/rep/:id` has always returned `plan`, falling back to
  // DEFAULT_PLAN server-side, so nothing new is needed to read it.
  const storedQ = useQuery<RepCoverageDetail>({
    // Under the "coverage" prefix so the post-save invalidation refreshes it.
    // The plan is per-rep, not per-month, so no month segment.
    queryKey: ["coverage", "rep", repId, "plan"],
    queryFn: () => fetchRepCoverage(repId!),
    enabled: !!repId,
  });

  const stored = storedQ.data?.plan;
  useEffect(() => {
    if (!stored) return;
    setForm({
      tierAFreq: stored.tierAFreq,
      tierBFreq: stored.tierBFreq,
      tierCFreq: stored.tierCFreq,
      coverageTargetPct: stored.coverageTargetPct,
    });
  }, [stored]);

  // Saving before the stored plan arrives would write the seed values.
  const loadingStored = !!repId && storedQ.isPending;

  const mut = useMutation({
    mutationFn: () => saveCoveragePlan({ ...form, repId: repId ?? plan.repId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["coverage"] });
      toast({ title: "Targets saved", tone: "success" });
      onClose();
    },
    onError: (err) => toast({ title: "Save failed", description: (err as Error).message, tone: "danger" }),
  });

  const field = (label: string, key: keyof typeof form, max: number, unit: string) => (
    <label className="block">
      <div className="mb-1.5 text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>{label}</div>
      <div className="flex items-center gap-2">
        <input
          type="number" min={0} max={max}
          value={form[key]}
          onChange={(e) => setForm((f) => ({ ...f, [key]: Number(e.target.value) }))}
          className="pr-input w-20 tabular-nums"
        />
        <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>{unit}</span>
      </div>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: seconds(duration.fast) }}
        className="relative w-full max-w-sm rounded-(--pr-radius-md) p-6 shadow-(--pr-shadow-xl)"
        style={{ background: "var(--pr-surface)", border: "1px solid var(--pr-border)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "var(--pr-text-muted)" }}>Frequency targets</div>
            <div className="mt-0.5 font-semibold" style={{ color: "var(--pr-text-primary)" }}>
              {repName ? `For ${repName}` : "My coverage plan"}
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 hover:bg-(--pr-surface-raised)">
            <X size={15} style={{ color: "var(--pr-text-secondary)" }} />
          </button>
        </div>

        <div className="space-y-4">
          {field("Category A visits / month", "tierAFreq", 31, "visits/mo")}
          {field("Category B visits / month", "tierBFreq", 31, "visits/mo")}
          {field("Category C visits / month", "tierCFreq", 31, "visits/mo")}
          {field("Coverage goal", "coverageTargetPct", 100, "% of universe")}
        </div>

        {(() => {
          const isDirty =
            form.tierAFreq !== plan.tierAFreq ||
            form.tierBFreq !== plan.tierBFreq ||
            form.tierCFreq !== plan.tierCFreq ||
            form.coverageTargetPct !== plan.coverageTargetPct;
          return (
            <div className="mt-6 flex gap-2 justify-end">
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              {/* `loadingStored` blocks saving the seed values over the rep's
                  real targets before the stored plan has arrived. */}
              <Button magnetic shine onClick={() => mut.mutate()} loading={mut.isPending || loadingStored} disabled={!isDirty || mut.isPending || loadingStored}>Save targets</Button>
            </div>
          );
        })()}
      </motion.div>
    </div>
  );
}

/* ── Rep Coverage Drawer ──────────────────────────────────────────────── */
function RepCoverageDrawer({
  row,
  month,
  onClose,
  onEditTargets,
}: {
  row: TeamCoverageRow | null;
  month: string;
  onClose: () => void;
  onEditTargets: (repId: string, repName: string) => void;
}) {
  const open = row !== null;
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef as React.RefObject<HTMLElement>, open, onClose);

  const detailQ = useQuery<RepCoverageDetail>({
    queryKey: ["coverage", "rep", row?.repId, month],
    queryFn: () => fetchRepCoverage(row!.repId, month),
    enabled: open,
  });
  const gapsQ = useQuery({
    queryKey: ["coverage", "rep", row?.repId, "gaps", month],
    queryFn: () => fetchRepGaps(row!.repId, month),
    enabled: open,
  });

  const plan = detailQ.data?.plan;

  return (
    <AnimatePresence>
      {open && row && (
        <>
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
            style={{ pointerEvents: open ? "auto" : "none" }}
            aria-hidden
          />
          <motion.aside
            ref={panelRef}
            initial={{ x: 480 }} animate={{ x: 0 }} exit={{ x: 480 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="fixed top-0 right-0 bottom-0 z-50 flex w-full flex-col sm:w-120"
            style={{ background: "var(--pr-surface)", pointerEvents: open ? "auto" : "none" }}
            role="dialog" aria-modal aria-label={`${row.repName} coverage`}
          >
            {/* Header */}
            <div className="flex h-14 shrink-0 items-center justify-between border-b px-5" style={{ borderColor: "var(--pr-border)" }}>
              <div className="flex items-center gap-3 min-w-0">
                <Target size={16} style={{ color: "var(--pr-brand-600)", flexShrink: 0 }} />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>{row.repName}</div>
                  <div className="text-[11px]" style={{ color: "var(--pr-text-secondary)" }}>Coverage · {fmtMonth(month)}</div>
                </div>
                <Badge tone={row.coveragePct >= 80 ? "success" : row.coveragePct >= 60 ? "warning" : "danger"}>
                  {row.coveragePct}%
                </Badge>
              </div>
              <button type="button" onClick={onClose} className="rounded-md p-2 hover:bg-(--pr-surface-raised)">
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: "var(--pr-border)" }}>
              {/* KPI row — use `row` directly so TypeScript narrows it (not an alias) */}
              <div className="grid grid-cols-3 divide-x" style={{ borderColor: "var(--pr-border)" }}>
                {[
                  { label: "Doctors met", value: `${row.visited}/${row.universe}` },
                  { label: "Calls",       value: String(row.totalCalls) },
                  { label: "Missed",      value: String(row.missedCount) },
                ].map((s) => (
                  <div key={s.label} className="p-4 text-center">
                    <div className="text-[10px] uppercase tracking-widest font-semibold" style={{ color: "var(--pr-text-muted)" }}>{s.label}</div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{s.value}</div>
                  </div>
                ))}
              </div>

              {/* Tier breakdown */}
              {plan && (
                <div className="p-5 space-y-3">
                  <SectionEyebrow label="By tier" />
                  <div className="space-y-2">
                    {(["A", "B", "C"] as const).map((t) => {
                      const b = row.byTier[t];
                      const pct = b.universe ? Math.round((b.visited / b.universe) * 100) : 0;
                      const freq = t === "A" ? plan.tierAFreq : t === "B" ? plan.tierBFreq : plan.tierCFreq;
                      const avgCalls = b.visited ? Math.round((b.totalCalls / b.visited) * 10) / 10 : 0;
                      const freqLabel = b.visited === 0 ? "—" : `${avgCalls}×/${freq}×`;
                      return (
                        <div key={t} className="flex items-center gap-3 rounded-xl border px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
                          <Badge tone={tierTone(t)} withIcon>Category {t}</Badge>
                          <div className="flex-1 min-w-0">
                            <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: "var(--pr-surface-raised)" }}>
                              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "var(--pr-brand-500)" }} />
                            </div>
                            <div className="mt-1 text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                              {b.visited}/{b.universe} met · {b.totalCalls} calls
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-sm font-semibold tabular-nums">{pct}%</div>
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md" style={{
                              background: b.visited === 0 ? "var(--pr-surface-raised)" : avgCalls >= freq ? "color-mix(in srgb, var(--pr-success-500) 12%, transparent)" : "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)",
                              color: b.visited === 0 ? "var(--pr-text-muted)" : avgCalls >= freq ? "var(--pr-success-500)" : "var(--pr-warning-500)",
                            }}>
                              {freqLabel}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Gap list */}
              <div className="p-5 space-y-3">
                <SectionEyebrow label={`Overdue doctors (${gapsQ.data?.items.length ?? "…"})`} />
                {gapsQ.isLoading ? (
                  <div className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading gaps…</div>
                ) : gapsQ.data?.items.length === 0 ? (
                  <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>All doctors met this month.</div>
                ) : (
                  <div className="space-y-2">
                    {gapsQ.data?.items.slice(0, 10).map((g) => (
                      <div key={g.doctorId} className="flex items-center gap-3 rounded-xl border px-3 py-2.5" style={{ borderColor: "var(--pr-border)" }}>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-sm font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>{g.name}</span>
                            {g.hasOverduePlan && (
                              <span className="shrink-0 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[9px] font-semibold" style={{ background: "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)", color: "var(--pr-warning-500)" }}>
                                <CalendarClock size={8} /> Overdue plan
                              </span>
                            )}
                          </div>
                          <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{g.specialty} · {g.city}</div>
                        </div>
                        <Badge tone={tierTone(g.tier)}>Category {g.tier}</Badge>
                        <Badge tone={(g.gapDays ?? 0) > 30 ? "danger" : "warning"}>
                          {g.gapDays != null ? `${g.gapDays}d` : "—"}
                        </Badge>
                        <Link href={`/visits/new?doctorId=${g.doctorId}`} onClick={onClose}>
                          <button type="button" className="rounded-lg p-1.5 transition-colors cursor-pointer hover:opacity-80" style={{ color: g.hasOverduePlan ? "var(--pr-warning-500)" : "var(--pr-brand-600)", background: g.hasOverduePlan ? "color-mix(in srgb, var(--pr-warning-500) 10%, transparent)" : "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" }}>
                            {g.hasOverduePlan ? <CalendarClock size={13} /> : <CalendarPlus size={13} />}
                          </button>
                        </Link>
                      </div>
                    ))}
                    {(gapsQ.data?.items.length ?? 0) > 10 && (
                      <div className="text-xs text-center pt-1" style={{ color: "var(--pr-text-muted)" }}>
                        +{(gapsQ.data?.items.length ?? 0) - 10} more overdue
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 border-t px-5 py-3 flex items-center justify-between" style={{ borderColor: "var(--pr-border)" }}>
              <Button variant="ghost" onClick={onClose}>Close</Button>
              <Button variant="secondary" onClick={() => { onEditTargets(row.repId, row.repName); onClose(); }}>
                <Settings2 size={13} /> Edit targets
              </Button>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

/* ── page ─────────────────────────────────────────────────────────────── */
export default function CoveragePage() {
  const role = useAuthStore((s) => s.user?.role);
  const canSeeTeam = role === "manager" || role === "admin" || role === "super_admin";

  const [month, setMonth] = useState(currentMonth);
  const [entity, setEntity] = useState<"doctors" | "chemists" | "farms">("doctors");
  const [selectedRep, setSelectedRep] = useState<TeamCoverageRow | null>(null);
  const [editTargets, setEditTargets] = useState<{ plan: CoveragePlan; repId?: string; repName?: string } | null>(null);

  const cov  = useQuery({ queryKey: ["coverage", "me", month],   queryFn: () => fetchMyCoverage(month) });
  const gaps = useQuery({ queryKey: ["coverage", "gaps", month], queryFn: () => fetchMyCoverageGaps(month) });
  const team = useQuery({ queryKey: ["coverage", "team", month], queryFn: () => fetchTeamCoverage(month), enabled: canSeeTeam });

  const m    = cov.data?.metrics;
  const plan = cov.data?.plan;

  const gapColumns = buildGapColumns(true);

  const teamColumns: Column<TeamCoverageRow>[] = [
    { id: "rep",      header: "Rep",         accessor: (r) => <span className="font-medium">{r.repName}</span>,                   sortValue: (r) => r.repName },
    { id: "coverage", header: "Coverage",    accessor: (r) => <Badge tone={r.coveragePct >= 80 ? "success" : r.coveragePct >= 60 ? "warning" : "danger"}>{r.coveragePct}%</Badge>, sortValue: (r) => r.coveragePct },
    { id: "visited",  header: "Doctors met", accessor: (r) => `${r.visited}/${r.universe}`,                                       sortValue: (r) => r.visited },
    { id: "calls",    header: "Calls",       accessor: (r) => r.totalCalls,                                                       sortValue: (r) => r.totalCalls },
    { id: "missed",   header: "Missed",      accessor: (r) => r.missedCount,                                                      sortValue: (r) => r.missedCount },
    { id: "overdue",  header: "Overdue",     accessor: (r) => <Badge tone={r.overdueCount > 5 ? "danger" : r.overdueCount > 0 ? "warning" : "success"}>{r.overdueCount}</Badge>, sortValue: (r) => r.overdueCount },
    {
      id: "action", header: "Targets",
      sortValue: () => "",
      accessor: (r) => (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setEditTargets({ plan: { repId: r.repId, ...PLAN_SEED }, repId: r.repId, repName: r.repName }); }}
          className="rounded-lg p-1.5 transition-colors cursor-pointer hover:bg-(--pr-surface-raised)"
          style={{ color: "var(--pr-text-muted)" }}
          aria-label="Edit targets"
        >
          <Settings2 size={13} />
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={`Call coverage & frequency · ${fmtMonth(month)}`}
        title="Coverage"
        description="Percentage of your doctor universe reached this month, call average per doctor, and who is overdue."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <MonthNav month={month} onChange={setMonth} />
            {plan && (
              <button
                type="button"
                onClick={() => setEditTargets({ plan })}
                className="flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors hover:bg-(--pr-surface-raised)"
                style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-secondary)" }}
              >
                <Pencil size={11} />
                <span className="hidden sm:inline">Edit targets · </span>
                <span>A:{plan.tierAFreq} B:{plan.tierBFreq} C:{plan.tierCFreq} · {plan.coverageTargetPct}%</span>
              </button>
            )}
          </div>
        }
      />

      {/* Entity segmented control */}
      <div className="flex flex-wrap gap-2">
        {([
          { id: "doctors", label: "Doctors" },
          { id: "chemists", label: "Chemists" },
          { id: "farms", label: "Farms" },
        ] as const).map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => setEntity(e.id)}
            className="rounded-full px-4 py-1.5 text-sm font-medium transition"
            style={
              entity === e.id
                ? { background: "var(--pr-brand-600)", color: "var(--pr-on-brand-600)" }
                : { background: "var(--pr-surface-2)", color: "var(--pr-text-secondary)", border: "1px solid var(--pr-border)" }
            }
          >
            {e.label}
          </button>
        ))}
      </div>

      {entity !== "doctors" && (
        <EntityCoverage entity={entity} month={month} canSeeTeam={canSeeTeam} />
      )}

      {entity === "doctors" && (<>
      {/* KPI cards */}
      {cov.isLoading || !m ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat icon={<Target size={16} />}    label="Coverage"     value={`${m.coveragePct}%`} sub={`${m.visited} of ${m.universe} doctors`}  tone={m.coveragePct >= (plan?.coverageTargetPct ?? 80) ? "var(--pr-success-500)" : "var(--pr-warning-500)"} />
            <Stat icon={<TrendingUp size={16} />} label="Call average" value={`${m.callAverage}×`} sub={`${m.totalCalls} total calls`} />
            <Stat icon={<UserCheck size={16} />}  label="Doctors met"  value={`${m.visited}`}      sub={`universe ${m.universe}`} />
            <Stat icon={<XCircle size={16} />}    label="Missed calls" value={`${m.missedCount}`}  sub="logged as missed" tone="var(--pr-danger-500)" />
          </div>

          {/* Tier breakdown — with frequency compliance */}
          <section className="pr-panel p-5">
            <div className="flex items-center justify-between mb-4">
              <SectionEyebrow label="Coverage & frequency by tier" />
              {plan && (
                <div className="flex gap-2">
                  <Badge tone="brand">A · {plan.tierAFreq}/mo</Badge>
                  <Badge tone="info">B · {plan.tierBFreq}/mo</Badge>
                  <Badge tone="neutral">C · {plan.tierCFreq}/mo</Badge>
                  <Badge tone="success">Goal {plan.coverageTargetPct}%</Badge>
                </div>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {(["A", "B", "C"] as const).map((t) => (
                <TierCard
                  key={t}
                  tier={t}
                  data={m.byTier[t]}
                  freqTarget={t === "A" ? (plan?.tierAFreq ?? 2) : t === "B" ? (plan?.tierBFreq ?? 1) : (plan?.tierCFreq ?? 1)}
                />
              ))}
            </div>
          </section>
        </>
      )}

      {/* Team table — manager/admin only */}
      {canSeeTeam && (
        <section className="pr-panel p-5">
          <div className="flex items-center justify-between mb-3">
            <SectionEyebrow label="Coverage by rep" />
            <div className="flex items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
              <ArrowLeft size={11} /><ArrowRight size={11} />
              <span className="ml-1">Click a row to drill in</span>
            </div>
          </div>
          <DataTable
            columns={teamColumns}
            data={team.data?.items ?? []}
            isLoading={team.isLoading}
            rowKey={(r) => r.repId}
            onRowClick={(r) => setSelectedRep(r)}
            emptyIcon={Target}
            emptyTitle="No team coverage"
            emptyDescription="Assign reps to see their coverage here."
          />
        </section>
      )}

      {/* Gaps table */}
      <section className="pr-panel p-5">
        <div className="flex items-center justify-between mb-2">
          <SectionEyebrow label="Coverage gaps — overdue doctors" />
          {(gaps.data?.items.length ?? 0) > 0 && (
            <Badge tone="danger">{gaps.data?.items.length} overdue</Badge>
          )}
        </div>
        <p className="mb-4 text-xs leading-relaxed" style={{ color: "var(--pr-text-muted)" }}>
          Doctors in your <strong style={{ color: "var(--pr-text-secondary)" }}>working universe</strong> (visited at least once in the last 90 days) who have <strong style={{ color: "var(--pr-text-secondary)" }}>not had a completed visit this calendar month</strong>. Gap days = days since their last completed visit. Sorted by longest gap first. <span style={{ color: "var(--pr-warning-500)" }}>Overdue plan</span> = a visit was already planned for this month but the scheduled time has passed without being completed — reschedule or mark it missed.
        </p>
        <DataTable
          columns={gapColumns}
          data={gaps.data?.items ?? []}
          isLoading={gaps.isLoading}
          rowKey={(r) => r.doctorId}
          emptyIcon={MapPin}
          emptyTitle="No gaps"
          emptyDescription="Every doctor in your universe has been met this month."
        />
      </section>
      </>)}

      {/* Rep detail drawer (manager) */}
      <RepCoverageDrawer
        row={selectedRep}
        month={month}
        onClose={() => setSelectedRep(null)}
        onEditTargets={(repId, repName) =>
          setEditTargets({ plan: { repId, ...PLAN_SEED }, repId, repName })
        }
      />

      {/* Edit targets modal */}
      <AnimatePresence>
        {editTargets && (
          <EditTargetsModal
            plan={editTargets.plan}
            repId={editTargets.repId}
            repName={editTargets.repName}
            onClose={() => setEditTargets(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
