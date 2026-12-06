"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { hrmsDelivery } from "@/lib/travelAttendance";
import { workTypeLabel } from "@/lib/workType";

type ReviewAction = "approve" | "return" | "reject";
type AttendanceReview = { id: string; status: string; reviewerName: string | null; decidedByName: string | null;
  decisionComment: string | null; decidedAt: string | null; allowedActions: ReviewAction[]; createdAt: string };
type ReviewTimelineEntry = { id: string; revision: number;
  action: "assigned" | "reassigned" | "approved" | "returned" | "rejected" | "superseded" | "integrity_cleared";
  actorName: string | null; fromReviewerName: string | null; toReviewerName: string | null;
  comment: string | null; occurredAt: string };
type Workday = { attendanceNative?: boolean; attendancePolicyVersion?: number; attendanceState?: string; attendanceLabel?: string; technicalDiagnostics?: string[]; durationFinalized?: boolean; dcrId?: string | null; id: string; repName: string; workDate: string; recordedMetres: number; verifiedMetres: number;
  actualMinutes: number; attendanceStatus: string; reasons: string[]; revision: number; sessionId: string;
  workType: string | null; approvedRevisionId: string | null; segmentHash: string | null;
  canConfirmActivity: boolean; activityConfirmed: boolean; plannedActivity: string | null; completedOutcome: string | null;
  createdAt: string; attendanceReview: AttendanceReview | null; reviewTimeline?: ReviewTimelineEntry[] };

const dateString = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const istDateTime = (value: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit",
  month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(value)) + " IST";
const reasonLabel: Record<string, string> = {
  shadow_mode: "Pilot calculation — not sent to payroll",
  approved_plan_revision_required: "Approved-plan evidence is not yet linked",
  evidence_review_required: "Travel evidence needs review",
  integrity_review_required: "Location integrity evidence needs review",
  approved_plan_required: "An approved plan is required",
  plan_not_approved: "The plan is not currently approved",
  activity_confirmation_required: "Confirm completion of the approved work activity",
  verified_checkin_required: "Verified work check-in evidence is required",
  checkout_review_required: "Finish checkout; incomplete or auto-closed sessions need review",
  completed_visit_required: "At least one completed field visit is required",
  minimum_distance_required: "Minimum verified field distance was not reached",
  visit_integrity_review_required: "A visit integrity case needs review",
  visit_verification_pending: "Client-visit verification is pending",
};
const labelReason = (reason: string) => reasonLabel[reason] ?? reason.replaceAll("_", " ").replace(/^./, c => c.toUpperCase());

function timelineLabel(event: ReviewTimelineEntry) {
  if (event.action === "assigned") return event.toReviewerName ? `Assigned to ${event.toReviewerName}` : "Waiting for reviewer assignment";
  if (event.action === "reassigned") {
    const route = [event.fromReviewerName, event.toReviewerName].filter(Boolean).join(" to ");
    return route ? `Reassigned from ${route}` : "Review reassigned";
  }
  const actor = event.actorName ?? "System";
  if (event.action === "integrity_cleared") return `${actor} cleared the visit-integrity issue`;
  if (event.action === "approved") return `${actor} approved the evidence`;
  if (event.action === "returned") return `${actor} returned it for correction`;
  if (event.action === "rejected") return `${actor} rejected the evidence`;
  return "Superseded by newer evidence";
}

function previousReviewEvent(item: Workday) {
  return [...(item.reviewTimeline ?? [])].reverse().find(event =>
    event.revision < item.revision && ["approved", "returned", "rejected", "superseded"].includes(event.action));
}

function StatusPill({ review, eligible, label }: { label?: string; review: AttendanceReview | null; eligible: boolean }) {
  const status = label ?? (eligible ? "Eligible" : review?.status === "pending" ? "Pending review" : review?.status === "approved" ? "Approved exception"
    : review?.status === "returned" ? "Returned" : review?.status === "rejected" ? "Rejected" : "Review required");
  const tone = eligible || review?.status === "approved" ? "border-emerald-200 bg-emerald-50 text-emerald-800"
    : review?.status === "rejected" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-800";
  return <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${tone}`}>{status}</span>;
}

function TravelReport() {
  const params = useSearchParams();
  const linkedWorkdayId = params.get("workday");
  const canViewPayroll = usePermStore(s => s.can("payroll_status", "read"));
  const user = useAuthStore(s => s.user);
  const [from, setFrom] = useState(() => dateString(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
  const [to, setTo] = useState(() => dateString(new Date()));
  const [tab, setTab] = useState<"all" | "pending" | "reviewed">("all");
  const valid = from !== "" && to >= from && +new Date(to) - +new Date(from) <= 93 * 86400000;
  const report = useQuery({ queryKey: ["verified-workdays", user?.tenantId, user?.id, from, to],
    queryFn: () => api<{ items: Workday[] }>("/payroll-integration/workdays", { query: { from, to } }), enabled: valid && !!user });
  const linkedWorkday = useQuery({ queryKey: ["verified-workday", user?.tenantId, linkedWorkdayId],
    queryFn: () => api<{ item: Workday }>(`/payroll-integration/workdays/${linkedWorkdayId}`),
    enabled: !!user && !!linkedWorkdayId, retry: false });
  const items = report.data?.items ?? [];
  const pendingCount = items.filter(i => i.attendanceReview?.status === "pending").length;
  const reviewedCount = items.filter(i => i.attendanceReview && ["approved", "returned", "rejected"].includes(i.attendanceReview.status)).length;
  const visibleItems = useMemo(() => items.filter(item => tab === "all" || (tab === "pending"
    ? item.attendanceReview?.status === "pending" : !!item.attendanceReview && ["approved", "returned", "rejected"].includes(item.attendanceReview.status))), [items, tab]);
  const [confirmation, setConfirmation] = useState<{ item: Workday; key: string } | null>(null);
  const [reviewing, setReviewing] = useState<Workday | null>(null);
  const [summary, setSummary] = useState("");
  const [reviewComment, setReviewComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const deepLinkHandled = useRef(false);

  useEffect(() => {
    if (deepLinkHandled.current) return;
    const workdayId = linkedWorkdayId;
    const reviewId = params.get("review");
    if (!workdayId && !reviewId) return;
    const exact = items.find(i => i.id === workdayId || i.attendanceReview?.id === reviewId) ?? linkedWorkday.data?.item;
    if (exact) { setReviewing(exact); setTab(exact.attendanceReview?.status === "pending" ? "pending" : "reviewed"); }
    if (exact || linkedWorkday.isError) deepLinkHandled.current = true;
  }, [items, linkedWorkday.data, linkedWorkday.isError, linkedWorkdayId, params]);

  async function refreshEvidence() {
    setRefreshing(true); setRefreshMessage(null);
    try {
      const result = await api<{ successful: number; failed: number; truncated: boolean }>("/payroll-integration/workdays/refresh", { method: "POST", body: { from, to } });
      setRefreshMessage(`${result.successful} workdays checked. ${result.failed} could not be recalculated and will retry automatically.${result.truncated ? " Select a smaller date range to check remaining records." : ""}`);
      await report.refetch();
    } catch (err) { setRefreshMessage(err instanceof Error ? err.message : "Could not refresh evidence. Previously calculated values are still shown."); }
    finally { setRefreshing(false); }
  }

  async function confirmActivity() {
    if (!confirmation || saving) return;
    if (summary.trim().length < 5) { setError("Briefly describe the completed activity (at least 5 characters)."); return; }
    setSaving(true); setError(null);
    try {
      await api(`/payroll-integration/workdays/${confirmation.item.sessionId}/confirm-activity`, { method: "POST", body: {
        clientMutationId: confirmation.key, approvedRevisionId: confirmation.item.approvedRevisionId,
        segmentHash: confirmation.item.segmentHash, confirmed: true, summary: summary.trim(),
      } });
      setConfirmation(null); await report.refetch();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not confirm the activity. Retry when connected."); }
    finally { setSaving(false); }
  }

  async function decide(action: ReviewAction) {
    if (!reviewing || saving) return;
    if (reviewComment.trim().length < 5) { setError("Enter a review comment of at least 5 characters."); return; }
    setSaving(true); setError(null);
    try {
      await api(`/payroll-integration/workdays/${reviewing.id}/review`, { method: "POST", body: {
        action, comment: reviewComment.trim(), mutationId: crypto.randomUUID(),
      } });
      setReviewing(null); setReviewComment(""); await report.refetch();
    } catch (err) { setError(err instanceof Error ? err.message : "The review could not be saved."); }
    finally { setSaving(false); }
  }

  return <div className="space-y-6">
    <PageHeader eyebrow="Field · verified evidence" title="Travel & Attendance"
      description="Approved work that meets the requirements counts towards attendance automatically. Technical alerts are shown separately." />
    <div className="flex flex-wrap items-end gap-4 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
      <label className="grid gap-1 text-sm">From<input className="rounded-lg border border-(--pr-border) bg-transparent p-2" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">To<input className="rounded-lg border border-(--pr-border) bg-transparent p-2" type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <Button variant="secondary" disabled={!valid || report.isFetching || refreshing} onClick={() => void refreshEvidence()}>{refreshing ? "Checking evidence…" : "Refresh evidence"}</Button>
      {canViewPayroll && <Link href="/payroll-status" className="text-sm underline">My payroll payments</Link>}
    </div>
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Attendance evidence views">
      {([['all', `All (${items.length})`], ['pending', `Pending reviews (${pendingCount})`], ['reviewed', `Reviewed (${reviewedCount})`]] as const).map(([value, label]) =>
        <Button key={value} size="sm" variant={tab === value ? "primary" : "secondary"} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>{label}</Button>)}
    </div>
    {refreshMessage && <p role="status" className="text-sm">{refreshMessage}</p>}
    <p className="text-sm text-(--pr-text-muted)">Pending reviews are owned by the employee’s immediate manager. Every decision is recorded. HR makes the final attendance decision.</p>
    {!valid && <p role="alert">Choose a valid date range of up to 93 days.</p>}
    {report.isLoading && <p role="status">Loading verified workdays…</p>}
    {report.isError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4">Could not load verified workdays. <Button className="ml-2" size="sm" variant="secondary" onClick={() => void report.refetch()}>Retry</Button></div>}
    {!report.isLoading && !report.isError && valid && <>
      <p>{visibleItems.length} workdays · {(visibleItems.reduce((sum, item) => sum + item.verifiedMetres, 0) / 1000).toFixed(2)} km verified estimate</p>
      {visibleItems.length === 0 ? <div className="rounded-xl border border-(--pr-border) p-6">{tab === "pending" ? "No attendance reviews are waiting in this date range." : tab === "reviewed" ? "No attendance reviews have been decided in this date range." : "No verified workdays in this range."}</div> :
        <div className="overflow-x-auto rounded-xl border border-(--pr-border)"><table className="w-full text-left text-sm">
          <thead className="bg-(--pr-surface-raised)"><tr>{["Date / employee", "Recorded km", "Verified km", "Actual time", "Attendance status"].map(h => <th key={h} className="p-4">{h}</th>)}</tr></thead>
          <tbody>{visibleItems.map(item => <tr key={item.id} className="border-t border-(--pr-border) align-top">
            <td className="p-4 whitespace-nowrap"><strong>{item.workDate.slice(0, 10)}</strong><div className="text-(--pr-text-muted)">{item.repName}</div><div className="text-xs text-(--pr-text-muted)">Revision {item.revision} · {istDateTime(item.createdAt)}</div></td>
            <td className="p-4 tabular-nums">{(item.recordedMetres / 1000).toFixed(2)}</td>
            <td className="p-4 tabular-nums">{(item.verifiedMetres / 1000).toFixed(2)}</td>
            <td className="p-4 whitespace-nowrap">{item.durationFinalized === false ? "Not finalized" : `${Math.floor(item.actualMinutes / 60)}h ${Math.floor(item.actualMinutes % 60)}m`}</td>
            <td className="min-w-80 p-4"><StatusPill label={item.attendanceLabel} review={item.attendanceReview} eligible={item.attendanceNative ? item.attendanceState === "counted" : item.attendanceStatus === "eligible"} />
              {item.workType && <p className="mt-2 text-xs text-(--pr-text-muted)">{workTypeLabel(item.workType)} workday</p>}
              {item.plannedActivity && <p className="mt-2 text-xs"><strong>Planned activity:</strong> {item.plannedActivity}</p>}
              {item.completedOutcome && <p className="mt-2 text-xs"><strong>Completed outcome:</strong> {item.completedOutcome}</p>}
              {item.attendanceReview?.status === "pending" && <p className="mt-2 text-xs text-(--pr-text-muted)">{item.attendanceReview.reviewerName ? `Assigned to ${item.attendanceReview.reviewerName}` : "Waiting for an administrator to assign a reviewer"}</p>}
              {previousReviewEvent(item) && <p className="mt-1 text-xs text-(--pr-text-muted)">Previous revision: {timelineLabel(previousReviewEvent(item)!)} - {istDateTime(previousReviewEvent(item)!.occurredAt)}</p>}
              {item.attendancePolicyVersion === 1 && !!item.reviewTimeline?.length && <details className="mt-2 text-xs"><summary>Previous attendance decisions</summary><ol className="mt-2 space-y-2">{item.reviewTimeline.map((event, index) => <li key={index}>{timelineLabel(event)} · {istDateTime(event.occurredAt)}{event.comment ? ` · ${event.comment}` : ""}</li>)}</ol></details>}
              {item.attendanceReview && ["approved", "returned", "rejected"].includes(item.attendanceReview.status) && <p className="mt-2 text-xs text-(--pr-text-muted)">{item.attendanceReview.decidedByName ? `${item.attendanceReview.decidedByName} · ` : ""}{item.attendanceReview.decidedAt ? istDateTime(item.attendanceReview.decidedAt) : ""}</p>}
              <ul className="mt-2 space-y-1 text-xs text-(--pr-text-muted)">{item.reasons.map(r => <li key={r}>• {labelReason(r)}</li>)}</ul>
              {(() => { const delivery = hrmsDelivery(item); return <p className={`mt-2 text-xs ${delivery.sent ? "text-emerald-700" : "text-(--pr-text-secondary)"}`}>{delivery.text}</p>; })()}
              {item.technicalDiagnostics?.length ? <details className="mt-2 text-xs"><summary>Technical alerts ({item.technicalDiagnostics.length})</summary><p>Diagnostic information. No separate attendance approval is required.</p><ul>{item.technicalDiagnostics.map(code => <li key={code}>{labelReason(code)}</li>)}</ul></details> : null}
              {item.attendancePolicyVersion === 1 && item.workType === 'field' && <Link className="mt-2 block text-xs underline" href={item.dcrId ? `/dcr?report=${encodeURIComponent(item.dcrId)}` : '/dcr'}>View daily DCR</Link>}
              <div className="mt-3 flex flex-wrap gap-2">
                {item.attendanceReview && <Button size="sm" variant={item.attendanceReview.allowedActions.length ? "primary" : "secondary"} onClick={() => { setReviewing(item); setReviewComment(""); setError(null); }}>{item.attendanceReview.allowedActions.length ? "Review attendance" : "View review"}</Button>}
                {item.activityConfirmed && <span className="self-center text-xs">Activity confirmation recorded</span>}
                {item.canConfirmActivity && <Button size="sm" variant="secondary" onClick={() => { setConfirmation({ item, key: crypto.randomUUID() }); setSummary(""); setError(null); }}>Confirm activity completed</Button>}
              </div>
            </td>
          </tr>)}</tbody>
        </table></div>}
    </>}

    {reviewing?.attendanceReview && <Modal open title="Attendance evidence review" maxWidth={680} onClose={() => { if (!saving) setReviewing(null); }}>
      <div className="space-y-4">
        <div className="rounded-xl border border-(--pr-border) bg-(--pr-surface-raised) p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong>{reviewing.repName} · {reviewing.workDate.slice(0, 10)}</strong><StatusPill review={reviewing.attendanceReview} eligible={false} /></div>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4"><div><dt className="text-(--pr-text-muted)">Recorded</dt><dd>{(reviewing.recordedMetres / 1000).toFixed(2)} km</dd></div><div><dt className="text-(--pr-text-muted)">Verified</dt><dd>{(reviewing.verifiedMetres / 1000).toFixed(2)} km</dd></div><div><dt className="text-(--pr-text-muted)">Actual time</dt><dd>{Math.floor(reviewing.actualMinutes / 60)}h {Math.floor(reviewing.actualMinutes % 60)}m</dd></div><div><dt className="text-(--pr-text-muted)">Revision</dt><dd>{reviewing.revision}</dd></div></dl>
        </div>
        <div><h3 className="font-medium">Items needing a decision</h3><ul className="mt-2 space-y-2 text-sm">{reviewing.reasons.map(r => <li key={r} className="rounded-lg border border-(--pr-border) p-3">{labelReason(r)}</li>)}</ul></div>
        {(reviewing.plannedActivity || reviewing.completedOutcome) && <div className="space-y-2 rounded-lg border border-(--pr-border) p-3 text-sm">
          {reviewing.plannedActivity && <p><strong>Planned activity:</strong> {reviewing.plannedActivity}</p>}
          {reviewing.completedOutcome && <p><strong>Completed outcome:</strong> {reviewing.completedOutcome}</p>}
        </div>}
        <div className="flex flex-wrap gap-3 text-sm"><Link className="underline" href={`/field-days?session=${encodeURIComponent(reviewing.sessionId)}`}>View field-day evidence</Link>{reviewing.reasons.some(r => r.includes("visit_integrity")) && <Link className="underline" href="/compliance">Open visit compliance</Link>}</div>
        <section className="rounded-xl border border-(--pr-border) p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><h3 className="font-medium">Approval history</h3><p className="mt-1 text-xs text-(--pr-text-muted)">Every attendance evidence revision, reviewer hand-off, decision, and comment is retained here.</p></div>
            {reviewing.attendanceReview.status === "pending" && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">Current step - {reviewing.attendanceReview.reviewerName ? `Awaiting ${reviewing.attendanceReview.reviewerName}` : "Unassigned"}</span>}
          </div>
          {(reviewing.reviewTimeline ?? []).length === 0 ? <p className="mt-3 text-sm text-(--pr-text-muted)">No recorded review events yet.</p> :
            <ol className="mt-4 space-y-3 border-l border-(--pr-border) pl-4">
              {(reviewing.reviewTimeline ?? []).map(event => <li key={event.id} className="relative text-sm">
                <span aria-hidden className="absolute -left-[1.29rem] top-1.5 h-2 w-2 rounded-full bg-(--pr-brand-500)" />
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><strong>{timelineLabel(event)}</strong><span className="text-xs text-(--pr-text-muted)">Revision {event.revision} - {istDateTime(event.occurredAt)}</span></div>
                {event.comment && <p className="mt-1 rounded-lg bg-(--pr-surface-raised) px-3 py-2 text-(--pr-text-secondary)">{event.comment}</p>}
              </li>)}
            </ol>}
          <p className="mt-4 border-t border-(--pr-border) pt-3 text-xs text-(--pr-text-muted)">This timeline covers attendance evidence. Account-access cases follow the separate Compliance Review flow configured in Settings.</p>
        </section>
        {reviewing.attendanceReview.allowedActions.length > 0 && <label className="grid gap-2 text-sm">Required review comment<textarea className="pr-textarea" rows={3} maxLength={1000} value={reviewComment} disabled={saving} onChange={e => setReviewComment(e.target.value)} placeholder="Explain the evidence checked and the decision" /></label>}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {reviewing.attendanceReview.allowedActions.includes("approve") && <Button loading={saving} onClick={() => void decide("approve")}>Approve evidence</Button>}
          {reviewing.attendanceReview.allowedActions.includes("return") && <Button disabled={saving} variant="secondary" onClick={() => void decide("return")}>Return for correction</Button>}
          {reviewing.attendanceReview.allowedActions.includes("reject") && <Button disabled={saving} variant="destructive" onClick={() => void decide("reject")}>Reject evidence</Button>}
          <Button variant="ghost" disabled={saving} onClick={() => setReviewing(null)}>Close</Button>
        </div>
        {reviewing.attendanceReview.allowedActions.length > 0 && <p className="text-xs text-(--pr-text-muted)">Approving releases this evidence revision to HRMS. HRMS still makes the final attendance and payroll decision.</p>}
      </div>
    </Modal>}

    {confirmation && <Modal open title="Confirm completed work activity" onClose={() => { if (!saving) setConfirmation(null); }}>
      <div className="space-y-4"><p>{workTypeLabel(confirmation.item.workType)} · {confirmation.item.workDate.slice(0, 10)}</p><p className="text-sm">This records your statement; it does not mark attendance Present or approve payment.</p>
        <label className="grid gap-2 text-sm">Activity summary<textarea className="pr-textarea" rows={3} maxLength={1000} value={summary} disabled={saving} onChange={e => setSummary(e.target.value)} /></label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}<div className="flex flex-wrap gap-2"><Button loading={saving} onClick={() => void confirmActivity()}>I confirm this activity is complete</Button><Button variant="ghost" disabled={saving} onClick={() => setConfirmation(null)}>Cancel</Button></div>
      </div>
    </Modal>}
  </div>;
}

export default function Page() {
  return <ModuleGuard module="travel_attendance"><Suspense fallback={<p role="status">Loading travel and attendance…</p>}><TravelReport /></Suspense></ModuleGuard>;
}
