"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Search,
} from "lucide-react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { useToast } from "@/components/ui/Toast";
import { SearchInput } from "@/components/ui/SearchInput";
import { usePermStore } from "@/stores/permStore";
import {
  downloadReport,
  downloadReportJob,
  fetchReportAudit,
  fetchReportCatalogue,
  fetchReportJobs,
  queueReport,
  type CatalogueEntry,
  type ReportFilterValues,
  type ReportFormat,
} from "@/lib/api";
import { ReportFilters } from "./ReportFilters";

/**
 * The reports catalogue.
 *
 * Everything on this page is rendered from `GET /reports/catalogue`. The page
 * previously held its own hardcoded array of five reports, duplicating a list
 * that also lived in the API route and again in the mobile Dart enum — which is
 * why the catalogue never grew. Nothing here knows the name of a single report.
 *
 * With ~60 reports, browsing stops working, so discovery is part of the screen
 * rather than an afterthought: search across name, description and the field
 * abbreviations people actually type, plus category filtering and a list of what
 * was recently generated.
 */
export default function ReportsPage() {
  const { can } = usePermStore();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [selected, setSelected] = useState<CatalogueEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"catalogue" | "downloads">("catalogue");

  const catalogue = useQuery({
    queryKey: ["report-catalogue"],
    queryFn: () => fetchReportCatalogue(),
  });

  const jobs = useQuery({
    queryKey: ["report-jobs"],
    queryFn: () => fetchReportJobs(),
    // Poll only while something is still building, so an idle tab is quiet.
    refetchInterval: (query) =>
      (query.state.data ?? []).some((j) => j.status === "generating") ? 4000 : false,
    enabled: tab === "downloads",
  });

  const audit = useQuery({
    queryKey: ["report-audit"],
    queryFn: () => fetchReportAudit(),
    enabled: tab === "downloads",
  });

  const reports = catalogue.data?.reports ?? [];

  // Filtered client-side: the catalogue is ~60 rows and already scoped to this
  // user by the server, so a round trip per keystroke would buy nothing.
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports.filter((r) => {
      if (category && r.category !== category) return false;
      if (!q) return true;
      return [r.name, r.description, ...r.keywords].some((s) => s.toLowerCase().includes(q));
    });
  }, [reports, search, category]);

  const grouped = useMemo(() => {
    const map = new Map<string, CatalogueEntry[]>();
    for (const r of visible) {
      map.set(r.categoryLabel, [...(map.get(r.categoryLabel) ?? []), r]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visible]);

  if (!can("reports", "read")) {
    return (
      <EmptyState
        Icon={AlertCircle}
        title="No access"
        description="You do not have permission to view reports."
      />
    );
  }

  async function handleGenerate(
    report: CatalogueEntry,
    format: ReportFormat,
    filters: ReportFilterValues,
  ) {
    setBusy(true);
    try {
      if (report.heavy) {
        // Anything unbounded by a rep or a month goes to the queue — a year of
        // visits across the whole field force will not finish inside a request.
        await queueReport(report.id, format, filters);
        await queryClient.invalidateQueries({ queryKey: ["report-jobs"] });
        setTab("downloads");
        toast({
          tone: "success",
          title: "Building your report",
          description: "It will appear under Downloads when it is ready.",
        });
      } else {
        await downloadReport(report.id, format, filters);
        toast({ tone: "success", title: "Downloaded", description: report.name });
      }
      setSelected(null);
    } catch (err) {
      toast({
        tone: "danger",
        title: "Could not generate that report",
        description: err instanceof Error ? err.message : "Try a shorter period.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reports"
        title="Reports"
        description="Generate and download the reports your team runs on."
        actions={
          <div className="flex gap-2">
            <Button
              variant={tab === "catalogue" ? "primary" : "secondary"}
              onClick={() => setTab("catalogue")}
            >
              Catalogue
            </Button>
            <Button
              variant={tab === "downloads" ? "primary" : "secondary"}
              onClick={() => setTab("downloads")}
            >
              Downloads
            </Button>
          </div>
        }
      />

      {tab === "catalogue" ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput
              containerClassName="min-w-[260px] flex-1"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onClear={() => setSearch("")}
              placeholder="Search reports — try “TP vs DCR”, “TA DA”, “RCPA”, “POB”"
              aria-label="Search reports"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <CategoryChip active={category === null} onClick={() => setCategory(null)}>
              All ({reports.length})
            </CategoryChip>
            {(catalogue.data?.categories ?? [])
              .filter((c) => reports.some((r) => r.category === c.id))
              .map((c) => (
                <CategoryChip
                  key={c.id}
                  active={category === c.id}
                  onClick={() => setCategory(category === c.id ? null : c.id)}
                >
                  {c.label} ({reports.filter((r) => r.category === c.id).length})
                </CategoryChip>
              ))}
          </div>

          {catalogue.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonCard key={i} />
              ))}
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              Icon={Search}
              title={search ? "No report matches that" : "No reports available"}
              description={
                search
                  ? `Nothing matches “${search}”. Try a shorter term, or the abbreviation a manager would use.`
                  : "Your role has access to no reports yet. Ask an administrator."
              }
              action={
                search ? <Button onClick={() => setSearch("")}>Clear search</Button> : undefined
              }
            />
          ) : (
            <div className="space-y-8">
              {grouped.map(([label, entries]) => (
                <section key={label} className="space-y-3">
                  <h2
                    className="text-xs font-semibold uppercase tracking-wide"
                    style={{ color: "var(--pr-text-muted)" }}
                  >
                    {label}
                  </h2>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {entries.map((r) => (
                      <ReportCard key={r.id} report={r} onSelect={() => setSelected(r)} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      ) : (
        <DownloadsTab
          jobs={jobs.data ?? []}
          audit={audit.data ?? []}
          loading={jobs.isLoading}
          onDownload={async (id, name) => {
            try {
              await downloadReportJob(id, name);
            } catch (err) {
              toast({
                tone: "danger",
                title: "Could not download",
                description: err instanceof Error ? err.message : "The file may have expired.",
              });
            }
          }}
        />
      )}

      <RightDrawer
        open={selected !== null}
        onClose={() => !busy && setSelected(null)}
        title={selected?.name ?? ""}
        description={selected?.description}
      >
        {selected && (
          <ReportFilters
            report={selected}
            busy={busy}
            onSubmit={(format, filters) => handleGenerate(selected, format, filters)}
          />
        )}
      </RightDrawer>
    </div>
  );
}

function CategoryChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="rounded-full px-3 py-1.5 text-xs font-medium transition-colors"
      style={{
        background: active ? "var(--pr-brand-500)" : "var(--pr-surface)",
        color: active ? "var(--pr-on-brand-500)" : "var(--pr-text-muted)",
        border: `1px solid ${active ? "var(--pr-brand-500)" : "var(--pr-border)"}`,
      }}
    >
      {children}
    </button>
  );
}

function ReportCard({
  report,
  onSelect,
}: {
  report: CatalogueEntry;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="pr-panel flex h-full flex-col gap-2 p-4 text-left transition-shadow hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-semibold" style={{ color: "var(--pr-text)" }}>
          {report.name}
        </span>
        <span className="flex shrink-0 gap-1">
          {report.formats.map((f) => (
            <span
              key={f}
              title={f === "pdf" ? "Available as PDF" : "Available as Excel"}
              style={{ color: "var(--pr-text-muted)" }}
            >
              {f === "pdf" ? <FileText size={14} /> : <FileSpreadsheet size={14} />}
            </span>
          ))}
        </span>
      </div>
      <p className="flex-1 text-xs leading-relaxed" style={{ color: "var(--pr-text-muted)" }}>
        {report.description}
      </p>
      {report.heavy && (
        <span>
          <Badge tone="info">Queued</Badge>
        </span>
      )}
    </button>
  );
}

function DownloadsTab({
  jobs,
  audit,
  loading,
  onDownload,
}: {
  jobs: Array<{
    id: string;
    name: string;
    status: string;
    rowCount: number | null;
    ready: boolean;
    error: string | null;
    createdAt: string;
  }>;
  audit: Array<{ id: string; name: string; by: string; createdAt: string }>;
  loading: boolean;
  onDownload: (id: string, name: string) => void;
}) {
  if (loading) return <SkeletonCard />;

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold" style={{ color: "var(--pr-text)" }}>
          Queued reports
        </h2>
        {jobs.length === 0 ? (
          <EmptyState
            Icon={Clock}
            title="Nothing queued"
            description="Larger reports build in the background and appear here."
          />
        ) : (
          <ul className="space-y-2">
            {jobs.map((job) => (
              <li key={job.id} className="pr-panel flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" style={{ color: "var(--pr-text)" }}>
                    {job.name}
                  </p>
                  <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {new Date(job.createdAt).toLocaleString("en-IN")}
                    {job.rowCount !== null && ` · ${job.rowCount.toLocaleString("en-IN")} rows`}
                  </p>
                </div>
                {job.status === "generating" ? (
                  <span
                    className="flex items-center gap-1.5 text-xs"
                    style={{ color: "var(--pr-text-muted)" }}
                  >
                    <Loader2 size={14} className="animate-spin" /> Building
                  </span>
                ) : job.error ? (
                  // The stored reason, not a generic failure: "column does not
                  // exist" and "the period is too large" need different actions.
                  <span title={job.error}>
                    <Badge tone="danger">Failed</Badge>
                  </span>
                ) : (
                  <Button variant="secondary" onClick={() => onDownload(job.id, job.name)}>
                    <Download size={14} /> Download
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold" style={{ color: "var(--pr-text)" }}>
          Recently generated
        </h2>
        {audit.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Nothing generated yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {audit.slice(0, 25).map((entry) => (
              <li
                key={entry.id}
                className="flex items-center justify-between gap-3 text-xs"
                style={{ color: "var(--pr-text-muted)" }}
              >
                <span className="truncate" style={{ color: "var(--pr-text)" }}>
                  {entry.name}
                </span>
                <span className="shrink-0">
                  {entry.by} · {new Date(entry.createdAt).toLocaleDateString("en-IN")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
