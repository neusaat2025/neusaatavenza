"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TextInput, type FormValues } from "@/components/people/fields";
import { Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { hours } from "@/lib/attendance";
import { errorText, fmtDay } from "@/lib/hr";
import { LEAVE_STATUS_LABEL, LEAVE_STATUS_TONE } from "@/lib/leave";
import { overtime, type Overtime, type OvertimeDecision } from "@/lib/shifts";

/** Where the hours came from, and whether attendance has changed since the claim. */
function HoursSource({ item }: { item: Overtime }) {
  if (item.attendanceHours !== null && item.attendanceHours !== item.totalHours) {
    return <span style={{ color: "var(--pr-warning-600)" }}>Attendance now says {hours(item.attendanceHours)}</span>;
  }
  if (item.attendanceHours !== null) return <span style={muted}>Matches attendance</span>;
  return <span style={{ color: "var(--pr-warning-600)" }}>{item.hoursVerified ? "No longer in attendance" : "Entered by the employee, not in attendance"}</span>;
}

/** Overtime claims, for the person's own list, an approver or HR. */
export function OvertimeTable({ items, showName, action }: { items: Overtime[]; showName: boolean; action?: (item: Overtime) => React.ReactNode }) {
  return (
    <Table head={[...(showName ? ["Name"] : []), "Date worked", "Hours", "Overtime", "Status", ...(action ? [""] : [])]}>
      {items.map((o) => {
        const notes = o.steps.filter((s) => s.decisionNote);
        return (
          <Row key={o.id}>
            {showName && <td className="px-4 py-3"><div className="font-medium">{o.user.name}</div><div className="text-xs" style={muted}>{o.user.employeeCode}</div></td>}
            <td className="px-4 py-3">
              {fmtDay(o.workedDate)}
              {o.notes && <div className="max-w-72 break-words text-xs" style={muted}>{o.notes}</div>}
            </td>
            <td className="px-4 py-3 tabular-nums">{hours(o.totalHours)}<div className="text-xs"><HoursSource item={o} /></div></td>
            <td className="px-4 py-3 tabular-nums">{hours(o.overtimeHours)}<div className="text-xs" style={muted}>at {o.rate} times pay</div></td>
            <td className="px-4 py-3">
              <Badge tone={LEAVE_STATUS_TONE[o.status]}>{LEAVE_STATUS_LABEL[o.status]}</Badge>
              {o.waitingFor && (
                <div className="mt-1 text-xs" style={muted}>
                  Waiting for {o.waitingFor.name}{o.steps.length > 1 ? `, level ${o.currentLevel} of ${o.steps.length}` : ""}
                </div>
              )}
              {notes.map((s) => <div key={s.level} className="mt-1 max-w-64 break-words text-xs" style={muted}>{s.decidedBy}: {s.decisionNote}</div>)}
            </td>
            {action && <td className="px-4 py-3 text-right">{action(o)}</td>}
          </Row>
        );
      })}
    </Table>
  );
}

export function OvertimeDecisionModal({ item, asHr, onClose }: { item: Overtime; asHr: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const note = (form.note ?? "").trim();
  const save = useMutation({
    mutationFn: (decision: OvertimeDecision["decision"]) => overtime.decide(item.id, { decision, level: item.currentLevel, note: note || undefined }, asHr),
    onSuccess: ({ claim }) => {
      toast({ title: claim.waitingFor ? `Approved. Next: ${claim.waitingFor.name}` : claim.status === "approved" ? "Approved" : "Rejected", tone: "success" });
      onClose();
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["overtime"] }),
  });
  return (
    <Modal open onClose={onClose} title={`${item.user.name}'s overtime claim`} protectUnsaved dirty={note !== ""}>
      <div className="space-y-4 text-sm">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div>
          <div className="font-medium">{hours(item.overtimeHours)} overtime on {fmtDay(item.workedDate)}</div>
          <div style={muted}>{hours(item.totalHours)} worked. Overtime starts after {hours(item.thresholdHours)}, at {item.rate} times pay.</div>
          <div><HoursSource item={item} /></div>
        </div>
        {item.notes && <p className="whitespace-pre-wrap break-words">{item.notes}</p>}
        {item.steps.length > 1 && (
          <ol className="space-y-1" aria-label="Approval levels">
            {item.steps.map((s) => (
              <li key={s.level} style={s.level === item.currentLevel ? { fontWeight: 600 } : muted}>
                Level {s.level}, {s.approver}: {s.decidedBy ? `${LEAVE_STATUS_LABEL[s.status].toLowerCase()} by ${s.decidedBy}` : s.level === item.currentLevel ? "your decision now" : "after this level"}
              </li>
            ))}
          </ol>
        )}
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
