"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TextInput } from "@/components/people/fields";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import {
  LEAVE_LABEL, LEAVE_STATUS_LABEL, LEAVE_STATUS_TONE, dayCount, leave, leaveDates, waitingRevocation,
  type BalanceSheet, type Decision, type LeaveRequest,
} from "@/lib/leave";

export const muted = { color: "var(--pr-text-secondary)" };
const line = { borderColor: "var(--pr-border)" };

export function Loading() {
  return <p role="status" className="text-sm" style={muted}>Loading…</p>;
}

export function LoadError({ error }: { error: unknown }) {
  return <div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(error)}</div>;
}

/** An empty heading becomes a hidden "Actions" heading. */
export function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    // Relative, so the hidden heading scrolls with the table and cannot widen the page.
    <div className="pr-panel relative overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b text-xs uppercase tracking-wide" style={{ ...line, ...muted }}>
            {head.map((h, i) => <th key={`${i}:${h}`} scope="col" className="px-4 py-3">{h || <span className="sr-only">Actions</span>}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Row({ children }: { children: React.ReactNode }) {
  return <tr className="border-b align-top last:border-0" style={line}>{children}</tr>;
}

export function StatusCell({ request }: { request: LeaveRequest }) {
  const latest = request.revocations[0];
  return (
    <td className="px-4 py-3">
      <Badge tone={LEAVE_STATUS_TONE[request.status]}>{LEAVE_STATUS_LABEL[request.status]}</Badge>
      {request.decisionNote && <div className="mt-1 max-w-64 break-words text-xs" style={muted}>{request.decisionNote}</div>}
      {latest?.status === "pending" && <div className="mt-1 text-xs" style={muted}>Asked to take this back</div>}
      {latest?.status === "rejected" && <div className="mt-1 max-w-64 break-words text-xs" style={muted}>Take-back rejected: {latest.decisionNote}</div>}
    </td>
  );
}

export function BalanceTable({ sheet }: { sheet: BalanceSheet }) {
  const value = (n: number | null) => (n === null ? "No limit" : n);
  return (
    <Table head={["Leave", "For the year", "Available so far", "Comp-off earned", "Adjusted", "Waiting", "Approved", "Left"]}>
      {sheet.balances.map((b) => (
        <Row key={b.leaveType}>
          <td className="px-4 py-3">
            <div className="font-medium">{LEAVE_LABEL[b.leaveType]}</div>
            {!b.allowedNow && <div className="text-xs" style={muted}>Not available during probation</div>}
            {b.accrual === "monthly" && <div className="text-xs" style={muted}>Added each month</div>}
          </td>
          <td className="px-4 py-3 tabular-nums">{value(b.entitlement)}</td>
          <td className="px-4 py-3 tabular-nums">{value(b.accrued)}</td>
          <td className="px-4 py-3 tabular-nums">{b.credited || "—"}</td>
          <td className="px-4 py-3 tabular-nums">{b.adjustment > 0 ? `+${b.adjustment}` : b.adjustment}</td>
          <td className="px-4 py-3 tabular-nums">{b.pending}</td>
          <td className="px-4 py-3 tabular-nums">{b.used}</td>
          <td className="px-4 py-3 font-semibold tabular-nums">{value(b.remaining)}</td>
        </Row>
      ))}
    </Table>
  );
}

/** Approve or reject new leave, or a request to take approved leave back. */
export function DecisionModal({ request, asAdmin, onClose }: { request: LeaveRequest; asAdmin: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Record<string, string>>({});
  const takeBack = waitingRevocation(request);
  const note = (form.note ?? "").trim();
  const save = useMutation({
    mutationFn: (decision: Decision["decision"]) => {
      const body = { decision, note: note || undefined };
      return takeBack ? leave.decideTakeBack(takeBack.id, body, asAdmin) : leave.decide(request.id, body, asAdmin);
    },
    onSuccess: (_, decision) => {
      toast({ title: decision === "approved" ? "Approved" : "Rejected", tone: "success" });
      onClose();
    },
    // Also after an error: somebody else may have just decided it.
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave"] }),
  });
  return (
    <Modal
      open onClose={onClose} protectUnsaved dirty={note !== ""}
      title={takeBack ? `Take back ${request.user.name}'s leave?` : `${request.user.name}'s leave request`}
      description={takeBack ? "Approving cancels the leave and returns the days." : undefined}
    >
      <div className="space-y-4 text-sm">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div>
          <div className="font-medium">{LEAVE_LABEL[request.leaveType]}, {dayCount(request.days)}</div>
          <div style={muted}>{leaveDates(request)}</div>
          {request.appliedForThem && <div style={muted}>A manager or admin applied for them.</div>}
        </div>
        <p className="whitespace-pre-wrap break-words">{takeBack ? takeBack.reason : request.reason}</p>
        <TextInput form={form} set={(key, value) => setForm({ [key]: value })} name="note" label="Note" hint="Needed if you reject. The employee can read it." />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          <Button variant="destructive" disabled={note.length < 3 || save.isPending} onClick={() => save.mutate("rejected")}>Reject</Button>
          <Button loading={save.isPending} onClick={() => save.mutate("approved")}>Approve</Button>
        </div>
      </div>
    </Modal>
  );
}
