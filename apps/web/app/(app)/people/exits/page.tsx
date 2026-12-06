"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DoorOpen, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PersonPicker } from "@/components/people/offer";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import {
  CLEARANCES, EXIT_STATUS_LABEL, EXIT_TONE, EXIT_TYPE_LABEL, FNF_LABEL, clearancesDone, exits,
  type ClearanceKey, type Exit, type ExitStatus, type ExitType, type FnfStatus,
} from "@/lib/lifecycle";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const STATUSES = Object.keys(EXIT_STATUS_LABEL) as ExitStatus[];
const TYPES = Object.keys(EXIT_TYPE_LABEL) as ExitType[];
const today = () => new Date().toLocaleDateString("en-CA");

export default function ExitsPage() {
  return <ModuleGuard module="hr_offboarding"><Body /></ModuleGuard>;
}

function Body() {
  const qc = useQueryClient();
  const companyHr = useCompanyHr("hr_offboarding");
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_offboarding", "write"), canFull = can("hr_offboarding", "full");
  const [status, setStatus] = useState("");
  const [exitType, setExitType] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const list = useQuery({
    queryKey: ["exits", status, exitType, search, page], enabled: companyHr,
    queryFn: () => exits.list({ status: status || undefined, exitType: exitType || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  if (!companyHr) return <EmptyState Icon={DoorOpen} title="Company admins and HR only" description="Ask your company admin for an exits role." />;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["exits"] });
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Exits" description="Resignations and other exits: clearances, assets, settlement and the exit interview. Completing an exit ends the employment." />
      {list.data && (
        <ul className="grid gap-3 sm:grid-cols-4" aria-label="Exits by status">
          {STATUSES.map((s) => <li key={s} className="pr-panel p-3"><div className="text-xs" style={muted}>{EXIT_STATUS_LABEL[s]}</div><div className="text-xl font-semibold tabular-nums">{list.data.byStatus[s]}</div></li>)}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Status" className="pr-select max-w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{EXIT_STATUS_LABEL[s]}</option>)}
        </select>
        <select aria-label="Exit type" className="pr-select max-w-48" value={exitType} onChange={(e) => { setExitType(e.target.value); setPage(1); }}>
          <option value="">All types</option>
          {TYPES.map((t) => <option key={t} value={t}>{EXIT_TYPE_LABEL[t]}</option>)}
        </select>
        <input type="search" aria-label="Search exits" placeholder="Name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button variant="secondary" onClick={() => setStarting(true)}><Plus size={16} aria-hidden /> Start an exit</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={DoorOpen} title="No exits" description={status || exitType || search ? "Nothing matches these filters." : "When somebody resigns, start their exit here."} />
      ) : (
        <>
          <Table head={["Employee", "Type", "Last working day", "Clearances", "Settlement", "Status", ""]}>
            {list.data.items.map((r) => (
              <Row key={r.id}>
                <td className="px-4 py-3"><div className="font-medium">{r.employee.name}</div><div className="text-xs" style={muted}>{[r.employee.employeeCode, r.employee.designation, r.employee.department].filter(Boolean).join(" · ")}</div></td>
                <td className="px-4 py-3">{EXIT_TYPE_LABEL[r.exitType]}</td>
                <td className="px-4 py-3 tabular-nums">{r.lastWorkingDate ? fmtDay(r.lastWorkingDate) : "—"}</td>
                <td className="px-4 py-3 tabular-nums">{clearancesDone(r)} of {CLEARANCES.length}</td>
                <td className="px-4 py-3">{FNF_LABEL[r.fnfStatus]}{r.fnfAmount !== null ? ` · ₹${r.fnfAmount.toLocaleString("en-IN")}` : ""}</td>
                <td className="px-4 py-3"><Badge tone={EXIT_TONE[r.status]} withIcon>{EXIT_STATUS_LABEL[r.status]}</Badge></td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Open ${r.employee.name}'s exit`} onClick={() => setOpen(r.id)}>Open</Button></td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {starting && <StartModal onClose={(id) => { setStarting(false); refresh(); if (id) setOpen(id); }} />}
      {open && <ExitModal id={open} canWrite={canWrite} canFull={canFull} onClose={() => { setOpen(null); refresh(); }} />}
    </div>
  );
}

function StartModal({ onClose }: { onClose: (id?: string) => void }) {
  const [f, setF] = useState({ userId: "", exitType: "resignation" as ExitType, resignationDate: today(), lastWorkingDate: "", noticePeriodDays: "30", reason: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => exits.start({
      userId: f.userId, exitType: f.exitType, resignationDate: f.resignationDate || null, lastWorkingDate: f.lastWorkingDate || null,
      noticePeriodDays: Number(f.noticePeriodDays || 0), reason: f.reason,
    }),
    onSuccess: ({ offboarding: r }) => onClose(r.id),
  });
  return (
    <Modal open onClose={() => onClose()} title="Start an exit" maxWidth={640} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <PersonPicker module="hr-offboarding" id="exit-user" label="Employee" value={f.userId} onChange={(v) => setF((x) => ({ ...x, userId: v }))} empty="Choose somebody" employed hint="Their manager gets an in-app message" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Exit type" htmlFor="exit-type" required>
            <select id="exit-type" className="pr-select" value={f.exitType} onChange={set("exitType")}>{TYPES.map((t) => <option key={t} value={t}>{EXIT_TYPE_LABEL[t]}</option>)}</select>
          </Field>
          <Field label="Notice period (days)" htmlFor="exit-notice"><input id="exit-notice" type="number" min={0} max={365} className="pr-input" value={f.noticePeriodDays} onChange={set("noticePeriodDays")} /></Field>
          <Field label={f.exitType === "resignation" ? "Resigned on" : "Notice given on"} htmlFor="exit-resigned"><input id="exit-resigned" type="date" className="pr-input" value={f.resignationDate} onChange={set("resignationDate")} /></Field>
          <Field label="Last working day" htmlFor="exit-lwd"><input id="exit-lwd" type="date" min={f.resignationDate || undefined} className="pr-input" value={f.lastWorkingDate} onChange={set("lastWorkingDate")} /></Field>
        </div>
        <Field label="Reason" htmlFor="exit-reason"><textarea id="exit-reason" className="pr-input min-h-16" maxLength={5000} value={f.reason} onChange={set("reason")} /></Field>
        <p className="text-xs" style={muted}>Nothing changes for the employee until the exit is completed.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!f.userId}>Start exit</Button>
        </div>
      </form>
    </Modal>
  );
}

function ExitModal({ id, canWrite, canFull, onClose }: { id: string; canWrite: boolean; canFull: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["exits", "one", id], queryFn: () => exits.get(id) });
  const r = q.data?.offboarding;
  return (
    <Modal open onClose={onClose} title={r ? `${r.employee.name} · ${EXIT_TYPE_LABEL[r.exitType]}` : "Exit"} maxWidth={820}>
      {q.isError ? <LoadError error={q.error} /> : !r ? <Loading /> : (
        <ExitDetail key={`${r.id}:${r.status}`} r={r} canWrite={canWrite && (r.status === "initiated" || r.status === "in_progress")} canFull={canFull} />
      )}
    </Modal>
  );
}

function ExitDetail({ r, canWrite, canFull }: { r: Exit; canWrite: boolean; canFull: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const done = (msg: string) => { toast({ title: msg, tone: "success" }); void qc.invalidateQueries({ queryKey: ["exits"] }); };
  const [f, setF] = useState({
    resignationDate: r.resignationDate ?? "", lastWorkingDate: r.lastWorkingDate ?? "", noticePeriodDays: String(r.noticePeriodDays), noticePeriodWaived: r.noticePeriodWaived,
    reason: r.reason ?? "", fnfStatus: r.fnfStatus, fnfAmount: r.fnfAmount === null ? "" : String(r.fnfAmount),
    experienceLetterSent: r.experienceLetterSent, relievingDate: r.relievingDate ?? "",
  });
  const [clear, setClear] = useState<Record<ClearanceKey, boolean>>(Object.fromEntries(CLEARANCES.map(([k]) => [k, r[k]])) as Record<ClearanceKey, boolean>);
  const [assets, setAssets] = useState(r.assetsReturned);
  const [asset, setAsset] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => exits.update(r.id, {
      resignationDate: f.resignationDate || null, lastWorkingDate: f.lastWorkingDate || null, noticePeriodDays: Number(f.noticePeriodDays || 0),
      noticePeriodWaived: f.noticePeriodWaived, reason: f.reason, ...clear, assetsReturned: assets,
      fnfStatus: f.fnfStatus, fnfAmount: f.fnfAmount === "" ? null : Number(f.fnfAmount), experienceLetterSent: f.experienceLetterSent, relievingDate: f.relievingDate || null,
    }),
    onSuccess: () => done("Exit saved"),
  });
  const complete = useMutation({
    mutationFn: () => exits.complete(r.id),
    onSuccess: ({ employment }) => done(employment.unchanged ? "Exit completed" : `Exit completed: ${r.employee.name} is now ${employment.to}${employment.movedReports ? `, ${employment.movedReports} report(s) moved` : ""}`),
  });
  const cancel = useMutation({ mutationFn: () => exits.cancel(r.id), onSuccess: () => done("Exit cancelled") });
  const addAsset = () => { if (asset.trim()) { setAssets((a) => [...a, asset.trim()]); setAsset(""); } };
  const allClear = CLEARANCES.every(([k]) => clear[k]);
  const live = r.status === "initiated" || r.status === "in_progress";
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={EXIT_TONE[r.status]} withIcon>{EXIT_STATUS_LABEL[r.status]}</Badge>
        <span style={muted}>{[r.employee.employeeCode, r.employee.designation, r.employee.department, r.employee.manager ? `reports to ${r.employee.manager.name}` : null].filter(Boolean).join(" · ")}</span>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-5">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <fieldset disabled={!canWrite} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Resigned on" htmlFor="ex-resigned"><input id="ex-resigned" type="date" className="pr-input" value={f.resignationDate} onChange={set("resignationDate")} /></Field>
            <Field label="Last working day" htmlFor="ex-lwd" hint="Needed to complete"><input id="ex-lwd" type="date" min={f.resignationDate || undefined} className="pr-input" value={f.lastWorkingDate} onChange={set("lastWorkingDate")} /></Field>
            <Field label="Notice (days)" htmlFor="ex-notice"><input id="ex-notice" type="number" min={0} max={365} className="pr-input" value={f.noticePeriodDays} onChange={set("noticePeriodDays")} /></Field>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.noticePeriodWaived} onChange={(e) => setF((x) => ({ ...x, noticePeriodWaived: e.target.checked }))} /> Notice waived</label>
          </div>
          <Field label="Reason" htmlFor="ex-reason"><textarea id="ex-reason" className="pr-input min-h-14" maxLength={5000} value={f.reason} onChange={set("reason")} /></Field>
          <section>
            <h3 className="mb-2 text-sm font-semibold">Clearances <span className="font-normal" style={muted}>({CLEARANCES.filter(([k]) => clear[k]).length} of {CLEARANCES.length}, all needed to complete)</span></h3>
            <div className="flex flex-wrap gap-4">
              {CLEARANCES.map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={clear[k]} onChange={(e) => setClear((c) => ({ ...c, [k]: e.target.checked }))} /> {label}</label>
              ))}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">Assets returned</h3>
            {assets.length === 0 ? <p className="text-sm" style={muted}>None recorded.</p> : (
              <ul className="flex flex-wrap gap-2">
                {assets.map((a, i) => (
                  <li key={`${a}-${i}`} className="pr-panel flex items-center gap-2 px-2 py-1 text-sm">{a}
                    {canWrite && <button type="button" className="text-xs underline" aria-label={`Remove ${a}`} onClick={() => setAssets((l) => l.filter((_, j) => j !== i))}>remove</button>}
                  </li>
                ))}
              </ul>
            )}
            {canWrite && (
              <div className="mt-2 flex gap-2">
                <input aria-label="Asset returned" className="pr-input max-w-sm" maxLength={200} placeholder="Laptop, ID card, SIM…" value={asset} onChange={(e) => setAsset(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addAsset(); } }} />
                <Button type="button" size="sm" variant="secondary" disabled={!asset.trim()} onClick={addAsset}>Add</Button>
              </div>
            )}
          </section>
          <section className="grid gap-4 sm:grid-cols-3">
            <Field label="Full and final" htmlFor="ex-fnf">
              <select id="ex-fnf" className="pr-select" value={f.fnfStatus} onChange={(e) => setF((x) => ({ ...x, fnfStatus: e.target.value as FnfStatus }))}>
                {(Object.keys(FNF_LABEL) as FnfStatus[]).map((s) => <option key={s} value={s}>{FNF_LABEL[s]}</option>)}
              </select>
            </Field>
            <Field label="Settlement amount (₹)" htmlFor="ex-fnf-amount" hint="Recorded, not worked out"><input id="ex-fnf-amount" type="number" min={0} step="0.01" className="pr-input" value={f.fnfAmount} onChange={set("fnfAmount")} /></Field>
            <Field label="Relieving letter day" htmlFor="ex-relieving"><input id="ex-relieving" type="date" className="pr-input" value={f.relievingDate} onChange={set("relievingDate")} /></Field>
          </section>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.experienceLetterSent} onChange={(e) => setF((x) => ({ ...x, experienceLetterSent: e.target.checked }))} /> Experience letter sent{r.experienceLetterDate ? ` (${fmtDay(r.experienceLetterDate)})` : ""}</label>
        </fieldset>
        {canWrite && <div className="flex justify-end"><Button type="submit" loading={save.isPending}>Save</Button></div>}
      </form>
      <InterviewSection r={r} canWrite={canWrite} onSaved={() => done("Exit interview saved")} />
      {live && canFull && (
        <div className="space-y-3 border-t pt-4" style={{ borderColor: "var(--pr-border)" }}>
        <FormError message={complete.isError ? errorText(complete.error) : cancel.isError ? errorText(cancel.error) : null} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" loading={cancel.isPending} onClick={() => { if (window.confirm(`Cancel ${r.employee.name}'s exit? Nothing changes for them.`)) cancel.mutate(); }}>Cancel exit</Button>
          <div className="text-right">
            <Button loading={complete.isPending} disabled={!allClear || !r.lastWorkingDate}
              onClick={() => { if (window.confirm(`Complete ${r.employee.name}'s exit? Their sign-in stops, their team moves to the next manager up, and they are marked ${r.exitType === "termination" ? "terminated" : "inactive"} from ${fmtDay(r.lastWorkingDate)}.`)) complete.mutate(); }}>
              Complete exit
            </Button>
            {(!allClear || !r.lastWorkingDate) && <p className="mt-1 text-xs" style={muted}>Save all five clearances and the last working day first.</p>}
          </div>
        </div>
        </div>
      )}
    </div>
  );
}

function InterviewSection({ r, canWrite, onSaved }: { r: Exit; canWrite: boolean; onSaved: () => void }) {
  const x = r.exitInterview;
  const [f, setF] = useState({
    interviewerId: x?.interviewer?.id ?? "", interviewDate: x?.interviewDate ?? "", overallRating: x?.overallRating ? String(x.overallRating) : "",
    reasonForLeaving: x?.reasonForLeaving ?? "", feedback: x?.feedback ?? "", wouldRejoin: x?.wouldRejoin === null || x?.wouldRejoin === undefined ? "" : x.wouldRejoin ? "yes" : "no", suggestions: x?.suggestions ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => exits.interview(r.id, {
      interviewerId: f.interviewerId || null, interviewDate: f.interviewDate || null, overallRating: f.overallRating ? Number(f.overallRating) : null,
      reasonForLeaving: f.reasonForLeaving, feedback: f.feedback, wouldRejoin: f.wouldRejoin === "" ? null : f.wouldRejoin === "yes", suggestions: f.suggestions,
    }),
    onSuccess: onSaved,
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4 border-t pt-4" style={{ borderColor: "var(--pr-border)" }}>
      <h3 className="text-sm font-semibold">Exit interview {r.exitInterviewDone && <Badge tone="success">Done</Badge>}</h3>
      <FormError message={save.isError ? errorText(save.error) : null} />
      <fieldset disabled={!canWrite} className="space-y-4">
        <PersonPicker module="hr-offboarding" id="exi-interviewer" label="Interviewer" value={f.interviewerId} onChange={(v) => setF((p) => ({ ...p, interviewerId: v }))} empty="Nobody chosen"
          initial={x?.interviewer ? { ...x.interviewer, designation: null, employeeCode: null } : null} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Held on" htmlFor="exi-date"><input id="exi-date" type="date" className="pr-input" value={f.interviewDate} onChange={set("interviewDate")} /></Field>
          <Field label="Overall rating" htmlFor="exi-rating">
            <select id="exi-rating" className="pr-select" value={f.overallRating} onChange={set("overallRating")}>
              <option value="">Not rated</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} of 5</option>)}
            </select>
          </Field>
          <Field label="Would rejoin" htmlFor="exi-rejoin">
            <select id="exi-rejoin" className="pr-select" value={f.wouldRejoin} onChange={set("wouldRejoin")}><option value="">Not asked</option><option value="yes">Yes</option><option value="no">No</option></select>
          </Field>
        </div>
        <Field label="Reason for leaving" htmlFor="exi-reason"><textarea id="exi-reason" className="pr-input min-h-14" maxLength={5000} value={f.reasonForLeaving} onChange={set("reasonForLeaving")} /></Field>
        <Field label="Feedback" htmlFor="exi-feedback"><textarea id="exi-feedback" className="pr-input min-h-14" maxLength={5000} value={f.feedback} onChange={set("feedback")} /></Field>
        <Field label="Suggestions" htmlFor="exi-suggestions"><textarea id="exi-suggestions" className="pr-input min-h-14" maxLength={5000} value={f.suggestions} onChange={set("suggestions")} /></Field>
      </fieldset>
      {canWrite && <div className="flex justify-end"><Button type="submit" variant="secondary" loading={save.isPending}>Save interview</Button></div>}
    </form>
  );
}
