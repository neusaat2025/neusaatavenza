"use client";

import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { Activity, HeartPulse } from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { fetchTeamDrScores, type DrScoreEntry } from "@/lib/api";

const BAND_COLORS: Record<string, string> = {
  Champion: "var(--pr-success-500)",
  Engaged: "var(--pr-brand-500)",
  Warm: "var(--pr-warning-500)",
  AtRisk: "var(--pr-danger-500)",
  Cold: "var(--pr-text-muted)",
};

export default function DrScorePage() {
  const q = useQuery<DrScoreEntry[]>({
    queryKey: ["dr-score", "team"],
    queryFn: fetchTeamDrScores,
  });

  const data = (q.data ?? []).slice(0, 20).map((s) => ({
    doctor: s.doctorId.slice(0, 8),
    frequency: s.breakdown?.frequency ?? 0,
    conversion: s.breakdown?.conversion ?? 0,
    feedback: s.breakdown?.feedback ?? 0,
    cadence: s.breakdown?.cadence ?? 0,
    recency: s.breakdown?.recency ?? 0,
    band: s.band,
    total: s.score,
  }));

  const counts = (q.data ?? []).reduce<Record<string, number>>((acc, s) => {
    acc[s.band] = (acc[s.band] ?? 0) + 1;
    return acc;
  }, {});

  const totalDoctors = q.data?.length ?? 0;
  const avgScore = totalDoctors === 0 ? 0 : Math.round((q.data ?? []).reduce((sum, row) => sum + row.score, 0) / totalDoctors);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Doctor relationship analytics"
        title="Doctor Relationship Scores"
        description="Understand how frequently each doctor is engaged and which relationships need proactive follow-up."
        actions={
          <div className="grid gap-3 sm:grid-cols-2 lg:min-w-[360px]">
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-[11px] font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Doctors scored</div>
              <div className="mt-2 flex items-end gap-2">
                <HeartPulse size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{totalDoctors}</span>
              </div>
            </div>
            <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3" style={{ borderColor: "color-mix(in oklab, white 30%, var(--pr-border))", background: "color-mix(in oklab, white 72%, transparent)" }}>
              <div className="text-[11px] font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Average score</div>
              <div className="mt-2 flex items-end gap-2">
                <Activity size={18} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-2xl font-semibold">{avgScore}</span>
              </div>
            </div>
          </div>
        }
      />

      {q.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : data.length === 0 ? (
        <EmptyState
          Icon={HeartPulse}
          title="No score data yet"
          description="Relationship scores will appear after visits and call outcomes are recorded."
        />
      ) : (
        <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {Object.entries(BAND_COLORS).map(([band, color]) => (
          <div
            key={band}
            className="rounded-[var(--pr-radius-lg)] border p-4"
            style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", boxShadow: "var(--pr-shadow-sm)" }}
          >
            <div className="text-[11px] uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
              {band}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <div className="text-2xl font-semibold" style={{ color }}>
                {counts[band] ?? 0}
              </div>
              <Badge tone="neutral">Band</Badge>
            </div>
          </div>
        ))}
      </div>

      <div
        className="rounded-[var(--pr-radius-xl)] border p-5 md:p-6"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        <div className="mb-4 flex items-end justify-between gap-3 flex-wrap">
          <div>
            <SectionEyebrow label="Top 20 doctors" />
            <h2 className="mt-2 text-base font-semibold">Score breakdown by relationship signal</h2>
            <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Stacked bars combine frequency, conversion, feedback quality, cadence, and recency.
            </p>
          </div>
        </div>
        <div style={{ width: "100%", height: 360 }}>
          <ResponsiveContainer>
            <BarChart data={data} stackOffset="sign">
              <CartesianGrid strokeDasharray="3 3" stroke="var(--pr-border)" />
              <XAxis dataKey="doctor" fontSize={10} stroke="var(--pr-text-muted)" />
              <YAxis stroke="var(--pr-text-muted)" />
              <Tooltip
                contentStyle={{
                  background: "var(--pr-surface)",
                  border: "1px solid var(--pr-border)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
              <Legend />
              <Bar dataKey="frequency" stackId="a" fill="var(--pr-brand-500)" />
              <Bar dataKey="conversion" stackId="a" fill="var(--pr-violet-500)" />
              <Bar dataKey="feedback" stackId="a" fill="var(--pr-success-500)" />
              <Bar dataKey="cadence" stackId="a" fill="var(--pr-warning-500)" />
              <Bar dataKey="recency" stackId="a" fill="var(--pr-accent-500)" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
