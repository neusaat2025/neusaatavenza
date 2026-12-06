"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, UserPlus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PersonPicker } from "@/components/people/offer";
import { LoadError, Loading, muted } from "@/components/people/leave";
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
  ONBOARDING_STATUS_LABEL, ONBOARDING_TONE, STAGES, STAGE_LABEL, lifecycleOptions, nextStage, onboarding,
  type Onboarding, type OnboardingStage, type OnboardingStatus,
} from "@/lib/lifecycle";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const STATUSES = Object.keys(ONBOARDING_STATUS_LABEL) as OnboardingStatus[];

export default function OnboardingPage() {
  return <ModuleGuard module="hr_onboarding"><Body /></ModuleGuard>;
}

function Body() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const companyHr = useCompanyHr("hr_onboarding");
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_onboarding", "write"), canFull = can("hr_onboarding", "full");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: ["onboarding", status, search, page], enabled: companyHr,
    queryFn: () => onboarding.list({ status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const advance = useMutation({
    mutationFn: (r: Onboarding) => onboarding.advance(r.id),
    onSuccess: ({ onboarding: r }) => toast({ title: r.status === "completed" ? `${r.candidateName}: onboarding complete` : `${r.candidateName}: ${STAGE_LABEL[r.stage]}`, tone: "success" }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["onboarding"] }),
  });
  if (!companyHr) return <EmptyState Icon={UserPlus} title="Company admins and HR only" description="Ask your company admin for an onboarding role." />;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["onboarding"] });
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Onboarding" description="New joiners from offer to their first days. An accepted offer starts here on its own." />
      {list.data && (
        <ul className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Joiners in progress by stage">
          {STAGES.slice(0, 5).map((s) => (
            <li key={s} className="pr-panel p-3"><div className="text-xs" style={muted}>{STAGE_LABEL[s]}</div><div className="text-xl font-semibold tabular-nums">{list.data.openByStage[s]}</div></li>
          ))}
          <li className="pr-panel p-3"><div className="text-xs" style={muted}>Completed</div><div className="text-xl font-semibold tabular-nums">{list.data.byStatus.completed}</div></li>
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All</option>
          {STATUSES.map((s) => <option key={s} value={s}>{ONBOARDING_STATUS_LABEL[s]}</option>)}
        </select>
        <input type="search" aria-label="Search joiners" placeholder="Name, email or position" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button variant="secondary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add a joiner</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={UserPlus} title="No joiners" description={status || search ? "Nothing matches these filters." : "When an offer is accepted, the joiner shows here."} />
      ) : (
        <>
          <ul className="space-y-3">
            {list.data.items.map((r) => {
              const next = nextStage(r.stage);
              const live = r.status === "pending" || r.status === "in_progress";
              return (
                <li key={r.id} className="pr-panel space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold">{r.candidateName}</div>
                      <div className="text-xs" style={muted}>{[r.position, r.department?.name, r.expectedJoining ? `joining ${fmtDay(r.expectedJoining)}` : null].filter(Boolean).join(" · ")}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={ONBOARDING_TONE[r.status]} withIcon>{ONBOARDING_STATUS_LABEL[r.status]}</Badge>
                      <Button size="sm" variant="secondary" aria-label={`Open ${r.candidateName}`} onClick={() => setOpen(r.id)}>Open</Button>
                      {canWrite && live && next && (
                        <Button size="sm" loading={advance.isPending && advance.variables?.id === r.id} onClick={() => advance.mutate(r)}>
                          {next === "complete" ? "Complete" : `Move to ${STAGE_LABEL[next]}`}
                        </Button>
                      )}
                    </div>
                  </div>
                  <StageBar stage={r.stage} cancelled={r.status === "cancelled"} />
                </li>
              );
            })}
          </ul>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {adding && <AddModal onClose={() => { setAdding(false); refresh(); }} />}
      {open && <DetailModal id={open} canWrite={canWrite} canFull={canFull} onClose={() => { setOpen(null); refresh(); }} />}
    </div>
  );
}

/** HRMS's stage strip: done, current, to come. */
function StageBar({ stage, cancelled }: { stage: OnboardingStage; cancelled: boolean }) {
  const at = STAGES.indexOf(stage);
  return (
    <ol className="grid grid-cols-6 gap-1" aria-label={`Stage: ${STAGE_LABEL[stage]}${cancelled ? " (cancelled)" : ""}`}>
      {STAGES.map((s, i) => {
        const done = i < at || (i === at && s === "complete");
        const current = i === at && s !== "complete";
        return (
          <li key={s} className="text-center text-[11px]" aria-current={current ? "step" : undefined}>
            <div className="mb-1 h-1.5 rounded-full" style={{ background: cancelled ? "var(--pr-border)" : done ? "var(--pr-success-500)" : current ? "var(--pr-brand-500)" : "var(--pr-border)" }} />
            <span style={current ? { fontWeight: 600 } : muted}>{STAGE_LABEL[s]}</span>
          </li>
        );
      })}
    </ol>
  );
}

function AddModal({ onClose }: { onClose: () => void }) {
  const options = useQuery({ queryKey: ["lifecycle-options", "hr-onboarding", "", false], queryFn: () => lifecycleOptions("hr-onboarding") });
  const [f, setF] = useState({ candidateName: "", candidateEmail: "", position: "", departmentId: "", expectedJoining: "", buddyId: "", notes: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => onboarding.create({
      candidateName: f.candidateName.trim(), candidateEmail: f.candidateEmail.trim(), position: f.position.trim(), departmentId: f.departmentId || null,
      expectedJoining: f.expectedJoining || null, buddyId: f.buddyId || null, notes: f.notes,
    }),
    onSuccess: onClose,
  });
  return (
    <Modal open onClose={onClose} title="Add a joiner" maxWidth={640} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <p className="text-xs" style={muted}>For somebody hired without an offer recorded here. Accepted offers start onboarding on their own.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="onb-name" required><input id="onb-name" required maxLength={200} className="pr-input" value={f.candidateName} onChange={set("candidateName")} /></Field>
          <Field label="Email" htmlFor="onb-email" required><input id="onb-email" type="email" required maxLength={255} className="pr-input" value={f.candidateEmail} onChange={set("candidateEmail")} /></Field>
          <Field label="Position" htmlFor="onb-position" required><input id="onb-position" required maxLength={200} className="pr-input" value={f.position} onChange={set("position")} /></Field>
          <Field label="Department" htmlFor="onb-dept">
            <select id="onb-dept" className="pr-select" value={f.departmentId} onChange={set("departmentId")}>
              <option value="">None</option>
              {(options.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Expected joining" htmlFor="onb-expected"><input id="onb-expected" type="date" className="pr-input" value={f.expectedJoining} onChange={set("expectedJoining")} /></Field>
        </div>
        <PersonPicker module="hr-onboarding" id="onb-buddy" label="Buddy" value={f.buddyId} onChange={(v) => setF((x) => ({ ...x, buddyId: v }))} empty="None yet" hint="Gets an in-app message" />
        <Field label="Notes" htmlFor="onb-notes"><textarea id="onb-notes" className="pr-input min-h-16" maxLength={5000} value={f.notes} onChange={set("notes")} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Add joiner</Button>
        </div>
      </form>
    </Modal>
  );
}

function DetailModal({ id, canWrite, canFull, onClose }: { id: string; canWrite: boolean; canFull: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["onboarding", "one", id], queryFn: () => onboarding.get(id) });
  const r = q.data?.onboarding;
  return (
    <Modal open onClose={onClose} title={r ? `${r.candidateName} · ${r.position}` : "Joiner"} maxWidth={760}>
      {q.isError ? <LoadError error={q.error} /> : !r ? <Loading /> : (
        <DetailForm key={r.id + r.stage + r.status} r={r} canWrite={canWrite && (r.status === "pending" || r.status === "in_progress")} canFull={canFull}
          onSaved={(msg) => { toast({ title: msg, tone: "success" }); void qc.invalidateQueries({ queryKey: ["onboarding"] }); }} />
      )}
    </Modal>
  );
}

function DetailForm({ r, canWrite, canFull, onSaved }: { r: Onboarding; canWrite: boolean; canFull: boolean; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({
    expectedJoining: r.expectedJoining ?? "", actualJoining: r.actualJoining ?? "", startDate: r.startDate ?? "", notes: r.notes ?? "",
    buddyId: r.buddy?.id ?? "", userId: r.employee?.id ?? "",
  });
  const [checklist, setChecklist] = useState(r.checklist);
  const [newItem, setNewItem] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => onboarding.update(r.id, {
      expectedJoining: f.expectedJoining || null, actualJoining: f.actualJoining || null, startDate: f.startDate || null, notes: f.notes,
      buddyId: f.buddyId || null, userId: f.userId || null, checklist,
    }),
    onSuccess: () => onSaved("Saved"),
  });
  const cancel = useMutation({ mutationFn: () => onboarding.cancel(r.id), onSuccess: () => onSaved("Onboarding cancelled") });
  const next = nextStage(r.stage);
  return (
    <div className="space-y-5">
      <StageBar stage={r.stage} cancelled={r.status === "cancelled"} />
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div><dt className="text-xs" style={muted}>Email</dt><dd>{r.candidateEmail}</dd></div>
        <div><dt className="text-xs" style={muted}>Department</dt><dd>{r.department?.name ?? "—"}</dd></div>
        <div><dt className="text-xs" style={muted}>From offer</dt><dd>{r.offer ? `₹${r.offer.offeredCtc.toLocaleString("en-IN")} a year` : "—"}</dd></div>
      </dl>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : cancel.isError ? errorText(cancel.error) : null} />
        <fieldset disabled={!canWrite} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Expected joining" htmlFor="det-expected"><input id="det-expected" type="date" className="pr-input" value={f.expectedJoining} onChange={set("expectedJoining")} /></Field>
            <Field label="Joined on" htmlFor="det-actual" hint="Needed to complete"><input id="det-actual" type="date" className="pr-input" value={f.actualJoining} onChange={set("actualJoining")} /></Field>
            <Field label="Onboarding starts" htmlFor="det-start"><input id="det-start" type="date" className="pr-input" value={f.startDate} onChange={set("startDate")} /></Field>
          </div>
          <PersonPicker module="hr-onboarding" id="det-employee" label="Employee record" value={f.userId} onChange={(v) => setF((x) => ({ ...x, userId: v }))} empty="Not linked yet"
            hint="Add them in Employees first. Needed to complete." initial={r.employee ? { ...r.employee, designation: null } : null} />
          <PersonPicker module="hr-onboarding" id="det-buddy" label="Buddy" value={f.buddyId} onChange={(v) => setF((x) => ({ ...x, buddyId: v }))} empty="None"
            hint="Gets an in-app message" initial={r.buddy ? { ...r.buddy, designation: null, employeeCode: null } : null} />
          <section>
            <h3 className="mb-2 text-sm font-semibold">Checklist</h3>
            {checklist.length === 0 && <p className="text-sm" style={muted}>No items yet.</p>}
            <ul className="space-y-1">
              {checklist.map((c, i) => (
                <li key={`${c.item}-${i}`} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" id={`chk-${i}`} checked={c.done} onChange={(e) => setChecklist((l) => l.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)))} />
                  <label htmlFor={`chk-${i}`} className={c.done ? "line-through" : ""}>{c.item}</label>
                  {canWrite && <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${c.item}`} onClick={() => setChecklist((l) => l.filter((_, j) => j !== i))}>Remove</Button>}
                </li>
              ))}
            </ul>
            {canWrite && (
              <div className="mt-2 flex gap-2">
                <input aria-label="New checklist item" className="pr-input max-w-sm" maxLength={200} placeholder="Laptop, ID card, PF form…" value={newItem} onChange={(e) => setNewItem(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (newItem.trim()) { setChecklist((l) => [...l, { item: newItem.trim(), done: false }]); setNewItem(""); } } }} />
                <Button type="button" size="sm" variant="secondary" disabled={!newItem.trim()} onClick={() => { setChecklist((l) => [...l, { item: newItem.trim(), done: false }]); setNewItem(""); }}><Check size={14} aria-hidden /> Add</Button>
              </div>
            )}
          </section>
          <Field label="Notes" htmlFor="det-notes"><textarea id="det-notes" className="pr-input min-h-16" maxLength={5000} value={f.notes} onChange={set("notes")} /></Field>
        </fieldset>
        <div className="flex flex-wrap justify-between gap-2">
          <span>{canFull && canWrite && <Button type="button" variant="ghost" loading={cancel.isPending} onClick={() => { if (window.confirm(`Cancel ${r.candidateName}'s onboarding?`)) cancel.mutate(); }}>Cancel onboarding</Button>}</span>
          {canWrite && <Button type="submit" loading={save.isPending}>Save</Button>}
        </div>
        {canWrite && next === "complete" && (!r.employee || !r.actualJoining) && (
          <p className="text-xs" style={{ color: "var(--pr-warning-600)" }}>To complete: link their employee record and enter the day they joined, then save.</p>
        )}
      </form>
    </div>
  );
}
