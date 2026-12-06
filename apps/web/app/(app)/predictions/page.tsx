"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sparkles, TrendingDown, Target, GraduationCap, AlertCircle } from "lucide-react";
import { PageHeader }    from "@/components/ui/PageHeader";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { Badge }         from "@/components/ui/Badge";
import { EmptyState }    from "@/components/ui/EmptyState";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { Pagination }    from "@/components/ui/Pagination";
import {
  fetchVisitPredictions,
  fetchChurnPredictions,
  fetchCoachingCards,
  type ChurnPrediction,
} from "@/lib/api";

type TabId = "visits" | "churn" | "coaching";

const TABS: TabItem[] = [
  { id: "visits",   label: "Visit likelihood" },
  { id: "churn",    label: "Doctor churn risk" },
  { id: "coaching", label: "Rep coaching" },
];

const PAGE_SIZE_TABLE   = 25;
const PAGE_SIZE_CARDS   = 12;

function scoreTone(score: number): "success" | "warning" | "danger" | "neutral" {
  if (score >= 70) return "success";
  if (score >= 40) return "warning";
  if (score > 0)   return "danger";
  return "neutral";
}

function churnTone(band: ChurnPrediction["band"]): "danger" | "warning" | "success" {
  return band === "HIGH" ? "danger" : band === "MEDIUM" ? "warning" : "success";
}

function fmtComputed(iso: string | Date): string {
  const d = new Date(iso);
  const diffDays = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (diffDays === 0) return "Updated today";
  if (diffDays === 1) return "Updated yesterday";
  return `Updated ${diffDays} days ago`;
}

function ErrorBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm"
      style={{
        background: "var(--pr-danger-subtle)",
        border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)",
      }}
    >
      <AlertCircle size={15} style={{ color: "var(--pr-danger)", flexShrink: 0 }} />
      <span style={{ color: "var(--pr-danger)" }}>Failed to load predictions.</span>
      <button onClick={onRetry} className="ml-auto text-xs underline cursor-pointer" style={{ color: "var(--pr-danger)" }}>
        Retry
      </button>
    </div>
  );
}

export default function PredictionsPage() {
  return (
    <ModuleGuard module="insights">
      <PredictionsPageInner />
    </ModuleGuard>
  );
}

function PredictionsPageInner() {
  const [tab, setTab] = useState<TabId>("visits");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI-assisted planning"
        title="Predictions"
        description="Forward-looking guidance: where the next visit is most likely to convert, which doctors are slipping, and how each rep can improve."
      />
      <Tabs tabs={TABS} value={tab} onChange={(id) => setTab(id as TabId)} />
      {tab === "visits"   && <VisitsTab />}
      {tab === "churn"    && <ChurnTab />}
      {tab === "coaching" && <CoachingTab />}
    </div>
  );
}

/* ─── Table shell ──────────────────────────────────────────────────────────── */

function TableShell({ children }: { children: React.ReactNode }) {
  return (
    <section
      className="pr-table-scroll rounded-(--pr-radius-xl) border"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
    >
      <table className="w-full text-sm">{children}</table>
    </section>
  );
}

/* ─── Visits tab ───────────────────────────────────────────────────────────── */

function VisitsTab() {
  const [page, setPage] = useState(1);
  const [minScore, setMinScore] = useState(0);

  const q = useQuery({
    queryKey: ["predictions", "visits", page, minScore],
    queryFn:  () => fetchVisitPredictions({ page, limit: PAGE_SIZE_TABLE, minScore: minScore || undefined }),
    placeholderData: (prev) => prev,
  });

  const items      = q.data?.items ?? [];
  const totalPages = q.data?.totalPages ?? 1;
  const total      = q.data?.total ?? 0;
  const freshness  = items[0]?.computedAt ? fmtComputed(items[0].computedAt) : null;

  return (
    <div className="space-y-3">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Min confidence</span>
          <div className="pr-segmented">
            {[0, 40, 70].map((s) => (
              <button
                key={s}
                onClick={() => { setMinScore(s); setPage(1); }}
                aria-pressed={minScore === s}
                className={`pr-segment ${minScore === s ? "pr-segment-active" : ""}`}
              >
                {s === 0 ? "All" : `≥${s}%`}
              </button>
            ))}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {freshness && <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{freshness}</span>}
          {total > 0 && <Badge tone="neutral">{total} predictions</Badge>}
        </div>
      </div>

      {q.isError && <ErrorBanner onRetry={() => q.refetch()} />}

      <TableShell>
        <thead
          className="pr-table-sticky-header text-left text-xs uppercase"
          style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}
        >
          <tr>
            <th className="px-4 py-3">Rep</th>
            <th className="px-4 py-3">Doctor</th>
            <th className="px-4 py-3">Confidence</th>
            <th className="px-4 py-3">Week of</th>
            <th className="px-4 py-3">Best time</th>
            <th className="px-4 py-3 max-w-xs">Recommendation</th>
          </tr>
        </thead>
        <tbody>
          {q.isLoading && (
            <tr><td className="px-2 py-2" colSpan={6}><SkeletonTable rowCount={5} /></td></tr>
          )}
          {!q.isLoading && items.length === 0 && (
            <tr>
              <td className="px-4 py-6" colSpan={6}>
                <EmptyState
                  Icon={Target}
                  title="No predictions yet"
                  description="Visit likelihood is computed weekly. Check back after the next run."
                />
              </td>
            </tr>
          )}
          {items.map((p) => (
            <tr key={p.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
              <td className="px-4 py-3 font-medium">{p.mrName}</td>
              <td className="px-4 py-3">{p.doctorName}</td>
              <td className="px-4 py-3">
                <Badge tone={scoreTone(p.score)} withIcon>{p.score}%</Badge>
              </td>
              <td className="px-4 py-3 text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{p.weekOf}</td>
              <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>{p.bestTime}</td>
              <td
                className="px-4 py-3 max-w-xs"
                title={p.reason}
                style={{ color: "var(--pr-text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {p.reason}
              </td>
            </tr>
          ))}
        </tbody>
      </TableShell>

      {totalPages > 1 && (
        <Pagination
          page={page}
          pageCount={totalPages}
          onPageChange={setPage}
          totalItems={total}
          pageSize={PAGE_SIZE_TABLE}
        />
      )}
    </div>
  );
}

/* ─── Churn tab ────────────────────────────────────────────────────────────── */

function ChurnTab() {
  const [band, setBand] = useState<ChurnPrediction["band"] | "ALL">("ALL");
  const [page, setPage] = useState(1);

  const q = useQuery({
    queryKey: ["predictions", "churn", band, page],
    queryFn:  () => fetchChurnPredictions({
      band: band === "ALL" ? undefined : band,
      page,
      limit: PAGE_SIZE_TABLE,
    }),
    placeholderData: (prev) => prev,
  });

  const items      = q.data?.items ?? [];
  const totalPages = q.data?.totalPages ?? 1;
  const total      = q.data?.total ?? 0;
  const freshness  = items[0]?.computedAt ? fmtComputed(items[0].computedAt) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="pr-segmented">
          {(["ALL", "HIGH", "MEDIUM", "LOW"] as const).map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => { setBand(b); setPage(1); }}
              aria-pressed={band === b}
              className={`pr-segment ${band === b ? "pr-segment-active" : ""}`}
            >
              {b === "ALL" ? "All bands" : b.charAt(0) + b.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {freshness && <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{freshness}</span>}
          {total > 0 && <Badge tone="neutral">{total} doctors</Badge>}
        </div>
      </div>

      {q.isError && <ErrorBanner onRetry={() => q.refetch()} />}

      <TableShell>
        <thead
          className="pr-table-sticky-header text-left text-xs uppercase"
          style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}
        >
          <tr>
            <th className="px-4 py-3">Doctor</th>
            <th className="px-4 py-3">Owned by</th>
            <th className="px-4 py-3">Risk band</th>
            <th className="px-4 py-3">Score</th>
            <th className="px-4 py-3">Signals</th>
          </tr>
        </thead>
        <tbody>
          {q.isLoading && (
            <tr><td className="px-2 py-2" colSpan={5}><SkeletonTable rowCount={5} /></td></tr>
          )}
          {!q.isLoading && items.length === 0 && (
            <tr>
              <td className="px-4 py-6" colSpan={5}>
                <EmptyState
                  Icon={TrendingDown}
                  title="No churn signals"
                  description="No at-risk doctor relationships in this band."
                />
              </td>
            </tr>
          )}
          {items.map((c) => (
            <tr key={c.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
              <td className="px-4 py-3 font-medium">{c.doctorName}</td>
              <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>{c.mrName}</td>
              <td className="px-4 py-3">
                <Badge tone={churnTone(c.band)} withIcon>
                  {c.band.charAt(0) + c.band.slice(1).toLowerCase()}
                </Badge>
              </td>
              <td className="px-4 py-3 tabular-nums font-medium">{c.score}</td>
              <td className="px-4 py-3">
                {c.signals.length === 0 ? (
                  <span style={{ color: "var(--pr-text-muted)" }}>—</span>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {c.signals.map((s, i) => (
                      <span
                        key={i}
                        className="rounded px-2 py-0.5 text-xs"
                        style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </TableShell>

      {totalPages > 1 && (
        <Pagination
          page={page}
          pageCount={totalPages}
          onPageChange={setPage}
          totalItems={total}
          pageSize={PAGE_SIZE_TABLE}
        />
      )}
    </div>
  );
}

/* ─── Coaching tab ─────────────────────────────────────────────────────────── */

function CoachingTab() {
  const [page, setPage] = useState(1);

  const q = useQuery({
    queryKey: ["predictions", "coaching", page],
    queryFn:  () => fetchCoachingCards({ page, limit: PAGE_SIZE_CARDS }),
    placeholderData: (prev) => prev,
  });

  const items      = q.data?.items ?? [];
  const totalPages = q.data?.totalPages ?? 1;
  const total      = q.data?.total ?? 0;

  if (q.isLoading) {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <SkeletonTable rowCount={3} />
        <SkeletonTable rowCount={3} />
      </div>
    );
  }

  if (q.isError) return <ErrorBanner onRetry={() => q.refetch()} />;

  if (items.length === 0) {
    return (
      <EmptyState
        Icon={GraduationCap}
        title="No coaching cards yet"
        description="Monthly coaching guidance is generated for active reps. Check back after the next run."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{total} rep{total !== 1 ? "s" : ""} · latest month first</span>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {items.map((card) => (
          <article
            key={card.id}
            className="rounded-(--pr-radius-xl) border p-5"
            style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
          >
            <header className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles size={16} style={{ color: "var(--pr-brand-600)" }} />
                <h3 className="font-semibold">{card.mrName}</h3>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone="neutral">{card.month}</Badge>
                {card.computedAt && (
                  <span className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                    {fmtComputed(card.computedAt)}
                  </span>
                )}
              </div>
            </header>

            <CoachingList label="Strengths"          tone="success" items={card.strengths} />
            <CoachingList label="Gaps"               tone="warning" items={card.gaps} />
            <CoachingList label="Recommended actions" tone="info"   items={card.actions} />
          </article>
        ))}
      </div>

      {totalPages > 1 && (
        <Pagination
          page={page}
          pageCount={totalPages}
          onPageChange={setPage}
          totalItems={total}
          pageSize={PAGE_SIZE_CARDS}
        />
      )}
    </div>
  );
}

function CoachingList({ label, tone, items }: { label: string; tone: "success" | "warning" | "info"; items: string[] }) {
  if (items.length === 0) return null;
  const color = tone === "success" ? "var(--pr-success)" : tone === "warning" ? "var(--pr-warning)" : "var(--pr-brand-500)";
  return (
    <div className="mt-3">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide" style={{ color }}>{label}</div>
      <ul className="space-y-1 text-sm">
        {items.map((it, i) => (
          <li key={i} className="flex items-start gap-2">
            <span aria-hidden style={{ color }}>•</span>
            <span>{it}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
