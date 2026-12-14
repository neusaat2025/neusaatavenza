"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileCheck2, Loader2 } from "lucide-react";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { usePermStore } from "@/stores/permStore";
import { ClientApprovalDrawer } from "@/components/clients/ClientApprovalDrawer";
import { PageHeader } from "@/components/ui/PageHeader";

type Row = {
  id: string; reference: string; clientType: string; operation: string; status: string;
  territoryId: string; submitterName: string; approverName: string | null;
  proposed: Record<string, unknown>; original: Record<string, unknown>; current?: Record<string, unknown>;
  reviewProposed?: Record<string, unknown>;
  changes?: Array<{ key: string; label: string; group: string; previous: unknown; proposed: unknown; changed: boolean }>;
  resolutionReason: string | null; revision: number; submittedAt: string; permittedActions: string[];
  workflow?: { phase: string; stage: string | null; holder: { name: string } | null; nextHolder: { name: string } | null; reason: string | null };
  candidates?: Array<{ id: string; name: string }>;
  history?: Array<{ id: string; action: string; actorName: string; toName: string; createdAt: string; comment: string }>;
};
const labels: Record<string, string> = { mine: "My submissions", assigned: "Awaiting my approval", history: "History", resolution: "Admin resolution", pending: "Awaiting approval", returned: "Returned for changes", approve: "Approve", reject: "Reject", return: "Return for changes", withdraw: "Withdraw", escalate: "Escalate one level", assign: "Assign reviewer", resubmit: "Resubmit", copy: "Copy as new submission" };
const label = (key: string) => labels[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, s => s.toUpperCase());
const display = (value: unknown) => value === undefined || value === null || value === "" ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);
/** Status as a badge, the same vocabulary the DCR and expense queues use. */
const statusTone = (status: string) =>
  status === "approved" ? "success"
  : status === "rejected" ? "danger"
  : status === "returned" ? "warning"
  : status === "withdrawn" ? "neutral"
  : "info" as const;
const TH = "pr-th text-sm font-medium";

function Approvals() {
  const can = usePermStore(s => s.can);
  const search = useSearchParams();
  const qc = useQueryClient();
  const [selected, setSelected] = useState(search.get("request") ?? "");
  const [view, setView] = useState(["mine", "assigned", "history", "resolution"].includes(search.get("view") ?? "") ? search.get("view")! : "mine");
  const [type, setType] = useState("");
  const [status, setStatus] = useState(search.get("status") ?? "");
  const [territory, setTerritory] = useState("");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("");
  const enabled = can("client_approvals");
  const list = useQuery({ queryKey: ["client-requests", view, type, status, territory, page], queryFn: () => api<{ items: Row[]; total: number; pendingCount: number; resolutionCount: number }>("/client-change-requests", { query: { view, type, status, territoryId: territory, page } }), enabled, refetchInterval: 60000 });
  const detail = useQuery({ queryKey: ["client-request", selected], queryFn: () => api<Row>(`/client-change-requests/${encodeURIComponent(selected)}`), enabled: enabled && !!selected });
  const action = useMutation({
    onMutate: () => setMessage(""),
    // The payload travels with the call rather than being read out of state.
    // Reading it at call time only worked while this component owned the
    // inputs; React batches updates, so setting them and calling `mutate` in
    // the same handler would send the values from before the click.
    mutationFn: (input: { name: string; proposed: Record<string, unknown>; comment: string; approverId?: string; geofenceRadiusMeters?: number }) =>
      api<{ id?: string; requestId?: string; status?: string }>(`/client-change-requests/${encodeURIComponent(selected)}/${input.name}`, { method: "POST", body: { revision: detail.data!.revision, comment: input.comment, approverId: input.approverId, proposed: input.proposed, geofenceRadiusMeters: input.geofenceRadiusMeters } }),
    onSuccess: (result) => {
      setMessage(result.status === "approved" ? "Client approved. The published details are now available."
        : result.status === "returned" ? "Returned for changes. Review the reason below." : "Request updated. The recorded history is shown below.");
      if (result.requestId) setSelected(result.requestId);
      qc.invalidateQueries({ queryKey: ["client-requests"] }); qc.invalidateQueries({ queryKey: ["client-request"] });
      for (const key of ["doctors", "chemists", "stockists", "farms", "alerts"]) qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const r = detail.data;
  function choose(id: string) { setSelected(id); setMessage(""); action.reset(); window.history.replaceState(null, "", `/client-approvals?request=${encodeURIComponent(id)}`); }
  if (!enabled) return <p>Client module access is required to view approvals.</p>;
  return <main className="space-y-6">
    <PageHeader eyebrow="Clients" title="Client approvals" description="Proposals stay private until approved. Existing clients retain their last published values." />
    <nav className="flex flex-wrap gap-2" aria-label="Approval queues">
      {Object.keys(labels).slice(0, 4).map(v => <Button key={v} variant={view === v ? "primary" : "secondary"} onClick={() => { setView(v); setPage(1); }}>{label(v)}{v === "assigned" ? ` (${list.data?.pendingCount ?? 0})` : v === "resolution" ? ` (${list.data?.resolutionCount ?? 0})` : ""}</Button>)}
    </nav>
    <div className="pr-toolbar">
      <select className="pr-input max-w-48" aria-label="Client type" value={type} onChange={e => { setType(e.target.value); setPage(1); }}><option value="">All client types</option>{["doctor", "chemist", "stockist", "farm"].map(t => <option key={t}>{t}</option>)}</select>
      <select className="pr-input max-w-52" aria-label="Status" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{["pending", "approved", "returned", "rejected", "withdrawn"].map(s => <option key={s} value={s}>{label(s)}</option>)}</select>
      <div className="min-w-60"><TerritoryCombobox value={territory} onChange={v => { setTerritory(v); setPage(1); }} /></div>
      <Button variant="secondary" onClick={() => { setTerritory(""); list.refetch(); detail.refetch(); }}>Refresh / clear Headquarter</Button>
    </div>
    {list.isError && <p role="alert">{list.error.message}</p>}
    {list.isLoading && <p>Loading requests…</p>}
    {/* The same table shell as the DCR and expense queues: sticky header,
        whole-row click into the review, status as a badge. This screen used to
        be a bare table with an underlined link in the first column, which read
        as a different product from every other list here. */}
    <div className="pr-panel">
      {list.data?.items.length === 0 ? (
        <EmptyState
          Icon={FileCheck2}
          title="Nothing in this queue"
          description="Client change requests matching these filters will appear here."
        />
      ) : (
        <div className="pr-table-scroll">
          <table className="w-full text-base">
            <thead className="pr-table-sticky-header">
              <tr className="text-left" style={{ background: "var(--pr-surface-raised)" }}>
                {["Reference / client", "Change", "Headquarter", "Submitter", "Reviewer", "Status", "Submitted"].map(h =>
                  <th key={h} className={TH} style={{ color: "var(--pr-text-secondary)" }}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {list.data?.items.map((row, i) =>
                <tr
                  key={row.id}
                  onClick={() => choose(row.id)}
                  onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(row.id); } }}
                  tabIndex={0}
                  aria-label={`Review ${display(row.proposed.name)}, ${row.reference}`}
                  className="pr-row pr-row-enter border-t cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-(--pr-brand-500)"
                  style={{ borderColor: "var(--pr-border)", animationDelay: `${i * 28}ms` }}
                >
                  <td className="pr-td">
                    <div className="font-medium">{display(row.proposed.name)}</div>
                    <div className="mt-0.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>{row.reference}</div>
                  </td>
                  <td className="pr-td">{label(row.clientType)} · {row.operation === "create" ? "New client" : "Edit"}</td>
                  <td className="pr-td">{display(row.proposed.territory)}</td>
                  <td className="pr-td">{row.submitterName}</td>
                  <td className="pr-td">{row.workflow?.holder?.name ?? row.approverName ?? <span style={{ color: "var(--pr-text-muted)" }}>Completed</span>}</td>
                  <td className="pr-td"><Badge tone={statusTone(row.status)}>{label(row.status)}</Badge></td>
                  <td className="pr-td whitespace-nowrap">{new Date(row.submittedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</td>
                </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </div>
    <div className="flex items-center gap-4"><Button variant="secondary" disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</Button><span>Page {page} · {list.data?.total ?? 0} requests</span><Button variant="secondary" disabled={page * 30 >= (list.data?.total ?? 0)} onClick={() => setPage(p => p + 1)}>Next</Button></div>
    {!!selected && !r && (
      <>
        <button className="fixed inset-0 z-50 bg-black/50" aria-label="Close approval" onClick={() => setSelected("")} />
        <aside
          className="fixed top-0 right-0 bottom-0 z-50 flex w-full flex-col p-6 sm:w-140"
          style={{ background: "var(--pr-surface)" }}
          role="dialog"
          aria-modal="true"
          aria-label="Client change request"
        >
          <div className="flex items-center justify-between border-b pb-4" style={{ borderColor: "var(--pr-border)" }}>
            <h2 className="font-semibold">Client approval</h2>
            <Button variant="secondary" onClick={() => setSelected("")}>Close</Button>
          </div>
          <div className="flex flex-1 items-center justify-center">
            {detail.isError ? (
              <div className="max-w-sm space-y-4 text-center" role="alert">
                <p className="font-semibold">Could not open this approval</p>
                <p className="text-sm" style={{ color: "var(--pr-danger-600)" }}>{detail.error.message}</p>
                <Button onClick={() => detail.refetch()}>Retry</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2" aria-live="polite">
                <Loader2 size={18} className="animate-spin" /> Loading approval…
              </div>
            )}
          </div>
        </aside>
      </>
    )}
    {/* The review opens over the queue rather than below it. Appended to the
        page, deciding a request meant scrolling past every row to reach it and
        back up to find the next one. */}
    <ClientApprovalDrawer
      request={r ?? null}
      busy={action.isPending}
      error={action.isError ? action.error.message : null}
      message={message || null}
      onClose={() => { setSelected(""); setMessage(""); action.reset(); window.history.replaceState(null, "", "/client-approvals"); }}
      onAct={(name, proposed, comment, approverId, geofenceRadiusMeters) => action.mutate({ name, proposed, comment, approverId, geofenceRadiusMeters })}
    />
  </main>;
}
export default function ClientApprovalsPage() { return <Suspense fallback={<p>Loading approvals…</p>}><Approvals /></Suspense>; }
