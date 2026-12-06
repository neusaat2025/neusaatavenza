"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, FileBarChart2 } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay, hr } from "@/lib/hr";
import { hrReports, type HrReportEntry, type HrReportQuery } from "@/lib/hrTools";

export default function HrReportsPage() {
  return <ModuleGuard module="hr_reports"><HrReports /></ModuleGuard>;
}

const thisMonth = () => new Date().toLocaleDateString("en-CA").slice(0, 7);

function HrReports() {
  const list = useQuery({ queryKey: ["hr", "reports"], queryFn: hrReports.list });
  const [chosen, setChosen] = useState<HrReportEntry | null>(null);
  if (list.isError) return <LoadError error={list.error} />;
  if (!list.data) return <Loading />;
  const groups = (["Employees", "Leave", "Attendance"] as const).map((g) => [g, list.data.items.filter((r) => r.group === g)] as const).filter(([, l]) => l.length);

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="HR reports" description="See a report here, then download it as Excel or PDF. Leave reasons and identity numbers are never included." />
      {!groups.length ? <EmptyState Icon={FileBarChart2} title="No reports for you" description="HR reports need access to the matching People screen for the whole company." /> : (
        <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
          <nav aria-label="Reports" className="space-y-4">
            {groups.map(([group, items]) => (
              <div key={group}>
                <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide" style={muted}>{group}</h2>
                <ul className="space-y-1">
                  {items.map((r) => (
                    <li key={r.id}>
                      <button type="button" aria-current={chosen?.id === r.id} onClick={() => setChosen(r)}
                        className="w-full rounded-md px-3 py-2 text-left text-sm hover:bg-[var(--pr-surface-raised)]"
                        style={chosen?.id === r.id ? { background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)", fontWeight: 600 } : undefined}>
                        {r.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div>{chosen ? <ReportView key={chosen.id} report={chosen} /> : <EmptyState Icon={FileBarChart2} title="Choose a report" description="Pick one on the left." />}</div>
        </div>
      )}
    </div>
  );
}

function ReportView({ report }: { report: HrReportEntry }) {
  const { toast } = useToast();
  const has = (f: string) => report.filters.includes(f as never);
  const [mode, setMode] = useState<"month" | "range">("month");
  const [form, setForm] = useState<Required<HrReportQuery>>({ month: thisMonth(), from: `${thisMonth()}-01`, to: new Date().toLocaleDateString("en-CA"), year: thisMonth().slice(0, 4), status: "", departmentId: "" });
  const set = (k: keyof HrReportQuery, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const query: HrReportQuery = {
    ...(has("month") && mode === "month" ? { month: form.month } : {}),
    ...(has("range") && (mode === "range" || !has("month")) ? { from: form.from, to: form.to } : {}),
    ...(has("year") ? { year: form.year } : {}),
    ...(has("status") && form.status ? { status: form.status } : {}),
    ...(has("department") && form.departmentId ? { departmentId: form.departmentId } : {}),
  };
  const departments = useQuery({ queryKey: ["hr", "master", "departments", "active"], queryFn: () => hr.master("departments", true), enabled: has("department") });
  const q = useQuery({ queryKey: ["hr", "report", report.id, query], queryFn: () => hrReports.run(report.id, query), placeholderData: (prev) => prev });
  const download = useMutation({
    mutationFn: (format: "xlsx" | "pdf") => hrReports.download(report.id, query, format, `${report.id.replace(/_/g, "-")}.${format}`),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  const cell = (v: unknown, type?: string) => (v === null || v === undefined || v === "" ? "—" : type === "date" ? fmtDay(String(v)) : String(v));

  return (
    <section aria-label={report.name} className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{report.name}</h2>
        <p className="text-sm" style={muted}>{report.description}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        {has("month") && has("range") && (
          <select aria-label="Period" className="pr-select w-36" value={mode} onChange={(e) => setMode(e.target.value as "month" | "range")}>
            <option value="month">A month</option><option value="range">Dates</option>
          </select>
        )}
        {has("month") && mode === "month" && <label>Month<input type="month" aria-label="Month" className="pr-input mt-1 block w-44" value={form.month} onChange={(e) => e.target.value && set("month", e.target.value)} /></label>}
        {has("range") && (mode === "range" || !has("month")) && (
          <>
            <label>From<input type="date" className="pr-input mt-1 block w-40" value={form.from} onChange={(e) => e.target.value && set("from", e.target.value)} /></label>
            <label>To<input type="date" className="pr-input mt-1 block w-40" value={form.to} onChange={(e) => e.target.value && set("to", e.target.value)} /></label>
          </>
        )}
        {has("year") && <label>Year<input type="number" min={2000} max={2100} className="pr-input mt-1 block w-28" value={form.year} onChange={(e) => set("year", e.target.value)} /></label>}
        {has("status") && (
          <label>Status
            <select className="pr-select mt-1 block w-40" value={form.status} onChange={(e) => set("status", e.target.value)}>
              <option value="">All</option>{report.statusOptions?.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        )}
        {has("department") && (
          <label>Department
            <select className="pr-select mt-1 block w-48" value={form.departmentId} onChange={(e) => set("departmentId", e.target.value)}>
              <option value="">All</option>{departments.data?.items.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
        )}
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" loading={download.isPending && download.variables === "xlsx"} disabled={!q.data?.total} onClick={() => download.mutate("xlsx")}><Download size={14} aria-hidden /> Excel</Button>
          <Button variant="secondary" loading={download.isPending && download.variables === "pdf"} disabled={!q.data?.total} onClick={() => download.mutate("pdf")}><Download size={14} aria-hidden /> PDF</Button>
        </div>
      </div>
      <FormError message={q.isError ? errorText(q.error) : null} />
      {!q.data ? (!q.isError && <Loading />) : q.data.total === 0 ? <p className="text-sm" style={muted}>Nothing for these filters.</p> : (
        <>
          <p className="text-xs" style={muted}>{q.data.total} {q.data.total === 1 ? "row" : "rows"}{q.data.truncated ? ". The first 500 are shown here; the download has them all." : "."}</p>
          <div className="max-h-[60vh] overflow-auto">
            <Table head={report.columns.map((c) => c.header)}>
              {q.data.rows.map((r, i) => (
                <Row key={i}>{report.columns.map((c) => <td key={c.key} className={`whitespace-nowrap px-4 py-2 ${c.type === "number" ? "text-right tabular-nums" : ""}`}>{cell(r[c.key], c.type)}</td>)}</Row>
              ))}
            </Table>
          </div>
        </>
      )}
    </section>
  );
}
