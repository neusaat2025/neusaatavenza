"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useInView } from "motion/react";
import {
  ResponsiveContainer,
  AreaChart, Area,
  BarChart, Bar,
  ComposedChart, Line,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, LabelList,
} from "recharts";
import {
  Activity, MapPinned, Users, RefreshCw, FileDown,
  AlertCircle, Sparkles, TrendingUp,
} from "lucide-react";
import { PageHeader }    from "@/components/ui/PageHeader";
import { SkeletonCard }  from "@/components/ui/SkeletonCard";
import { Button }        from "@/components/ui/Button";
import { Badge }         from "@/components/ui/Badge";
import { useAuthStore }  from "@/stores/authStore";
import {
  fetchAnalyticsOverview, fetchTerritoryStats,
  fetchExecutiveSummary, fetchRepRoi, fetchCompetitorSummary,
  type TerritoryStat,
} from "@/lib/api";
import { downloadExcelTemplate } from "@/lib/excel";
import { duration, easingPoints, seconds } from "@/lib/tokens";

/* ─── Palette ────────────────────────────────────────────────────────────────── */

const PIE_COLORS = [
  "var(--pr-brand-500)",
  "var(--pr-violet-500)",
  "var(--pr-success-500)",
  "var(--pr-warning-500)",
  "var(--pr-danger-500)",
  "var(--pr-accent-500)",
] as const;
const TIER_COLORS = { A: "var(--pr-warning-500)", B: "var(--pr-brand-500)", C: "var(--pr-text-muted)" } as const;
const COMP_COLORS = ["var(--pr-danger-500)", "var(--pr-warning-500)", "var(--pr-success-500)", "var(--pr-brand-500)"] as const;

const fmtINR = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const fmtPct = (v: number) => `${v}%`;

/* ─── Period helpers ─────────────────────────────────────────────────────────── */

type Period = "month" | "last_month" | "30d" | "quarter";

const PERIODS: Array<{ key: Period; label: string }> = [
  { key: "month",      label: "This Month" },
  { key: "last_month", label: "Last Month" },
  { key: "30d",        label: "Last 30 Days" },
  { key: "quarter",    label: "This Quarter" },
];

function periodRange(p: Period): { from: string; to: string } {
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const now  = new Date();
  if (p === "month") {
    return { from: fmt(new Date(now.getFullYear(), now.getMonth(), 1)), to: fmt(now) };
  }
  if (p === "last_month") {
    return {
      from: fmt(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
      to:   fmt(new Date(now.getFullYear(), now.getMonth(), 0)),
    };
  }
  if (p === "quarter") {
    const qm = Math.floor(now.getMonth() / 3) * 3;
    return { from: fmt(new Date(now.getFullYear(), qm, 1)), to: fmt(now) };
  }
  // 30d
  return { from: fmt(new Date(now.getTime() - 30 * 86_400_000)), to: fmt(now) };
}

/* ─── Section wrapper ────────────────────────────────────────────────────────── */

function Section({
  title, description, children, delay = 0, featured = false, action,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  delay?: number;
  featured?: boolean;
  action?: React.ReactNode;
}) {
  const ref    = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-80px" });
  return (
    <motion.section
      ref={ref}
      initial={{ opacity: 0, y: 16 }}
      animate={inView ? { opacity: 1, y: 0 } : { opacity: 0, y: 16 }}
      transition={{ duration: seconds(duration.slow), delay, ease: easingPoints }}
      className={
        featured
          ? "pr-card-featured p-5"
          : "rounded-(--pr-radius-lg) border p-5 bg-(--pr-surface)"
      }
      style={!featured ? { borderColor: "var(--pr-border)" } : undefined}
    >
      <header className="mb-4 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-tight" style={{ color: "var(--pr-text-primary)" }}>
            {title}
          </h2>
          {description && (
            <p className="text-xs mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
              {description}
            </p>
          )}
        </div>
        {action}
      </header>
      {children}
    </motion.section>
  );
}

function SectionError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center gap-3 py-6 text-sm" style={{ color: "var(--pr-danger)" }}>
      <AlertCircle size={16} />
      <span>Failed to load data.</span>
      <button onClick={onRetry} className="underline cursor-pointer text-xs">Retry</button>
    </div>
  );
}

/* ─── Tooltip style shared ───────────────────────────────────────────────────── */

const TT_STYLE = {
  background: "var(--pr-surface)", border: "1px solid var(--pr-border)", borderRadius: 8, fontSize: 12,
};

/* ─── Page ───────────────────────────────────────────────────────────────────── */

export default function AnalyticsPage() {
  const qc     = useQueryClient();
  const role   = useAuthStore((s) => s.user?.role);
  const isAdmin = role === "admin" || role === "super_admin";

  const [period, setPeriod] = useState<Period>("month");
  const range = useMemo(() => periodRange(period), [period]);

  const overviewQ  = useQuery({
    queryKey: ["analytics", "overview", range.from, range.to],
    queryFn:  () => fetchAnalyticsOverview(range),
  });
  const territoryQ = useQuery({
    queryKey: ["analytics", "territory", range.from, range.to],
    queryFn:  () => fetchTerritoryStats(range),
  });
  const execQ = useQuery({
    queryKey: ["analytics", "executive-summary"],
    queryFn:  fetchExecutiveSummary,
    enabled:  isAdmin,
  });
  const roiQ = useQuery({
    queryKey: ["analytics", "rep-roi"],
    queryFn:  fetchRepRoi,
    enabled:  isAdmin,
  });
  const compQ = useQuery({
    queryKey: ["analytics", "competitor"],
    queryFn:  fetchCompetitorSummary,
    enabled:  isAdmin,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["analytics"] });

  /* ── Derived data ────────────────────────────────────────────────────────── */

  const weekData = useMemo(
    () => (overviewQ.data?.weeks ?? []).map((w) => ({ label: w.weekStart.slice(5), visits: w.visits })),
    [overviewQ.data],
  );

  const leaderboard = useMemo(
    () =>
      (overviewQ.data?.leaderboard ?? [])
        .slice()
        .sort((a, b) => b.visits - a.visits)
        .slice(0, 5)
        .map((r, i) => ({ ...r, fill: i < 3 ? "var(--pr-success-500)" : "var(--pr-brand-500)" })),
    [overviewQ.data],
  );

  const radarData = useMemo(() => {
    const bySpec = new Map<string, number>();
    for (const d of overviewQ.data?.topDoctors ?? [])
      bySpec.set(d.specialty || "Other", (bySpec.get(d.specialty || "Other") ?? 0) + d.visits);
    return Array.from(bySpec.entries()).map(([specialty, visits]) => ({ specialty, visits }));
  }, [overviewQ.data]);

  const productPie = useMemo(
    () =>
      (overviewQ.data?.productCoverage ?? [])
        .slice()
        .sort((a, b) => (b.issueCount ?? 0) - (a.issueCount ?? 0))
        .slice(0, 6),
    [overviewQ.data],
  );

  const sortedTerritories = useMemo(
    () => [...(territoryQ.data ?? [])].sort((a, b) => b.visits - a.visits),
    [territoryQ.data],
  );
  const territoryMax = Math.max(1, ...sortedTerritories.map((t) => t.visits));

  const roiData = useMemo(
    () =>
      (roiQ.data?.reps ?? [])
        .sort((a, b) => b.tierAVisits - a.tierAVisits)
        .slice(0, 10),
    [roiQ.data],
  );

  const compData = useMemo(
    () =>
      (compQ.data?.specialties ?? []).map((s) => {
        const row: Record<string, number | string> = { specialty: s.specialty };
        for (const m of s.metrics) row[m.competitor] = Math.round(m.shareOfVoice * 100);
        return row;
      }),
    [compQ.data],
  );
  const competitors = useMemo(
    () =>
      compQ.data?.specialties[0]?.metrics.map((m) => m.competitor) ?? [],
    [compQ.data],
  );

  const totalVisits     = weekData.reduce((s, r) => s + r.visits, 0);
  const activeRepCount  = sortedTerritories.reduce((s, t) => s + t.activeReps, 0);
  const updatedAgo      = overviewQ.dataUpdatedAt
    ? Math.round((Date.now() - overviewQ.dataUpdatedAt) / 60_000)
    : null;

  /* ── Export ──────────────────────────────────────────────────────────────── */

  function exportTerritoryExcel(data: TerritoryStat[]) {
    downloadExcelTemplate({
      signature: "NEUSAAT_TERRITORY_ANALYTICS_V1",
      filename:  `territory-analytics-${range.from}.xlsx`,
      dataSheet: {
        name:    "Headquarter Stats",
        headers: ["headquarter", "city", "visits", "dcrs", "expenses", "activeReps"],
        rows:    data.map((t) => [t.name, t.city, t.visits, t.dcrs, t.expenses, t.activeReps]),
        columnWidths: [25, 18, 12, 12, 16, 14],
      },
      instructions: {
        title: "Neusaat Avenza — Headquarter Analytics Export (Read-Only)",
        rules: [`Period: ${range.from} → ${range.to}`],
        columns: [
          { column: "headquarter", required: false, type: "text", description: "Headquarter name", example: "Pune West" },
          { column: "city",       required: false, type: "text",   description: "City",                        example: "Pune" },
          { column: "visits",     required: false, type: "number", description: "Total visits in period",       example: "45" },
          { column: "dcrs",       required: false, type: "number", description: "Total DCRs in period",         example: "38" },
          { column: "expenses",   required: false, type: "number", description: "Total expenses (INR)",         example: "12500" },
          { column: "activeReps", required: false, type: "number", description: "Reps active in last 8 hours",  example: "3" },
        ],
      },
    });
  }

  /* ── Render ──────────────────────────────────────────────────────────────── */

  const isLoading = overviewQ.isLoading || territoryQ.isLoading;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Performance intelligence"
        title="Analytics"
        description="Field performance trends, leaderboards, and Headquarter health in one command view."
        actions={
          <div className="grid gap-3 sm:grid-cols-3 lg:min-w-130">
            <HeroStat label="Visits in period"    value={totalVisits.toLocaleString()}                    icon={<Activity size={15} />} />
            <HeroStat label="Active reps"         value={activeRepCount.toLocaleString()}                 icon={<Users size={15} />} />
            <HeroStat label="Headquarters tracked" value={String(sortedTerritories.length)}               icon={<MapPinned size={15} />} />
          </div>
        }
      />

      {/* ── Period filter bar ──────────────────────────────────────────────── */}
      <div
        className="pr-toolbar"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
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

        <div className="ml-auto flex items-center gap-2">
          {updatedAgo !== null && (
            <span className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
              Updated {updatedAgo === 0 ? "just now" : `${updatedAgo}m ago`}
            </span>
          )}
          {(overviewQ.isFetching || territoryQ.isFetching) && (
            <RefreshCw size={12} className="animate-spin" style={{ color: "var(--pr-text-muted)" }} />
          )}
          <Button size="sm" variant="secondary" onClick={refresh}>
            <RefreshCw size={13} /> Refresh
          </Button>
          {sortedTerritories.length > 0 && (
            <Button size="sm" variant="secondary" onClick={() => exportTerritoryExcel(sortedTerritories)}>
              <FileDown size={13} /> Export
            </Button>
          )}
        </div>
      </div>

      {/* ── Executive summary (admin only) ────────────────────────────────── */}
      {isAdmin && (
        <Section title="Executive Summary" description="Last 7 days — key signals for your attention." delay={0} featured
          action={
            execQ.dataUpdatedAt
              ? <span className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                  {new Date(execQ.dataUpdatedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                </span>
              : undefined
          }
        >
          {execQ.isLoading ? (
            <SkeletonCard />
          ) : execQ.isError ? (
            <SectionError onRetry={() => execQ.refetch()} />
          ) : (
            <ul className="space-y-2">
              {(execQ.data?.bullets ?? []).map((b, i) => (
                <li key={i} className="flex items-start gap-2.5 text-sm">
                  <TrendingUp size={14} className="shrink-0 mt-0.5" style={{ color: "var(--pr-brand-600)" }} />
                  <span style={{ color: "var(--pr-text-secondary)" }}>{b}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {/* ── Charts 2-column grid ──────────────────────────────────────────── */}
      {isLoading ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {[0, 1, 2, 3].map((i) => <SkeletonCard key={i} />)}
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">

          {/* Visit trend */}
          <Section title="Visit trend" description="Total visits across all reps in the selected period." delay={0}>
            {overviewQ.isError ? <SectionError onRetry={() => overviewQ.refetch()} /> : (
              <div className="h-65">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={weekData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                    <defs>
                      <linearGradient id="visitsGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--pr-brand-500)" stopOpacity={0.35} />
                        <stop offset="100%" stopColor="var(--pr-brand-500)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--pr-border)" />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" />
                    <YAxis tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" allowDecimals={false} />
                    <Tooltip contentStyle={TT_STYLE} />
                    <Area type="monotone" dataKey="visits" stroke="var(--pr-brand-500)" strokeWidth={2} fill="url(#visitsGrad)" isAnimationActive animationDuration={800} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </Section>

          {/* Top 5 reps — visits (bar) + approval rate (label) */}
          <Section title="Top 5 reps" description="Visits (bar) with DCR approval % shown inside." delay={0.05} featured>
            {overviewQ.isError ? <SectionError onRetry={() => overviewQ.refetch()} /> : leaderboard.length === 0 ? (
              <p className="text-xs py-12 text-center" style={{ color: "var(--pr-text-muted)" }}>No rep activity in this period.</p>
            ) : (
              <div className="h-65">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={leaderboard} layout="vertical" margin={{ top: 10, right: 48, left: 10, bottom: 0 }}>
                    <CartesianGrid horizontal={false} stroke="var(--pr-border)" />
                    <XAxis type="number" tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" allowDecimals={false} />
                    <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" />
                    <Tooltip
                      contentStyle={TT_STYLE}
                      formatter={(value, name) =>
                        name === "approvalRate"
                          ? [`${Number(value)}%`, "DCR Approval"]
                          : [String(value), "Visits"]
                      }
                    />
                    <Bar dataKey="visits" radius={[0, 6, 6, 0]} isAnimationActive animationDuration={800}>
                      {leaderboard.map((r) => <Cell key={r.id} fill={r.fill} />)}
                      <LabelList
                        dataKey="approvalRate"
                        position="right"
                        formatter={(v) => `${Number(v)}%`}
                        style={{ fontSize: 10, fill: "var(--pr-text-muted)" }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Section>

          {/* Specialty coverage (visits only — no fake target) */}
          <Section title="Visits by specialty" description="Coverage spread across doctor specialties this period." delay={0.1}>
            {overviewQ.isError ? <SectionError onRetry={() => overviewQ.refetch()} /> : radarData.length === 0 ? (
              <p className="text-xs py-12 text-center" style={{ color: "var(--pr-text-muted)" }}>No specialty data yet.</p>
            ) : (
              <div className="h-65">
                <ResponsiveContainer width="100%" height="100%">
                  <RadarChart data={radarData} outerRadius="75%">
                    <PolarGrid stroke="var(--pr-border)" />
                    <PolarAngleAxis dataKey="specialty" tick={{ fontSize: 11 }} />
                    <PolarRadiusAxis tick={{ fontSize: 10 }} angle={30} />
                    <Radar name="Visits" dataKey="visits" stroke="var(--pr-violet-500)" fill="var(--pr-violet-500)" fillOpacity={0.35} isAnimationActive animationDuration={800} />
                    <Tooltip contentStyle={TT_STYLE} />
                  </RadarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Section>

          {/* Product sample distribution */}
          <Section title="Sample issue activity" description="Top 6 products by issue count, not mixed physical quantities." delay={0.15}>
            {overviewQ.isError ? <SectionError onRetry={() => overviewQ.refetch()} /> : productPie.length === 0 ? (
              <p className="text-xs py-12 text-center" style={{ color: "var(--pr-text-muted)" }}>No sample activity yet.</p>
            ) : (
              <div className="h-65">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={productPie} dataKey="issueCount" nameKey="name" innerRadius="40%" outerRadius="72%" paddingAngle={2} isAnimationActive animationDuration={800}>
                      {productPie.map((p, i) => <Cell key={p.id} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                    </Pie>
                    <Tooltip contentStyle={TT_STYLE} formatter={(v, _name, entry) => [`${Number(v)} issues · ${((entry.payload?.unitBreakdown ?? []) as {label:string}[]).map(b => b.label).join(' · ')}`, ""]} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
          </Section>
        </div>
      )}

      {/* ── Top doctors ───────────────────────────────────────────────────── */}
      {!overviewQ.isLoading && (overviewQ.data?.topDoctors ?? []).length > 0 && (
        <Section title="Top visited doctors" description="Most-visited doctors in the selected period." delay={0.18}>
          {overviewQ.isError ? <SectionError onRetry={() => overviewQ.refetch()} /> : (
            <div className="pr-table-scroll">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
                    <th className="pb-2 pr-4 font-medium">#</th>
                    <th className="pb-2 pr-4 font-medium">Doctor</th>
                    <th className="pb-2 pr-4 font-medium">Specialty</th>
                    <th className="pb-2 font-medium text-right">Visits</th>
                  </tr>
                </thead>
                <tbody>
                  {(overviewQ.data?.topDoctors ?? []).map((d, i) => (
                    <tr key={d.id} style={{ borderTop: "1px solid var(--pr-border)" }}>
                      <td className="py-2.5 pr-4 tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{i + 1}</td>
                      <td className="py-2.5 pr-4 font-medium">{d.name}</td>
                      <td className="py-2.5 pr-4">
                        <Badge tone="neutral">{d.specialty || "—"}</Badge>
                      </td>
                      <td className="py-2.5 text-right tabular-nums font-semibold">{d.visits}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}

      {/* ── Rep ROI (admin only) ──────────────────────────────────────────── */}
      {isAdmin && (
        <Section title="Rep tier-visit breakdown" description="Doctor tier coverage per rep — last 30 days." delay={0.2}>
          {roiQ.isLoading ? <SkeletonCard /> : roiQ.isError ? (
            <SectionError onRetry={() => roiQ.refetch()} />
          ) : roiData.length === 0 ? (
            <p className="text-xs py-6 text-center" style={{ color: "var(--pr-text-muted)" }}>No rep activity found.</p>
          ) : (
            <div className="h-70">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roiData} layout="vertical" margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
                  <CartesianGrid horizontal={false} stroke="var(--pr-border)" />
                  <XAxis type="number" tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" />
                  <Tooltip contentStyle={TT_STYLE} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="tierAVisits" name="Category A" stackId="a" fill={TIER_COLORS.A} isAnimationActive animationDuration={700} />
                  <Bar dataKey="tierBVisits" name="Category B" stackId="a" fill={TIER_COLORS.B} isAnimationActive animationDuration={700} />
                  <Bar dataKey="tierCVisits" name="Category C" stackId="a" fill={TIER_COLORS.C} radius={[0, 4, 4, 0]} isAnimationActive animationDuration={700} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Section>
      )}

      {/* ── Competitor share-of-voice (admin only) ────────────────────────── */}
      {isAdmin && (
        <Section
          title="Competitor share-of-voice"
          description="Prescription share by specialty — based on RCPA data."
          delay={0.22}
          action={<Badge tone="neutral">Preview</Badge>}
        >
          {compQ.isLoading ? <SkeletonCard /> : compQ.isError ? (
            <SectionError onRetry={() => compQ.refetch()} />
          ) : compData.length === 0 ? (
            <p className="text-xs py-6 text-center" style={{ color: "var(--pr-text-muted)" }}>No competitor data available.</p>
          ) : (
            <div className="h-50">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={compData} layout="vertical" margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
                  <CartesianGrid horizontal={false} stroke="var(--pr-border)" />
                  <XAxis type="number" unit="%" tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" domain={[0, 100]} />
                  <YAxis type="category" dataKey="specialty" width={90} tick={{ fontSize: 11 }} stroke="var(--pr-text-muted)" />
                  <Tooltip contentStyle={TT_STYLE} formatter={(v, name) => [`${Number(v)}%`, String(name)]} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  {competitors.map((comp, i) => (
                    <Bar key={comp} dataKey={comp} stackId="sov" fill={COMP_COLORS[i % COMP_COLORS.length]}
                      radius={i === competitors.length - 1 ? [0, 4, 4, 0] : undefined}
                      isAnimationActive animationDuration={700}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Section>
      )}

      {/* ── Territory heatmap ─────────────────────────────────────────────── */}
      <Section
        title="Headquarter heatmap"
        description="Activity by Headquarter — sorted by visit volume. Shading reflects relative intensity."
        delay={0.25}
        action={
          sortedTerritories.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => exportTerritoryExcel(sortedTerritories)}>
              <FileDown size={12} /> CSV
            </Button>
          ) : undefined
        }
      >
        {territoryQ.isLoading ? <SkeletonCard /> : territoryQ.isError ? (
          <SectionError onRetry={() => territoryQ.refetch()} />
        ) : (
          <div className="pr-table-scroll">
            <table className="w-full text-sm">
              <thead className="pr-table-sticky-header">
                <tr className="text-left text-[11px] uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
                  <th className="py-2 pr-3 font-medium">Headquarter</th>
                  <th className="py-2 pr-3 font-medium">City</th>
                  <th className="py-2 pr-3 font-medium text-right">Visits</th>
                  <th className="py-2 pr-3 font-medium text-right">DCRs</th>
                  <th className="py-2 pr-3 font-medium text-right">Expenses</th>
                  <th className="py-2 pr-3 font-medium text-right">Active reps</th>
                </tr>
              </thead>
              <tbody>
                {sortedTerritories.map((t) => {
                  const intensity = t.visits / territoryMax;
                  return (
                    <tr key={t.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                      <td className="py-2 pr-3 font-medium">{t.name}</td>
                      <td className="py-2 pr-3" style={{ color: "var(--pr-text-secondary)" }}>{t.city}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        <span
                          className="inline-block px-2 py-0.5 rounded-md font-medium"
                          style={{ background: `color-mix(in srgb, var(--pr-brand-500) ${8 + intensity * 32}%, transparent)`, color: "var(--pr-text-primary)" }}
                        >
                          {t.visits}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{t.dcrs}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{fmtINR.format(t.expenses)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        <span className="flex items-center justify-end gap-1">
                          {t.activeReps > 0 && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: "var(--pr-success)" }} />}
                          {t.activeReps}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {sortedTerritories.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      No Headquarter data for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

/* ─── HeroStat ───────────────────────────────────────────────────────────────── */

function HeroStat({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) {
  return (
    <div
      className="rounded-(--pr-radius-lg) border px-4 py-3"
      style={{
        borderColor: "color-mix(in oklab, white 26%, var(--pr-border))",
        background:  "color-mix(in oklab, white 72%, transparent)",
      }}
    >
      <div className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
        {icon}{label}
      </div>
      <div className="mt-1.5 text-2xl font-semibold">{value}</div>
    </div>
  );
}
