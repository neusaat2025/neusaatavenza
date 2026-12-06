"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Trophy, Users, Medal, Award,
  ChevronUp, ChevronDown, Minus,
  RefreshCw, FileDown, CheckCircle2, AlertCircle,
} from "lucide-react";
import { motion } from "motion/react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { useAuthStore } from "@/stores/authStore";
import {
  fetchLeaderboard, fetchTerritories,
  type LeaderboardMetric, type LeaderboardPeriod, type LeaderboardEntry,
} from "@/lib/api";
import { BADGES, getBadgeDefinition } from "@/lib/badges";
import { downloadExcelTemplate } from "@/lib/excel";

/* ─── Constants ──────────────────────────────────────────────────────────────── */

const PERIODS: Array<{ key: LeaderboardPeriod; label: string }> = [
  { key: "week",    label: "This Week" },
  { key: "month",   label: "This Month" },
  { key: "quarter", label: "This Quarter" },
  { key: "custom",  label: "Custom" },
];

const METRICS: Array<{ key: LeaderboardMetric; label: string; note?: string }> = [
  { key: "visits",       label: "Visits" },
  { key: "dcr_approval", label: "DCR Approval" },
  { key: "samples",      label: "Samples" },
  { key: "expenses",     label: "Expenses", note: "lower = better" },
];

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const num = new Intl.NumberFormat("en-IN");

const MEDAL_COLOR = ["#FFC107", "#9E9E9E", "#CD7F32"] as const;

const PODIUM_VARIANTS = {
  hidden: { opacity: 0, y: 24, scale: 0.95 },
  visible: (i: number) => ({
    opacity: 1, y: 0, scale: 1,
    transition: { delay: 0.1 + i * 0.12, type: "spring" as const, stiffness: 140, damping: 16 },
  }),
};

/* ─── Helpers ────────────────────────────────────────────────────────────────── */

function formatScore(metric: LeaderboardMetric, v: number): string {
  if (metric === "expenses")     return inr.format(v);
  if (metric === "dcr_approval") return `${Math.round(v)}%`;
  return num.format(v);
}

function exportLeaderboardExcel(
  rankings: LeaderboardEntry[],
  metric: LeaderboardMetric,
  from: string,
  to: string,
) {
  downloadExcelTemplate({
    signature: "NEUSAAT_LEADERBOARD_REPORT_V1",
    filename: `leaderboard-${metric}-${from.slice(0, 10)}.xlsx`,
    dataSheet: {
      name: "Rankings",
      headers: ["rank", "name", "territory", "score"],
      rows: rankings.map((r) => [r.rank, r.name, r.territory ?? "—", formatScore(metric, r.score)]),
      columnWidths: [8, 28, 20, 16],
    },
    instructions: {
      title: "Neusaat Avenza — Leaderboard Export (Read-Only)",
      rules: [
        "This is a read-only performance export.",
        `Metric: ${metric} | Period: ${from.slice(0, 10)} → ${to.slice(0, 10)}`,
      ],
      columns: [
        { column: "rank",      required: false, type: "number",  description: "Position on leaderboard for the period",   example: "1" },
        { column: "name",      required: false, type: "text",    description: "Medical representative name",               example: "Rahul Sharma" },
        { column: "territory", required: false, type: "text",    description: "Assigned territory",                        example: "Pune West" },
        { column: "score",     required: false, type: "text",    description: "Score for the selected metric",             example: "₹12,000 / 80% / 45" },
      ],
    },
  });
}

/* ─── Page ───────────────────────────────────────────────────────────────────── */

export default function LeaderboardPage() {
  const userId        = useAuthStore((s) => s.user?.id);
  const role          = useAuthStore((s) => s.user?.role);
  const canFilterTerr = role === "admin" || role === "super_admin" || role === "manager";

  const [period,     setPeriod]     = useState<LeaderboardPeriod>("month");
  const [metric,     setMetric]     = useState<LeaderboardMetric>("visits");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo,   setCustomTo]   = useState("");
  const [terrFilter, setTerrFilter] = useState<string | null>(null);

  const customReady = period !== "custom" || (!!customFrom && !!customTo);

  const q = useQuery({
    queryKey: ["leaderboard", period, metric, terrFilter ?? "", customFrom, customTo],
    queryFn: () =>
      fetchLeaderboard({
        period,
        metric,
        territoryId: terrFilter,
        from: period === "custom" ? customFrom : undefined,
        to:   period === "custom" ? customTo   : undefined,
        compare: period !== "custom",
      }),
    enabled: customReady,
    placeholderData: (prev) => prev,
  });

  const terrQ = useQuery({
    queryKey: ["territories"],
    queryFn:  fetchTerritories,
    enabled:  canFilterTerr,
    staleTime: 5 * 60_000,
  });
  const terrOptions = useMemo(
    () => (terrQ.data ?? []).map((t) => ({ value: t.id, label: t.name })),
    [terrQ.data],
  );

  const rankings     = q.data?.rankings ?? [];
  const top3         = rankings.slice(0, 3);
  const myRank       = rankings.find((r) => r.id === userId)?.rank ?? null;
  const myEntry      = rankings.find((r) => r.id === userId);
  const myBadgeTypes = useMemo(
    () => new Set((myEntry?.badges ?? []).map((b) => b.type)),
    [myEntry],
  );

  const prevRankMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of q.data?.previousRankings ?? []) m.set(r.id, r.rank);
    return m;
  }, [q.data?.previousRankings]);

  const activeMetric = METRICS.find((m) => m.key === metric)!;
  const periodLabel  = q.data
    ? `${new Date(q.data.from).toLocaleDateString("en-IN")} → ${new Date(q.data.to).toLocaleDateString("en-IN")}`
    : "…";

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Performance ranking"
        title="Leaderboard"
        description={`Ranking by ${activeMetric.label.toLowerCase()} — ${periodLabel}`}
        actions={
          <div className="grid gap-3 sm:grid-cols-3 lg:min-w-130">
            <LeaderboardHeroStat label="Ranked reps"   value={String(rankings.length)} />
            <LeaderboardHeroStat label="Active metric" value={activeMetric.label} />
            <LeaderboardHeroStat label="Your rank"     value={myRank ? `#${myRank}` : "—"} />
          </div>
        }
      />

      {/* ── Filter bar ──────────────────────────────────────────────────────── */}
      <div
        className="pr-toolbar gap-x-5 gap-y-2"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
      >
        {/* Period */}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider mr-1" style={{ color: "var(--pr-text-muted)" }}>
            Period
          </span>
          {PERIODS.map((p) => {
            const active = p.key === period;
            return (
              <button
                key={p.key}
                onClick={() => setPeriod(p.key)}
                aria-pressed={active}
                className={`pr-segment ${active ? "pr-segment-active" : ""}`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Metric */}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider mr-1" style={{ color: "var(--pr-text-muted)" }}>
            Metric
          </span>
          {METRICS.map((m) => {
            const active = m.key === metric;
            return (
              <button
                key={m.key}
                onClick={() => setMetric(m.key)}
                aria-pressed={active}
                className={`pr-segment ${active ? "pr-segment-active" : ""}`}
              >
                {m.label}
                {m.note && (
                  <span className="ml-1 opacity-60 text-[10px]">({m.note})</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Custom date inputs */}
        {period === "custom" && (
          <div className="flex items-center gap-2">
            <input
              type="date" value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="pr-input text-sm w-36"
            />
            <span style={{ color: "var(--pr-text-muted)" }}>→</span>
            <input
              type="date" value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="pr-input text-sm w-36"
            />
          </div>
        )}

        {/* Territory filter (admin / manager) */}
        {canFilterTerr && terrOptions.length > 0 && (
          <div className="flex items-center gap-1.5">
            <div className="w-44">
              <Select
                options={terrOptions}
                value={terrFilter}
                onChange={(v) => setTerrFilter(v || null)}
                placeholder="All territories"
              />
            </div>
            {terrFilter && (
              <button
                onClick={() => setTerrFilter(null)}
                title="Clear territory filter"
                className="cursor-pointer shrink-0 w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold transition-colors"
                style={{
                  background: "var(--pr-surface-raised)",
                  border: "1px solid var(--pr-border)",
                  color: "var(--pr-text-muted)",
                }}
              >
                ×
              </button>
            )}
          </div>
        )}

        {/* Right-side actions */}
        <div className="ml-auto flex items-center gap-2">
          {q.isFetching && !q.isLoading && (
            <RefreshCw size={13} className="animate-spin" style={{ color: "var(--pr-text-muted)" }} />
          )}
          {rankings.length > 0 && q.data && (
            <Button
              size="sm" variant="secondary"
              onClick={() => exportLeaderboardExcel(rankings, metric, q.data!.from, q.data!.to)}
            >
              <FileDown size={13} /> Export
            </Button>
          )}
        </div>
      </div>

      {/* ── Custom period: waiting for date input ───────────────────────────── */}
      {period === "custom" && !customReady && (
        <div
          className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm"
          style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)", color: "var(--pr-text-secondary)" }}
        >
          Select a from and to date above to load the custom period ranking.
        </div>
      )}

      {/* ── Error state ─────────────────────────────────────────────────────── */}
      {q.isError && (
        <div
          className="flex items-center gap-3 rounded-xl px-4 py-3"
          style={{
            background: "var(--pr-danger-subtle)",
            border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)",
          }}
        >
          <AlertCircle size={16} style={{ color: "var(--pr-danger)" }} />
          <span className="text-sm" style={{ color: "var(--pr-danger)" }}>
            Failed to load leaderboard — check your connection and try again.
          </span>
          <button
            onClick={() => q.refetch()}
            className="ml-auto text-xs underline cursor-pointer"
            style={{ color: "var(--pr-danger)" }}
          >
            Retry
          </button>
        </div>
      )}

      {/* ── Main grid ───────────────────────────────────────────────────────── */}
      <div className="grid gap-6 lg:grid-cols-[1fr_minmax(280px,320px)]">

        {/* Left — Podium + full table */}
        <section className="space-y-6">

          {/* Podium */}
          <div>
            <SectionEyebrow label="Top 3 Podium" />
            {q.isLoading ? (
              <div className="grid grid-cols-3 gap-3 h-44">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="rounded-(--pr-radius-lg) border animate-pulse"
                    style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }} />
                ))}
              </div>
            ) : top3.length === 0 ? (
              <EmptyState
                Icon={Trophy}
                title={terrFilter ? "No reps in this territory" : "No data for this period"}
                description={
                  terrFilter
                    ? "No reps are assigned to this Headquarter yet. Assign reps via Headquarters, or clear the filter to see all."
                    : "No rep activity yet — try a different period or metric."
                }
              />
            ) : (
              <div className="grid grid-cols-3 gap-3 items-end">
                {[1, 0, 2].map((displayIdx) => {
                  const entry = top3[displayIdx];
                  if (!entry) return <div key={displayIdx} />;
                  const HEIGHTS = [180, 140, 120] as const;
                  const isMe   = entry.id === userId;
                  return (
                    <motion.div
                      key={entry.id}
                      custom={displayIdx}
                      initial="hidden"
                      animate="visible"
                      variants={PODIUM_VARIANTS}
                      className="rounded-(--pr-radius-lg) border p-4 flex flex-col items-center text-center relative"
                      style={{
                        background:  "var(--pr-surface)",
                        borderColor: isMe ? "var(--pr-brand-500)" : "var(--pr-border)",
                        boxShadow:   isMe ? "var(--pr-shadow-md)" : "var(--pr-shadow-sm)",
                        minHeight:   HEIGHTS[displayIdx],
                      }}
                    >
                      <Medal size={28} style={{ color: MEDAL_COLOR[displayIdx] ?? "#999" }} />
                      <div className="text-xs uppercase tracking-wider mt-2" style={{ color: "var(--pr-text-muted)" }}>
                        #{entry.rank}
                      </div>
                      <div className="font-semibold mt-1 truncate w-full">{entry.name}</div>
                      {entry.territory && (
                        <div className="text-[11px] truncate w-full" style={{ color: "var(--pr-text-muted)" }}>
                          {entry.territory}
                        </div>
                      )}
                      <div
                        className="text-lg font-bold mt-2 bg-clip-text text-transparent"
                        style={{ background: "var(--pr-brand-500)" }}
                      >
                        {formatScore(metric, entry.score)}
                      </div>
                      {isMe && (
                        <span className="absolute top-2 right-2">
                          <Badge tone="success">You</Badge>
                        </span>
                      )}
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Full rankings table — all ranks */}
          <div>
            <SectionEyebrow label="Full Rankings" />
            {q.isLoading ? (
              <SkeletonTable rowCount={8} />
            ) : rankings.length === 0 ? null : (
              <div
                className="pr-table-scroll rounded-(--pr-radius-lg) border"
                style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
              >
                <table className="w-full text-sm">
                  <thead className="pr-table-sticky-header">
                    <tr style={{ background: "var(--pr-bg)" }}>
                      <th className="text-left px-4 py-2 text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                        Rank
                      </th>
                      <th className="text-left px-4 py-2 text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                        Rep
                      </th>
                      <th className="text-left px-4 py-2 text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                        Headquarter
                      </th>
                      <th className="text-right px-4 py-2 text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                        Score
                      </th>
                      {prevRankMap.size > 0 && (
                        <th className="text-center px-3 py-2 text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                          Δ Rank
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rankings.map((r) => {
                      const isMe   = r.id === userId;
                      const isTop3 = r.rank <= 3;
                      return (
                        <tr
                          key={r.id}
                          className="border-t"
                          style={{
                            borderColor: "var(--pr-border)",
                            background: isMe
                              ? "color-mix(in oklab, var(--pr-brand-500) 8%, transparent)"
                              : undefined,
                          }}
                        >
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {isTop3 && (
                                <Medal size={13} style={{ color: MEDAL_COLOR[r.rank - 1] }} />
                              )}
                              <span className="font-mono text-xs">#{r.rank}</span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-medium">
                            {r.name}
                            {isMe && (
                              <span className="ml-2">
                                <Badge tone="success">You</Badge>
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5" style={{ color: "var(--pr-text-secondary)" }}>
                            {r.territory ?? "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold">
                            {formatScore(metric, r.score)}
                          </td>
                          {prevRankMap.size > 0 && (
                            <td className="px-3 py-2.5 text-center">
                              <DeltaCell repId={r.id} currentRank={r.rank} prevMap={prevRankMap} />
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* Right sidebar */}
        <aside className="space-y-4">

          {/* My Achievements */}
          <div>
            <SectionEyebrow label="My Achievements" />
            <div
              className="rounded-(--pr-radius-lg) border p-4 space-y-3"
              style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
            >
              <div className="flex items-center gap-2 mb-1">
                <Award size={16} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-sm font-semibold">Badges</span>
                {myBadgeTypes.size > 0 && (
                  <span
                    className="ml-auto text-xs font-semibold px-2 py-0.5 rounded-full"
                    style={{
                      background: "color-mix(in oklab, var(--pr-success) 14%, transparent)",
                      color: "var(--pr-success)",
                    }}
                  >
                    {myBadgeTypes.size} earned
                  </span>
                )}
              </div>
              {BADGES.map((b) => {
                const earned    = myBadgeTypes.has(b.type);
                const Icon      = b.Icon;
                const iconBg    = b.tone === "success"
                  ? "color-mix(in oklab, var(--pr-success) 14%, transparent)"
                  : b.tone === "warning"
                    ? "color-mix(in oklab, var(--pr-warning) 14%, transparent)"
                    : "var(--pr-surface-raised)";
                const iconColor = b.tone === "success"
                  ? "var(--pr-success)"
                  : b.tone === "warning"
                    ? "var(--pr-warning)"
                    : "var(--pr-text-secondary)";
                return (
                  <div
                    key={b.type}
                    className={`flex gap-3 items-start transition-opacity ${earned ? "" : "opacity-35"}`}
                  >
                    <div
                      className="h-9 w-9 rounded-full flex items-center justify-center shrink-0 relative"
                      style={{
                        background: earned ? iconBg : "var(--pr-bg)",
                        color:      earned ? iconColor : "var(--pr-text-muted)",
                      }}
                    >
                      <Icon size={16} />
                      {earned && (
                        <CheckCircle2
                          size={11}
                          className="absolute -bottom-0.5 -right-0.5"
                          style={{ color: "var(--pr-success)", background: "var(--pr-surface)", borderRadius: "50%" }}
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium flex items-center gap-2">
                        {b.label}
                        {earned && <Badge tone="success">Earned</Badge>}
                      </div>
                      <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                        {b.description}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Recently Earned — team feed */}
          {rankings.some((r) => r.badges.length > 0) && (
            <div>
              <SectionEyebrow label="Recently Earned" />
              <div
                className="rounded-(--pr-radius-lg) border p-4 space-y-2"
                style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
              >
                {rankings
                  .filter((r) => r.badges.length > 0)
                  .slice(0, 6)
                  .map((r) => (
                    <div key={r.id} className="text-xs flex items-start gap-2">
                      <Users size={12} className="mt-0.5 shrink-0" style={{ color: "var(--pr-text-muted)" }} />
                      <div className="min-w-0">
                        <div className="font-medium truncate">{r.name}</div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {r.badges.slice(0, 3).map((b, i) => {
                            const def = getBadgeDefinition(b.type);
                            return (
                              <Badge key={`${b.type}-${i}`} tone={def?.tone ?? "neutral"}>
                                {def?.label ?? b.type}
                              </Badge>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

/* ─── Sub-components ─────────────────────────────────────────────────────────── */

function DeltaCell({
  repId, currentRank, prevMap,
}: {
  repId: string;
  currentRank: number;
  prevMap: Map<string, number>;
}) {
  const prev = prevMap.get(repId);
  if (prev === undefined) {
    return <span style={{ color: "var(--pr-text-muted)" }}>—</span>;
  }
  const diff = prev - currentRank; // positive = improved (moved up the table)
  if (diff === 0) {
    return <Minus size={10} style={{ color: "var(--pr-text-muted)" }} />;
  }
  if (diff > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-xs font-semibold" style={{ color: "var(--pr-success)" }}>
        <ChevronUp size={10} />{diff}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-xs font-semibold" style={{ color: "var(--pr-danger)" }}>
      <ChevronDown size={10} />{Math.abs(diff)}
    </span>
  );
}

function LeaderboardHeroStat({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="rounded-(--pr-radius-lg) border px-4 py-3"
      style={{
        borderColor: "color-mix(in oklab, white 26%, var(--pr-border))",
        background:  "color-mix(in oklab, white 72%, transparent)",
      }}
    >
      <div className="text-[11px] uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </div>
      <div className="mt-1.5 text-2xl font-semibold">{value}</div>
    </div>
  );
}
