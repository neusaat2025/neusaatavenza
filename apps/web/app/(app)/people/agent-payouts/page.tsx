"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgePercent } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { agentPay, financialQuarter, saveFile, type AgentPayout, type AgentTdsSettings } from "@/lib/payroll";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

/**
 * Commission agents are not employees, so they are never in payroll. Their
 * approved incentives arrive here with TDS on commission taken, are paid from
 * the bank sheet, and are listed on the quarterly TDS report for the return.
 */
export default function AgentPayoutsPage() {
  return <ModuleGuard module="hr_payroll"><Body /></ModuleGuard>;
}

const today = () => new Date().toISOString().slice(0, 10);
const money = (n: number) => `₹${(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const QUARTERS = [["1", "Q1: April to June"], ["2", "Q2: July to September"], ["3", "Q3: October to December"], ["4", "Q4: January to March"]] as const;

function Body() {
  const companyHr = useCompanyHr("hr_payroll");
  const can = usePermStore((s) => s.can);
  const me = useAuthStore((s) => s.user);
  const canFull = can("hr_payroll", "full");
  const isAdmin = me?.role === "admin" || me?.role === "super_admin";
  const { toast } = useToast();
  const qc = useQueryClient();
  const [state, setState] = useState<"waiting" | "paid">("waiting");
  const [picked, setPicked] = useState<string[]>([]);
  const [paying, setPaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ["agent-pay", state], queryFn: () => agentPay.list(state), enabled: companyHr && canFull });
  const sheet = useMutation({ mutationFn: agentPay.sheet, onSuccess: (blob) => saveFile(blob, "Agent_Payout.xlsx"), onError: (e) => toast({ title: errorText(e), tone: "danger" }) });
  const now = financialQuarter(today());
  const [report, setReport] = useState<FormValues>({ year: String(now.year), quarter: String(now.quarter) });
  const tds = useMutation({
    mutationFn: () => agentPay.tdsReport(Number(report.year), Number(report.quarter)),
    onSuccess: (blob) => saveFile(blob, `TDS_Commission_FY${report.year}_Q${report.quarter}.xlsx`),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });

  if (!companyHr) return <EmptyState Icon={BadgePercent} title="Company admins and HR only" description="Ask your company admin for access." />;
  if (!canFull) return <EmptyState Icon={BadgePercent} title="Full payroll access needed" description="Agent payouts show bank details and PANs." />;
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const d = q.data;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const years = Array.from({ length: 4 }, (_, i) => now.year - i).map((y) => ({ value: String(y), label: `FY ${y}-${String((y + 1) % 100).padStart(2, "0")}` }));
  const setReportField = (k: string, v: string) => setReport((f) => ({ ...f, [k]: v }));

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="Agent payouts"
        description="Commission agents are not employees and are never in payroll. Their approved incentives come here after TDS on commission, to be paid from the bank sheet."
      />

      <section className="pr-card space-y-2 p-4 text-sm" aria-label="TDS on commission">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">TDS on commission (section {d.settings.section})</h2>
          {isAdmin && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>Change rates</Button>}
        </div>
        <p>
          {d.settings.rateWithPan}% with a PAN on file, {d.settings.rateWithoutPan}% without. TDS starts once an agent&apos;s total for the financial year passes {money(d.settings.yearThreshold)};
          the payout that crosses it takes TDS on the whole year so far.
        </p>
        <p style={muted}>Confirm the section, rates and threshold with your CA: they change with the Finance Act. New rates apply to payouts approved from then on.</p>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        {([["waiting", "Waiting to be paid"], ["paid", "Paid"]] as const).map(([key, label]) => (
          <Button key={key} size="sm" variant={state === key ? "primary" : "secondary"} onClick={() => { setState(key); setPicked([]); }}>{label}</Button>
        ))}
        {state === "waiting" && d.items.length > 0 && <Button size="sm" variant="secondary" loading={sheet.isPending} onClick={() => sheet.mutate()}>Bank transfer sheet</Button>}
        {state === "waiting" && picked.length > 0 && <Button size="sm" onClick={() => setPaying(true)}>Mark {picked.length} paid</Button>}
      </div>

      {d.items.length === 0 ? <p className="text-sm" style={muted}>None.</p> : (
        <>
          <Table head={[...(state === "waiting" ? [""] : []), "Agent", "Incentive", "Approved", "Amount", "TDS", "To pay", state === "paid" ? "Paid" : ""]}>
            {d.items.map((p: AgentPayout) => (
              <Row key={p.id}>
                {state === "waiting" && <td className="px-4 py-3"><input type="checkbox" aria-label={`Select ${p.name} ${p.scheme}`} checked={picked.includes(p.id)} onChange={() => toggle(p.id)} /></td>}
                <td className="px-4 py-3">
                  <div className="font-medium">{p.name}</div><div className="text-xs" style={muted}>{p.employeeCode}</div>
                  {!p.panOnFile && <Badge tone="warning">No PAN: {p.tdsRate}%</Badge>}
                  {state === "waiting" && !p.bankOnFile && <div className="text-xs" style={{ color: "var(--pr-warning-600)" }}>No bank account on file</div>}
                </td>
                <td className="px-4 py-3">{p.scheme}<div className="text-xs" style={muted}>{p.periodKey}</div></td>
                <td className="px-4 py-3">{p.creditedOn}</td>
                <td className="px-4 py-3 tabular-nums">{money(p.gross)}</td>
                <td className="px-4 py-3 tabular-nums">{p.tds ? money(p.tds) : "—"}<div className="text-xs" style={muted}>{p.tds ? `${p.tdsRate}%` : "under threshold"}</div></td>
                <td className="px-4 py-3 font-semibold tabular-nums">{money(p.net)}</td>
                <td className="px-4 py-3 text-xs">{state === "paid" ? `${p.paidOn ?? ""} · ${p.paidRef ?? ""}` : ""}</td>
              </Row>
            ))}
          </Table>
          <p className="text-sm font-medium">Total {money(d.totals.gross)}, TDS {money(d.totals.tds)}, to pay {money(d.totals.net)}</p>
        </>
      )}

      <section className="pr-card space-y-3 p-4" aria-label="Quarterly TDS report">
        <h2 className="text-sm font-semibold">Quarterly TDS report</h2>
        <p className="text-sm" style={muted}>Every payout approved in the quarter with the agent&apos;s PAN, amount and TDS, for the TDS return (Form 26Q). TDS is due by the 7th of the next month.</p>
        <div className="grid max-w-xl gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <SelectInput form={report} set={setReportField} name="year" label="Financial year" options={years} />
          <SelectInput form={report} set={setReportField} name="quarter" label="Quarter" options={QUARTERS.map(([value, label]) => ({ value, label }))} />
          <Button variant="secondary" loading={tds.isPending} onClick={() => tds.mutate()}>Download</Button>
        </div>
      </section>

      {paying && (
        <MarkPaidModal
          ids={picked} total={d.items.filter((p) => picked.includes(p.id)).reduce((s, p) => s + p.net, 0)}
          onClose={() => setPaying(false)} onDone={() => { setPicked([]); void qc.invalidateQueries({ queryKey: ["agent-pay"] }); }}
        />
      )}
      {editing && <SettingsModal current={d.settings} onClose={() => setEditing(false)} onDone={() => void qc.invalidateQueries({ queryKey: ["agent-pay"] })} />}
    </div>
  );
}

function MarkPaidModal({ ids, total, onClose, onDone }: { ids: string[]; total: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ paidOn: today(), reference: "" });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = useMutation({
    mutationFn: () => agentPay.markPaid({ ids, paidOn: form.paidOn!, reference: form.reference! }),
    onSuccess: ({ paid }) => { toast({ title: `${paid} marked paid`, tone: "success" }); onDone(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Mark ${ids.length} paid (${money(total)})`} description="Incentives shows them paid too. This cannot be undone.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={set} name="paidOn" type="date" label="Paid on" required />
        <TextInput form={form} set={set} name="reference" label="Payment reference" required placeholder="NEFT batch or UTR" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Mark paid</Button>
        </div>
      </form>
    </Modal>
  );
}

function SettingsModal({ current, onClose, onDone }: { current: AgentTdsSettings; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({
    rateWithPan: String(current.rateWithPan), rateWithoutPan: String(current.rateWithoutPan), yearThreshold: String(current.yearThreshold), section: current.section, reason: "",
  });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = useMutation({
    mutationFn: () => agentPay.saveSettings({
      settings: { rateWithPan: Number(form.rateWithPan), rateWithoutPan: Number(form.rateWithoutPan), yearThreshold: Number(form.yearThreshold), section: form.section!.trim() },
      reason: form.reason!,
    }),
    onSuccess: () => { toast({ title: "TDS rates saved", tone: "success" }); onDone(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title="TDS on commission" description="Applies to payouts approved from now on. Amounts already approved keep their TDS.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="rateWithPan" type="number" label="Rate with PAN (%)" required />
          <TextInput form={form} set={set} name="rateWithoutPan" type="number" label="Rate without PAN (%)" required />
          <TextInput form={form} set={set} name="yearThreshold" type="number" label="Year's threshold (₹)" required />
          <TextInput form={form} set={set} name="section" label="Section" required />
        </div>
        <TextInput form={form} set={set} name="reason" label="Reason" required placeholder="For example, Finance Act change confirmed by our CA" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
