"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Download, Landmark } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { MONTHS, saveFile } from "@/lib/payroll";
import { REGISTER_KINDS, cellText, registerFile, statutory, type RegisterInclude, type RegisterKind } from "@/lib/statutory";
import { usePermStore } from "@/stores/permStore";

export default function StatutoryPage() {
  return <ModuleGuard module="hr_statutory"><Body /></ModuleGuard>;
}

/** The month before this one: registers are made after payroll is approved. */
function lastMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return { month: d.getMonth() + 1, year: d.getFullYear() };
}

function Body() {
  const companyHr = useCompanyHr("hr_statutory");
  const canDownload = usePermStore((s) => s.can("hr_statutory", "full"));
  const { toast } = useToast();
  const [kind, setKind] = useState<RegisterKind>("pf");
  const [{ month, year }, setPeriod] = useState(lastMonth);
  const [include, setInclude] = useState<RegisterInclude>("all");
  const q = useQuery({
    queryKey: ["statutory", kind, month, year, include], enabled: companyHr,
    queryFn: () => statutory.register({ kind, month, year, include }), placeholderData: (prev) => prev,
  });
  const download = useMutation({
    mutationFn: (format: "excel" | "csv") => statutory.download({ kind, month, year, include, format }).then((blob) => ({ blob, format })),
    onSuccess: ({ blob, format }) => {
      if (q.data) saveFile(blob, registerFile(q.data, format));
      toast({ title: "Register downloaded", tone: "success" });
    },
  });
  if (!companyHr) return <EmptyState Icon={Landmark} title="Company admins and HR only" description="Ask your company admin for a statutory registers role." />;
  const years = Array.from({ length: 4 }, (_, i) => new Date().getFullYear() - i);
  const r = q.data;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Statutory registers"
        description="PF, ESI, professional tax and TDS for a month, exactly as saved on approved and paid payslips. Nothing is worked out again here." />
      <Tabs tabs={REGISTER_KINDS} value={kind} onChange={(v) => setKind(v as RegisterKind)} aria-label="Registers" />
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Month" className="pr-select max-w-40" value={month} onChange={(e) => setPeriod({ month: Number(e.target.value), year })}>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
        <select aria-label="Year" className="pr-select max-w-28" value={year} onChange={(e) => setPeriod({ month, year: Number(e.target.value) })}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select aria-label="Payslips" className="pr-select max-w-56" value={include} onChange={(e) => setInclude(e.target.value as RegisterInclude)}>
          <option value="all">Approved and paid payslips</option><option value="approved">Approved, not yet paid</option><option value="paid">Paid only</option>
        </select>
        {canDownload && r && r.rows.length > 0 && (
          <span className="flex gap-2">
            <Button variant="secondary" loading={download.isPending && download.variables === "excel"} onClick={() => download.mutate("excel")}><Download size={16} aria-hidden /> Excel</Button>
            <Button variant="secondary" loading={download.isPending && download.variables === "csv"} onClick={() => download.mutate("csv")}><Download size={16} aria-hidden /> CSV</Button>
          </span>
        )}
      </div>
      <FormError message={download.isError ? errorText(download.error) : null} />
      {q.isError ? <LoadError error={q.error} /> : !r ? <Loading /> : (
        <section className="space-y-4" aria-label={`${r.title}, ${r.period}`}>
          {r.missingNumber.length > 0 && (
            <div className="pr-panel flex gap-2 p-3 text-sm" style={{ borderColor: "var(--pr-warning-500)" }} role="status">
              <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0" style={{ color: "var(--pr-warning-600)" }} />
              <span>No {r.numberHeader} on the employee record of {r.missingNumber.map((m) => m.name).join(", ")}. Add it in Employees before filing.</span>
            </div>
          )}
          {r.rows.length === 0 ? (
            <EmptyState Icon={Landmark} title={`Nothing in the ${r.title.toLowerCase()} for ${r.period}`}
              description={`No ${include === "paid" ? "paid" : include === "approved" ? "approved" : "approved or paid"} payslip for ${r.period} has this deduction. Payslips waiting for approval are not listed.`} />
          ) : (
            <>
              <Table head={["Employee", ...(r.numberHeader ? [r.numberHeader] : []), ...r.columns.map((c) => c.header), "Payslip"]}>
                {r.rows.map((row) => (
                  <Row key={row.userId}>
                    <td className="px-4 py-3"><div className="font-medium">{row.name}</div><div className="text-xs" style={muted}>{row.employeeCode}</div></td>
                    {r.numberHeader && <td className="px-4 py-3 font-mono text-xs">{row.number ?? <Badge tone="warning">Missing</Badge>}</td>}
                    {r.columns.map((c) => <td key={c.key} className={`px-4 py-3 ${c.type === "text" ? "" : "text-right tabular-nums"}`}>{cellText(row[c.key], c.type)}</td>)}
                    <td className="px-4 py-3"><Badge tone={row.payslip === "paid" ? "success" : "info"}>{row.payslip === "paid" ? "Paid" : "Approved"}</Badge></td>
                  </Row>
                ))}
                <Row>
                  <td className="px-4 py-3 font-semibold">Total ({r.rows.length} {r.rows.length === 1 ? "person" : "people"})</td>
                  {r.numberHeader && <td />}
                  {r.columns.map((c) => <td key={c.key} className="px-4 py-3 text-right font-semibold tabular-nums">{c.type === "text" ? "" : cellText(r.totals[c.key], c.type)}</td>)}
                  <td />
                </Row>
              </Table>
              <p className="text-xs" style={muted}>
                {kind === "pf" && "Employer PF is shown as payroll saved it, not split into pension and PF. "}
                {kind === "tds" && "PAN shows its last four characters here; the download has it in full. "}
                {canDownload ? "Every download is recorded." : "Downloading needs full access to statutory registers."}
              </p>
            </>
          )}
        </section>
      )}
    </div>
  );
}
