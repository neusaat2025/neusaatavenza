"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Sparkles, Loader2, TrendingUp, AlertTriangle, Info, Clock,
  BrainCircuit, ShieldAlert, AlertCircle, X,
} from "lucide-react";
import { motion } from "motion/react";
import { Button }         from "@/components/ui/Button";
import { PageHeader }     from "@/components/ui/PageHeader";
import { Badge }          from "@/components/ui/Badge";
import { EmptyState }     from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard }   from "@/components/ui/SkeletonCard";
import { staggerContainer, staggerItem } from "@/lib/animations";
import { useAuthStore }   from "@/stores/authStore";
import { usePermStore }   from "@/stores/permStore";
import { fetchAiBriefings, generateAiBriefing, type AiBriefing } from "@/lib/api";

/* ─── Types & constants ──────────────────────────────────────────────────────── */

type InsightType   = "success" | "warning" | "info";
type InsightFilter = "all" | InsightType;

const FILTERS: Array<{ key: InsightFilter; label: string }> = [
  { key: "all",     label: "All" },
  { key: "warning", label: "Warnings" },
  { key: "success", label: "Successes" },
  { key: "info",    label: "Info" },
];

/* ─── Helpers ────────────────────────────────────────────────────────────────── */

function toneFor(type: string): "success" | "warning" | "neutral" {
  if (type === "success") return "success";
  if (type === "warning") return "warning";
  return "neutral";
}

function IconFor({ type }: { type: string }) {
  if (type === "success") return <TrendingUp size={16} style={{ color: "var(--pr-success)" }} />;
  if (type === "warning") return <AlertTriangle size={16} style={{ color: "var(--pr-warning)" }} />;
  return <Info size={16} style={{ color: "var(--pr-brand-600)" }} />;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function fmtDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-IN", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });
}

function groupByDate(briefings: AiBriefing[]): Array<{ date: string; items: AiBriefing[] }> {
  const map = new Map<string, AiBriefing[]>();
  for (const b of briefings) {
    const d = new Date(b.generatedAt).toISOString().slice(0, 10);
    const list = map.get(d) ?? [];
    list.push(b);
    map.set(d, list);
  }
  return Array.from(map.entries())
    .map(([date, items]) => ({ date, items }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

/* ─── Page ───────────────────────────────────────────────────────────────────── */

export default function InsightsPage() {
  const qc          = useQueryClient();
  const role        = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canAi = usePermStore((s) => s.canAi);
  const canGenerate = can("insights", "write");

  const [polling,       setPolling]       = useState(false);
  const [expectedCount, setExpectedCount] = useState<number | null>(null);
  const [filter,        setFilter]        = useState<InsightFilter>("all");

  /* ── Queries ───────────────────────────────────────────────────────────── */

  const briefingsQ = useQuery({
    queryKey:       ["ai-briefings"],
    queryFn:        fetchAiBriefings,
    refetchInterval: polling ? 3000 : false,
    enabled: canAi(),
  });

  if (!canAi()) return <EmptyState Icon={ShieldAlert} title="AI unavailable" description="AI is disabled for this tenant or your role does not have My Agent access." />;

  /* ── Smart polling: stop as soon as a new briefing appears ─────────────── */

  useEffect(() => {
    if (!polling || expectedCount === null) return;
    if ((briefingsQ.data?.length ?? 0) > expectedCount) {
      setPolling(false);
      setExpectedCount(null);
    }
  }, [briefingsQ.data, polling, expectedCount]);

  /* ── Generate mutation ─────────────────────────────────────────────────── */

  const generateMut = useMutation({
    mutationFn: generateAiBriefing,
    onSuccess: () => {
      const current = briefingsQ.data?.length ?? 0;
      setExpectedCount(current);
      setPolling(true);
      // Safety valve: stop polling after 60s regardless
      window.setTimeout(() => setPolling(false), 60_000);
      qc.invalidateQueries({ queryKey: ["ai-briefings"] });
    },
  });

  /* ── Derived data ──────────────────────────────────────────────────────── */

  const allGrouped = useMemo(() => groupByDate(briefingsQ.data ?? []), [briefingsQ.data]);

  // Per-type counts across all briefings (for filter pills)
  const insightCounts = useMemo(() => {
    let warning = 0, success = 0, info = 0;
    for (const g of allGrouped)
      for (const b of g.items)
        for (const it of b.insights) {
          if (it.type === "warning") warning++;
          else if (it.type === "success") success++;
          else info++;
        }
    return { all: warning + success + info, warning, success, info };
  }, [allGrouped]);

  // Filtered grouped briefings (filter individual insights within each card)
  const filteredGrouped = useMemo(() => {
    if (filter === "all") return allGrouped;
    return allGrouped
      .map((g) => ({
        ...g,
        items: g.items
          .map((b) => ({ ...b, insights: b.insights.filter((it) => it.type === filter) }))
          .filter((b) => b.insights.length > 0),
      }))
      .filter((g) => g.items.length > 0);
  }, [allGrouped, filter]);

  // Hero stats reflect the filtered view
  const totalBriefings = filteredGrouped.reduce((s, g) => s + g.items.length, 0);
  const totalInsights  = filteredGrouped.reduce((s, g) => g.items.reduce((i, b) => i + b.insights.length, s), 0);
  const totalWarnings  = filteredGrouped.reduce(
    (s, g) => g.items.reduce((i, b) => i + b.insights.filter((it) => it.type === "warning").length, s),
    0,
  );

  // First briefing in the list (for "Latest" badge)
  const latestId = allGrouped[0]?.items[0]?.id ?? null;

  /* ── Render ────────────────────────────────────────────────────────────── */

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Decision support stream"
        title="Field Insights"
        description="Daily briefings, opportunity feed, and risk signals computed from your territory's own activity."
        actions={
          <div className="grid gap-3 sm:grid-cols-3 lg:min-w-130">
            <InsightHeroStat label="Briefings" value={String(totalBriefings)} icon={<BrainCircuit size={15} />} />
            <InsightHeroStat label="Insights"  value={String(totalInsights)}  icon={<Sparkles size={15} />} />
            <InsightHeroStat label="Warnings"  value={String(totalWarnings)}  icon={<ShieldAlert size={15} />} tone={totalWarnings > 0 ? "warning" : undefined} />
          </div>
        }
      >
        {canGenerate && (
          <div className="mt-4">
            <Button
              magnetic shine
              onClick={() => generateMut.mutate()}
              disabled={generateMut.isPending || polling}
              aria-label="Generate new briefing"
            >
              {generateMut.isPending || polling ? (
                <><Loader2 size={14} className="animate-spin" /> Generating…</>
              ) : (
                <><Sparkles size={14} /> Generate new briefing</>
              )}
            </Button>
          </div>
        )}
      </PageHeader>

      {/* ── Generate error banner ────────────────────────────────────────── */}
      {generateMut.isError && (
        <div
          className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm"
          style={{
            background: "var(--pr-danger-subtle)",
            border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)",
          }}
        >
          <AlertCircle size={15} style={{ color: "var(--pr-danger)", flexShrink: 0 }} />
          <span style={{ color: "var(--pr-danger)" }}>
            The briefing couldn't be started. Please try again in a moment.
          </span>
          <button
            onClick={() => generateMut.reset()}
            className="ml-auto cursor-pointer opacity-70 hover:opacity-100 transition-opacity"
            style={{ color: "var(--pr-danger)" }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* ── Load error ───────────────────────────────────────────────────── */}
      {briefingsQ.isError && (
        <div
          className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm"
          style={{
            background: "var(--pr-danger-subtle)",
            border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)",
          }}
        >
          <AlertCircle size={15} style={{ color: "var(--pr-danger)", flexShrink: 0 }} />
          <span style={{ color: "var(--pr-danger)" }}>Failed to load briefings — check your connection.</span>
          <button
            onClick={() => briefingsQ.refetch()}
            className="ml-auto text-xs underline cursor-pointer"
            style={{ color: "var(--pr-danger)" }}
          >
            Retry
          </button>
        </div>
      )}

      {/* ── Filter bar (shown only when briefings exist) ─────────────────── */}
      {allGrouped.length > 0 && (
        <div
          className="rounded-(--pr-radius-lg) border px-3 py-2.5 flex flex-wrap items-center gap-1.5"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
        >
          <span className="text-[11px] font-semibold uppercase tracking-wider mr-2" style={{ color: "var(--pr-text-muted)" }}>
            Filter
          </span>
          {FILTERS.map((f) => {
            const active = f.key === filter;
            const count  = insightCounts[f.key];
            return (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                aria-pressed={active}
                className={`pr-segment gap-1 ${active ? "pr-segment-active" : ""}`}
              >
                {f.label}
                <span className={`text-[10px] ${active ? "opacity-80" : "opacity-50"}`}>
                  ({count})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* ── Main content ─────────────────────────────────────────────────── */}
      {briefingsQ.isLoading ? (
        <div className="space-y-4">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : allGrouped.length === 0 ? (
        <EmptyState
          Icon={Sparkles}
          title="No briefings yet"
          description="The scheduler runs nightly. You can also generate one on demand above."
          action={
            canGenerate ? (
              <Button magnetic shine onClick={() => generateMut.mutate()} disabled={generateMut.isPending || polling}>
                <Sparkles size={14} /> Generate now
              </Button>
            ) : undefined
          }
        />
      ) : filteredGrouped.length === 0 ? (
        <EmptyState
          Icon={Info}
          title={`No ${filter} insights`}
          description="Try a different filter or generate a new briefing."
          action={
            <Button variant="secondary" onClick={() => setFilter("all")}>
              Clear filter
            </Button>
          }
        />
      ) : (
        <motion.div variants={staggerContainer} initial="hidden" animate="visible" className="space-y-8">
          {filteredGrouped.map((group) => (
            <motion.section key={group.date} variants={staggerItem}>
              {/* Date header */}
              <div className="flex items-center gap-3 mb-3">
                <div
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-(--pr-radius-sm)"
                  style={{ background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)" }}
                >
                  <Clock size={14} />
                </div>
                <div>
                  <div className="text-sm font-semibold">{fmtDate(group.date)}</div>
                  <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                    {group.items.length} briefing{group.items.length !== 1 ? "s" : ""}
                  </div>
                </div>
              </div>

              {/* Briefing cards */}
              <div className="ml-4 pl-4 border-l space-y-4" style={{ borderColor: "var(--pr-border)" }}>
                {group.items.map((b) => {
                  const isLatest = b.id === latestId && filter === "all";
                  return (
                    <div
                      key={b.id}
                      className="rounded-(--pr-radius-lg) border p-5"
                      style={{
                        background:  "var(--pr-surface)",
                        borderColor: isLatest ? "var(--pr-brand-500)" : "var(--pr-border)",
                        boxShadow:   isLatest ? "var(--pr-shadow-md)" : undefined,
                      }}
                    >
                      {/* Card header */}
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <SectionEyebrow label={`Briefing · ${fmtTime(b.generatedAt)}`} />
                        {isLatest && <Badge tone="success">Latest</Badge>}
                      </div>

                      {/* Insights list */}
                      {b.insights.length === 0 ? (
                        <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No insights generated.</p>
                      ) : (
                        <ul className="space-y-3">
                          {b.insights.map((it, i) => (
                            <li key={i} className="flex gap-3">
                              <div className="shrink-0 mt-0.5">
                                <IconFor type={it.type} />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-semibold">{it.title}</span>
                                  <Badge tone={toneFor(it.type)}>{it.type}</Badge>
                                </div>
                                <p className="text-sm mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
                                  {it.body}
                                </p>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </motion.section>
          ))}
        </motion.div>
      )}
    </div>
  );
}

/* ─── Hero stat ──────────────────────────────────────────────────────────────── */

function InsightHeroStat({
  label, value, icon, tone,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  tone?: "warning";
}) {
  return (
    <div
      className="rounded-(--pr-radius-lg) border px-4 py-3"
      style={{
        borderColor: tone
          ? "color-mix(in srgb, var(--pr-warning) 35%, transparent)"
          : "color-mix(in oklab, white 26%, var(--pr-border))",
        background: tone
          ? "color-mix(in srgb, var(--pr-warning) 8%, transparent)"
          : "color-mix(in oklab, white 72%, transparent)",
      }}
    >
      <div
        className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider"
        style={{ color: tone ? "var(--pr-warning)" : "var(--pr-text-muted)" }}
      >
        {icon}{label}
      </div>
      <div className="mt-1.5 text-2xl font-semibold">{value}</div>
    </div>
  );
}
