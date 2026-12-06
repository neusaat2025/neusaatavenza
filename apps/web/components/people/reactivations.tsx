"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { STATUS_LABEL, errorText, fmtDay, hr, type EmploymentStatus } from "@/lib/hr";
import { documents, reactivations, type Reactivation } from "@/lib/hrTools";

const when = (iso: string) => fmtDay(iso.slice(0, 10));

/** Requests waiting for the signed-in person. Shows nothing when there are none. */
export function ReactivationsForMe() {
  const q = useQuery({ queryKey: ["hr", "reactivations", "mine"], queryFn: reactivations.mine });
  const [open, setOpen] = useState<Reactivation | null>(null);
  if (!q.data?.items.length) return null;
  return (
    <section id="approvals" aria-label="Reactivations to approve" className="space-y-3">
      <h2 className="text-sm font-semibold">Waiting for your approval</h2>
      <Table head={["Employee", "Asked by", "Why", ""]}>
        {q.data.items.map((r) => (
          <Row key={r.id}>
            <td className="px-4 py-3"><div className="font-medium">{r.user.name}</div><div className="text-xs" style={muted}>{r.user.employeeCode} · now {STATUS_LABEL[r.fromStatus as EmploymentStatus] ?? r.fromStatus}</div></td>
            <td className="px-4 py-3">{r.requestedBy.name}<div className="text-xs" style={muted}>{when(r.createdAt)}</div></td>
            <td className="max-w-72 break-words px-4 py-3">{r.reason}</td>
            <td className="px-4 py-3 text-right"><Button size="sm" aria-label={`Review ${r.user.name}`} onClick={() => setOpen(r)}>Review</Button></td>
          </Row>
        ))}
      </Table>
      {open && <Decide request={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Decide({ request, onClose }: { request: Reactivation; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const note = (form.note ?? "").trim();
  const save = useMutation({
    mutationFn: (decision: "approved" | "rejected") => reactivations.decide(request.id, { decision, note: note || undefined }),
    onSuccess: (_, d) => { toast({ title: d === "approved" ? `${request.user.name} is active again` : "Rejected", tone: "success" }); onClose(); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["hr"] }),
  });
  return (
    <Modal open onClose={onClose} title={`Make ${request.user.name} active again?`} protectUnsaved dirty={note !== ""}>
      <div className="space-y-4 text-sm">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <p>{request.requestedBy.name} asked on {when(request.createdAt)}: <span className="italic">{request.reason}</span></p>
        <p style={muted}>Approving lets them sign in again and uses one user from your plan.</p>
        <TextInput form={form} set={(k, v) => setForm({ [k]: v })} name="note" label="Note" hint="Needed if you reject. The person who asked can read it." />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          <Button variant="destructive" disabled={note.length < 3 || save.isPending} onClick={() => save.mutate("rejected")}>Reject</Button>
          <Button loading={save.isPending} onClick={() => save.mutate("approved")}>Approve</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Every waiting request in the company, for HR, with a way to withdraw one. */
export function WaitingReactivations() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["hr", "reactivations", "pending"], queryFn: () => reactivations.all("pending") });
  const cancel = useMutation({
    mutationFn: (id: string) => reactivations.cancel(id),
    onSuccess: () => toast({ title: "Request withdrawn", tone: "success" }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["hr", "reactivations"] }),
  });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data?.items.length) return null;
  return (
    <section aria-label="Reactivation requests" className="space-y-2">
      <h2 className="text-sm font-semibold">Reactivations waiting for approval</h2>
      <ul className="pr-panel divide-y text-sm" style={{ borderColor: "var(--pr-border)" }}>
        {q.data.items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <span><Link href={`/people/employees/${r.user.id}`} className="font-medium hover:underline">{r.user.name}</Link> <span style={muted}>waiting for {r.approver.name} since {when(r.createdAt)}</span></span>
            <Button size="sm" variant="ghost" disabled={cancel.isPending} aria-label={`Withdraw the request for ${r.user.name}`} onClick={() => cancel.mutate(r.id)}>Withdraw</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Documents that have expired or will within 30 days, for HR. */
export function ExpiringDocuments() {
  const q = useQuery({ queryKey: ["hr", "documents", "expiring"], queryFn: () => documents.expiring(30) });
  if (!q.data?.items.length) return null;
  return (
    <section aria-label="Documents expiring" className="space-y-2">
      <h2 className="text-sm font-semibold">Documents expired or expiring in 30 days</h2>
      <ul className="pr-panel divide-y text-sm" style={{ borderColor: "var(--pr-border)" }}>
        {q.data.items.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <span><Link href={`/people/employees/${d.userId}`} className="font-medium hover:underline">{d.user?.name}</Link> <span style={muted}>{d.title}</span></span>
            <Badge tone={d.expiresAt! < q.data.today ? "danger" : "warning"}>{d.expiresAt! < q.data.today ? "Expired" : "Expires"} {fmtDay(d.expiresAt)}</Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The company owner turns reactivation approval on and names the approver. Others see the setting. */
export function ReactivationSettings({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["hr", "reactivations", "settings"], queryFn: reactivations.settings });
  const managers = useQuery({ queryKey: ["hr", "managers"], queryFn: hr.managers, enabled: isOwner });
  const [form, setForm] = useState<{ enabled: boolean; approverId: string } | null>(null);
  const current = form ?? (q.data ? { enabled: q.data.enabled, approverId: q.data.approver?.id ?? "" } : null);
  const save = useMutation({
    mutationFn: () => reactivations.saveSettings({ enabled: current!.enabled, approverId: current!.approverId || null }),
    onSuccess: () => { setForm(null); void qc.invalidateQueries({ queryKey: ["hr", "reactivations"] }); toast({ title: "Reactivation approval saved", tone: "success" }); },
  });
  if (q.isError) return null;
  if (!current || !q.data) return null;
  const options = managers.data?.items ?? [];
  return (
    <section aria-label="Reactivation approval" className="pr-panel space-y-3 p-4 text-sm">
      <div>
        <h2 className="font-semibold">Reactivation approval</h2>
        <p style={muted}>When on, making somebody active again after leave, inactive or terminated needs this person&apos;s approval. You (the owner) and the approver can still do it directly.</p>
      </div>
      {q.data.approver && !q.data.approver.active && <p className="pr-alert pr-alert-warning">The approver, {q.data.approver.name}, is no longer active, so nobody can be reactivated except by you. Choose another approver.</p>}
      {isOwner ? (
        <>
          <FormError message={save.isError ? errorText(save.error) : null} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={current.enabled} onChange={(e) => setForm({ ...current, enabled: e.target.checked })} /> Needs approval</label>
          <label className="block max-w-sm">
            <span className="mb-1 block text-xs font-medium">Approver</span>
            <select aria-label="Approver" className="pr-select" value={current.approverId} onChange={(e) => setForm({ ...current, approverId: e.target.value })}>
              <option value="">Nobody chosen</option>
              {q.data.approver && !options.some((o) => o.id === q.data.approver!.id) && <option value={q.data.approver.id}>{q.data.approver.name}</option>}
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.designation ? ` (${o.designation})` : ""}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!form} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </>
      ) : (
        <p>{q.data.enabled ? `On. ${q.data.approver?.name ?? "Nobody"} approves.` : "Off."} Only the company owner can change this.</p>
      )}
    </section>
  );
}
