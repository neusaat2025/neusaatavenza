"use client";

import { quantityText, quantitySummary } from "@/lib/product-units";
const breakdown = (rows?: Array<{label:string}>) => rows?.map(r=>r.label).join(" · ") || "0 units";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Pill, Syringe, Users } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { fetchMySamplePlanUsage, fetchTerritorySampleBudget, type SampleAllocationApi } from "@/lib/api";
import { usePermStore } from "@/stores/permStore";

function ProgressBar({ used, total }: { used: number; total: number }) {
  const pct = total === 0 ? 0 : Math.min(100, Math.round((used / total) * 100));
  const color = pct >= 90 ? "var(--pr-danger)" : pct >= 70 ? "var(--pr-warning)" : "var(--pr-brand-500)";
  return (
    <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
      <div style={{ width: `${pct}%`, height: "100%", background: color }} />
    </div>
  );
}

function usageTone(pct: number): "success" | "warning" | "danger" {
  if (pct >= 90) return "danger";
  if (pct >= 70) return "warning";
  return "success";
}

export function MyAllocationPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const can = usePermStore((state) => state.can);
  const territoryMode = can("sample_operations", "read");
  const q = useQuery<SampleAllocationApi[]>({
    queryKey: ["sample-budget", "territories"],
    queryFn: () => fetchTerritorySampleBudget(),
    enabled: territoryMode,
  });
  const planUsage = useQuery({
    queryKey: ["sample-plan-usage", "me"],
    queryFn: () => fetchMySamplePlanUsage(),
    enabled: !territoryMode,
  });

  const grouped = useMemo(
    () =>
      (q.data ?? []).reduce<Record<string, SampleAllocationApi[]>>((acc, allocation) => {
        (acc[allocation.doctorId] ??= []).push(allocation);
        return acc;
      }, {}),
    [q.data],
  );

  const groupedEntries = useMemo(() => Object.entries(grouped), [grouped]);
  const totals = useMemo(() => {
    const rows = q.data ?? [];
    const allocated = quantitySummary(rows.map(row=>({quantity:row.allocatedUnits,product:row.unitSnapshot})));
    const used = quantitySummary(rows.map(row=>({quantity:row.usedUnits,product:row.unitSnapshot})));
    const highRisk = rows.filter((row) => row.allocatedUnits > 0 && row.usedUnits / row.allocatedUnits >= 0.9).length;
    return {
      doctors: groupedEntries.length,
      products: rows.length,
      allocated,
      used,
      highRisk,
      pct: rows.length === 0 ? 0 : Math.round(100 * rows.reduce((sum,row)=>sum+(row.allocatedUnits > 0 ? row.usedUnits/row.allocatedUnits : 0),0)/rows.length),
    };
  }, [groupedEntries.length, q.data]);

  if (!territoryMode) {
    const rows = planUsage.data?.items ?? [];
    const planned = rows.map(row=>breakdown(row.approvedBreakdown)).join(" · ");
    const given = rows.map(row=>breakdown(row.givenBreakdown)).join(" · ");
    const usable = quantitySummary(rows.map(row=>({quantity:row.usableTerritoryBalance,product:row})));
    return (
      <div className="space-y-6">
        <section className="pr-card-featured p-6 md:p-7">
          <SectionEyebrow label="Approved plan and actual usage" />
          {!embedded && <h1 className="mt-2 text-3xl font-semibold tracking-tight">My Plan &amp; Usage</h1>}
          <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Only approved sample plans, samples actually given this month, and usable stock in your assigned territories are included.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <Metric label="Approved plan" value={planned} />
            <Metric label="Samples given" value={given} />
            <Metric label="Usable balance" value={usable} />
          </div>
        </section>
        {planUsage.isLoading ? <SkeletonCard /> : rows.length === 0 ? (
          <EmptyState Icon={Pill} title="No approved sample activity" description="Approved plan reservations, actual issues, and territory balance will appear here." />
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            {rows.map((row) => (
              <section key={row.productId} className="rounded-[var(--pr-radius-xl)] border p-5" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                <h2 className="font-semibold">{row.productName}</h2>
                <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <Metric label="Upcoming reserved" value={breakdown(row.reservedBreakdown)} compact />
                  <Metric label="Given this month" value={breakdown(row.givenBreakdown)} compact />
                  <Metric label="Plan remaining" value={breakdown(row.remainingBreakdown)} compact />
                  <Metric label="Usable Headquarter stock" value={quantityText(row.usableTerritoryBalance,row)} compact />
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          {/* Suppressed when embedded as a Samples tab — that page has its
              own H1, and a second one is both a duplicate heading and an
              accessibility problem. */}
          {!embedded && (
            <div className="max-w-2xl space-y-2">
              <SectionEyebrow label={territoryMode ? "Headquarter sample allocations" : "Rep sample allocation"} />
              <div>
                <h1 className="text-3xl font-semibold tracking-tight">{territoryMode ? "Headquarter allocations" : "Sample budget"}</h1>
                <p className="mt-2 text-sm leading-6" style={{ color: "var(--pr-text-secondary)" }}>
                  Monitor doctor-wise allocation burn, spot risky overuse early, and stay ahead of sample replenishment conversations.
                </p>
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3 lg:min-w-[480px] lg:max-w-[560px] lg:flex-1">
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Doctors covered</div>
              <div className="mt-2 flex items-end gap-2">
                <Users size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{totals.doctors}</span>
              </div>
            </div>
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Used vs allocated</div>
              <div className="mt-2 flex items-end gap-2">
                <Syringe size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{totals.used}</span>
                <span className="pb-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>/ {totals.allocated}</span>
              </div>
            </div>
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Watchlist items</div>
              <div className="mt-2 flex items-end gap-2">
                <AlertTriangle size={18} style={{ color: totals.highRisk > 0 ? "var(--pr-warning)" : "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{totals.highRisk}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {q.isLoading ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : groupedEntries.length === 0 ? (
        <EmptyState
          Icon={Pill}
          title="No sample budget assigned yet"
          description="Once doctor allocations are created, this screen will show burn rate, doctor-level usage, and replenishment risk."
        />
      ) : (
        <>
          <section className="rounded-[var(--pr-radius-xl)] border p-5 md:p-6" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div>
                <SectionEyebrow label="Allocation pulse" />
                <h2 className="mt-2 text-lg font-semibold">Overall sample utilization</h2>
                <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {totals.used} issued across {totals.products} product allocations. High-burn rows need action before the next cycle.
                </p>
              </div>
              <Badge tone={usageTone(totals.pct)}>{totals.pct}% average per product</Badge>
            </div>
            <div className="mt-4">
              <ProgressBar used={totals.pct} total={100} />
            </div>
          </section>

          <div className="grid gap-4 xl:grid-cols-2">
            {groupedEntries.map(([doctorId, rows], index) => {
              const doctorUsed = quantitySummary(rows.map(row=>({quantity:row.usedUnits,product:row.unitSnapshot})));
              const doctorAllocated = quantitySummary(rows.map(row=>({quantity:row.allocatedUnits,product:row.unitSnapshot})));
              const doctorPct = rows.length === 0 ? 0 : Math.round(100 * rows.reduce((sum,row)=>sum+(row.allocatedUnits > 0 ? row.usedUnits/row.allocatedUnits : 0),0)/rows.length);
              return (
                <section
                  key={doctorId}
                  className="rounded-[var(--pr-radius-xl)] border p-5 md:p-6"
                  style={{
                    borderColor: doctorPct >= 90 ? "color-mix(in oklab, var(--pr-danger) 35%, var(--pr-border))" : "var(--pr-border)",
                    background: index % 2 === 0 ? "var(--pr-surface)" : "var(--pr-surface-raised)",
                  }}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <SectionEyebrow label={`Doctor allocation ${String(index + 1).padStart(2, "0")}`} />
                      <h2 className="mt-2 text-base font-semibold">{rows[0]?.doctorName ?? "Unknown doctor"}</h2>
                      <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                        {territoryMode && [rows[0]?.territoryName, rows[0]?.repName].filter(Boolean).join(" / ")}
                        {territoryMode && (rows[0]?.territoryName || rows[0]?.repName) ? " · " : ""}
                        {rows.length} product{rows.length !== 1 ? "s" : ""} tracked for this doctor.
                      </p>
                    </div>
                    <Badge tone={usageTone(doctorPct)}>{doctorUsed} / {doctorAllocated}</Badge>
                  </div>

                  <div className="mt-4 space-y-4">
                    {rows.map((row) => {
                      const pct = row.allocatedUnits === 0 ? 0 : Math.round((row.usedUnits / row.allocatedUnits) * 100);
                      return (
                        <div key={row.id} className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "color-mix(in oklab, var(--pr-bg) 55%, transparent)" }}>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <div className="text-sm font-semibold">{row.productName ?? "Unknown product"}</div>
                              <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                                Allocation usage is refreshed from the latest doctor sample ledger.
                              </div>
                            </div>
                            <Badge tone={usageTone(pct)}>{pct}% used</Badge>
                          </div>
                          <div className="mt-3 flex items-center justify-between text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            <span>{quantityText(row.usedUnits,row.unitSnapshot)} consumed</span>
                            <span>{quantityText(row.allocatedUnits,row.unitSnapshot)} allocated</span>
                          </div>
                          <div className="mt-2">
                            <ProgressBar used={row.usedUnits} total={row.allocatedUnits} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Metric({ label, value, compact = false }: { label: string; value: number | string; compact?: boolean }) {
  return (
    <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "var(--pr-border)", background: "color-mix(in oklab, white 65%, transparent)" }}>
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className={compact ? "mt-1 text-xl font-semibold" : "mt-2 text-2xl font-semibold"}>{value}</div>
    </div>
  );
}
