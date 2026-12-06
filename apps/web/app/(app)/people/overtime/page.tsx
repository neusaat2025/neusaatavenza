"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { OvertimeDecisionModal, OvertimeTable } from "@/components/people/overtime";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { hours } from "@/lib/attendance";
import { errorText, fmtDay } from "@/lib/hr";
import { overtime, type Overtime } from "@/lib/shifts";
import { usePermStore } from "@/stores/permStore";

export default function MyOvertimePage() {
  return <ModuleGuard module="hr_my_overtime"><MyOvertime /></ModuleGuard>;
}

/** `attendanceHours` is set when the day was picked from attendance. */
interface Claiming { date: string; attendanceHours: number | null }

function MyOvertime() {
  const canWrite = usePermStore((s) => s.can)("hr_my_overtime", "write");
  const mine = useQuery({ queryKey: ["overtime", "mine"], queryFn: overtime.mine });
  const suggested = useQuery({ queryKey: ["overtime", "suggestions"], queryFn: overtime.suggestions, enabled: canWrite });
  const waiting = useQuery({ queryKey: ["overtime", "approvals"], queryFn: overtime.approvals });
  const [claiming, setClaiming] = useState<Claiming | null>(null);
  const [open, setOpen] = useState<Overtime | null>(null);
  const rules = mine.data?.rules;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="My overtime"
        description={rules ? `Overtime is the time you work past your shift's length. Without a shift, it starts after ${hours(rules.thresholdHours)} in a day. New claims are at ${rules.rate} times pay.` : "Claim the extra hours you worked."}
        actions={canWrite ? <Button onClick={() => setClaiming({ date: "", attendanceHours: null })}><Plus size={16} aria-hidden /> Claim overtime</Button> : undefined}
      />
      {waiting.isError && <LoadError error={waiting.error} />}
      {!!waiting.data?.items.length && (
        <section aria-label="Claims for you to decide" className="space-y-3">
          <h2 className="text-sm font-semibold">Waiting for your decision</h2>
          <OvertimeTable items={waiting.data.items} showName action={(o) => canWrite && <Button size="sm" aria-label={`Review ${o.user.name}'s overtime`} onClick={() => setOpen(o)}>Review</Button>} />
        </section>
      )}
      {suggested.isError && <LoadError error={suggested.error} />}
      {!!suggested.data?.items.length && (
        <section className="pr-panel space-y-2 px-4 py-3 text-sm" aria-label="Days you could claim">
          <p className="font-medium">You worked past your shift on these days</p>
          <ul className="max-h-72 space-y-2 overflow-y-auto">
            {suggested.data.items.map((s) => (
              <li key={s.date} className="flex flex-wrap items-center justify-between gap-2">
                <span>{fmtDay(s.date)} <span style={muted}>{hours(s.workedHours)} worked, {hours(s.overtimeHours)} overtime</span></span>
                <Button size="sm" aria-label={`Claim overtime for ${fmtDay(s.date)}`} onClick={() => setClaiming({ date: s.date, attendanceHours: s.workedHours })}>Claim</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="My claims" className="space-y-3">
        <h2 className="text-sm font-semibold">My claims</h2>
        {mine.isError ? <LoadError error={mine.error} /> : !mine.data ? <Loading /> : mine.data.items.length === 0
          ? <p className="text-sm" style={muted}>You have not claimed any overtime yet.</p>
          : <OvertimeTable items={mine.data.items} showName={false} />}
      </section>
      {claiming && <ClaimModal initial={claiming} onClose={() => setClaiming(null)} />}
      {open && <OvertimeDecisionModal item={open} asHr={false} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ClaimModal({ initial, onClose }: { initial: Claiming; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ workedDate: initial.date });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => overtime.claim({ workedDate: form.workedDate, totalHours: form.totalHours ? Number(form.totalHours) : null, notes: form.notes || null }),
    onSuccess: ({ claim }) => {
      void qc.invalidateQueries({ queryKey: ["overtime"] });
      void qc.invalidateQueries({ queryKey: ["leave"] }); // a claimed day is no longer suggested for comp-off
      toast({ title: `${hours(claim.overtimeHours)} overtime sent to ${claim.waitingFor?.name ?? "HR"}`, tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title="Claim overtime" description="A day can be claimed as overtime or comp-off, not both." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        {initial.attendanceHours !== null ? (
          <p className="text-sm">{fmtDay(initial.date)}, {hours(initial.attendanceHours)} worked according to your attendance.</p>
        ) : (
          <>
            <TextInput form={form} set={set} name="workedDate" label="Date worked" type="date" required />
            <TextInput form={form} set={set} name="totalHours" label="All hours worked that day" type="number" hint="Used only if your attendance has no hours for that day. Your approver will see that you entered them." />
          </>
        )}
        <TextInput form={form} set={set} name="notes" label="What did you work on?" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Send claim</Button>
        </div>
      </form>
    </Modal>
  );
}
