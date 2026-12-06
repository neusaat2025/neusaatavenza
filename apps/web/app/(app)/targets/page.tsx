"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange, Flag, Gauge, Target } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { fetchMyTarget, type TargetPacing } from "@/lib/api";

function pacingTone(pacing: "ahead" | "on-track" | "behind"): "success" | "warning" | "danger" {
  if (pacing === "ahead") return "success";
  if (pacing === "behind") return "danger";
  return "warning";
}

function PacingBadge({ pacing }: { pacing: "ahead" | "on-track" | "behind" }) {
  const label = pacing === "on-track" ? "On track" : pacing.charAt(0).toUpperCase() + pacing.slice(1);
  return <Badge tone={pacingTone(pacing)}>{label}</Badge>;
}

function ProgressRow({
  label,
  actual,
  target,
  pacing,
}: {
  label: string;
  actual: number;
  target: number;
  pacing?: "ahead" | "on-track" | "behind";
}) {
  const pct = target === 0 ? 0 : Math.min(100, Math.round((actual / target) * 100));
  const fill = pacing === "behind" ? "var(--pr-danger)" : pacing === "ahead" ? "var(--pr-success)" : "var(--pr-brand-500)";
  return (
    <div className="rounded-[var(--pr-radius-lg)] border p-4" style={{ borderColor: "var(--pr-border)", background: "color-mix(in oklab, var(--pr-bg) 50%, transparent)" }}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-sm font-semibold">{label}</div>
          <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            {actual.toLocaleString()} achieved out of {target.toLocaleString()} planned.
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{pct}%</span>
          {pacing ? <PacingBadge pacing={pacing} /> : null}
        </div>
      </div>
      <div className="mt-3 h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: fill }} />
      </div>
    </div>
  );
}

export default function TargetsPage() {
  const q = useQuery<TargetPacing>({
    queryKey: ["targets", "me"],
    queryFn: () => fetchMyTarget(),
  });
  const target = q.data;

  const headlineStats = useMemo(() => {
    if (!target?.target) {
      return {
        overallPct: 0,
        strongestArea: "No active target",
      };
    }

    const metrics = [
      { label: "Visits", pct: Math.round((target.actual.visits / Math.max(1, target.target.visitTarget)) * 100) },
      { label: "Category A doctors", pct: Math.round((target.actual.tierAVisits / Math.max(1, target.target.tierATarget)) * 100) },
      { label: "DCRs", pct: Math.round((target.actual.dcrs / Math.max(1, target.target.dcrTarget)) * 100) },
      { label: "Expense discipline", pct: 100 - Math.min(100, Math.round((target.actual.expenseAmount / Math.max(1, target.target.expenseBudget)) * 100)) },
    ];

    const strongest = metrics.slice().sort((a, b) => b.pct - a.pct)[0];
    return {
      overallPct: Math.round((target.pacing.expectedPct + (target.actual.visits / Math.max(1, target.target.visitTarget)) * 100) / 2),
      strongestArea: strongest ? `${strongest.label} leading` : "Balanced performance",
    };
  }, [target]);

  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <SectionEyebrow label="Monthly performance pacing" />
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">My targets</h1>
              <p className="mt-2 text-sm leading-6" style={{ color: "var(--pr-text-secondary)" }}>
                Stay on top of visit volume, Category A coverage, DCR completion, and expense discipline with a clearer pacing view for the month.
              </p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3 lg:min-w-[500px] lg:max-w-[560px] lg:flex-1">
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Target month</div>
              <div className="mt-2 flex items-end gap-2">
                <CalendarRange size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{target?.month ?? "-"}</span>
              </div>
            </div>
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Expected progress</div>
              <div className="mt-2 flex items-end gap-2">
                <Gauge size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{target?.pacing.expectedPct ?? 0}%</span>
              </div>
            </div>
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Momentum</div>
              <div className="mt-2 flex items-end gap-2">
                <Flag size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{headlineStats.overallPct}%</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {q.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : target && !target.target ? (
        <EmptyState
          Icon={Target}
          title="No target set for this cycle"
          description={`A manager has not published a target for ${target.month} yet. Once it is assigned, pacing and attainment details will show here.`}
        />
      ) : target?.target ? (
        <>
          <section className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
            <div className="rounded-[var(--pr-radius-xl)] border p-5 md:p-6" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <SectionEyebrow label="Pacing summary" />
                  <h2 className="mt-2 text-lg font-semibold">Month {target.month}</h2>
                  <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                    Day {target.pacing.daysElapsed} of {target.pacing.daysTotal}. {headlineStats.strongestArea} while you track toward the month-end target mix.
                  </p>
                </div>
                <Badge tone={pacingTone(target.pacing.visits)}>{target.pacing.expectedPct}% expected by now</Badge>
              </div>

              <div className="mt-5 grid gap-4">
                <ProgressRow label="Visits" actual={target.actual.visits} target={target.target.visitTarget} pacing={target.pacing.visits} />
                <ProgressRow label="Category A doctors" actual={target.actual.tierAVisits} target={target.target.tierATarget} />
                <ProgressRow label="DCRs approved" actual={target.actual.dcrs} target={target.target.dcrTarget} pacing={target.pacing.dcrs} />
                <ProgressRow label="Expenses" actual={target.actual.expenseAmount} target={target.target.expenseBudget} />
              </div>
            </div>

            <aside className="rounded-[var(--pr-radius-xl)] border p-5 md:p-6" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              <SectionEyebrow label="Focus guidance" />
              <div className="mt-3 space-y-4 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                  <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Visit cadence</div>
                  <p className="mt-1">Use the expected progress figure to decide whether to front-load more doctor calls in the next few working days.</p>
                </div>
                <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                  <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Coverage quality</div>
                  <p className="mt-1">Category A doctor coverage is separated out so you can avoid hitting volume while missing high-value relationships.</p>
                </div>
                <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                  <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Submission hygiene</div>
                  <p className="mt-1">DCR approval pacing is the fastest signal for admin follow-through. Keep it near visit pace to stay clean for review.</p>
                </div>
              </div>
            </aside>
          </section>
        </>
      ) : null}
    </div>
  );
}
