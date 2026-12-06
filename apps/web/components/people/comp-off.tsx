"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { quarterHours } from "@/lib/attendance";
import { errorText, fmtDay } from "@/lib/hr";
import { LEAVE_STATUS_LABEL, LEAVE_STATUS_TONE, WORK_TYPE_LABEL, dayCount, leave, type CompOff, type Decision } from "@/lib/leave";

/** Comp-off requests, for the person's own list, an approver or an admin. */
export function CompOffTable({ items, showName, action }: { items: CompOff[]; showName: boolean; action?: (item: CompOff) => React.ReactNode }) {
  return (
    <Table head={[...(showName ? ["Name"] : []), "Date worked", "Earned", "Use by", "Status", ...(action ? [""] : [])]}>
      {items.map((c) => (
        <Row key={c.id}>
          {showName && <td className="px-4 py-3 font-medium">{c.user.name}</td>}
          <td className="px-4 py-3">
            {fmtDay(c.workedDate)}
            <div className="max-w-72 break-words text-xs" style={muted}>{WORK_TYPE_LABEL[c.workType]}, {c.hoursWorked} hours{c.notes ? `. ${c.notes}` : ""}</div>
          </td>
          <td className="px-4 py-3">{dayCount(c.days)}</td>
          <td className="px-4 py-3">{fmtDay(c.expiresAt)}</td>
          <td className="px-4 py-3">
            <Badge tone={LEAVE_STATUS_TONE[c.status]}>{LEAVE_STATUS_LABEL[c.status]}</Badge>
            {c.decisionNote && <div className="mt-1 max-w-64 break-words text-xs" style={muted}>{c.decisionNote}</div>}
          </td>
          {action && <td className="px-4 py-3 text-right">{action(c)}</td>}
        </Row>
      ))}
    </Table>
  );
}

export function MyCompOff({ canWrite, today }: { canWrite: boolean; today: string }) {
  const q = useQuery({ queryKey: ["leave", "comp-off", "mine"], queryFn: leave.myCompOff });
  // Days off the person worked, from attendance. Empty when the plan has no attendance.
  const suggested = useQuery({ queryKey: ["leave", "comp-off", "suggestions"], queryFn: leave.compOffSuggestions, enabled: canWrite });
  const [claiming, setClaiming] = useState<{ workedDate: string; hoursWorked: string } | null>(null);
  return (
    <section aria-label="Comp-off" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Comp-off</h2>
        {canWrite && <Button size="sm" variant="secondary" onClick={() => setClaiming({ workedDate: "", hoursWorked: "8" })}><Plus size={14} aria-hidden /> Claim comp-off</Button>}
      </div>
      {!!suggested.data?.items.length && (
        <div className="pr-panel space-y-2 px-4 py-3 text-sm" aria-label="Days you could claim">
          <p className="font-medium">Your attendance shows you worked on these days off</p>
          <ul className="space-y-2">
            {suggested.data.items.map((s) => (
              <li key={s.date} className="flex flex-wrap items-center justify-between gap-2">
                <span>{fmtDay(s.date)} <span style={muted}>{s.reason}{s.workedHours ? `, ${s.workedHours} hours` : ""}</span></span>
                <Button size="sm" aria-label={`Claim comp-off for ${fmtDay(s.date)}`} onClick={() => setClaiming({ workedDate: s.date, hoursWorked: s.workedHours === null ? "" : String(quarterHours(s.workedHours)) })}>Claim</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0
        ? <p className="text-sm" style={muted}>If you work on a holiday, a weekly off or an extra day, claim the time back here.</p>
        : <CompOffTable items={q.data.items} showName={false} />}
      {claiming && <ClaimModal today={today} initial={claiming} onClose={() => setClaiming(null)} />}
    </section>
  );
}

function ClaimModal({ today, initial, onClose }: { today: string; initial: FormValues; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>(initial);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => leave.claimCompOff({ workedDate: form.workedDate, hoursWorked: Number(form.hoursWorked), notes: form.notes || null }),
    onSuccess: ({ compOff }) => {
      void qc.invalidateQueries({ queryKey: ["leave"] });
      void qc.invalidateQueries({ queryKey: ["overtime"] }); // a claimed day is no longer suggested for overtime
      toast({ title: compOff.status === "approved" ? `${dayCount(compOff.days)} added` : "Comp-off sent for approval", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title="Claim comp-off" description="8 hours or more earns one day. Less than that earns half a day." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={set} name="workedDate" label="Date worked" type="date" required hint={`Up to today, ${fmtDay(today)}`} />
        <TextInput form={form} set={set} name="hoursWorked" label="Hours worked" type="number" required />
        <TextInput form={form} set={set} name="notes" label="What did you work on?" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Send claim</Button>
        </div>
      </form>
    </Modal>
  );
}

export function CompOffDecisionModal({ item, asAdmin, onClose }: { item: CompOff; asAdmin: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const note = (form.note ?? "").trim();
  const save = useMutation({
    mutationFn: (decision: Decision["decision"]) => leave.decideCompOff(item.id, { decision, note: note || undefined }, asAdmin),
    onSuccess: (_, decision) => { toast({ title: decision === "approved" ? "Approved" : "Rejected", tone: "success" }); onClose(); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave"] }),
  });
  return (
    <Modal open onClose={onClose} title={`${item.user.name}'s comp-off claim`} protectUnsaved dirty={note !== ""}>
      <div className="space-y-4 text-sm">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div>
          <div className="font-medium">{dayCount(item.days)} for {fmtDay(item.workedDate)}</div>
          <div style={muted}>{WORK_TYPE_LABEL[item.workType]}, {item.hoursWorked} hours. Must be used by {fmtDay(item.expiresAt)}.</div>
        </div>
        {item.notes && <p className="whitespace-pre-wrap break-words">{item.notes}</p>}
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
