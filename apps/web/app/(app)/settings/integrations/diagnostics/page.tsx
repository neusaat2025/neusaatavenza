"use client";

import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";

type Bucket = "received" | "sending" | "held" | "notSent" | "notEnrolled" | "failed" | "missing";
type TraceRow = {
  date: string; repId: string; repName: string; bucket: Bucket; reason: string | null;
  verdict: string; action: string | null; sessionId: string; sessionStatus: string;
  enrollment: { from: string; to: string | null } | null;
  lastEnrollmentEnd: string | null;
  workday: { revision: number; attendanceStatus: string; verifiedMetres: number; completedVisits: number; reasons: string[];
    excludedVisits: number; visitIntegrityHolds: number } | null;
  review: { status: string; reviewerName: string | null } | null;
  approvalDropped: boolean; connectionCarriesApproval: boolean;
  outbox: { revision: number; status: string; attempts: number; lastErrorCode: string | null; receiptId: string | null; nextAttemptAt: string | null } | null;
  payload: unknown; receipt: unknown;
};
type ActivityRow = { id: string; kind: string; status: string; message: string; detail: unknown; createdAt: string };

const CHIP: Record<Bucket, { label: string; tone: string }> = {
  received: { label: "With HRMS", tone: "border-emerald-300 text-emerald-700" },
  sending: { label: "Queued", tone: "border-sky-300 text-sky-700" },
  held: { label: "Held here", tone: "border-amber-300 text-amber-700" },
  notSent: { label: "Not sent", tone: "border-amber-300 text-amber-700" },
  notEnrolled: { label: "Not enrolled", tone: "border-red-300 text-red-700" },
  failed: { label: "Failed", tone: "border-red-300 text-red-700" },
  missing: { label: "Missing", tone: "border-red-300 text-red-700" },
};
const KIND: Record<string, string> = {
  configuration_import: "Configuration import", sync_now: "Sync now", daily_run: "Nightly run", delivery: "Delivery",
};
const when = (iso: string) => new Date(iso).toLocaleString();
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

/** What Avenza did, and why a day has not reached HRMS — without opening HRMS. */
function Diagnostics() {
  const user = useAuthStore((s) => s.user);
  const [tab, setTab] = useState<"days" | "activity">("days");
  const [from, setFrom] = useState(ago(29));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [repId, setRepId] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState("");

  const trace = useQuery({
    queryKey: ["payroll-trace", user?.tenantId, from, to, repId, onlyProblems],
    enabled: tab === "days",
    queryFn: () => api<{ rows: TraceRow[]; truncated: boolean }>("/payroll-integration/trace", {
      query: { from, to, onlyProblems: String(onlyProblems), ...(repId ? { repId } : {}) },
    }),
  });
  const activity = useQuery({
    queryKey: ["payroll-activity", user?.tenantId, kind],
    enabled: tab === "activity",
    queryFn: () => api<{ items: ActivityRow[]; total: number; pending?: boolean }>("/payroll-integration/activity", { query: kind ? { kind } : {} }),
  });

  const rows = trace.data?.rows ?? [];
  // The filter list comes from the rows themselves, so there is no second call
  // and no way for it to list someone the trace cannot show.
  const reps = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) seen.set(row.repId, row.repName);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  return <div className="space-y-6">
    <PageHeader eyebrow="Settings · HRMS" title="HRMS diagnostics"
      description="Why a field day has or has not reached HRMS, and what the integration has been doing." />

    <div className="flex flex-wrap items-center gap-3">
      <Link href="/settings/integrations/payroll" className="text-(--pr-brand-600) underline">Payroll integration</Link>
      <Link href="/travel-attendance" className="text-(--pr-brand-600) underline">Travel &amp; Attendance</Link>
      <div className="ml-auto flex gap-2">
        <Button variant={tab === "days" ? "primary" : "secondary"} onClick={() => setTab("days")}>Days</Button>
        <Button variant={tab === "activity" ? "primary" : "secondary"} onClick={() => setTab("activity")}>Activity</Button>
      </div>
    </div>

    {tab === "days" ? (
      <section className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
        <h2 className="text-lg font-semibold">Days and where they stand</h2>
        <p className="text-sm text-(--pr-text-muted)">One row per enrolled field day. Each says what happened and what to do, so you do not have to join the coverage table, the outbox and Travel &amp; Attendance by hand.</p>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1">From<input type="date" className="pr-input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="grid gap-1">To<input type="date" className="pr-input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="grid gap-1">Rep<select className="pr-input" value={repId} onChange={(e) => setRepId(e.target.value)}>
            <option value="">All reps</option>{reps.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!onlyProblems} onChange={(e) => setOnlyProblems(!e.target.checked)} />Include days already with HRMS</label>
          <Button variant="secondary" disabled={trace.isFetching} onClick={() => void trace.refetch()}>Refresh</Button>
        </div>

        {trace.isLoading && <p role="status">Checking every day…</p>}
        {trace.isError && <p role="alert">{trace.error.message}</p>}
        {trace.data && (rows.length === 0 ? (
          <p className="text-sm">{onlyProblems ? "Every enrolled field day in this range has reached HRMS." : "No enrolled field days in this range."}</p>
        ) : <>
          {trace.data.truncated && <p className="text-sm text-(--pr-text-muted)">Showing the most recent 500 days; narrow the range to see more.</p>}
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr>{["Date", "Rep", "Status", "What happened and what to do", ""].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>{rows.map((row) => {
              const chip = CHIP[row.bucket];
              const key = `${row.sessionId}:${row.date}`;
              return <Fragment key={key}>
                <tr className="border-t border-(--pr-border) align-top">
                  <td className="p-2 whitespace-nowrap font-mono">{row.date}</td>
                  <td className="p-2 whitespace-nowrap">{row.repName}</td>
                  <td className="p-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${chip.tone}`}>{chip.label}</span></td>
                  <td className="p-2 min-w-80">
                    <div>{row.verdict}</div>
                    {row.action && <div className="mt-1 text-xs text-(--pr-text-muted)">{row.action}</div>}
                  </td>
                  <td className="p-2 text-right"><button type="button" className="text-xs font-medium text-(--pr-brand-600)"
                    aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>Details</button></td>
                </tr>
                {open === key && <tr><td colSpan={5} className="bg-(--pr-surface-raised) p-3 text-xs">
                  <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                    <Pair label="Field day" value={`${row.sessionStatus}`} />
                    <Pair label="Enrollment" value={row.enrollment ? `${row.enrollment.from} → ${row.enrollment.to ?? "open"}` : `none covering this date${row.lastEnrollmentEnd ? ` (last ended ${row.lastEnrollmentEnd})` : ""}`} />
                    <Pair label="Evidence" value={row.workday ? `revision ${row.workday.revision} · ${
                      // Both numbers, because "0 visits" beside an approved DCR reads as a lost record.
                      row.workday.excludedVisits
                        ? `${row.workday.completedVisits} of ${row.workday.completedVisits + row.workday.excludedVisits} visits counted`
                        : `${row.workday.completedVisits} visit(s)`
                    } · ${(row.workday.verifiedMetres / 1000).toFixed(2)} km · ${row.workday.attendanceStatus}` : "not calculated"} />
                    <Pair label="Review" value={row.review ? `${row.review.status}${row.review.reviewerName ? ` · ${row.review.reviewerName}` : ""}` : "none"} />
                    {/* The gate that decides whether an approval can travel at all. */}
                    <Pair label="Approval sent" value={row.review?.status === "approved"
                      ? row.approvalDropped
                        ? row.connectionCarriesApproval ? "not yet — queued as the next revision" : "no — this HRMS configuration cannot carry one"
                        : "yes"
                      : "not approved"} />
                    <Pair label="Delivery" value={row.outbox ? `revision ${row.outbox.revision} · ${row.outbox.status} · ${row.outbox.attempts} send(s)${row.outbox.lastErrorCode ? ` · ${row.outbox.lastErrorCode.replaceAll("_", " ")}` : ""}` : "nothing queued"} />
                    <Pair label="HRMS receipt" value={row.outbox?.receiptId ?? "not received"} />
                  </dl>
                  {row.workday?.visitIntegrityHolds ? <p className="mt-2">
                    <Link href="/compliance" className="text-(--pr-brand-600) underline">
                      Clear {row.workday.visitIntegrityHolds} visit-integrity case{row.workday.visitIntegrityHolds === 1 ? "" : "s"} in Location compliance
                    </Link> to let {row.workday.visitIntegrityHolds === 1 ? "that visit" : "those visits"} count.
                  </p> : null}
                  {row.workday?.reasons?.length ? <p className="mt-2">Evidence notes: {row.workday.reasons.map((r) => r.replaceAll("_", " ")).join(", ")}</p> : null}
                  {(row.payload || row.receipt) ? <details className="mt-2"><summary className="cursor-pointer">Exactly what was sent and returned</summary>
                    <pre className="mt-1 max-h-64 overflow-auto rounded bg-(--pr-surface) p-2">{JSON.stringify({ sent: row.payload, returned: row.receipt }, null, 2)}</pre>
                  </details> : null}
                </td></tr>}
              </Fragment>;
            })}</tbody>
          </table></div>
        </>)}
      </section>
    ) : (
      <section className="space-y-3 rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4">
        <h2 className="text-lg font-semibold">What the integration did</h2>
        <p className="text-sm text-(--pr-text-muted)">Imports, manual syncs, the nightly run and each delivery batch — including the ones that failed. Kept for 90 days.</p>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">Show<select className="pr-input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Everything</option>{Object.entries(KIND).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <Button variant="secondary" disabled={activity.isFetching} onClick={() => void activity.refetch()}>Refresh</Button>
        </div>
        {activity.isLoading && <p role="status">Loading activity…</p>}
        {activity.isError && <p role="alert">{activity.error.message}</p>}
        {activity.data && (activity.data.items.length === 0 ? <p className="text-sm">{activity.data.pending
          ? "The activity table has not been created on this server yet. Run prisma migrate deploy on the API, then refresh."
          : "Nothing recorded yet. Imports, syncs and nightly runs appear here from now on."}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr>{["When", "What", "Result", "Detail"].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>{activity.data.items.map((row) => <tr key={row.id} className="border-t border-(--pr-border) align-top">
              <td className="p-2 whitespace-nowrap">{when(row.createdAt)}</td>
              <td className="p-2 whitespace-nowrap">{KIND[row.kind] ?? row.kind}</td>
              <td className="p-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${
                row.status === "success" ? "border-emerald-300 text-emerald-700" : row.status === "partial" ? "border-amber-300 text-amber-700" : "border-red-300 text-red-700"}`}>{row.status}</span></td>
              <td className="p-2">{row.message}</td>
            </tr>)}</tbody>
          </table></div>
        ))}
      </section>
    )}
  </div>;
}

function Pair({ label, value }: { label: string; value: string }) {
  return <><dt className="text-(--pr-text-muted)">{label}</dt><dd>{value}</dd></>;
}

export default function Page() {
  return <ModuleGuard module="integrations" level="full"><Diagnostics /></ModuleGuard>;
}
