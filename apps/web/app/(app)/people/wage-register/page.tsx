"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Play, Wallet } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/apiClient";
import { errorText, fmtDay, hr } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { MONTHS, lastMonth, money, saveFile } from "@/lib/payroll";
import {
  WAGE_STATUS_LABEL, WAGE_STATUS_TONE, sourceText, wages,
  type GenerateResult, type WageAction, type WageEntry, type WageSettings, type WageStatus,
} from "@/lib/wages";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const TABS = [{ id: "entries", label: "Entries" }, { id: "settings", label: "Settings" }];

export default function WageRegisterPage() {
  return <ModuleGuard module="hr_wage_register"><Suspense fallback={<Loading />}><Body /></Suspense></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_wage_register");
  const [tab, setTab] = useState("entries");
  if (!companyHr) return <EmptyState Icon={Wallet} title="Company admins and HR only" description="Ask your company admin for access." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Wage register"
        description="Wage workers are paid days worked times their daily rate. Days come from attendance: entered, uploaded and from devices." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Wage register sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>{tab === "entries" ? <Entries /> : <SettingsTab />}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- entries */

type Pending = { action: WageAction; rows: WageEntry[]; title: string; body: string; confirm: string };

const VERB: Record<WageAction, { title: string; confirm: string; body: string; from: WageStatus[]; done: string }> = {
  submit: { title: "Send for approval", confirm: "Send for approval", body: "The approver is told.", from: ["generated"], done: "sent for approval" },
  approve: { title: "Approve", confirm: "Approve", body: "Your name is kept with the approval. Attendance in the period is then locked for these workers.", from: ["generated", "pending_approval"], done: "approved" },
  reject: { title: "Send back", confirm: "Send back", body: "They go back to generated, and whoever sent them is told.", from: ["pending_approval"], done: "sent back" },
  pay: { title: "Mark paid", confirm: "Mark paid", body: "Do this after the money is sent. Paid entries cannot be changed or reopened.", from: ["approved"], done: "marked paid" },
  cancel: { title: "Cancel", confirm: "Cancel entries", body: "Cancelled entries are not paid. Generate again to bring one back.", from: ["generated"], done: "cancelled" },
  reopen: { title: "Reopen", confirm: "Reopen", body: "Approval is undone and attendance in the period can change again. The entry must be approved again.", from: ["approved"], done: "reopened" },
};

function Entries() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_wage_register", "write"), canFull = can("hr_wage_register", "full");
  const fallback = lastMonth();
  const [month, setMonth] = useState(() => Number(params.get("month")) || fallback.month);
  const [year, setYear] = useState(() => Number(params.get("year")) || fallback.year);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [note, setNote] = useState("");
  const [generating, setGenerating] = useState(false);
  const label = `${MONTHS[month - 1]} ${year}`;

  const settings = useQuery({ queryKey: ["wages", "settings"], queryFn: wages.settings });
  const summary = useQuery({ queryKey: ["wages", "summary", year, month], queryFn: () => wages.summary(month, year) });
  const list = useQuery({
    queryKey: ["wages", "list", year, month, status, search, page],
    queryFn: () => wages.list({ month, year, status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => { setSelected([]); void qc.invalidateQueries({ queryKey: ["wages"] }); };
  const pick = (m: number, y: number) => { setMonth(m); setYear(y); setPage(1); setSelected([]); };
  const s = settings.data;
  const approval = !!s?.approval;
  const canApprove = !!s?.canApprove;
  const rows = list.data?.items ?? [];
  const chosen = rows.filter((r) => selected.includes(r.id));
  const sum = summary.data;

  const act = useMutation({
    mutationFn: (p: Pending) => wages.act({ action: p.action, ids: p.rows.map((r) => r.id), ...(p.action === "reject" && note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: ({ updated }, p) => { toast({ title: `${updated} ${updated === 1 ? "entry" : "entries"} ${VERB[p.action].done}`, tone: "success" }); setPending(null); refresh(); },
    onError: () => refresh(),
  });
  // What the person can do now, as in HRMS, with approval kept when it is on.
  const allowed = (a: WageAction) => {
    if (!canWrite) return false;
    if (a === "submit") return approval;
    if (a === "approve") return approval ? canApprove : true;
    if (a === "reject") return approval && canApprove;
    if (a === "reopen") return approval ? canApprove : true;
    return true;
  };
  const fits = (a: WageAction, r: WageEntry) => (a === "approve" ? (approval ? r.status === "pending_approval" : r.status === "generated") : VERB[a].from.includes(r.status));
  const ask = (a: WageAction, list: WageEntry[]) => {
    act.reset();
    setNote("");
    setPending({ action: a, rows: list, title: `${VERB[a].title}: ${list.length === 1 ? list[0]!.user.name : `${list.length} entries`}?`, body: VERB[a].body, confirm: VERB[a].confirm });
  };
  const ACTIONS: WageAction[] = ["submit", "approve", "reject", "pay", "cancel", "reopen"];

  const download = useMutation({
    mutationFn: (ids?: string[]) => wages.sheet({ month, year, ...(ids ? { ids } : {}) }),
    onSuccess: (blob) => saveFile(blob, `Wage_Register_${MONTHS[month - 1]}_${year}.xlsx`),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month" htmlFor="wage-month">
          <select id="wage-month" className="pr-select" value={month} onChange={(e) => pick(Number(e.target.value), year)}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </Field>
        <Field label="Year" htmlFor="wage-year">
          <select id="wage-year" className="pr-select" value={year} onChange={(e) => pick(month, Number(e.target.value))}>
            {Array.from({ length: 8 }, (_, i) => fallback.year + 1 - i).map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </Field>
        {canWrite && <Button onClick={() => setGenerating(true)}><Play size={16} aria-hidden /> Generate for {label}</Button>}
        {canFull && <Button variant="secondary" loading={download.isPending && !download.variables} disabled={!sum || Object.values(sum.counts).every((n) => n === 0)} onClick={() => download.mutate(undefined)}><Download size={16} aria-hidden /> Export Excel</Button>}
      </div>
      {sum && <p className="text-xs" style={muted}>Attendance period: {fmtDay(sum.periodStart)} to {fmtDay(sum.periodEnd)}. {sum.activeWorkers} wage {sum.activeWorkers === 1 ? "worker is" : "workers are"} working now.</p>}
      {s && (
        <p className="text-xs" style={muted}>
          {approval
            ? `Approval is on: entries go to ${s.approver?.name ?? "the approver"}, and only they or the company owner approve them.`
            : "Approval is off: anybody who can change the register approves entries. Switch approval on in Settings."}
          {" "}Days count present as 1 and half day as 0.5{s.hoursRule ? `, or by hours worked (${s.fullDayHours} h a full day, ${s.halfDayHours} h a half day)` : ""}. Holidays, weekly offs and leave are not paid.
        </p>
      )}

      {summary.isError ? <LoadError error={summary.error} /> : sum && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {([
            ["Entries", String(Object.entries(sum.counts).filter(([k]) => k !== "cancelled").reduce((t, [, n]) => t + n, 0))],
            ["Days worked", sum.totals.daysWorked.toFixed(1)], ["Wages", money(sum.totals.grossAmount)], ["Paid", `${sum.counts.paid}`],
          ] as const).map(([k, v]) => (
            <div key={k} className="pr-panel p-4"><div className="text-xs" style={muted}>{k}</div><div className="text-xl font-semibold tabular-nums">{v}</div></div>
          ))}
        </div>
      )}
      {approval && canApprove && sum && sum.counts.pending_approval > 0 && (
        <div className="pr-alert pr-alert-info flex flex-wrap items-center justify-between gap-3 text-sm">
          <span>{sum.counts.pending_approval} {sum.counts.pending_approval === 1 ? "entry is" : "entries are"} waiting for your approval.</span>
          <Button size="sm" variant="secondary" onClick={() => { setStatus("pending_approval"); setPage(1); setSelected([]); }}>Show them</Button>
        </div>
      )}

      {canWrite && selected.length > 0 && (
        <div className="pr-panel flex flex-wrap items-center gap-2 p-3" role="toolbar" aria-label="Change the selected entries">
          <span className="mr-2 text-sm" style={muted}>{selected.length} selected</span>
          {ACTIONS.filter(allowed).map((a) => {
            const list = chosen.filter((r) => fits(a, r));
            return list.length ? <Button key={a} size="sm" variant={a === "cancel" ? "ghost" : "secondary"} onClick={() => ask(a, list)}>{VERB[a].title} ({list.length})</Button> : null;
          })}
          {canFull && <Button size="sm" variant="ghost" loading={download.isPending && !!download.variables} onClick={() => download.mutate(selected)}>Export selected</Button>}
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input type="search" aria-label="Search by name or employee ID" placeholder="Search by name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setSelected([]); }} />
        <select aria-label="Status" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setSelected([]); }}>
          <option value="">All statuses</option>
          {(Object.keys(WAGE_STATUS_LABEL) as WageStatus[]).map((k) => <option key={k} value={k}>{WAGE_STATUS_LABEL[k]}</option>)}
        </select>
      </div>

      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : rows.length === 0 ? (
        <EmptyState Icon={Wallet} title={`No wage entries for ${label}`} description={status || search ? "Nothing matches these filters." : canWrite ? "Add wage workers under Employees, then generate this month." : "HR has not generated this month yet."} />
      ) : (
        <>
          <Table head={["", "Worker", "Days", "Rate", "Wages", "Where the days came from", "Status", "Who", ""]}>
            {rows.map((r) => (
              <Row key={r.id}>
                <td className="px-3 py-3">
                  {canWrite && <input type="checkbox" aria-label={`Select ${r.user.name}`} checked={selected.includes(r.id)} onChange={() => setSelected((x) => (x.includes(r.id) ? x.filter((i) => i !== r.id) : [...x, r.id]))} />}
                </td>
                <td className="px-4 py-3">
                  <Link href={`/people/employees/${r.user.id}`} className="font-medium hover:underline">{r.user.name}</Link>
                  <div className="text-xs" style={muted}>{[r.user.employeeCode, r.user.location].filter(Boolean).join(" · ")}</div>
                </td>
                <td className="px-4 py-3 tabular-nums">{r.daysWorked}</td>
                <td className="px-4 py-3 tabular-nums">
                  {money(r.dailyRate)}
                  {r.user.currentRate !== null && r.user.currentRate !== r.dailyRate && r.status !== "paid" && <div className="text-xs" style={{ color: "var(--pr-warning-600)" }}>Now {money(r.user.currentRate)}: generate again</div>}
                </td>
                <td className="px-4 py-3 font-semibold tabular-nums">{money(r.grossAmount)}</td>
                <td className="px-4 py-3 text-xs" style={muted}>
                  {sourceText(r.sourceBreakdown) || "No days"}
                  {(r.sourceBreakdown.under_min_hours ?? 0) > 0 && <div style={{ color: "var(--pr-warning-600)" }}>{r.sourceBreakdown.under_min_hours} short {r.sourceBreakdown.under_min_hours === 1 ? "day" : "days"}</div>}
                </td>
                <td className="px-4 py-3">
                  <Badge tone={WAGE_STATUS_TONE[r.status]} withIcon>{WAGE_STATUS_LABEL[r.status]}</Badge>
                  {r.rejectionNote && r.status === "generated" && <div className="mt-1 max-w-48 text-xs" style={muted}>Sent back: {r.rejectionNote}</div>}
                </td>
                <td className="px-4 py-3 text-xs" style={muted}>
                  {r.submitted && <div>Sent by {r.submitted.name}</div>}
                  {r.approved && <div>Approved by {r.approved.name}</div>}
                  {r.paid && <div>Paid {fmtDay(r.paid.at)}</div>}
                  {!r.submitted && !r.approved && !r.paid && "—"}
                </td>
                <td className="space-x-1 whitespace-nowrap px-4 py-3 text-right">
                  {ACTIONS.filter((a) => allowed(a) && fits(a, r) && a !== "cancel").map((a) => (
                    <Button key={a} size="sm" variant={a === "approve" || a === "submit" || a === "pay" ? "secondary" : "ghost"} aria-label={`${VERB[a].title}: ${r.user.name}`} onClick={() => ask(a, [r])}>{VERB[a].title}</Button>
                  ))}
                </td>
              </Row>
            ))}
          </Table>
          {canWrite && (
            <label className="flex items-center gap-2 text-xs" style={muted}>
              <input type="checkbox" checked={rows.every((r) => selected.includes(r.id))} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} /> Select everybody on this page
            </label>
          )}
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={(p) => { setPage(p); setSelected([]); }} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}

      <details className="pr-panel p-4 text-sm">
        <summary className="cursor-pointer font-medium">How the wage register works</summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5" style={muted}>
          <li><strong>Generate:</strong> days are counted from attendance in the period and multiplied by each worker&apos;s daily rate. Entries waiting for approval, approved or paid are left alone, and listed.</li>
          <li><strong>Approve:</strong> with approval on, HR sends entries to the approver, and only the approver or the company owner approves them. With it off, HR approves them.</li>
          <li><strong>Pay:</strong> export the sheet, send the money, then mark paid. Paid entries cannot be changed.</li>
          <li><strong>Changes:</strong> correct the attendance or the rate, then generate again. An approved entry is reopened first, and is approved again afterwards.</li>
        </ol>
      </details>

      {pending && (
        <Modal open onClose={() => setPending(null)} title={pending.title} description={pending.body}>
          <div className="space-y-4">
            {pending.action === "reject" && (
              <Field label="Comments" htmlFor="wage-note" hint="Optional. Whoever sent them sees this.">
                <textarea id="wage-note" className="pr-input min-h-20" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
            )}
            <ActError error={act.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" data-modal-close>Back</Button>
              <Button variant={pending.action === "cancel" ? "destructive" : "primary"} loading={act.isPending} onClick={() => act.mutate(pending)}>{pending.confirm}</Button>
            </div>
          </div>
        </Modal>
      )}
      {generating && <GenerateModal month={month} year={year} onClose={() => { setGenerating(false); refresh(); }} />}
    </div>
  );
}

function ActError({ error }: { error: unknown }) {
  if (!error) return null;
  const changed = error instanceof ApiError ? (error.details as { entries?: Array<{ name: string }> } | undefined)?.entries : undefined;
  return (
    <div role="alert" className="pr-alert pr-alert-danger text-sm">
      <div>
        {errorText(error)}
        {changed?.length ? <div className="mt-1">{changed.slice(0, 10).map((p) => p.name).join(", ")}{changed.length > 10 ? ` and ${changed.length - 10} more` : ""}.</div> : null}
      </div>
    </div>
  );
}

const SKIPPED: Partial<Record<WageStatus, string>> = { pending_approval: "waiting for approval", approved: "approved", paid: "paid" };

function GenerateModal({ month, year, onClose }: { month: number; year: number; onClose: () => void }) {
  const [state, setState] = useState<{ result: Omit<GenerateResult, "next">; running: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    let total: Omit<GenerateResult, "next"> = { generated: 0, skipped: [], errors: [], periodStart: "", periodEnd: "" };
    setState({ result: total, running: true });
    let after: string | undefined;
    try {
      for (;;) {
        const r = await wages.generate({ month, year, after });
        total = { ...r, generated: total.generated + r.generated, skipped: [...total.skipped, ...r.skipped], errors: [...total.errors, ...r.errors] };
        setState({ result: total, running: !!r.next });
        if (!r.next) break;
        after = r.next;
      }
    } catch (e) {
      setState({ result: total, running: false });
      setError(`${errorText(e)} ${total.generated} entries were generated before this. Generate again to continue.`);
    }
  };
  const running = !!state?.running;
  const done = state && !running;
  return (
    <Modal open onClose={() => { if (!running) onClose(); }} title={`Generate wages for ${MONTHS[month - 1]} ${year}`} maxWidth={640}
      description="Every active wage worker. Days come from attendance in the period. Entries waiting for approval, approved or paid are not changed.">
      <div className="space-y-4 text-sm">
        {state && (
          <p role="status" className="font-medium">
            {running ? `Working… ${state.result.generated} generated so far.` : `${state.result.generated} ${state.result.generated === 1 ? "entry" : "entries"} generated.`}
          </p>
        )}
        {state && state.result.skipped.length > 0 && (
          <div className="pr-alert pr-alert-info">
            <div>
              Not changed, because they are already further on: {state.result.skipped.slice(0, 15).map((x) => `${x.name} (${SKIPPED[x.status] ?? x.status})`).join(", ")}
              {state.result.skipped.length > 15 ? ` and ${state.result.skipped.length - 15} more` : ""}. Reopen an approved entry to generate it again. Paid entries stay as they are.
            </div>
          </div>
        )}
        {state && state.result.errors.length > 0 && (
          <div role="alert" className="pr-alert pr-alert-danger"><div>{state.result.errors.map((e) => `${e.name}: ${e.message}`).join(" ")}</div></div>
        )}
        <FormError message={error} />
        <div className="flex justify-end gap-2">
          {done ? <Button onClick={onClose}>Done</Button> : (
            <>
              <Button variant="secondary" disabled={running} onClick={onClose}>Cancel</Button>
              <Button loading={running} onClick={() => void run()}>Generate</Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------------- settings */

function SettingsTab() {
  const q = useQuery({ queryKey: ["wages", "settings"], queryFn: wages.settings });
  if (q.isError) return <LoadError error={q.error} />;
  return q.data ? <SettingsForm key={JSON.stringify(q.data)} saved={q.data} /> : <Loading />;
}

function SettingsForm({ saved }: { saved: WageSettings }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const full = usePermStore((s) => s.can("hr_wage_register", "full"));
  const canSave = full && (me?.role === "admin" || me?.role === "super_admin");
  const start = {
    approval: saved.approval, approverId: saved.approver?.id ?? "", hoursRule: saved.hoursRule,
    fullDayHours: saved.fullDayHours, halfDayHours: saved.halfDayHours, belowHalfIsHalf: saved.belowHalfIsHalf,
  };
  const [form, setForm] = useState(start);
  const [search, setSearch] = useState("");
  const people = useQuery({ queryKey: ["wages", "approver-search", search], enabled: canSave, queryFn: () => hr.list({ q: search || undefined, status: "active", type: "staff", pageSize: 20 }) });
  const options = [
    ...(saved.approver && !people.data?.items.some((p) => p.id === saved.approver!.id) ? [{ id: saved.approver.id, label: `${saved.approver.name}${saved.approver.active ? "" : " (not available)"}` }] : []),
    ...(people.data?.items ?? []).map((p) => ({ id: p.id, label: `${p.name} (${p.employeeCode})` })),
  ];
  const save = useMutation({
    mutationFn: () => wages.saveSettings({ ...form, approverId: form.approverId || null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["wages"] }); toast({ title: "Wage settings saved", tone: "success" }); },
  });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="max-w-3xl space-y-5">
      {!canSave && <div className="pr-alert pr-alert-info text-sm">Only a company admin with full wage register access can change these.</div>}
      <fieldset disabled={!canSave} className="space-y-5">
        <section className="pr-panel space-y-4 p-5" aria-label="Approval">
          <h2 className="text-base font-semibold">Approval</h2>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={form.approval} onChange={(e) => set("approval", e.target.checked)} />
            <span><span className="font-medium">Wages need approval</span><span className="block text-xs" style={muted}>HR sends entries to the approver. Only the approver or the company owner can then approve them, and nobody can skip the step.</span></span>
          </label>
          {form.approval && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Find a person" htmlFor="wageApproverSearch">
                <input id="wageApproverSearch" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} />
              </Field>
              <Field label="Approver" htmlFor="wageApproverId" required hint="They need an HR role that can change the wage register.">
                <select id="wageApproverId" className="pr-select" value={form.approverId} onChange={(e) => set("approverId", e.target.value)}>
                  <option value="">Choose…</option>
                  {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </Field>
            </div>
          )}
          {saved.approver && !saved.approver.active && <div className="pr-alert pr-alert-warning text-sm">{saved.approver.name} can no longer sign in. Choose somebody else.</div>}
        </section>
        <section className="pr-panel space-y-4 p-5" aria-label="Counting days">
          <h2 className="text-base font-semibold">Counting days</h2>
          <p className="text-sm" style={muted}>Without this, present counts as 1 day and half day as 0.5, as in HRMS. The period follows the pay cycle in Payroll settings.</p>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={form.hoursRule} onChange={(e) => set("hoursRule", e.target.checked)} />
            <span><span className="font-medium">Count by hours worked</span><span className="block text-xs" style={muted}>Each present or half day is counted from its hours. A day without check-in and check-out counts by its status.</span></span>
          </label>
          {form.hoursRule && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Full day from (hours)" htmlFor="fullDayHours">
                <input id="fullDayHours" type="number" min={0.5} max={24} step="0.25" className="pr-input" value={form.fullDayHours} onChange={(e) => set("fullDayHours", Number(e.target.value))} />
              </Field>
              <Field label="Half day from (hours)" htmlFor="halfDayHours">
                <input id="halfDayHours" type="number" min={0.25} max={24} step="0.25" className="pr-input" value={form.halfDayHours} onChange={(e) => set("halfDayHours", Number(e.target.value))} />
              </Field>
              <Field label="Less than that" htmlFor="belowHalf">
                <select id="belowHalf" className="pr-select" value={String(form.belowHalfIsHalf)} onChange={(e) => set("belowHalfIsHalf", e.target.value === "true")}>
                  <option value="false">Not counted</option>
                  <option value="true">Counted as half a day</option>
                </select>
              </Field>
            </div>
          )}
          <p className="text-xs" style={muted}>Entries already generated keep their days. Generate again to use new settings.</p>
        </section>
      </fieldset>
      <FormError message={save.isError ? errorText(save.error) : null} />
      {canSave && <Button type="submit" loading={save.isPending} disabled={JSON.stringify(form) === JSON.stringify(start)}>Save settings</Button>}
    </form>
  );
}
