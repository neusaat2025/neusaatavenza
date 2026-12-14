"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, Download, Gift, Plus, Trash2 } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { fetchProducts, fetchTeam } from "@/lib/api";
import { errorText } from "@/lib/hr";
import {
  KIND_LABEL, SCHEME_LABEL, STATUS_LABEL, STATUS_TONE, incentives, paidThroughPayroll, rupees,
  type Component, type Payout, type Rules, type Scheme,
} from "@/lib/incentives";
import { useAuthStore } from "@/stores/authStore";

/** Target periods start at midnight India time (target-period.ts), so read them on that clock, not UTC. */
const periodDay = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export default function IncentivesPage() {
  return <ModuleGuard module="targets"><Incentives /></ModuleGuard>;
}

function Incentives() {
  const role = useAuthStore((s) => s.user?.role);
  const q = useQuery({ queryKey: ["incentives", "schemes"], queryFn: incentives.schemes });
  const [open, setOpen] = useState<Scheme | null>(null);
  const [editing, setEditing] = useState<Scheme | "new" | null>(null);
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, manage } = q.data;
  const current = open ? items.find((s) => s.id === open.id) ?? open : null;

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Reports" title="Incentives"
        description={manage ? "Build schemes on sales targets, work out payouts, then approve and pay them once the period is over." : "Incentive schemes, and what your team or you have earned."}
        actions={manage ? <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> New scheme</Button> : undefined}
      />
      {role === "mr" && <Mine />}
      <section aria-label="Schemes" className="space-y-3">
        <h2 className="text-base font-semibold">Schemes</h2>
        {items.length === 0 ? <EmptyState Icon={Gift} title="No schemes yet" description={manage ? "Create one for a sales-target period." : "Nothing has been set up yet."} /> : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((s) => (
              <button key={s.id} type="button" onClick={() => setOpen(s)} className="pr-panel space-y-1 p-4 text-left hover:shadow-sm" aria-label={`Open ${s.name}`}
                style={current?.id === s.id ? { outline: "2px solid var(--pr-brand-500)" } : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{s.name}</span>
                  <Badge tone={s.status === "active" ? "success" : s.status === "draft" ? "warning" : "neutral"}>{SCHEME_LABEL[s.status]}</Badge>
                </div>
                <div className="text-sm" style={muted}>{s.periodKey} · {s.rules.components.map((c) => KIND_LABEL[c.kind].toLowerCase()).join(", ")}</div>
                {s.payouts !== undefined && <div className="text-xs" style={muted}>{s.payouts} payouts worked out{s.locked ? " · rules fixed" : ""}</div>}
              </button>
            ))}
          </div>
        )}
      </section>
      {current && <SchemeView key={current.id} scheme={current} manage={manage} onEdit={() => setEditing(current)} onClosed={() => setOpen(null)} />}
      {editing && <SchemeEditor scheme={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------- rep's own */

function Mine() {
  const q = useQuery({ queryKey: ["incentives", "mine"], queryFn: incentives.mine });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { estimates, payouts } = q.data;
  return (
    <section aria-label="My incentives" className="space-y-3">
      <h2 className="text-base font-semibold">My incentives</h2>
      {estimates.length === 0 && payouts.length === 0 && <p className="text-sm" style={muted}>No scheme covers you yet.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {estimates.map((e) => (
          <div key={e.scheme.id} className="pr-panel space-y-2 p-4">
            <div className="flex justify-between gap-2"><span className="font-semibold">{e.scheme.name}</span><Badge tone="info">Estimate, {e.scheme.periodKey}</Badge></div>
            <div className="text-2xl font-semibold tabular-nums">{rupees(e.result.gross)}</div>
            <div className="text-xs" style={muted}>
              {e.result.achievementPct === null ? "No sales target set" : `${e.result.achievementPct}% of target`} · {rupees(e.measures.sales)} sales · {e.measures.completedVisits} visits
            </div>
            {e.result.reason ? <p className="text-sm" style={{ color: "var(--pr-warning-600)" }}>{e.result.reason}</p> : (
              <ul className="space-y-0.5 text-sm">{e.result.components.map((c, i) => <li key={i} className="flex justify-between gap-2"><span>{c.label} <span style={muted}>{c.basis}</span></span><span className="tabular-nums">{rupees(c.payout)}</span></li>)}</ul>
            )}
            <p className="text-xs" style={muted}>Worked out from your sales so far. The final amount is fixed after the period ends.</p>
          </div>
        ))}
      </div>
      {payouts.length > 0 && (
        <Table head={["Scheme", "Period", "Amount", "Status"]}>
          {payouts.map((p) => (
            <Row key={p.id}>
              <td className="px-4 py-3">{p.scheme.name}</td><td className="px-4 py-3">{p.scheme.periodKey}</td>
              <td className="px-4 py-3 tabular-nums">{rupees(p.net)}</td>
              <td className="px-4 py-3"><Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>{p.paidReference && <div className="max-w-56 text-xs" style={muted}>{p.paidReference.startsWith("Paid ") ? p.paidReference : `Ref. ${p.paidReference}`}</div>}{p.status !== "paid" && p.payment && <div className="max-w-48 text-xs" style={muted}>{p.payment.label}</div>}</td>
            </Row>
          ))}
        </Table>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- scheme */

function SchemeView({ scheme, manage, onEdit, onClosed }: { scheme: Scheme; manage: boolean; onEdit: () => void; onClosed: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const myId = useAuthStore((s) => s.user?.id);
  const q = useQuery({ queryKey: ["incentives", "payouts", scheme.id], queryFn: () => incentives.payouts(scheme.id) });
  const [picked, setPicked] = useState<string[]>([]);
  const [adjusting, setAdjusting] = useState<Payout | null>(null);
  const [asking, setAsking] = useState<"rejected" | "paid" | null>(null);
  const [detail, setDetail] = useState<Payout | null>(null);
  const done = (title: string) => { void qc.invalidateQueries({ queryKey: ["incentives"] }); toast({ title, tone: "success" }); };
  const act = useMutation({ mutationFn: (fn: () => Promise<unknown>) => fn(), onError: (e) => toast({ title: errorText(e), tone: "danger" }) });
  const over = new Date() >= new Date(scheme.periodEnd);
  const items = q.data?.items ?? [];
  const waiting = items.filter((p) => p.status === "computed" && p.rep.id !== myId);
  const approved = items.filter((p) => p.status === "approved");
  const choose = (status: string) => setPicked(items.filter((p) => p.status === status && p.rep.id !== myId).map((p) => p.id));

  return (
    <section aria-label={scheme.name} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{scheme.name} <span className="font-normal" style={muted}>· {scheme.periodKey}</span></h2>
          {scheme.description && <p className="text-sm" style={muted}>{scheme.description}</p>}
          <p className="text-xs" style={muted}>{periodDay(scheme.periodStart)} to {periodDay(new Date(new Date(scheme.periodEnd).getTime() - 1).toISOString())}{over ? " · period over" : " · still open, so payouts are estimates"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && <Button size="sm" variant="secondary" onClick={onEdit}>{scheme.locked ? "Rename" : "Edit"}</Button>}
          {manage && scheme.status === "draft" && <Button size="sm" onClick={() => act.mutate(() => incentives.status(scheme.id, "active"), { onSuccess: () => done("Scheme is active") })}>Make active</Button>}
          {manage && scheme.status === "active" && <Button size="sm" loading={act.isPending} onClick={() => act.mutate(() => incentives.compute(scheme.id), { onSuccess: (r) => done(`Payouts worked out for ${(r as { computed: number }).computed} reps`) })}><Calculator size={14} aria-hidden /> Work out payouts</Button>}
          {manage && scheme.status === "active" && <Button size="sm" variant="ghost" onClick={() => act.mutate(() => incentives.status(scheme.id, "archived"), { onSuccess: () => done("Scheme archived") })}>Archive</Button>}
          {manage && scheme.status === "archived" && <Button size="sm" variant="secondary" onClick={() => act.mutate(() => incentives.status(scheme.id, "active"), { onSuccess: () => done("Scheme is active again") })}>Make active again</Button>}
          {manage && scheme.status === "draft" && <Button size="sm" variant="ghost" onClick={() => act.mutate(() => incentives.remove(scheme.id), { onSuccess: () => { done("Scheme deleted"); onClosed(); } })}><Trash2 size={14} aria-hidden /> Delete</Button>}
          {items.length > 0 && <Button size="sm" variant="secondary" onClick={() => incentives.download(scheme.id, scheme.periodKey).catch((e) => toast({ title: errorText(e), tone: "danger" }))}><Download size={14} aria-hidden /> Excel</Button>}
        </div>
      </div>

      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : items.length === 0 ? (
        <p className="text-sm" style={muted}>{scheme.status === "active" ? (manage ? "Work out the payouts to see them here." : "Payouts have not been worked out yet.") : "Make the scheme active to work out payouts."}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span><b className="tabular-nums">{rupees(q.data.totals.net)}</b> <span style={muted}>for {q.data.totals.reps} reps (not counting payouts not approved)</span></span>
            {manage && over && (
              <span className="ml-auto flex flex-wrap gap-2">
                {waiting.length > 0 && <Button size="sm" variant="ghost" onClick={() => choose("computed")}>Pick all waiting</Button>}
                {approved.length > 0 && <Button size="sm" variant="ghost" onClick={() => choose("approved")}>Pick all approved</Button>}
                <Button size="sm" disabled={!picked.length || picked.some((id) => items.find((p) => p.id === id)?.status !== "computed")}
                  onClick={() => act.mutate(() => incentives.decide(picked, "approved"), { onSuccess: () => { done(`${picked.length} approved`); setPicked([]); } })}>Approve {picked.length || ""}</Button>
                <Button size="sm" variant="destructive" disabled={!picked.length || picked.some((id) => items.find((p) => p.id === id)?.status !== "computed")} onClick={() => setAsking("rejected")}>Reject</Button>
                <Button size="sm" variant="secondary" disabled={!picked.length || picked.some((id) => { const p = items.find((x) => x.id === id); return p?.status !== "approved" || (p ? paidThroughPayroll(p) : false); })} title="Incentives paid in a payslip, or to agents after TDS, are marked paid there" onClick={() => setAsking("paid")}>Mark paid</Button>
              </span>
            )}
          </div>
          <Table head={[...(manage && over ? ["Pick"] : []), "Rep", "Target", "Sales", "Achieved", "Visits", "Earned", "Adjustment", "Payout", "Status", ""]}>
            {items.map((p) => (
              <Row key={p.id}>
                {manage && over && (
                  <td className="px-3 py-3">
                    <input type="checkbox" aria-label={`Pick ${p.rep.name}`} disabled={p.rep.id === myId || p.status === "rejected" || p.status === "paid"} checked={picked.includes(p.id)}
                      onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.id] : x.filter((i) => i !== p.id)))} />
                  </td>
                )}
                <td className="px-4 py-3"><button type="button" className="font-medium hover:underline" onClick={() => setDetail(p)}>{p.rep.name}</button>{!p.qualified && <div className="max-w-56 text-xs" style={{ color: "var(--pr-warning-600)" }}>{p.reason}</div>}</td>
                <td className="px-4 py-3 tabular-nums">{rupees(p.measures.target)}</td>
                <td className="px-4 py-3 tabular-nums">{rupees(p.measures.sales)}</td>
                <td className="px-4 py-3 tabular-nums">{p.measures.achievementPct === null ? "—" : `${p.measures.achievementPct}%`}</td>
                <td className="px-4 py-3 tabular-nums">{p.measures.completedVisits}</td>
                <td className="px-4 py-3 tabular-nums">{rupees(p.gross)}{p.measures.capped && <div className="text-xs" style={muted}>capped</div>}</td>
                <td className="px-4 py-3 tabular-nums">{p.adjustment ? rupees(p.adjustment) : "—"}{p.adjustmentNote && <div className="max-w-40 truncate text-xs" style={muted} title={p.adjustmentNote}>{p.adjustmentNote}</div>}</td>
                <td className="px-4 py-3 font-semibold tabular-nums">{rupees(p.net)}</td>
                <td className="px-4 py-3"><Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>{p.paidReference && <div className="max-w-56 text-xs" style={muted}>{p.paidReference.startsWith("Paid ") ? p.paidReference : `Ref. ${p.paidReference}`}</div>}{p.status !== "paid" && p.payment && <div className="max-w-48 text-xs" style={muted}>{p.payment.label}</div>}</td>
                <td className="px-4 py-3 text-right">{manage && p.status === "computed" && p.rep.id !== myId && <Button size="sm" variant="ghost" aria-label={`Adjust ${p.rep.name}`} onClick={() => setAdjusting(p)}>Adjust</Button>}</td>
              </Row>
            ))}
          </Table>
        </>
      )}
      {adjusting && <Adjust payout={adjusting} onClose={() => setAdjusting(null)} />}
      {asking && <AskText kind={asking} count={picked.length} onClose={() => setAsking(null)} onDone={() => { setPicked([]); setAsking(null); }} ids={picked} />}
      {detail && (
        <Modal open onClose={() => setDetail(null)} title={`${detail.rep.name}, ${scheme.periodKey}`}>
          <div className="space-y-2 text-sm">
            {detail.reason && <p style={{ color: "var(--pr-warning-600)" }}>{detail.reason}</p>}
            <ul className="space-y-1">{detail.components.map((c, i) => <li key={i} className="flex justify-between gap-3"><span>{c.label}<span className="block text-xs" style={muted}>{c.basis}</span></span><span className="tabular-nums">{rupees(c.payout)}</span></li>)}</ul>
            {detail.adjustment !== 0 && <p>Adjustment {rupees(detail.adjustment)}: <span style={muted}>{detail.adjustmentNote}</span></p>}
            {detail.decisionNote && <p style={muted}>{detail.decisionNote}</p>}
            <p className="font-semibold">Payout {rupees(detail.net)}</p>
          </div>
        </Modal>
      )}
    </section>
  );
}

function Adjust({ payout, onClose }: { payout: Payout; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [amount, setAmount] = useState(String(payout.adjustment || ""));
  const [note, setNote] = useState(payout.adjustmentNote ?? "");
  const save = useMutation({
    mutationFn: () => incentives.adjust(payout.id, Number(amount || 0), note),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["incentives"] }); toast({ title: "Adjustment saved", tone: "success" }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Adjust ${payout.rep.name}'s payout`} description={`Earned ${rupees(payout.gross)}. Use a minus sign to take off.`} protectUnsaved>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <Field label="Amount (₹)" htmlFor="adj-amount" required><input id="adj-amount" type="number" step="0.01" className="pr-input" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Why" htmlFor="adj-note" required hint="The rep can see this."><input id="adj-note" className="pr-input" required value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="text-sm">Payout will be <b>{rupees(payout.gross + Number(amount || 0))}</b></p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" data-modal-close>Cancel</Button><Button type="submit" loading={save.isPending}>Save</Button></div>
      </form>
    </Modal>
  );
}

function AskText({ kind, ids, count, onClose, onDone }: { kind: "rejected" | "paid"; ids: string[]; count: number; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const save = useMutation({
    mutationFn: async (): Promise<unknown> => (kind === "paid" ? incentives.paid(ids, text) : incentives.decide(ids, "rejected", text)),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["incentives"] }); toast({ title: kind === "paid" ? `${count} marked paid` : `${count} not approved`, tone: "success" }); onDone(); },
  });
  return (
    <Modal open onClose={onClose} title={kind === "paid" ? `Mark ${count} as paid` : `Reject ${count}`}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <Field label={kind === "paid" ? "Payment reference" : "Reason"} htmlFor="ask-text" required hint={kind === "paid" ? "For example the NEFT batch or payroll month." : "The reps can see this."}>
          <input id="ask-text" className="pr-input" required value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" data-modal-close>Cancel</Button><Button type="submit" variant={kind === "paid" ? "primary" : "destructive"} loading={save.isPending}>{kind === "paid" ? "Mark paid" : "Reject"}</Button></div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- editor */

const blank = (kind: Component["kind"]): Component =>
  kind === "achievement_slab" ? { kind, slabs: [{ fromPct: 80, amount: 1000 }, { fromPct: 100, amount: 3000 }] }
    : kind === "sales_commission" ? { kind, percent: 1 }
      : { kind, productId: "", perUnit: 5 };

function SchemeEditor({ scheme, onClose }: { scheme: Scheme | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const locked = !!scheme?.locked;
  const [name, setName] = useState(scheme?.name ?? "");
  const [description, setDescription] = useState(scheme?.description ?? "");
  const [periodType, setPeriodType] = useState(scheme?.periodType ?? "monthly");
  const [periodKey, setPeriodKey] = useState(scheme?.periodKey ?? "");
  const [rules, setRules] = useState<Rules>(scheme?.rules ?? { components: [blank("achievement_slab")], eligibleRepIds: [] });
  const periods = useQuery({ queryKey: ["incentives", "periods", periodType], queryFn: () => incentives.periods(periodType), enabled: !scheme });
  const products = useQuery({ queryKey: ["products", "pricing"], queryFn: fetchProducts });
  const team = useQuery({ queryKey: ["team"], queryFn: fetchTeam });
  const key = periodKey || periods.data?.periods.find((p) => new Date(p.start) <= new Date() && new Date() < new Date(p.end))?.key || "";
  const setComponent = (i: number, c: Component) => setRules((r) => ({ ...r, components: r.components.map((x, j) => (j === i ? c : x)) }));
  const save = useMutation({
    mutationFn: () => scheme
      ? incentives.save(scheme.id, { name, description: description || null, ...(locked ? {} : { rules }) })
      : incentives.save(null, { name, description: description || null, periodType, periodKey: key, rules }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["incentives"] }); toast({ title: scheme ? "Scheme saved" : "Scheme created as a draft", tone: "success" }); onClose(); },
  });
  const reps = useMemo(() => team.data ?? [], [team.data]);
  const num = (v: string) => (v === "" ? undefined : Number(v));

  return (
    <Modal open onClose={onClose} title={scheme ? `Edit ${scheme.name}` : "New incentive scheme"} maxWidth={760} protectUnsaved
      description={locked ? "A payout from this scheme has been approved, so only the name and description can change." : "Payouts use the same sales and targets as the Sales Targets board."}>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="s-name" required><input id="s-name" className="pr-input" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description" htmlFor="s-desc"><input id="s-desc" className="pr-input" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          {!scheme && (
            <>
              <Field label="Period type" htmlFor="s-ptype">
                <select id="s-ptype" className="pr-select" value={periodType} onChange={(e) => { setPeriodType(e.target.value); setPeriodKey(""); }}>
                  <option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option>
                </select>
              </Field>
              <Field label="Period" htmlFor="s-period" required>
                <select id="s-period" className="pr-select" required value={key} onChange={(e) => setPeriodKey(e.target.value)}>
                  {periods.data?.periods.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                </select>
              </Field>
            </>
          )}
        </div>

        <fieldset disabled={locked} className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">Ways to earn</legend>
          {rules.components.map((c, i) => (
            <div key={i} className="pr-panel space-y-3 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{KIND_LABEL[c.kind]}</span>
                <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${KIND_LABEL[c.kind]}`} disabled={rules.components.length === 1}
                  onClick={() => setRules((r) => ({ ...r, components: r.components.filter((_, j) => j !== i) }))}><Trash2 size={14} aria-hidden /></Button>
              </div>
              {c.kind === "achievement_slab" && (
                <div className="space-y-2">
                  {c.slabs.map((s, j) => (
                    <div key={j} className="flex flex-wrap items-end gap-2 text-sm">
                      <label>From % of target<input type="number" min={0} step="0.01" className="pr-input mt-1 block w-28" value={s.fromPct} onChange={(e) => setComponent(i, { ...c, slabs: c.slabs.map((x, k) => (k === j ? { ...x, fromPct: Number(e.target.value) } : x)) })} /></label>
                      <label>Pays
                        <select className="pr-select mt-1 block w-40" value={s.amount !== undefined ? "amount" : "pct"}
                          onChange={(e) => setComponent(i, { ...c, slabs: c.slabs.map((x, k) => (k === j ? (e.target.value === "amount" ? { fromPct: x.fromPct, amount: 0 } : { fromPct: x.fromPct, percentOfSales: 0 }) : x)) })}>
                          <option value="amount">A fixed ₹ amount</option><option value="pct">% of sales</option>
                        </select>
                      </label>
                      <label>{s.amount !== undefined ? "₹" : "% of sales"}
                        <input type="number" min={0} step="0.01" className="pr-input mt-1 block w-32" value={s.amount ?? s.percentOfSales ?? 0}
                          onChange={(e) => setComponent(i, { ...c, slabs: c.slabs.map((x, k) => (k === j ? (x.amount !== undefined ? { ...x, amount: Number(e.target.value) } : { ...x, percentOfSales: Number(e.target.value) }) : x)) })} />
                      </label>
                      <Button type="button" size="sm" variant="ghost" aria-label="Remove slab" disabled={c.slabs.length === 1} onClick={() => setComponent(i, { ...c, slabs: c.slabs.filter((_, k) => k !== j) })}>Remove</Button>
                    </div>
                  ))}
                  <Button type="button" size="sm" variant="secondary" onClick={() => setComponent(i, { ...c, slabs: [...c.slabs, { fromPct: (c.slabs.at(-1)?.fromPct ?? 100) + 10, amount: 0 }] })}>Add slab</Button>
                  <p className="text-xs" style={muted}>The highest slab reached is paid.</p>
                </div>
              )}
              {c.kind === "sales_commission" && (
                <div className="flex flex-wrap gap-3 text-sm">
                  <label>% of sales<input type="number" min={0} max={100} step="0.01" className="pr-input mt-1 block w-28" value={c.percent} onChange={(e) => setComponent(i, { ...c, percent: Number(e.target.value) })} /></label>
                  <label>Only from % of target<input type="number" min={0} step="0.01" className="pr-input mt-1 block w-32" placeholder="Always" value={c.minAchievementPct ?? ""} onChange={(e) => setComponent(i, { ...c, minAchievementPct: num(e.target.value) })} /></label>
                </div>
              )}
              {c.kind === "product_units" && (
                <div className="flex flex-wrap gap-3 text-sm">
                  <label>Product
                    <select className="pr-select mt-1 block w-60" required value={c.productId} onChange={(e) => setComponent(i, { ...c, productId: e.target.value })}>
                      <option value="">Choose a product</option>
                      {products.data?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label>₹ per unit<input type="number" min={0} step="0.01" className="pr-input mt-1 block w-28" value={c.perUnit} onChange={(e) => setComponent(i, { ...c, perUnit: Number(e.target.value) })} /></label>
                  <label>From units<input type="number" min={0} className="pr-input mt-1 block w-28" placeholder="Any" value={c.minUnits ?? ""} onChange={(e) => setComponent(i, { ...c, minUnits: num(e.target.value) })} /></label>
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {(["achievement_slab", "sales_commission", "product_units"] as const).map((k) => (
              <Button key={k} type="button" size="sm" variant="secondary" onClick={() => setRules((r) => ({ ...r, components: [...r.components, blank(k)] }))}><Plus size={14} aria-hidden /> {KIND_LABEL[k]}</Button>
            ))}
          </div>
        </fieldset>

        <fieldset disabled={locked} className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-1 text-sm font-semibold">Qualifiers and cap</legend>
          <label className="text-sm">Pay nothing below % of target<input type="number" min={0} step="0.01" className="pr-input mt-1 block" placeholder="None" value={rules.qualifier?.minAchievementPct ?? ""} onChange={(e) => setRules((r) => ({ ...r, qualifier: { ...r.qualifier, minAchievementPct: num(e.target.value) } }))} /></label>
          <label className="text-sm">…or below completed visits<input type="number" min={0} className="pr-input mt-1 block" placeholder="None" value={rules.qualifier?.minCompletedVisits ?? ""} onChange={(e) => setRules((r) => ({ ...r, qualifier: { ...r.qualifier, minCompletedVisits: num(e.target.value) } }))} /></label>
          <label className="text-sm">Most one rep can earn (₹)<input type="number" min={0} className="pr-input mt-1 block" placeholder="No cap" value={rules.cap ?? ""} onChange={(e) => setRules((r) => ({ ...r, cap: num(e.target.value) }))} /></label>
        </fieldset>

        <fieldset disabled={locked} className="space-y-2">
          <legend className="mb-1 text-sm font-semibold">Who it covers</legend>
          <label className="flex items-center gap-2 text-sm"><input type="radio" checked={rules.eligibleRepIds.length === 0} onChange={() => setRules((r) => ({ ...r, eligibleRepIds: [] }))} /> Every rep</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" checked={rules.eligibleRepIds.length > 0} onChange={() => setRules((r) => ({ ...r, eligibleRepIds: reps.slice(0, 1).map((x) => x.id) }))} /> Only chosen reps</label>
          {rules.eligibleRepIds.length > 0 && (
            <div className="grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
              {reps.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={rules.eligibleRepIds.includes(r.id)} onChange={(e) => setRules((x) => ({ ...x, eligibleRepIds: e.target.checked ? [...x.eligibleRepIds, r.id] : x.eligibleRepIds.filter((i) => i !== r.id) }))} />
                  {r.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!name.trim() || (!scheme && !key)}>{scheme ? "Save" : "Create draft"}</Button>
        </div>
      </form>
    </Modal>
  );
}
