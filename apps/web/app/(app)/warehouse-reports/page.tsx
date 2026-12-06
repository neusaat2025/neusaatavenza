"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Boxes, Clock, Download, FileSpreadsheet, FileText, Loader2, Search, X } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { Badge } from "@/components/ui/Badge";
import { SearchInput } from "@/components/ui/SearchInput";
import { useToast } from "@/components/ui/Toast";
import { usePermStore } from "@/stores/permStore";
import { downloadReport, downloadReportJob, fetchReportAudit, fetchReportCatalogue, fetchReportJobs, queueReport, type CatalogueEntry, type ReportFilterValues, type ReportFormat } from "@/lib/api";
import { ReportFilters } from "../reports/ReportFilters";

export default function WarehouseReportsPage() {
  const can = usePermStore(s => s.can);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"catalogue" | "downloads">("catalogue");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<CatalogueEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const catalogue = useQuery({ queryKey: ["warehouse-report-catalogue"], queryFn: () => fetchReportCatalogue(undefined, "warehouse"), enabled: can("warehouse_reports", "read") });
  const jobs = useQuery({ queryKey: ["warehouse-report-jobs"], queryFn: () => fetchReportJobs("warehouse"), enabled: tab === "downloads" && can("warehouse_reports", "read"), refetchInterval: q => (q.state.data ?? []).some(job => job.status === "generating") ? 4000 : false });
  const audit = useQuery({ queryKey: ["warehouse-report-audit"], queryFn: () => fetchReportAudit("warehouse"), enabled: tab === "downloads" && can("warehouse_reports", "read") });
  const reports = catalogue.data?.reports ?? [];
  const visible = useMemo(() => { const q = search.trim().toLowerCase(); return q ? reports.filter(report => [report.name, report.description, ...report.keywords].some(value => value.toLowerCase().includes(q))) : reports; }, [reports, search]);

  if (!can("warehouse_reports", "read")) return <EmptyState Icon={AlertCircle} title="No access" description="Warehouse Reports access is required." />;

  async function generate(report: CatalogueEntry, format: ReportFormat, filters: ReportFilterValues) {
    setBusy(true);
    try {
      if (report.heavy) {
        await queueReport(report.id, format, filters, "warehouse");
        await queryClient.invalidateQueries({ queryKey: ["warehouse-report-jobs"] });
        setTab("downloads");
        toast({ tone: "success", title: "Building your report", description: "It will appear under Downloads when ready." });
      } else {
        await downloadReport(report.id, format, filters, "warehouse");
        toast({ tone: "success", title: "Downloaded", description: report.name });
      }
      setSelected(null);
    } catch (error) {
      toast({ tone: "danger", title: "Could not generate report", description: error instanceof Error ? error.message : "Please try again." });
    } finally { setBusy(false); }
  }

  return <main className="space-y-6">
    <PageHeader eyebrow="Warehouse · Operations" title="Warehouse Reports" description="Generate audited inventory, batch, stock-request and fulfilment reports in Excel or PDF." actions={<div className="flex gap-2"><Button variant={tab === "catalogue" ? "primary" : "secondary"} onClick={() => setTab("catalogue")}>Catalogue</Button><Button variant={tab === "downloads" ? "primary" : "secondary"} onClick={() => setTab("downloads")}>Downloads</Button></div>} />
    {tab === "catalogue" ? <>
      <SearchInput containerClassName="max-w-2xl" value={search} onChange={e => setSearch(e.target.value)} onClear={() => setSearch("")} placeholder="Search stock, expiry, GRN, movement or fulfilment reports" aria-label="Search warehouse reports" />
      {catalogue.isLoading ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)}</div> : catalogue.isError ? <EmptyState Icon={AlertCircle} title="Could not load reports" description="Refresh the page or check your connection." action={<Button onClick={() => void catalogue.refetch()}>Retry</Button>} /> : visible.length === 0 ? <EmptyState Icon={Search} title="No matching report" description="Try stock, expiry, movement, shipment or request." /> : <section className="space-y-3"><h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>Operational reports · {visible.length}</h2><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{visible.map(report => <button key={report.id} className="pr-panel flex min-h-36 flex-col p-5 text-left transition-shadow hover:shadow-md" onClick={() => setSelected(report)}><div className="mb-3 flex items-start justify-between gap-3"><span className="rounded-lg p-2" style={{ background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)" }}><Boxes size={18} /></span><span className="flex gap-1" style={{ color: "var(--pr-text-muted)" }}>{report.formats.map(format => format === "pdf" ? <FileText key={format} size={15} /> : <FileSpreadsheet key={format} size={15} />)}</span></div><h3 className="text-sm font-semibold">{report.name}</h3><p className="mt-1 flex-1 text-xs leading-5" style={{ color: "var(--pr-text-muted)" }}>{report.description}</p>{report.heavy && <span className="mt-3"><Badge tone="info">Builds in background</Badge></span>}</button>)}</div></section>}
    </> : <div className="space-y-8">
      <section className="space-y-3"><h2 className="text-sm font-semibold">Queued reports</h2>{jobs.isLoading ? <SkeletonCard /> : !(jobs.data?.length) ? <EmptyState Icon={Clock} title="Nothing queued" description="Large reports will appear here while they build." /> : <ul className="space-y-2">{jobs.data.map(job => <li key={job.id} className="pr-panel flex items-center gap-3 p-4"><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{job.name}</p><p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{new Date(job.createdAt).toLocaleString("en-IN")}{job.rowCount != null ? ` · ${job.rowCount.toLocaleString("en-IN")} rows` : ""}</p></div>{job.status === "generating" ? <span className="flex items-center gap-2 text-xs"><Loader2 className="animate-spin" size={14} />Building</span> : job.error ? <Badge tone="danger">Failed</Badge> : <Button variant="secondary" onClick={() => void downloadReportJob(job.id, job.name, "warehouse")}><Download size={14} /> Download</Button>}</li>)}</ul>}</section>
      <section className="space-y-3"><h2 className="text-sm font-semibold">Recently generated</h2>{!(audit.data?.length) ? <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Nothing generated yet.</p> : <ul className="divide-y" style={{ borderColor: "var(--pr-border)" }}>{audit.data.slice(0, 25).map(entry => <li key={entry.id} className="flex items-center justify-between gap-3 py-3 text-sm"><span>{entry.name}</span><span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{entry.by} · {new Date(entry.createdAt).toLocaleDateString("en-IN")}</span></li>)}</ul>}</section>
    </div>}
    <RightDrawer open={selected !== null} onClose={() => !busy && setSelected(null)} title={selected?.name ?? ""} description={selected?.description}>{selected && <ReportFilters report={selected} busy={busy} onSubmit={(format, filters) => generate(selected, format, filters)} />}</RightDrawer>
  </main>;
}
