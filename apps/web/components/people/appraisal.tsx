"use client";

import { muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { fmtDay } from "@/lib/hr";
import { APPRAISAL_LABEL, APPRAISAL_STEPS, APPRAISAL_TONE, RATING_OPTIONS, ratingText, weightTotal, type Goal, type Review } from "@/lib/appraisals";

/** A rating chooser: 0 to 5 in halves, as HRMS's stars, or none. */
export function RatingSelect({ id, label, value, onChange, disabled }: { id: string; label: string; value: number | null; onChange: (v: number | null) => void; disabled?: boolean }) {
  return (
    <select id={id} aria-label={label} className="pr-select w-28" disabled={disabled} value={value === null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">—</option>
      {RATING_OPTIONS.map((r) => <option key={r} value={r}>{r} / 5</option>)}
    </select>
  );
}

export function StatusBadge({ status }: { status: Review["status"] }) {
  return <Badge tone={APPRAISAL_TONE[status]} withIcon>{APPRAISAL_LABEL[status]}</Badge>;
}

/** Where a review is: the HRMS steps, with the current one marked. */
export function Steps({ status }: { status: Review["status"] }) {
  const at = APPRAISAL_STEPS.indexOf(status);
  return (
    <ol className="flex flex-wrap gap-1 text-xs" aria-label="Steps">
      {APPRAISAL_STEPS.map((s, i) => (
        <li key={s} aria-current={i === at ? "step" : undefined} className="rounded-full px-2 py-0.5"
          style={{ background: i <= at ? "var(--pr-brand-subtle)" : "var(--pr-surface-2)", fontWeight: i === at ? 600 : 400, color: i <= at ? undefined : "var(--pr-text-secondary)" }}>
          {i + 1}. {APPRAISAL_LABEL[s]}
        </li>
      ))}
    </ol>
  );
}

export function Ratings({ review }: { review: Review }) {
  return (
    <div className="grid grid-cols-3 gap-3 rounded-md p-3 text-center text-sm" style={{ background: "var(--pr-surface-2)" }}>
      {([["Self", review.overallSelfRating], ["Manager", review.overallManagerRating], ["Final", review.finalRating]] as const).map(([k, v]) => (
        <div key={k}><div className="text-xs" style={muted}>{k} rating</div><div className="font-semibold tabular-nums">{ratingText(v)}</div></div>
      ))}
    </div>
  );
}

export function Comments({ review }: { review: Review }) {
  const rows = ([["Self review", review.selfComments], ["Manager", review.managerComments], ["HR", review.hrComments], ["Training needs", review.trainingNeeds]] as const).filter(([, v]) => v);
  return (
    <div className="space-y-2">
      {rows.map(([k, v]) => (
        <div key={k}><div className="text-xs font-medium" style={muted}>{k}</div><p className="whitespace-pre-wrap rounded-md p-2 text-sm" style={{ background: "var(--pr-surface-2)" }}>{v}</p></div>
      ))}
      {(review.promotionRecommended || review.salaryIncreaseRecommended) && (
        <p className="text-sm">{[review.promotionRecommended && "Promotion recommended", review.salaryIncreaseRecommended && "Salary increase recommended"].filter(Boolean).join(" · ")}</p>
      )}
      {review.completedAt && <p className="text-xs" style={muted}>Completed {fmtDay(review.completedAt)}{review.completedBy ? ` by ${review.completedBy}` : ""}{review.acknowledgedAt ? `, acknowledged ${fmtDay(review.acknowledgedAt)}` : ""}.</p>}
    </div>
  );
}

/** Goals, read only, with an optional control per goal (the manager's rating). */
export function GoalTable({ goals, extra }: { goals: Goal[]; extra?: (g: Goal) => React.ReactNode }) {
  if (!goals.length) return <p className="text-sm" style={muted}>No goals set.</p>;
  const total = weightTotal(goals);
  return (
    <div className="space-y-2">
      {goals.map((g) => (
        <div key={g.id} className="rounded-md p-3 text-sm" style={{ background: "var(--pr-surface-2)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{g.title}</span>
            <Badge tone="brand">{g.weightage}%</Badge>
          </div>
          {g.description && <p className="text-xs" style={muted}>{g.description}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <span><span style={muted}>Target:</span> {g.target || "—"}</span>
            <span><span style={muted}>Achievement:</span> {g.achievement || "—"}</span>
            <span><span style={muted}>Self:</span> {ratingText(g.selfRating)}</span>
            {extra ? extra(g) : <span><span style={muted}>Manager:</span> {ratingText(g.managerRating)}</span>}
          </div>
        </div>
      ))}
      <p className="text-xs" style={total === 100 ? muted : { color: "var(--pr-warning-600)" }}>Weightages add up to {total}%{total === 100 ? "" : ", not 100%"}.</p>
    </div>
  );
}

export function deadlines(c: Review["cycle"]) {
  return [c.selfReviewDeadline && `self review by ${fmtDay(c.selfReviewDeadline)}`, c.managerReviewDeadline && `manager review by ${fmtDay(c.managerReviewDeadline)}`, c.hrReviewDeadline && `HR review by ${fmtDay(c.hrReviewDeadline)}`]
    .filter(Boolean).join(", ");
}
