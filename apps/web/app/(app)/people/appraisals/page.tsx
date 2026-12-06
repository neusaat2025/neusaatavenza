"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Award, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Comments, GoalTable, RatingSelect, Ratings, StatusBadge, Steps, deadlines } from "@/components/people/appraisal";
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
import { errorText, fmtDay, hr } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { APPRAISAL_LABEL, APPRAISAL_STEPS, appraisals, type AppraisalStatus, type Cycle, type Review } from "@/lib/appraisals";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const TABS = [{ id: "reviews", label: "Reviews" }, { id: "cycles", label: "Cycles" }];

export default function AppraisalsPage() {
  return <ModuleGuard module="hr_appraisals"><Body /></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_appraisals");
  const [tab, setTab] = useState("reviews");
  if (!companyHr) return <EmptyState Icon={Award} title="Company admins and HR only" description="Your own review is in My Appraisal." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Appraisals" description="Appraisal cycles and everybody's reviews: self review, manager review, HR review." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Appraisal sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>{tab === "cycles" ? <Cycles /> : <Reviews />}</div>
    </div>
  );
}

/* ----------------------------------------------------------------- cycles */

function Cycles() {
  const qc = useQueryClient();
  const canWrite = usePermStore((s) => s.can("hr_appraisals", "write"));
  const q = useQuery({ queryKey: ["appraisals", "cycles"], queryFn: appraisals.cycles });
  const [editing, setEditing] = useState<Cycle | "new" | null>(null);
  const toggle = useMutation({ mutationFn: (c: Cycle) => appraisals.saveCycle(c.id, { isActive: !c.isActive }), onSettled: () => void qc.invalidateQueries({ queryKey: ["appraisals"] }) });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <div className="space-y-4">
      {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> New cycle</Button>}
      {q.data.items.length === 0 ? <EmptyState Icon={Award} title="No appraisal cycles yet" description="Create a cycle, then start reviews in it." /> : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {q.data.items.map((c) => {
            const total = c.counts ? Object.values(c.counts).reduce((t, n) => t + n, 0) : 0;
            return (
              <li key={c.id} className="pr-panel space-y-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{c.name}</span>
                  <Badge tone={c.isActive ? "success" : "neutral"}>{c.isActive ? "Active" : "Closed"}</Badge>
                </div>
                <p className="text-xs" style={muted}>{fmtDay(c.startDate)} to {fmtDay(c.endDate)}{c.description ? ` · ${c.description}` : ""}</p>
                {deadlines({ ...c }) && <p className="text-xs" style={muted}>{deadlines({ ...c })}</p>}
                <p className="text-xs">{total} reviews{c.counts ? `: ${APPRAISAL_STEPS.filter((s) => c.counts![s]).map((s) => `${c.counts![s]} ${APPRAISAL_LABEL[s].toLowerCase()}`).join(", ")}` : ""}</p>
                {canWrite && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(c)}>Edit</Button>
                    <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.id === c.id} onClick={() => toggle.mutate(c)}>{c.isActive ? "Close" : "Reopen"}</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && <CycleModal cycle={editing === "new" ? null : editing} onClose={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["appraisals"] }); }} />}
    </div>
  );
}

function CycleModal({ cycle, onClose }: { cycle: Cycle | null; onClose: () => void }) {
  const [f, setF] = useState({
    name: cycle?.name ?? "", description: cycle?.description ?? "", startDate: cycle?.startDate ?? "", endDate: cycle?.endDate ?? "",
    selfReviewDeadline: cycle?.selfReviewDeadline ?? "", managerReviewDeadline: cycle?.managerReviewDeadline ?? "", hrReviewDeadline: cycle?.hrReviewDeadline ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => appraisals.saveCycle(cycle?.id ?? null, {
      name: f.name.trim(), description: f.description.trim() || null, startDate: f.startDate, endDate: f.endDate,
      selfReviewDeadline: f.selfReviewDeadline || null, managerReviewDeadline: f.managerReviewDeadline || null, hrReviewDeadline: f.hrReviewDeadline || null,
    }),
    onSuccess: onClose,
  });
  const date = (k: keyof typeof f, label: string, required = false) => (
    <Field label={label} htmlFor={`cycle-${k}`} required={required}><input id={`cycle-${k}`} type="date" required={required} className="pr-input" value={f[k]} onChange={set(k)} /></Field>
  );
  return (
    <Modal open onClose={onClose} title={cycle ? `Edit ${cycle.name}` : "New appraisal cycle"} maxWidth={640} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <Field label="Cycle name" htmlFor="cycle-name" required><input id="cycle-name" required className="pr-input" maxLength={200} placeholder="FY 2026-27 annual review" value={f.name} onChange={set("name")} /></Field>
        <Field label="Description" htmlFor="cycle-description"><textarea id="cycle-description" className="pr-input min-h-16" maxLength={2000} value={f.description} onChange={set("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {date("startDate", "Starts", true)}
          {date("endDate", "Ends", true)}
          {date("selfReviewDeadline", "Self review by")}
          {date("managerReviewDeadline", "Manager review by")}
          {date("hrReviewDeadline", "HR review by")}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save cycle</Button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- reviews */

function Reviews() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canWrite = usePermStore((s) => s.can("hr_appraisals", "write"));
  const cycles = useQuery({ queryKey: ["appraisals", "cycles"], queryFn: appraisals.cycles });
  const [cycleId, setCycleId] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const chosen = cycleId || cycles.data?.items.find((c) => c.isActive)?.id || cycles.data?.items[0]?.id || "";
  const cycle = cycles.data?.items.find((c) => c.id === chosen);
  const list = useQuery({
    queryKey: ["appraisals", "reviews", chosen, status, search, page], enabled: !!chosen,
    queryFn: () => appraisals.reviews({ cycleId: chosen, status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const startAll = useMutation({
    mutationFn: () => appraisals.startAll(chosen),
    onSuccess: (r) => {
      toast({ title: `${r.started} review${r.started === 1 ? "" : "s"} started`, description: r.withoutReviewer ? `${r.withoutReviewer} have no reporting manager: choose their reviewer.` : undefined, tone: "success" });
      void qc.invalidateQueries({ queryKey: ["appraisals"] });
    },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  if (cycles.isError) return <LoadError error={cycles.error} />;
  if (!cycles.data) return <Loading />;
  if (!cycles.data.items.length) return <EmptyState Icon={Award} title="No appraisal cycles yet" description="Create a cycle in the Cycles tab first." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Cycle" htmlFor="review-cycle">
          <select id="review-cycle" className="pr-select" value={chosen} onChange={(e) => { setCycleId(e.target.value); setPage(1); }}>
            {cycles.data.items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? "" : " (closed)"}</option>)}
          </select>
        </Field>
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All steps</option>
          {APPRAISAL_STEPS.map((s) => <option key={s} value={s}>{APPRAISAL_LABEL[s]}</option>)}
        </select>
        <input type="search" aria-label="Search by name or employee ID" placeholder="Search by name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && cycle?.isActive && (
          <>
            <Button variant="secondary" onClick={() => setStarting(true)}><Plus size={16} aria-hidden /> Start a review</Button>
            <Button variant="secondary" loading={startAll.isPending} onClick={() => startAll.mutate()}>Start for everybody</Button>
          </>
        )}
      </div>
      <p className="text-xs" style={muted}>&quot;Start for everybody&quot; starts a review for each active employee who signs in and has none in this cycle, with their reporting manager as reviewer. Wage workers are left out.</p>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? <EmptyState Icon={Award} title="No reviews" description="Nothing matches these filters." /> : (
        <>
          <Table head={["Employee", "Reviewer", "Self", "Manager", "Final", "Step", ""]}>
            {list.data.items.map((r) => (
              <Row key={r.id}>
                <td className="px-4 py-3"><div className="font-medium">{r.user.name}</div><div className="text-xs" style={muted}>{[r.user.employeeCode, r.user.department].filter(Boolean).join(" · ")}</div></td>
                <td className="px-4 py-3">{r.reviewer?.name ?? <span style={{ color: "var(--pr-warning-600)" }}>Not chosen</span>}</td>
                <td className="px-4 py-3 tabular-nums">{r.overallSelfRating ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{r.overallManagerRating ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{r.finalRating ?? "—"}</td>
                <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Open ${r.user.name}'s review`} onClick={() => setOpen(r.id)}>Open</Button></td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {starting && <StartModal cycleId={chosen} onClose={() => { setStarting(false); void qc.invalidateQueries({ queryKey: ["appraisals"] }); }} />}
      {open && <ReviewModal id={open} onClose={() => { setOpen(null); void qc.invalidateQueries({ queryKey: ["appraisals"] }); }} />}
    </div>
  );
}

function PersonPicker({ id, label, value, onChange, empty }: { id: string; label: string; value: string; onChange: (v: string) => void; empty: string }) {
  const [search, setSearch] = useState("");
  const people = useQuery({ queryKey: ["appraisals", "people", search], queryFn: () => hr.list({ q: search || undefined, status: "active", type: "staff", pageSize: 20 }) });
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label={`Find ${label.toLowerCase()}`} htmlFor={`${id}-search`}><input id={`${id}-search`} type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      <Field label={label} htmlFor={id}>
        <select id={id} className="pr-select" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{empty}</option>
          {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeCode})</option>)}
        </select>
      </Field>
    </div>
  );
}

function StartModal({ cycleId, onClose }: { cycleId: string; onClose: () => void }) {
  const [userId, setUserId] = useState("");
  const [reviewerId, setReviewerId] = useState("");
  const save = useMutation({ mutationFn: () => appraisals.start({ cycleId, userId, ...(reviewerId ? { reviewerId } : {}) }), onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Start a review" maxWidth={640}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <PersonPicker id="start-user" label="Employee" value={userId} onChange={setUserId} empty="Choose…" />
        <PersonPicker id="start-reviewer" label="Reviewer" value={reviewerId} onChange={setReviewerId} empty="Their reporting manager" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!userId}>Start review</Button>
        </div>
      </form>
    </Modal>
  );
}

/** One review, with the HR steps HRMS's screen gave: send to the manager, and the HR review. */
function ReviewModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_appraisals", "write"), canFull = can("hr_appraisals", "full");
  const q = useQuery({ queryKey: ["appraisals", "review", id], queryFn: () => appraisals.review(id) });
  const [reviewer, setReviewer] = useState("");
  const [hrForm, setHrForm] = useState({ hrComments: "", finalRating: null as number | null, promotionRecommended: false, salaryIncreaseRecommended: false, trainingNeeds: "" });
  const [mgr, setMgr] = useState({ managerComments: "", overallManagerRating: null as number | null });
  const done = (title: string) => () => { toast({ title, tone: "success" }); void qc.invalidateQueries({ queryKey: ["appraisals"] }); };
  const act = useMutation({ mutationFn: (fn: () => Promise<unknown>) => fn(), onError: () => undefined });
  if (q.isError) return <Modal open onClose={onClose} title="Review"><LoadError error={q.error} /></Modal>;
  if (!q.data) return <Modal open onClose={onClose} title="Review"><Loading /></Modal>;
  const r: Review = q.data.review;
  const own = r.user.id === me?.id;
  const run = (fn: () => Promise<unknown>, title: string) => act.mutate(fn, { onSuccess: done(title) });
  const status: AppraisalStatus = r.status;
  return (
    <Modal open onClose={onClose} title={`${r.user.name}: ${r.cycle.name}`} description={[r.user.employeeCode, r.user.designation, `Reviewer: ${r.reviewer?.name ?? "not chosen"}`].filter(Boolean).join(" · ")} maxWidth={880}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2"><Steps status={status} /><StatusBadge status={status} /></div>
        <Ratings review={r} />
        <GoalTable goals={r.goals} extra={status === "manager_review" && canFull && !own ? (g) => (
          <span className="flex items-center gap-1"><span style={muted}>Manager:</span>
            <RatingSelect id={`hrm-${g.id}`} label={`Manager rating for ${g.title}`} value={g.managerRating} onChange={(v) => run(() => appraisals.rateGoalAsHr(g.id, v), "Goal rated")} /></span>
        ) : undefined} />
        <Comments review={r} />
        <FormError message={act.isError ? errorText(act.error) : null} />
        {own && canWrite && <p className="text-xs" style={muted}>This is your own review, so somebody else does the HR steps.</p>}

        {canWrite && !own && status !== "completed" && status !== "acknowledged" && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1"><PersonPicker id="change-reviewer" label="Reviewer" value={reviewer} onChange={setReviewer} empty={r.reviewer?.name ? `Keep ${r.reviewer.name}` : "Choose…"} /></div>
            <Button variant="secondary" disabled={!reviewer} onClick={() => run(() => appraisals.chooseReviewer(r.id, reviewer), "Reviewer changed")}>Change reviewer</Button>
          </div>
        )}

        {canWrite && !own && status === "self_review" && (
          <div className="flex justify-end"><Button disabled={!r.reviewer} loading={act.isPending} onClick={() => run(() => appraisals.sendToManager(r.id), "Sent to the reviewer")}>Send to manager</Button></div>
        )}

        {canFull && !own && status === "manager_review" && (
          <fieldset className="space-y-3 rounded-md p-3" style={{ border: "1px solid var(--pr-border)" }}>
            <legend className="px-1 text-sm font-semibold">Manager review, for when the reviewer cannot</legend>
            <Field label="Overall manager rating" htmlFor="hr-mgr-overall"><RatingSelect id="hr-mgr-overall" label="Overall manager rating" value={mgr.overallManagerRating} onChange={(v) => setMgr((x) => ({ ...x, overallManagerRating: v }))} /></Field>
            <Field label="Manager comments" htmlFor="hr-mgr-comments"><textarea id="hr-mgr-comments" className="pr-input min-h-20" value={mgr.managerComments} onChange={(e) => setMgr((x) => ({ ...x, managerComments: e.target.value }))} /></Field>
            <div className="flex justify-end"><Button variant="secondary" loading={act.isPending} onClick={() => run(() => appraisals.managerReviewAsHr(r.id, { managerComments: mgr.managerComments.trim() || null, overallManagerRating: mgr.overallManagerRating }), "Manager review recorded")}>Submit to HR</Button></div>
          </fieldset>
        )}

        {canWrite && !own && status === "hr_review" && (
          <fieldset className="space-y-3 rounded-md p-3" style={{ border: "1px solid var(--pr-border)" }}>
            <legend className="px-1 text-sm font-semibold">HR assessment</legend>
            <Field label="Final rating" htmlFor="hr-final" required><RatingSelect id="hr-final" label="Final rating" value={hrForm.finalRating} onChange={(v) => setHrForm((x) => ({ ...x, finalRating: v }))} /></Field>
            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={hrForm.promotionRecommended} onChange={(e) => setHrForm((x) => ({ ...x, promotionRecommended: e.target.checked }))} /> Recommend promotion</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={hrForm.salaryIncreaseRecommended} onChange={(e) => setHrForm((x) => ({ ...x, salaryIncreaseRecommended: e.target.checked }))} /> Salary increase</label>
            </div>
            <Field label="HR comments" htmlFor="hr-comments"><textarea id="hr-comments" className="pr-input min-h-20" value={hrForm.hrComments} onChange={(e) => setHrForm((x) => ({ ...x, hrComments: e.target.value }))} /></Field>
            <Field label="Training needs" htmlFor="hr-training"><textarea id="hr-training" className="pr-input min-h-16" value={hrForm.trainingNeeds} onChange={(e) => setHrForm((x) => ({ ...x, trainingNeeds: e.target.value }))} /></Field>
            <div className="flex justify-end">
              <Button disabled={hrForm.finalRating === null} loading={act.isPending} onClick={() => run(() => appraisals.complete(r.id, {
                hrComments: hrForm.hrComments.trim() || null, finalRating: hrForm.finalRating, promotionRecommended: hrForm.promotionRecommended,
                salaryIncreaseRecommended: hrForm.salaryIncreaseRecommended, trainingNeeds: hrForm.trainingNeeds.trim() || null,
              }), "Review completed")}>Complete review</Button>
            </div>
          </fieldset>
        )}
        <div className="flex justify-end"><Button variant="secondary" data-modal-close>Close</Button></div>
      </div>
    </Modal>
  );
}
