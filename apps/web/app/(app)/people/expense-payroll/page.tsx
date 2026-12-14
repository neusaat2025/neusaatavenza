"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Route } from "lucide-react";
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
import {
  NO_TREATMENT, TREATMENT_LABELS, expensePay, rupees, saveFile,
  type ExpensePay, type PayMapping, type PayoutLine, type Treatment,
} from "@/lib/payroll";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

/**
 * How approved travel claims and expenses are paid on the built-in payroll, as
 * HRMS sets it up for Avenza: km and daily allowance by grade, each source mapped
 * to a component paid from claims with its tax and statutory treatment, and the
 * payout in the payslip or separately.
 */
export default function ExpensePayrollPage() {
  return <ModuleGuard module="hr_payroll"><Body /></ModuleGuard>;
}

const KEY = ["expense-pay"];
const today = () => new Date().toISOString().slice(0, 10);

function Body() {
  const companyHr = useCompanyHr("hr_payroll");
  const can = usePermStore((s) => s.can);
  const canFull = can("hr_payroll", "full");
  const q = useQuery({ queryKey: KEY, queryFn: expensePay.get, enabled: companyHr });
  const [tab, setTab] = useState<"setup" | "payouts">("setup");

  if (!companyHr) return <EmptyState Icon={Route} title="Company admins and HR only" description="Ask your company admin for access." />;
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const d = q.data;
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="Claims and incentives in payroll"
        description="Km and daily allowance rates by grade, the payroll component that pays each kind of claim or incentive, and how approved amounts are paid."
      />
      {d.externalHrms && (
        <div role="status" className="pr-alert pr-alert-info text-sm">
          This company is connected to an external HRMS, which pays travel claims, expenses and incentives. These settings are not used while it is connected.
        </div>
      )}
      <div role="tablist" className="flex gap-2">
        {([["setup", "Set-up"], ["payouts", "Payments"]] as const).map(([key, label]) => (
          <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? "primary" : "secondary"} size="sm" onClick={() => setTab(key)}>{label}</Button>
        ))}
      </div>
      {tab === "setup" ? <SetUp d={d} canFull={canFull} /> : <Payouts d={d} canFull={canFull} />}
    </div>
  );
}

/* ------------------------------------------------------------------ set-up */

function SetUp({ d, canFull }: { d: ExpensePay; canFull: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = (data: ExpensePay) => qc.setQueryData(KEY, data);
  const defaults = useMutation({ mutationFn: expensePay.defaults, onSuccess: (data) => { refresh(data); toast({ title: "Components added. Confirm each treatment below.", tone: "success" }); }, onError: (e) => toast({ title: errorText(e), tone: "danger" }) });
  const release = useMutation({
    mutationFn: expensePay.release,
    onSuccess: ({ released }) => { void qc.invalidateQueries({ queryKey: KEY }); toast({ title: released ? `${released} payment${released === 1 ? "" : "s"} released` : "Nothing could be released yet", tone: released ? "success" : "info" }); },
  });
  const [addingRate, setAddingRate] = useState(false);
  const [editing, setEditing] = useState<PayMapping | null>(null);
  const variable = d.components.filter((c) => c.variable && c.isActive);
  const name = (id: string | null) => d.components.find((c) => c.id === id)?.name ?? "—";
  return (
    <div className="space-y-6">
      <Payout d={d} canFull={canFull} />

      {d.held.length > 0 && (
        <section className="pr-alert pr-alert-warning space-y-2 text-sm" aria-label="Held payments">
          <div className="font-medium">Approved claims waiting for set-up</div>
          <ul className="list-disc pl-5">
            {d.held.map((h) => <li key={h.reason}>{h.count} ({rupees(h.amount)}): {h.message}</li>)}
          </ul>
          <p>They are never paid until the set-up below is complete. They are tried again whenever it changes.</p>
          {canFull && <Button size="sm" variant="secondary" loading={release.isPending} onClick={() => release.mutate()}>Try again now</Button>}
        </section>
      )}

      <section aria-label="Km and daily allowance rates" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Km and daily allowance, by grade</h2>
          {canFull && d.grades.length > 0 && <Button size="sm" onClick={() => setAddingRate(true)}>Add a rate</Button>}
        </div>
        <p className="text-sm" style={muted}>
          Km come from each person&apos;s verified field days, plus extra km their managers approve. The daily allowance is paid for each field day with verified travel.
          A new rate starts on a date; earlier days keep the rate they had.
        </p>
        {d.grades.length === 0 ? <p className="text-sm" style={muted}>Add grades in HR Setup first, and give each employee a grade.</p> : (
          <Table head={["Grade", "People", "Rate per km", "Daily allowance", "From", "Earlier rates"]}>
            {d.grades.map((g) => {
              const [now, ...before] = g.rates;
              return (
                <Row key={g.id}>
                  <td className="px-4 py-3 font-medium">{g.name}{!g.isActive && <span className="text-xs" style={muted}> (inactive)</span>}</td>
                  <td className="px-4 py-3 tabular-nums">{g.employees}</td>
                  <td className="px-4 py-3 tabular-nums">{now ? `₹${now.ratePerKm}` : <Badge tone="warning">No rate</Badge>}</td>
                  <td className="px-4 py-3 tabular-nums">{now ? rupees(now.dailyAllowance) : "—"}</td>
                  <td className="px-4 py-3">{now?.effectiveFrom ?? "—"}</td>
                  <td className="px-4 py-3 text-xs" style={muted}>{before.length ? before.map((r) => `₹${r.ratePerKm}/km, DA ${rupees(r.dailyAllowance)} (${r.effectiveFrom} to ${r.effectiveTo})`).join("; ") : "None"}</td>
                </Row>
              );
            })}
          </Table>
        )}
      </section>

      <section aria-label="Payroll components" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Which payroll component pays each claim</h2>
          {canFull && <Button size="sm" variant="secondary" loading={defaults.isPending} onClick={() => defaults.mutate()}>Set up defaults</Button>}
        </div>
        <p className="text-sm" style={muted}>
          Only components marked &quot;Paid from claims&quot; can be chosen. They are never part of a salary. Reimbursements of actual costs are usually not wages and not taxable,
          so all four boxes start unticked. Confirm the treatment with your CA, then tick &quot;Treatment confirmed&quot;. Nothing is paid until it is.
        </p>
        <Table head={["Claim", "Paid by", "Counts for", "Status", ""]}>
          {d.mappings.map((m) => (
            <Row key={m.source}>
              <td className="px-4 py-3 font-medium">{m.label}</td>
              <td className="px-4 py-3">{m.outsidePayroll ? "Outside payroll" : name(m.componentId)}</td>
              <td className="px-4 py-3">{TREATMENT_LABELS.filter(([k]) => m.treatment[k]).map(([, l]) => l).join(", ") || "None (reimbursement)"}</td>
              <td className="px-4 py-3"><Badge tone={m.confirmed ? "success" : "warning"}>{m.confirmed ? "Confirmed" : "Not confirmed"}</Badge></td>
              <td className="px-4 py-3 text-right">{canFull && <Button size="sm" variant="secondary" aria-label={`Edit ${m.label}`} onClick={() => setEditing(m)}>Edit</Button>}</td>
            </Row>
          ))}
        </Table>
        {variable.length === 0 && <p className="text-sm" style={{ color: "var(--pr-warning-600)" }}>No active component is marked &quot;Paid from claims&quot; yet. Use Set up defaults, or mark one in Salary Components.</p>}
      </section>

      {addingRate && <RateModal d={d} onClose={() => setAddingRate(false)} onSaved={refresh} />}
      {editing && <MappingModal mapping={editing} components={variable} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  );
}

function Payout({ d, canFull }: { d: ExpensePay; canFull: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const isAdmin = me?.role === "admin" || me?.role === "super_admin";
  const [mode, setMode] = useState(d.payoutMode);
  const [days, setDays] = useState(String(d.inclusionOffsetDays));
  const save = useMutation({
    mutationFn: () => expensePay.saveSettings({ payoutMode: mode, inclusionOffsetDays: Number(days) || 0 }),
    onSuccess: (data) => { qc.setQueryData(KEY, data); toast({ title: "Saved", tone: "success" }); },
  });
  const changed = mode !== d.payoutMode || (Number(days) || 0) !== d.inclusionOffsetDays;
  const editable = canFull && isAdmin;
  return (
    <section className="pr-panel space-y-3 p-4" aria-label="How approved claims are paid">
      <h2 className="text-base font-semibold">How approved claims are paid</h2>
      <FormError message={save.isError ? errorText(save.error) : null} />
      <fieldset className="space-y-1 text-sm" disabled={!editable}>
        <label className="flex items-start gap-2"><input type="radio" name="mode" checked={mode === "payslip"} onChange={() => setMode("payslip")} />
          <span><span className="font-medium">In the payslip.</span> Each approval goes into the first payroll month still open, as its own earning line. Payroll must be generated again if a claim is approved after it.</span></label>
        <label className="flex items-start gap-2"><input type="radio" name="mode" checked={mode === "separate"} onChange={() => setMode("separate")} />
          <span><span className="font-medium">Separately.</span> Finance pays approved claims outside payroll and records each payment under Payments.</span></label>
      </fieldset>
      {mode === "payslip" && (
        <label className="block max-w-xs text-sm">
          <span className="font-medium">Days after a month ends that it still takes approvals</span>
          <input className="pr-input mt-1" type="number" min={-31} max={90} value={days} disabled={!editable} onChange={(e) => setDays(e.target.value)} />
          <span className="text-xs" style={muted}>0: approvals up to the last day of the pay period. A negative number closes the month earlier.</span>
        </label>
      )}
      {editable && <Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}
      {!editable && <p className="text-xs" style={muted}>Only company admins with full payroll access change this.</p>}
    </section>
  );
}

function RateModal({ d, onClose, onSaved }: { d: ExpensePay; onClose: () => void; onSaved: (d: ExpensePay) => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ gradeId: d.grades[0]?.id ?? "", ratePerKm: "", dailyAllowance: "0", effectiveFrom: today() });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const latest = d.grades.find((g) => g.id === form.gradeId)?.rates[0];
  const save = useMutation({
    mutationFn: () => expensePay.addRate({ gradeId: form.gradeId!, ratePerKm: Number(form.ratePerKm), dailyAllowance: Number(form.dailyAllowance) || 0, effectiveFrom: form.effectiveFrom! }),
    onSuccess: (data) => { onSaved(data); toast({ title: "Rate added", tone: "success" }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title="Add a km and daily allowance rate" protectUnsaved>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <SelectInput form={form} set={set} name="gradeId" label="Grade" required options={d.grades.map((g) => ({ value: g.id, label: g.name }))} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="ratePerKm" type="number" label="Rate per km (₹)" required hint="Up to 4 decimals" />
          <TextInput form={form} set={set} name="dailyAllowance" type="number" label="Daily allowance (₹ a field day)" hint="0 for none" />
        </div>
        <TextInput form={form} set={set} name="effectiveFrom" type="date" label="From" required
          hint={latest ? `The current rate (from ${latest.effectiveFrom}) ends the day before. Earlier days keep it.` : "The first rate for this grade."} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Add rate</Button>
        </div>
      </form>
    </Modal>
  );
}

function MappingModal({ mapping, components, onClose, onSaved }: {
  mapping: PayMapping; components: ExpensePay["components"]; onClose: () => void; onSaved: (d: ExpensePay) => void;
}) {
  const { toast } = useToast();
  const [paidBy, setPaidBy] = useState(mapping.outsidePayroll ? "outside" : mapping.componentId ?? "");
  const [treatment, setTreatment] = useState<Treatment>(mapping.treatment ?? NO_TREATMENT);
  const [notes, setNotes] = useState(mapping.notes ?? "");
  const [confirmed, setConfirmed] = useState(mapping.confirmed);
  const save = useMutation({
    mutationFn: () => expensePay.saveMapping({
      source: mapping.source, componentId: paidBy && paidBy !== "outside" ? paidBy : null, outsidePayroll: paidBy === "outside",
      treatment, notes: notes.trim() || null, confirmed,
    }),
    onSuccess: (data) => { onSaved(data); toast({ title: "Saved", tone: "success" }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={mapping.label} protectUnsaved maxWidth={600}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <label className="block">
          <span className="font-medium">Paid by</span>
          <select className="pr-select mt-1" value={paidBy} onChange={(e) => { setPaidBy(e.target.value); setConfirmed(false); }}>
            <option value="">Choose…</option>
            {components.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            <option value="outside">Outside payroll (finance pays it separately)</option>
          </select>
        </label>
        <fieldset className="space-y-1">
          <legend className="font-medium">Counts for</legend>
          {TREATMENT_LABELS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input type="checkbox" checked={treatment[key]} onChange={(e) => { setTreatment((t) => ({ ...t, [key]: e.target.checked })); setConfirmed(false); }} /> {label}
            </label>
          ))}
          <p className="text-xs" style={muted}>A reimbursement of actual costs is usually none of these. A fixed allowance paid regardless of cost is usually taxable and may count for ESI and PF.</p>
        </fieldset>
        <label className="block">
          <span className="font-medium">Notes</span>
          <textarea className="pr-input mt-1" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="For example: confirmed by our CA on 12 December" />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span><span className="font-medium">Treatment confirmed.</span> Approved claims of this kind are paid only once this is ticked. Payments already made keep the treatment they had.</span>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- payouts */

function Payouts({ d, canFull }: { d: ExpensePay; canFull: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [state, setState] = useState<"waiting" | "held" | "paid">("waiting");
  const q = useQuery({ queryKey: ["expense-pay", "payouts", state], queryFn: () => expensePay.payouts(state), enabled: canFull });
  const [picked, setPicked] = useState<string[]>([]);
  const [paying, setPaying] = useState(false);
  const sheet = useMutation({ mutationFn: expensePay.payoutSheet, onSuccess: (blob) => saveFile(blob, "Claims_Payout.xlsx"), onError: (e) => toast({ title: errorText(e), tone: "danger" }) });
  if (!canFull) return <p className="text-sm" style={muted}>Payments need full payroll access.</p>;
  const items = q.data?.items ?? [];
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <div className="space-y-4">
      <p className="text-sm" style={muted}>
        {d.payoutMode === "payslip"
          ? "Approved claims go into payslips. Only claims mapped to \"Outside payroll\" are waiting here."
          : "Approved claims are paid separately. Pay them, then record the payment here so they are never paid again."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {([["waiting", "Waiting to be paid"], ["held", "Held for set-up"], ["paid", "Paid separately"]] as const).map(([key, label]) => (
          <Button key={key} size="sm" variant={state === key ? "primary" : "secondary"} onClick={() => { setState(key); setPicked([]); }}>{label}</Button>
        ))}
        {state === "waiting" && items.length > 0 && <Button size="sm" variant="secondary" loading={sheet.isPending} onClick={() => sheet.mutate()}>Bank transfer sheet</Button>}
        {state === "waiting" && picked.length > 0 && <Button size="sm" onClick={() => setPaying(true)}>Mark {picked.length} paid</Button>}
      </div>
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : items.length === 0 ? <p className="text-sm" style={muted}>None.</p> : (
        <>
          <Table head={[...(state === "waiting" ? [""] : []), "Person", "Claim", "Date", "Amount", state === "held" ? "Why" : state === "paid" ? "Paid" : "Paid by"]}>
            {items.map((l: PayoutLine) => (
              <Row key={l.id}>
                {state === "waiting" && <td className="px-4 py-3"><input type="checkbox" aria-label={`Select ${l.name} ${l.label}`} checked={picked.includes(l.id)} onChange={() => toggle(l.id)} /></td>}
                <td className="px-4 py-3"><div className="font-medium">{l.name}</div><div className="text-xs" style={muted}>{l.employeeCode}</div></td>
                <td className="px-4 py-3">{l.label}<div className="text-xs" style={muted}>{l.sourceType === "travel_claim" ? "Travel claim" : "Expense"}{l.revision > 1 ? `, correction ${l.revision}` : ""}</div></td>
                <td className="px-4 py-3">{l.sourceDate}</td>
                <td className="px-4 py-3 tabular-nums">{rupees(l.amount)}</td>
                <td className="px-4 py-3 text-xs">{state === "held" ? l.heldMessage : state === "paid" ? `${l.paidAt?.slice(0, 10) ?? ""} · ${l.paidRef ?? ""}` : l.componentName}</td>
              </Row>
            ))}
          </Table>
          <p className="text-sm font-medium">Total {rupees(q.data.total)}</p>
        </>
      )}
      {paying && (
        <MarkPaidModal
          count={picked.length} total={items.filter((l) => picked.includes(l.id)).reduce((s, l) => s + l.amount, 0)} lineIds={picked}
          onClose={() => setPaying(false)} onDone={() => { setPicked([]); void qc.invalidateQueries({ queryKey: KEY }); }}
        />
      )}
    </div>
  );
}

function MarkPaidModal({ count, total, lineIds, onClose, onDone }: { count: number; total: number; lineIds: string[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ paidOn: today(), reference: "" });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = useMutation({
    mutationFn: () => expensePay.markPaid({ lineIds, paidOn: form.paidOn!, reference: form.reference! }),
    onSuccess: ({ paid }) => { toast({ title: `${paid} marked paid`, tone: "success" }); onDone(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Mark ${count} paid (${rupees(total)})`} description="Each person is told their claim was paid. This cannot be undone.">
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

