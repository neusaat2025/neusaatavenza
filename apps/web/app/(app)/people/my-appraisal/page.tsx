"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Target } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Comments, GoalTable, RatingSelect, Ratings, StatusBadge, Steps, deadlines } from "@/components/people/appraisal";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import { APPRAISAL_LABEL, myAppraisal, ratingText, type Goal, type Review } from "@/lib/appraisals";

/** HRMS "My Review", and the reviews the person is the reviewer of. */
export default function MyAppraisalPage() {
  return <ModuleGuard module="hr_my_appraisal"><Body /></ModuleGuard>;
}

function Body() {
  const q = useQuery({ queryKey: ["my-appraisal"], queryFn: myAppraisal.get });
  const [tab, setTab] = useState("mine");
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const waiting = q.data.toReview.filter((r) => r.status === "manager_review").length;
  const tabs = [{ id: "mine", label: "My review" }, ...(q.data.toReview.length ? [{ id: "review", label: `To review${waiting ? ` (${waiting})` : ""}` }] : [])];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Personal" title="My appraisal" description="Your goals and self review, and the reviews you are the reviewer of." />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} aria-label="Appraisal sections" />}
      {tab === "mine" || tabs.length === 1 ? <Mine reviews={q.data.mine} /> : <ToReview reviews={q.data.toReview} />}
    </div>
  );
}

/* ------------------------------------------------------------- own review */

function Mine({ reviews }: { reviews: Review[] }) {
  if (!reviews.length) return <EmptyState Icon={Target} title="No appraisal yet" description="HR starts your review when an appraisal cycle begins." />;
  return <div className="space-y-8">{reviews.map((r) => <OwnReview key={r.id} review={r} />)}</div>;
}

function OwnReview({ review }: { review: Review }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["my-appraisal"] });
  const [editing, setEditing] = useState<Goal | "new" | null>(null);
  const [comments, setComments] = useState(review.selfComments ?? "");
  const [overall, setOverall] = useState<number | null>(review.overallSelfRating);
  const [error, setError] = useState<string | null>(null);
  const draft = review.status === "draft";
  const goalsOpen = draft || review.status === "self_review";
  const saveGoal = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => myAppraisal.updateGoal(id, body),
    onSuccess: refresh, onError: (e) => setError(errorText(e)),
  });
  const remove = useMutation({ mutationFn: (id: string) => myAppraisal.deleteGoal(id), onSuccess: refresh, onError: (e) => setError(errorText(e)) });
  const submit = useMutation({
    mutationFn: () => myAppraisal.selfReview(review.id, { selfComments: comments.trim() || null, overallSelfRating: overall }),
    onSuccess: () => { toast({ title: "Self review submitted", description: "HR sends it to your reviewer next.", tone: "success" }); refresh(); },
    onError: (e) => setError(errorText(e)),
  });
  const ack = useMutation({ mutationFn: () => myAppraisal.acknowledge(review.id), onSuccess: () => { toast({ title: "Acknowledged", tone: "success" }); refresh(); } });
  return (
    <section aria-label={review.cycle.name} className="space-y-4">
      <div className="pr-panel flex flex-wrap items-start justify-between gap-3 p-4">
        <div>
          <h2 className="text-base font-semibold">{review.cycle.name}</h2>
          <p className="text-xs" style={muted}>Reviewer: {review.reviewer?.name ?? "not chosen yet"}{deadlines(review.cycle) ? ` · ${deadlines(review.cycle)}` : ""}</p>
        </div>
        <StatusBadge status={review.status} />
        <div className="w-full"><Steps status={review.status} /></div>
      </div>
      <FormError message={error} />
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">Goals ({review.goals.length})</h3>
          {goalsOpen && <Button size="sm" onClick={() => setEditing("new")}><Plus size={14} aria-hidden /> Add goal</Button>}
        </div>
        {draft ? (
          <div className="space-y-2">
            {review.goals.length === 0 && <p className="text-sm" style={muted}>No goals yet. Add goals to start your self assessment.</p>}
            {review.goals.map((g) => (
              <div key={g.id} className="pr-panel space-y-2 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{g.title} <span className="text-xs" style={muted}>({g.weightage}%)</span></span>
                  <span className="space-x-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>Edit</Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete goal ${g.title}`} onClick={() => remove.mutate(g.id)}>Delete</Button>
                  </span>
                </div>
                <p className="text-xs" style={muted}>Target: {g.target || "—"}</p>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Achievement" htmlFor={`ach-${g.id}`}>
                    <input id={`ach-${g.id}`} className="pr-input w-64" defaultValue={g.achievement ?? ""} onBlur={(e) => e.target.value !== (g.achievement ?? "") && saveGoal.mutate({ id: g.id, body: { achievement: e.target.value.trim() || null } })} />
                  </Field>
                  <Field label="Self rating" htmlFor={`self-${g.id}`}>
                    <RatingSelect id={`self-${g.id}`} label={`Self rating for ${g.title}`} value={g.selfRating} onChange={(v) => saveGoal.mutate({ id: g.id, body: { selfRating: v } })} />
                  </Field>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <GoalTable goals={review.goals} extra={goalsOpen ? (g) => (
            <span className="space-x-1"><span style={{ color: "var(--pr-text-secondary)" }}>Manager:</span> {ratingText(g.managerRating)}
              <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>Edit</Button>
              <Button size="sm" variant="ghost" aria-label={`Delete goal ${g.title}`} onClick={() => remove.mutate(g.id)}>Delete</Button></span>
          ) : undefined} />
        )}
      </div>
      {draft ? (
        <div className="pr-panel space-y-4 p-4">
          <h3 className="font-semibold">Self assessment</h3>
          <Field label="Overall self rating" htmlFor={`overall-${review.id}`}><RatingSelect id={`overall-${review.id}`} label="Overall self rating" value={overall} onChange={setOverall} /></Field>
          <Field label="Self review comments" htmlFor={`comments-${review.id}`}>
            <textarea id={`comments-${review.id}`} className="pr-input min-h-28" maxLength={5000} value={comments} onChange={(e) => setComments(e.target.value)}
              placeholder="Your overall performance, key achievements, and what you want to improve" />
          </Field>
          <div className="flex justify-end"><Button loading={submit.isPending} disabled={!review.goals.length} onClick={() => submit.mutate()}>Submit self review</Button></div>
          {!review.goals.length && <p className="text-xs" style={muted}>Add at least one goal first.</p>}
        </div>
      ) : (
        <div className="pr-panel space-y-4 p-4">
          <h3 className="font-semibold">Review summary</h3>
          <Ratings review={review} />
          <Comments review={review} />
          {review.status === "completed" && <div className="flex justify-end"><Button loading={ack.isPending} onClick={() => ack.mutate()}>Acknowledge</Button></div>}
        </div>
      )}
      {editing && <GoalModal reviewId={review.id} goal={editing === "new" ? null : editing} onClose={() => { setEditing(null); refresh(); }} />}
    </section>
  );
}

function GoalModal({ reviewId, goal, onClose }: { reviewId: string; goal: Goal | null; onClose: () => void }) {
  const [f, setF] = useState({ title: goal?.title ?? "", description: goal?.description ?? "", weightage: goal ? String(goal.weightage) : "", target: goal?.target ?? "" });
  const save = useMutation({
    mutationFn: () => {
      const body = { title: f.title.trim(), description: f.description.trim() || null, weightage: Number(f.weightage) || 0, target: f.target.trim() || null };
      return goal ? myAppraisal.updateGoal(goal.id, body) : myAppraisal.addGoal(reviewId, body);
    },
    onSuccess: onClose,
  });
  return (
    <Modal open onClose={onClose} title={goal ? "Edit goal" : "Add goal"} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <Field label="Goal" htmlFor="goal-title" required><input id="goal-title" required className="pr-input" maxLength={300} value={f.title} onChange={(e) => setF((x) => ({ ...x, title: e.target.value }))} placeholder="For example: grow quarterly sales by 20%" /></Field>
        <Field label="Description" htmlFor="goal-description"><textarea id="goal-description" className="pr-input min-h-20" maxLength={2000} value={f.description} onChange={(e) => setF((x) => ({ ...x, description: e.target.value }))} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Weightage (%)" htmlFor="goal-weight" hint="All goals together should make 100%"><input id="goal-weight" type="number" min={0} max={100} className="pr-input" value={f.weightage} onChange={(e) => setF((x) => ({ ...x, weightage: e.target.value }))} /></Field>
          <Field label="Target" htmlFor="goal-target"><input id="goal-target" className="pr-input" maxLength={2000} value={f.target} onChange={(e) => setF((x) => ({ ...x, target: e.target.value }))} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save goal</Button>
        </div>
      </form>
    </Modal>
  );
}

/* -------------------------------------------------------------- to review */

function ToReview({ reviews }: { reviews: Review[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="space-y-3">
      {reviews.map((r) => (
        <li key={r.id} className="pr-panel">
          <button type="button" aria-expanded={open === r.id} className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
            <span><span className="font-semibold">{r.user.name}</span><span className="block text-xs" style={muted}>{[r.user.employeeCode, r.user.designation, r.cycle.name].filter(Boolean).join(" · ")}</span></span>
            <StatusBadge status={r.status} />
          </button>
          {open === r.id && <ManagerPanel review={r} />}
        </li>
      ))}
    </ul>
  );
}

function ManagerPanel({ review }: { review: Review }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [comments, setComments] = useState(review.managerComments ?? "");
  const [overall, setOverall] = useState<number | null>(review.overallManagerRating);
  const [error, setError] = useState<string | null>(null);
  const active = review.status === "manager_review";
  const refresh = () => void qc.invalidateQueries({ queryKey: ["my-appraisal"] });
  const rate = useMutation({ mutationFn: ({ id, v }: { id: string; v: number | null }) => myAppraisal.updateGoal(id, { managerRating: v }), onSuccess: refresh, onError: (e) => setError(errorText(e)) });
  const submit = useMutation({
    mutationFn: () => myAppraisal.managerReview(review.id, { managerComments: comments.trim() || null, overallManagerRating: overall }),
    onSuccess: () => { toast({ title: "Manager review sent to HR", tone: "success" }); refresh(); },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <div className="space-y-4 border-t p-4" style={{ borderColor: "var(--pr-border)" }}>
      <Steps status={review.status} />
      {!active && <p className="text-sm" style={muted}>{review.status === "draft" || review.status === "self_review" ? "Waiting for the self review and for HR to send it to you." : `Your step is done. Now: ${APPRAISAL_LABEL[review.status]}.`}</p>}
      <GoalTable goals={review.goals} extra={active ? (g) => (
        <span className="flex items-center gap-1"><span style={{ color: "var(--pr-text-secondary)" }}>Manager:</span>
          <RatingSelect id={`mgr-${g.id}`} label={`Manager rating for ${g.title}`} value={g.managerRating} onChange={(v) => rate.mutate({ id: g.id, v })} /></span>
      ) : undefined} />
      {review.selfComments && <div><div className="text-xs font-medium" style={muted}>Self review</div><p className="whitespace-pre-wrap rounded-md p-2 text-sm" style={{ background: "var(--pr-surface-2)" }}>{review.selfComments}</p></div>}
      <p className="text-xs" style={muted}>Their overall self rating: {ratingText(review.overallSelfRating)}</p>
      <FormError message={error} />
      {active ? (
        <div className="space-y-3">
          <Field label="Overall manager rating" htmlFor={`mgr-overall-${review.id}`}><RatingSelect id={`mgr-overall-${review.id}`} label="Overall manager rating" value={overall} onChange={setOverall} /></Field>
          <Field label="Manager comments" htmlFor={`mgr-comments-${review.id}`}><textarea id={`mgr-comments-${review.id}`} className="pr-input min-h-24" maxLength={5000} value={comments} onChange={(e) => setComments(e.target.value)} /></Field>
          <div className="flex justify-end"><Button loading={submit.isPending} onClick={() => submit.mutate()}>Submit to HR</Button></div>
        </div>
      ) : (review.managerComments || review.overallManagerRating !== null) && (
        <p className="text-sm">Your rating: {ratingText(review.overallManagerRating)}{review.managerComments ? ` · ${review.managerComments}` : ""}</p>
      )}
    </div>
  );
}
