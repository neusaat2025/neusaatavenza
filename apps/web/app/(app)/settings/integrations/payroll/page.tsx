"use client";
import { AttendancePolicySettings } from "@/components/AttendancePolicySettings";

import Link from "next/link";
import IntegrationWorkspace from './workspace';
import { Fragment, Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { reasonGuide } from "@/lib/payrollReasons";

type Delivery = { id: string; sourceId: string; sourceType: string; revision: number; status: string;
  attempts: number; lastErrorCode: string | null; nextAttemptAt: string; receiptId: string | null; createdAt: string };
type Incident = { id: string; sourceType: string; sourceId: string; reasonCode: string; status: string;
  firstFailedAt: string; lastFailedAt: string; recoveredAt: string | null };
const label = (code: string | null) => code?.replaceAll("_", " ") ?? "—";
const when = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
function Reconciliation({section,automated}:{section:string;automated:boolean}) {
  const user = useAuthStore(s => s.user);
  const qc = useQueryClient();
  const params=useSearchParams(),router=useRouter();
  const status=params.get('deliveryStatus')??'held',incidentStatus=params.get('incidentStatus')??'open';
  const page=Math.max(1,Number(params.get('deliveryPage')??1)||1),incidentPage=Math.max(1,Number(params.get('incidentPage')??1)||1);
  const change=(key:string,value:string,reset?:string)=>{const q=new URLSearchParams(params.toString());q.set(key,value);if(reset)q.delete(reset);router.replace('?'+q.toString(),{scroll:false});};
  const setStatus=(v:string)=>change('deliveryStatus',v,'deliveryPage'),setIncidentStatus=(v:string)=>change('incidentStatus',v,'incidentPage');
  const setPage=(v:number)=>change('deliveryPage',String(v)),setIncidentPage=(v:number)=>change('incidentPage',String(v));
  const [retry, setRetry] = useState<Delivery | null>(null);
  const [journey, setJourney] = useState<Delivery | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = !!user && ["admin", "super_admin"].includes(user.role);
  const deliveries = useQuery({ queryKey: ["payroll-deliveries", user?.tenantId, status, page], enabled: allowed,
    queryFn: () => api<{ items: Delivery[]; total: number; mode: string | null }>("/payroll-integration/outbox", { query: { status, page } }) });
  const incidents = useQuery({ queryKey: ["payroll-incidents", user?.tenantId, incidentStatus, incidentPage], enabled: allowed,
    queryFn: () => api<{ items: Incident[]; total: number }>("/payroll-integration/incidents", { query: { status: incidentStatus, page: incidentPage } }) });
  if (!allowed) return <p role="alert">Payroll integration resolution is restricted to tenant administrators.</p>;
  async function retryDelivery() {
    if (!retry || saving || reason.trim().length < 5) return;
    setSaving(true); setError(null);
    try {
      await api(`/payroll-integration/outbox/${retry.id}/retry`, { method: "POST", body: { reason: reason.trim() } });
      setRetry(null);
      await qc.invalidateQueries({ queryKey: ["payroll-deliveries", user?.tenantId] });
    } catch (err) { setError(err instanceof Error ? err.message : "The re-check could not be scheduled."); }
    finally { setSaving(false); }
  }
  return <div className="space-y-6">
    {section==='history'&&<><PageHeader eyebrow="Settings · HRMS" title="Payroll integration reconciliation"
      description="What has been sent to HRMS, and what is still held. Approvals are made once, here in Avenza; HRMS only needs one-time setup." />
    <div className="flex flex-wrap items-center gap-4">
      <Link href="/settings/integrations" className="text-(--pr-brand-600) underline">HRMS settings</Link>
      <Link href="/expenses/travel/settings" className="text-(--pr-brand-600) underline">Travel claim approval settings</Link>
      <Link href="/travel-attendance" className="text-(--pr-brand-600) underline">Travel & Attendance</Link>
      <Link href="/settings/integrations/diagnostics" className="text-(--pr-brand-600) underline">HRMS diagnostics</Link>
      <Button variant="secondary" disabled={deliveries.isFetching || incidents.isFetching}
        onClick={() => { void deliveries.refetch(); void incidents.refetch(); }}>Refresh status</Button>
    </div>
    {deliveries.data?.mode === "shadow" && <p role="note" className="rounded-lg border border-(--pr-border) bg-(--pr-surface-raised) p-3 text-sm">
      <strong>HRMS is in shadow mode.</strong> HRMS records every item but pays none of them, so items stay held — at best as &ldquo;shadow mode&rdquo;. Nothing needs approving in HRMS for that.
    </p>}
    </>}
    {section==='overview'&&<WaitingApprovals tenantId={user?.tenantId} />}
    {section==='settings'&&<AttendancePolicySettings />}
    {section==='settings'&&<details><summary className="cursor-pointer font-medium">Technical diagnostics</summary><Health tenantId={user?.tenantId} /></details>}
    {section==='settings'&&!automated&&<details><summary className="cursor-pointer font-medium">Legacy configuration import</summary><Configuration tenantId={user?.tenantId} /></details>}
    {section==='attendance'&&<Coverage tenantId={user?.tenantId} />}
    {section==='history'&&<>
    <section className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
      <h2 className="text-lg font-semibold">Source preparation</h2>
      <p className="text-sm text-(--pr-text-muted)">These failures happened before delivery. Unresolved older sources are retried on later worker runs. Other valid records continue processing. Use Travel & Attendance → Refresh evidence to recheck a workday after correcting its data.</p>
      <label className="flex items-center gap-2 text-sm">Status<select className="pr-input" value={incidentStatus} onChange={e => setIncidentStatus(e.target.value)}>
        <option value="open">Needs attention</option><option value="recovered">Recovered</option>
      </select></label>
      {incidents.isLoading && <p role="status">Loading preparation status…</p>}
      {incidents.isError && <p role="alert">{incidents.error.message}</p>}
      {incidents.data && <>
        {incidents.data.items.length === 0 ? <p>No {incidentStatus} preparation incidents.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr>{["Source", "Reason", "First failure", "Last failure / recovery"].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead>
          <tbody>{incidents.data.items.map(i => <tr key={i.id} className="border-t border-(--pr-border)">
            <td className="p-3 break-all">{label(i.sourceType)}<div className="text-xs">{i.sourceId}</div></td>
            <td className="p-3">{label(i.reasonCode)}</td><td className="p-3 whitespace-nowrap">{when(i.firstFailedAt)}</td>
            <td className="p-3 whitespace-nowrap">{when(i.recoveredAt ?? i.lastFailedAt)}</td>
          </tr>)}</tbody></table></div>}
        <Pagination page={incidentPage} total={incidents.data.total} change={setIncidentPage} />
      </>}
    </section>
    <section className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
      <h2 className="text-lg font-semibold">Delivery outbox</h2>
      <p className="text-sm text-(--pr-text-muted)">Each held item says who acts. Manager approvals in Travel &amp; Attendance are sent to HRMS automatically. Re-check with HRMS only after fixing HRMS setup; re-sending anything else returns the same answer.</p>
      <label className="flex items-center gap-2 text-sm">Status<select className="pr-input" value={status} onChange={e => setStatus(e.target.value)}>
        {["pending", "retry", "held", "accepted", "superseded", "excluded"].map(s => <option key={s} value={s}>{label(s)}</option>)}
      </select></label>
      {deliveries.isLoading && <p role="status">Loading delivery status…</p>}
      {deliveries.isError && <p role="alert">{deliveries.error.message}</p>}
      {deliveries.data && <>
        {deliveries.data.items.length === 0 ? <p>No {status} deliveries.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr>{["Source / revision", "Reason and what to do", "Sends", "Receipt", "Next attempt", "Action"].map(h => <th key={h} className="p-3" title={h === "Sends" ? "How many times this was sent to HRMS" : undefined}>{h}</th>)}</tr></thead>
          <tbody>{deliveries.data.items.map(i => {
            const guide = reasonGuide(i);
            return <tr key={i.id} className="border-t border-(--pr-border) align-top">
            <td className="p-3 break-all">{label(i.sourceType)} · v{i.revision}<div className="text-xs">{i.sourceId}</div></td>
            <td className="p-3 min-w-64">
              <div className="font-medium">{label(i.lastErrorCode)}</div>
              <div className="mt-1 text-xs text-(--pr-text-muted)"><span className="font-semibold">{guide.owner}:</span> {guide.text}
                {guide.link && <> <Link href={guide.link.href} className="text-(--pr-brand-600) underline">{guide.link.label}</Link></>}</div>
            </td>
            <td className="p-3">{i.attempts}</td><td className="p-3 break-all">{i.receiptId ?? "Not received"}</td>
            <td className="p-3 whitespace-nowrap">{["pending", "retry"].includes(i.status) ? when(i.nextAttemptAt) : "—"}</td>
            <td className="p-3">{["retry", "held"].includes(i.status) && (guide.action === "recheck" || guide.action === "retry") &&
              <Button variant="secondary" onClick={() => { setRetry(i); setReason(""); setError(null); }}>Re-check with HRMS</Button>}
              {i.status === "held" && guide.action === "review" &&
              <Button variant="secondary" onClick={() => setJourney(i)}>Review</Button>}</td>
          </tr>; })}</tbody></table></div>}
        <Pagination page={page} total={deliveries.data.total} change={setPage} />
      </>}
    </section>
    </>}
    {retry && <Modal open title="Re-check with HRMS" onClose={() => { if (!saving) setRetry(null); }}>
      <div className="space-y-4"><p className="break-all">{retry.sourceId} · revision {retry.revision}</p>
        <label className="grid gap-2">What changed (for the record)<textarea className="pr-textarea" maxLength={500} rows={3} disabled={saving} value={reason}
          placeholder="e.g. Mapped the Meals category to a payslip component in HRMS" onChange={e => setReason(e.target.value)} /></label>
        <p className="text-sm">The item is sent again within five minutes and HRMS answers with its current status.</p>
        {error && <p role="alert">{error}</p>}
        <Button disabled={saving || reason.trim().length < 5} onClick={() => void retryDelivery()}>{saving ? "Scheduling…" : "Re-check"}</Button>
      </div>
    </Modal>}
    {journey && <JourneyReview item={journey} onClose={() => setJourney(null)}
      onDone={() => { setJourney(null); void qc.invalidateQueries({ queryKey: ["payroll-deliveries", user?.tenantId] }); }} />}
  </div>;
}
type CoverageBucket = "received" | "sending" | "held" | "notSent" | "notEnrolled" | "failed" | "missing";
type CoverageDay = { date: string; counts: Record<CoverageBucket, number>;
  items: Array<{ sessionId: string; repName: string; bucket: CoverageBucket; reason: string | null }> };
const BUCKETS: Array<{ key: CoverageBucket; label: string; hint: string }> = [
  { key: "received", label: "Received", hint: "HRMS has the day" },
  { key: "sending", label: "Sending", hint: "Queued; sent within five minutes, or the day is not finished" },
  { key: "held", label: "Held", hint: "Held in Avenza — usually waiting for the manager's review" },
  { key: "notSent", label: "Not sent", hint: "Deliberately not sent, e.g. no approved tour plan day" },
  { key: "notEnrolled", label: "Not enrolled", hint: "The rep's HRMS enrollment does not cover this date" },
  { key: "failed", label: "Failed", hint: "Preparing the day failed; retried every hour" },
  { key: "missing", label: "Missing", hint: "Nothing prepared for a finished day — re-check it" },
];
const COVERAGE_REASON: Record<string, string> = {
  no_approved_tour_plan_day: "No approved tour plan day for this date",
  leave_or_holiday_day: "Tour plan marks this day as leave or holiday",
  not_eligible_for_hrms: "Not eligible for HRMS — see Travel & Attendance",
  preparation_failed: "Preparing the day failed — retried every hour",
  not_enrolled_for_date: "HRMS enrollment does not cover this date — extend it in HRMS, then import the configuration",
  not_prepared: "Nothing prepared — use Re-check",
  day_not_finished: "Day not finished yet",
  workday_evidence_review_required: "Waiting for the manager's review in Travel & Attendance",
};
/** Which enrolled field days reached HRMS, per date, and why the rest did not. */
function Coverage({ tenantId }: { tenantId?: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const coverage = useQuery({ queryKey: ["payroll-coverage", tenantId],
    queryFn: () => api<{ from: string; to: string; days: CoverageDay[]; totals: Record<CoverageBucket, number> }>("/payroll-integration/coverage") });
  async function recheck(date: string) {
    setBusy(date); setMessage("");
    try {
      const r = await api<{ successful: number; failed: number }>("/payroll-integration/workdays/refresh", { method: "POST", body: { from: date, to: date } });
      setMessage(`${date}: ${r.successful} day${r.successful === 1 ? "" : "s"} re-checked${r.failed ? `, ${r.failed} still failing` : ""}. Anything ready is sent within five minutes.`);
      await qc.invalidateQueries({ queryKey: ["payroll-coverage", tenantId] });
    } catch (e) { setMessage(e instanceof Error ? e.message : "Re-check failed."); }
    finally { setBusy(null); }
  }
  const attention = (d: CoverageDay) => d.counts.failed + d.counts.missing;
  return <section id="coverage" className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
    <h2 className="text-lg font-semibold">Delivery coverage</h2>
    {coverage.data && coverage.data.days.length > 0 && (() => {
      const waiting = (Object.keys(coverage.data.totals) as CoverageBucket[]).filter(k => k !== "received")
        .reduce((sum, k) => sum + coverage.data!.totals[k], 0);
      return waiting > 0 ? <p className="text-sm">
        <strong>{waiting}</strong> day{waiting === 1 ? " has" : "s have"} not reached HRMS.{" "}
        <Link href="/settings/integrations/diagnostics" className="text-(--pr-brand-600) underline">See why, day by day</Link>
      </p> : null;
    })()}
    <p className="text-sm text-(--pr-text-muted)">Every enrolled field day of the last 30 days, and whether it reached HRMS. Each night every day since enrollment that HRMS does not have yet is checked again, so a missed day is caught up automatically; failed days are retried every hour and admins are alerted.</p>
    {coverage.isLoading && <p role="status">Loading coverage…</p>}
    {coverage.isError && <p role="alert">{coverage.error.message}</p>}
    {coverage.data && (coverage.data.days.length === 0 ? <p className="text-sm">No enrolled field days in this period.</p> : <>
      <div className="flex flex-wrap gap-2 text-xs">{BUCKETS.map(b => <span key={b.key} title={b.hint}
        className={`rounded-full border px-2.5 py-1 ${(b.key === "failed" || b.key === "missing") && coverage.data.totals[b.key] ? "border-(--pr-danger-300) text-(--pr-danger-600)" : "border-(--pr-border)"}`}>
        {b.label}: <strong className="tabular-nums">{coverage.data.totals[b.key]}</strong></span>)}</div>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr><th className="p-2">Date</th>{BUCKETS.map(b => <th key={b.key} className="p-2 text-right" title={b.hint}>{b.label}</th>)}<th className="p-2" /></tr></thead>
        <tbody>{coverage.data.days.map(d => <Fragment key={d.date}>
          <tr className="border-t border-(--pr-border)">
            <td className="p-2 whitespace-nowrap">
              {d.items.length ? <button type="button" className="underline-offset-2 hover:underline" aria-expanded={open === d.date}
                onClick={() => setOpen(open === d.date ? null : d.date)}>{d.date}</button> : d.date}
            </td>
            {BUCKETS.map(b => <td key={b.key} className={`p-2 text-right tabular-nums ${(b.key === "failed" || b.key === "missing") && d.counts[b.key] ? "font-semibold text-(--pr-danger-600)" : d.counts[b.key] ? "" : "text-(--pr-text-muted)"}`}>{d.counts[b.key] || "·"}</td>)}
            <td className="p-2 text-right">{(attention(d) > 0 || d.counts.held > 0) &&
              <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void recheck(d.date)}>{busy === d.date ? "Re-checking…" : "Re-check"}</Button>}</td>
          </tr>
          {open === d.date && <tr><td colSpan={BUCKETS.length + 2} className="bg-(--pr-surface-raised) p-2">
            <ul className="space-y-1 text-xs">{d.items.map(i => <li key={i.sessionId}>
              <strong>{i.repName}</strong> · {BUCKETS.find(b => b.key === i.bucket)?.label} · {i.reason ? COVERAGE_REASON[i.reason] ?? label(i.reason) : "—"}
            </li>)}</ul>
          </td></tr>}
        </Fragment>)}</tbody>
      </table></div>
    </>)}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}
/**
 * The one line that connects HRMS's reconciliation queue back to the action here.
 *
 * A day held by HRMS for weak evidence is waiting for an Avenza approval that
 * was never made — not for a second decision in HRMS. Without this, the only
 * visible prompt was HRMS's own queue, so admins reconciled there by hand and
 * approved the same day twice.
 */
function WaitingApprovals({ tenantId }: { tenantId?: string }) {
  const waiting = useQuery({ queryKey: ["payroll-waiting-approvals", tenantId],
    queryFn: () => api<{ days: number; reps: number; oldest: string | null }>("/payroll-integration/approvals-waiting") });
  const data = waiting.data;
  if (!data?.days) return null;
  return <p role="note" className="rounded-lg border border-(--pr-warning-400) bg-(--pr-warning-subtle) p-3 text-sm">
    <strong>{data.days} day{data.days === 1 ? "" : "s"} {data.days === 1 ? "is" : "are"} waiting for a manager&rsquo;s approval in Avenza</strong>
    {data.reps > 1 ? ` across ${data.reps} reps` : ""}{data.oldest ? `, the earliest from ${data.oldest}` : ""}.{" "}
    HRMS is holding {data.days === 1 ? "it" : "them"} only because no approval has been sent yet — it is not asking you to decide again.{" "}
    <Link href="/travel-attendance" className="text-(--pr-brand-600) underline">Approve in Travel &amp; Attendance</Link>, and HRMS credits {data.days === 1 ? "it" : "them"} automatically.
  </p>;
}
type HealthProblem = { code: string; message: string; fix: string; level?: "error" | "warning" };
type HealthConnection = { id: string; mode: string; lastRunDate: string | null; configurationFetchedAt: string | null;
  hrms: { reachable: boolean; mode?: string } | null; problems: HealthProblem[];
  enrollments: Array<{ repId: string; repName: string; from: string; to: string | null; ended: boolean }> };
type SyncSummary = { ok: boolean; problems: HealthProblem[]; prepared: number; skippedSettled: number; failedDays: number;
  newlyReceived: number; waiting: number; held: number; approvalsReleased: number; firstFailure: string | null };
/** Can Avenza send to HRMS at all, and if not, why — with Sync now and the go-live checklist. */
function Health({ tenantId }: { tenantId?: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<SyncSummary | null>(null);
  const [error, setError] = useState("");
  const health = useQuery({ queryKey: ["payroll-health", tenantId],
    queryFn: () => api<{ syncEnabled: boolean; integrationEnabled: boolean; connections: HealthConnection[] }>("/payroll-integration/health") });
  async function syncNow() {
    setBusy(true); setError(""); setSummary(null);
    try {
      setSummary(await api<SyncSummary>("/payroll-integration/sync-now", { method: "POST" }));
      await Promise.all([qc.invalidateQueries({ queryKey: ["payroll-health", tenantId] }), qc.invalidateQueries({ queryKey: ["payroll-coverage", tenantId] }),
        qc.invalidateQueries({ queryKey: ["payroll-deliveries", tenantId] })]);
    } catch (e) { setError(e instanceof Error ? e.message : "Sync failed."); }
    finally { setBusy(false); }
  }
  const data = health.data;
  const problems = data ? [...(data.connections.length ? data.connections.flatMap(c => c.problems) : [])] : [];
  const unique = problems.filter((p, i) => problems.findIndex(q => q.code === p.code && q.message === p.message) === i);
  const shadow = data?.connections.some(c => c.mode === "shadow");
  return <section id="health" className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">Connection health</h2>
      <Button disabled={busy || !data?.integrationEnabled} onClick={() => void syncNow()}>{busy ? "Syncing…" : "Sync now"}</Button>
    </div>
    <p className="text-sm text-(--pr-text-muted)">Checks that HRMS accepts what Avenza sends. <strong>Sync now</strong> prepares the last 7 days (and any older day HRMS does not have), sends at once and reports what happened — usable at any time, not only after 03:00.</p>
    {health.isLoading && <p role="status">Checking the connection…</p>}
    {health.isError && <p role="alert">{health.error.message}</p>}
{data && <>
      {unique.filter(p => p.level !== "warning").length === 0 && (
        <p role="status" className="rounded-lg border border-(--pr-border) p-3 text-sm">Nothing is blocking delivery: HRMS is reachable and matches the saved connection.{" "}
          {data.connections.map(c => `Last daily run: ${c.lastRunDate ?? "not yet"}.`).join(" ")}</p>
      )}
      {unique.length > 0 && <ul className="space-y-2">{unique.map(p => {
        // A warning is worth reading but does not stop a day reaching HRMS;
        // painting both the same made every notice look like an outage.
        const warning = p.level === "warning";
        return <li key={`${p.code}${p.message}`} role={warning ? "status" : "alert"}
          className={`rounded-lg border p-3 text-sm ${warning ? "border-(--pr-warning-300) text-(--pr-text-primary)" : "border-(--pr-danger-300) text-(--pr-danger-600)"}`}>
          {warning && <strong className="mr-1">For information:</strong>}
          {p.message}{p.fix === "reimport" && <> <a href="#configuration" className="underline">Import HRMS configuration</a></>}</li>;
      })}</ul>}
    </>}
    {data?.connections.map(c => <details key={c.id} className="text-sm">
      <summary className="cursor-pointer">HRMS enrollment periods ({c.enrollments.length}) · {c.mode} mode · HRMS says {c.hrms ? (c.hrms.reachable ? c.hrms.mode ?? "reachable" : "unreachable") : "not checked"}</summary>
      <ul className="mt-2 space-y-1 text-xs">{c.enrollments.map(e => <li key={`${e.repId}${e.from}`} className={e.ended ? "text-(--pr-danger-600)" : ""}>
        <strong>{e.repName}</strong> · {e.from} → {e.to ?? "open"}{e.ended ? " · ended: later days are not sent" : ""}</li>)}</ul>
    </details>)}
    {summary && <div role="status" className={`rounded-lg border p-3 text-sm ${summary.ok ? "border-(--pr-border)" : "border-(--pr-danger-300)"}`}>
      <strong>{summary.ok ? "Sync finished" : "Sync could not finish"}.</strong> Days prepared: {summary.prepared} · already settled (skipped): {summary.skippedSettled} · failed: {summary.failedDays} · newly received by HRMS: {summary.newlyReceived} · waiting to send: {summary.waiting} · held: {summary.held}.{summary.approvalsReleased ? ` ${summary.approvalsReleased} manager approval${summary.approvalsReleased === 1 ? " was" : "s were"} sent to HRMS.` : ""}
      {summary.firstFailure && <div className="mt-1">{summary.firstFailure}</div>}
      {summary.problems.map(p => <div key={p.code} className="mt-1">{p.message}</div>)}
    </div>}
    {error && <p role="alert">{error}</p>}
    {shadow && <details className="text-sm"><summary className="cursor-pointer">Shadow mode: when does HRMS write attendance?</summary>
      <div className="mt-2 space-y-1 text-(--pr-text-muted)">
        <p>In shadow mode HRMS records each received day (HRMS → Attendance Integration → Avenza → Attendance reconciliation → <em>Received workdays</em>) but writes no attendance. The Attendance page and the Sync Jobs tab for biometric devices stay empty. To go live:</p>
        <ol className="list-decimal pl-5">
          <li>HRMS server: <code>AVENZA_PAYROLL_POSTING_ENABLED=true</code>, then restart.</li>
          <li>HRMS Avenza tab: choose the attendance shift and save the connection as <strong>Live</strong>.</li>
          <li>Avenza server <code>.env</code> (API and worker): <code>HRMS_PAYROLL_SYNC_ENABLED=true</code>, then restart both.</li>
          <li>Import the HRMS configuration here, then Sync now.</li>
        </ol>
        <p>Do this only after the shadow period has been reconciled.</p>
      </div></details>}
  </section>;
}
type JourneyContext = {
  expense: { category: string; amount: number; date: string; notes: string | null; isAllowance: boolean; distanceKm: number | null; ratePerKm: number | null; repName: string | null };
  workday: { verifiedKm: number; revision: number; attendanceStatus: string } | null;
  sameDay: Array<{ id: string; category: string; amount: number; status: string }>;
};
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
/** Release a travel/allowance claim to payroll, or exclude it because mileage already covers the journey. */
function JourneyReview({ item, onClose, onDone }: { item: Delivery; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const context = useQuery({ queryKey: ["payroll-journey", item.id], queryFn: () => api<JourneyContext>(`/payroll-integration/outbox/${item.id}/context`) });
  async function decide(decision: "release" | "exclude") {
    if (saving || reason.trim().length < 5) return;
    setSaving(true); setError(null);
    try { await api(`/payroll-integration/outbox/${item.id}/journey-review`, { method: "POST", body: { decision, reason: reason.trim() } }); onDone(); }
    catch (err) { setError(err instanceof Error ? err.message : "The decision could not be saved."); }
    finally { setSaving(false); }
  }
  const e = context.data?.expense;
  return <Modal open title="Journey review" maxWidth={620} onClose={() => { if (!saving) onClose(); }}>
    <div className="space-y-4 text-sm">
      {context.isLoading && <p role="status">Loading the claim…</p>}
      {context.isError && <p role="alert">{context.error.message}</p>}
      {e && <>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
          <dt className="text-(--pr-text-muted)">Rep</dt><dd>{e.repName ?? "—"}</dd>
          <dt className="text-(--pr-text-muted)">Date</dt><dd>{new Date(e.date).toLocaleDateString()}</dd>
          <dt className="text-(--pr-text-muted)">Claim</dt><dd>{label(e.category)}{e.isAllowance ? " (allowance)" : ""} · {inr(e.amount)}</dd>
          {e.distanceKm !== null && <><dt className="text-(--pr-text-muted)">Distance claimed</dt><dd>{e.distanceKm} km{e.ratePerKm !== null ? ` at ${inr(e.ratePerKm)}/km` : ""}</dd></>}
          <dt className="text-(--pr-text-muted)">Verified travel that day</dt>
          <dd>{context.data?.workday ? `${context.data.workday.verifiedKm} km (paid as mileage when the day is approved)` : "No verified field day"}</dd>
          {e.notes && <><dt className="text-(--pr-text-muted)">Note</dt><dd>{e.notes}</dd></>}
        </dl>
        {!!context.data?.sameDay.length && <p className="text-(--pr-text-muted)">Other claims that day: {context.data.sameDay.map(c => `${label(c.category)} ${inr(c.amount)}`).join(", ")}</p>}
        <p>Release it if it is not the same journey as the verified mileage. Exclude it if mileage already pays for it, or if it is paid outside payroll.</p>
      </>}
      <label className="grid gap-2">Reason<textarea className="pr-textarea" rows={3} maxLength={500} disabled={saving} value={reason} onChange={ev => setReason(ev.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={saving || reason.trim().length < 5} onClick={() => void decide("exclude")}>Exclude from payroll</Button>
        <Button disabled={saving || reason.trim().length < 5} onClick={() => void decide("release")}>Release to payroll</Button>
      </div>
    </div>
  </Modal>;
}
function Pagination({ page, total, change }: { page: number; total: number; change: (page: number) => void }) {
  return <div className="flex items-center gap-3 text-sm"><Button variant="ghost" disabled={page <= 1} onClick={() => change(page - 1)}>Previous</Button>
    <span>Page {page} · {total} records</span><Button variant="ghost" disabled={page * 50 >= total} onClick={() => change(page + 1)}>Next</Button></div>;
}
function Configuration({tenantId}:{tenantId?:string}) {
  const [externalId,setExternalId] = useState('');
  const [reason,setReason] = useState('');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const query = useQuery({queryKey:['payroll-configuration',tenantId],queryFn:()=>api<{syncEnabled?:boolean;items:{id:string;externalId:string;mode:string;timezone:string;lastRunDate?:string|null;configurationFetchedAt:string|null;_count:{enrollments:number}}[]}>('/payroll-integration/configuration')});
  useEffect(()=>{
    const onlyConnection=query.data?.items.length===1?query.data.items[0]:undefined;
    if(onlyConnection)setExternalId(current=>current||onlyConnection.externalId);
  },[query.data?.items]);
  async function refresh() {
    setBusy(true);setMessage('');setError('');
    try {
      const result = await api<{enrollments:number;postingEnabled:boolean;rechecking?:number}>('/payroll-integration/configuration/refresh',{method:'POST',body:{externalId:externalId.trim(),reason:reason.trim()}});
      setMessage(`Imported HRMS configuration for ${result.enrollments} enrollment periods. ${result.postingEnabled?'Live posting is enabled for eligible, explicitly enrolled contributions.':'Shadow mode: live payroll posting is disabled.'}${result.rechecking?` ${result.rechecking} held item${result.rechecking===1?' is':'s are'} being re-checked with HRMS.`:''}`);
      setReason(''); await query.refetch();
    } catch(e) {setError(e instanceof Error ? e.message : 'Configuration refresh failed');}
    finally {setBusy(false);}
  }
  return <section id="configuration" className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
    <h2 className="text-lg font-semibold">HRMS configuration and enrollment</h2>
    <p className="text-sm text-(--pr-text-muted)">Configure the Avenza tab under HRMS Attendance Integration first. Use its connection identity and an API key with all four Avenza scopes in HRMS settings here. Sync the employee directory before importing enrollment. Rates and payslip mappings remain owned by HRMS.</p>
    {query.data && <p role="status" className={`rounded-lg border p-3 text-sm ${query.data.syncEnabled === false ? 'border-(--pr-danger-300) text-(--pr-danger-600)' : 'border-(--pr-border)'}`}>
      Background sync: <strong>{query.data.syncEnabled === false ? 'Off' : 'On'}</strong>
      {query.data.syncEnabled === false
        ? ' — nothing is sent to HRMS and no alerts are raised. Set HRMS_PAYROLL_SHADOW_SYNC_ENABLED=true in the server .env and restart the API and worker.'
        : query.data.items.map(c => ` · Last daily run: ${c.lastRunDate ?? 'not yet'} (runs after 03:00 ${c.timezone}; sends up to yesterday)`).join('')}
    </p>}
    {query.isLoading && <p role="status">Loading connection configuration…</p>}
    {query.isError && <p role="alert">{query.error.message}</p>}
    {query.data?.items.map(c=><label key={c.id} className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm ${externalId===c.externalId?'border-(--pr-brand-500) bg-(--pr-brand-50)':'border-(--pr-border)'}`}>
      <input type="radio" name="savedHrmsConnection" checked={externalId===c.externalId} disabled={busy} onChange={()=>setExternalId(c.externalId)} />
      <span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><span className="break-all font-medium">{c.externalId}</span>{externalId===c.externalId&&<span className="rounded-full bg-(--pr-brand-100) px-2 py-0.5 text-xs text-(--pr-brand-700)">Selected for import</span>}</span><span className="block text-(--pr-text-muted)">{c.mode} · {c.timezone} · {c._count.enrollments} enrollment periods · Last imported {when(c.configurationFetchedAt)}</span></span>
    </label>)}
    <form className="grid gap-3 md:grid-cols-2" onSubmit={e=>{e.preventDefault();void refresh();}}>
      <label className="grid gap-1 text-sm">HRMS connection identity<input required className="pr-input" maxLength={36} value={externalId} disabled={busy} onChange={e=>setExternalId(e.target.value)} /><span className="text-xs text-(--pr-text-muted)">{query.data?.items.length?'The saved connection is selected automatically. Edit only when importing a new HRMS connection identity.':'Paste the connection identity shown in HRMS Attendance Integration.'}</span></label>
      <label className="grid gap-1 text-sm">Reason for importing settings<input required minLength={5} maxLength={500} className="pr-input" value={reason} disabled={busy} onChange={e=>setReason(e.target.value)} /></label>
      <Button type="submit" disabled={busy || !externalId.trim() || reason.trim().length<5}>{busy ? 'Importing…' : 'Import HRMS configuration'}</Button>
    </form>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
export default function Page() { return <ModuleGuard module="integrations" level="full"><Suspense fallback={<p role="status">Loading integration workspace...</p>}><IntegrationWorkspace>{(section,automated)=><Reconciliation section={section} automated={automated}/>}</IntegrationWorkspace></Suspense></ModuleGuard>; }
