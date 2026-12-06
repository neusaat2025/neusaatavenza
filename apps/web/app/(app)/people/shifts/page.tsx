"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { OvertimeDecisionModal, OvertimeTable } from "@/components/people/overtime";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { hours } from "@/lib/attendance";
import { errorText } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { LEAVE_STATUS_LABEL } from "@/lib/leave";
import { overtime, shifts, type Overtime, type OvertimeSettings, type Shift } from "@/lib/shifts";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const TABS = [{ id: "claims", label: "Overtime claims" }, { id: "shifts", label: "Shifts" }, { id: "rules", label: "Overtime rules" }];
const PAGE = 25;

export default function ShiftsPage() {
  return <ModuleGuard module="hr_shifts"><ShiftsBody /></ModuleGuard>;
}

function useAccess() {
  const can = usePermStore((s) => s.can);
  return { canWrite: can("hr_shifts", "write"), canFull: can("hr_shifts", "full") };
}

function ShiftsBody() {
  const companyHr = useCompanyHr("hr_shifts");
  const [tab, setTab] = useState("claims");
  if (!companyHr) return <EmptyState Icon={Clock} title="Company admins and HR only" description="Use My overtime to claim, or to decide claims waiting for you." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Shifts and overtime" description="Shifts for the whole company, the overtime rules, and everybody's claims." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Shift sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "claims" && <Claims />}
        {tab === "shifts" && <Shifts />}
        {tab === "rules" && <Rules />}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- claims */

function Claims() {
  const { canWrite } = useAccess();
  const myId = useAuthStore((s) => s.user?.id);
  const [status, setStatus] = useState("pending");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Overtime | null>(null);
  const q = useQuery({
    queryKey: ["overtime", "all", status, page],
    queryFn: () => overtime.all({ status: status || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total } = q.data;
  return (
    <div className="space-y-4">
      <select aria-label="Status" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="pending">Waiting for a decision</option>
        {(["approved", "rejected"] as const).map((s) => <option key={s} value={s}>{LEAVE_STATUS_LABEL[s]}</option>)}
        <option value="">All</option>
      </select>
      <p className="text-xs" style={muted}>You can decide a claim at its current level if its approver cannot. The decision is kept with your name.</p>
      {items.length === 0 ? <EmptyState Icon={Clock} title="No overtime claims" description="Nothing matches this status." /> : (
        <OvertimeTable items={items} showName action={(o) => {
          if (o.status !== "pending") return null;
          if (o.user.id === myId) return <span className="text-xs" style={muted}>Somebody else must decide</span>;
          return canWrite && <Button size="sm" aria-label={`Review ${o.user.name}'s overtime`} onClick={() => setOpen(o)}>Review</Button>;
        }} />
      )}
      {total > PAGE && <Pagination page={page} pageCount={Math.ceil(total / PAGE)} onPageChange={setPage} totalItems={total} pageSize={PAGE} />}
      {open && <OvertimeDecisionModal item={open} asHr onClose={() => setOpen(null)} />}
    </div>
  );
}

/* ----------------------------------------------------------------- shifts */

function Shifts() {
  const { canWrite, canFull } = useAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["shifts"], queryFn: shifts.list });
  const [editing, setEditing] = useState<Shift | "new" | null>(null);
  const [removing, setRemoving] = useState<Shift | null>(null);
  const action = {
    onError: (e: unknown) => toast({ title: errorText(e), tone: "danger" as const }),
    onSettled: () => { setRemoving(null); void qc.invalidateQueries({ queryKey: ["shifts"] }); },
  };
  const toggle = useMutation({ mutationFn: (s: Shift) => shifts.save(s.id, { isActive: !s.isActive }), ...action });
  const remove = useMutation({ mutationFn: (s: Shift) => shifts.remove(s.id), ...action });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <div className="space-y-4">
      <p className="text-sm" style={muted}>
        When a day is saved with both times, it gets the shift that overlaps the worked time most. Changing a shift affects only days saved afterwards.
      </p>
      {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add shift</Button>}
      {q.data.items.length === 0 ? <EmptyState Icon={Clock} title="No shifts yet" description="Add your working hours to see who is late or leaves early." /> : (
        <Table head={["Shift", "Times", "Length", "Minimum", "Grace period", "Status", ""]}>
          {q.data.items.map((s) => (
            <Row key={s.id}>
              <td className="px-4 py-3"><div className="font-medium">{s.name}</div><div className="text-xs" style={muted}>{s.code}</div></td>
              <td className="px-4 py-3 tabular-nums">{s.startTime} to {s.endTime}{s.nightShift && <div className="text-xs" style={muted}>Ends the next day</div>}</td>
              <td className="px-4 py-3 tabular-nums">{hours(s.actualHours)}</td>
              <td className="px-4 py-3 tabular-nums">{hours(s.minHours)}</td>
              <td className="px-4 py-3 tabular-nums">{s.graceMinutes} min</td>
              <td className="px-4 py-3"><Badge tone={s.isActive ? "success" : "neutral"}>{s.isActive ? "Active" : "Inactive"}</Badge></td>
              <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                {canWrite && <Button size="sm" variant="secondary" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>Edit</Button>}
                {canWrite && <Button size="sm" variant="secondary" aria-label={`${s.isActive ? "Make inactive" : "Make active"}: ${s.name}`} disabled={toggle.isPending} onClick={() => toggle.mutate(s)}>{s.isActive ? "Make inactive" : "Make active"}</Button>}
                {canFull && <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => setRemoving(s)}>Delete</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
      {editing && <ShiftModal shift={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {removing && (
        <Modal open onClose={() => setRemoving(null)} title={`Delete ${removing.name}?`} description="Only a shift that no attendance uses can be deleted. Otherwise, make it inactive.">
          <div className="flex justify-end gap-2">
            <Button variant="secondary" data-modal-close>Cancel</Button>
            <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate(removing)}>Delete</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ShiftModal({ shift, onClose }: { shift: Shift | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({
    name: shift?.name ?? "", code: shift?.code ?? "", startTime: shift?.startTime ?? "09:00", endTime: shift?.endTime ?? "18:00",
    actualHours: String(shift?.actualHours ?? 9), minHours: String(shift?.minHours ?? 8), graceMinutes: String(shift?.graceMinutes ?? 15),
  });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => shifts.save(shift?.id ?? null, {
      name: form.name, code: form.code, startTime: form.startTime, endTime: form.endTime,
      actualHours: Number(form.actualHours), minHours: Number(form.minHours), graceMinutes: Number(form.graceMinutes),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["shifts"] }); toast({ title: "Shift saved", tone: "success" }); onClose(); },
  });
  const timeField = (name: "startTime" | "endTime", label: string, hint?: string) => (
    <Field label={label} htmlFor={`f-${name}`} required hint={hint}>
      <input id={`f-${name}`} type="time" required className="pr-input" value={form[name] ?? ""} onChange={(e) => set(name, e.target.value)} />
    </Field>
  );
  const overnight = !!form.startTime && !!form.endTime && form.endTime < form.startTime;
  return (
    <Modal open onClose={onClose} title={shift ? `Edit ${shift.name}` : "Add shift"} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="name" label="Name" required placeholder="General" />
          <TextInput form={form} set={set} name="code" label="Code" required placeholder="GEN" />
          {timeField("startTime", "Starts")}
          {timeField("endTime", "Ends", overnight ? "The next day" : undefined)}
          <TextInput form={form} set={set} name="actualHours" label="Length (hours)" type="number" required hint="Overtime starts after this" />
          <TextInput form={form} set={set} name="minHours" label="Minimum hours" type="number" required hint="Less on a present day shows as short hours" />
          <TextInput form={form} set={set} name="graceMinutes" label="Grace period (minutes)" type="number" required hint="Not late within this time" />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ rules */

function Rules() {
  const q = useQuery({ queryKey: ["overtime", "settings"], queryFn: overtime.settings });
  if (q.isError) return <LoadError error={q.error} />;
  return q.data ? <RulesForm saved={q.data.settings} /> : <Loading />;
}

function RulesForm({ saved }: { saved: OvertimeSettings }) {
  const { canFull } = useAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const people = useQuery({ queryKey: ["overtime", "people"], queryFn: overtime.people, enabled: canFull });
  const [form, setForm] = useState<FormValues>({
    thresholdHours: String(saved.thresholdHours), rate: String(saved.rate), approvalLevels: String(saved.approvalLevels),
    ...Object.fromEntries(saved.approvers.map((a, i) => [`approver${i}`, a.id])),
  });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const levels = Number(form.approvalLevels);
  // Somebody who has left stays visible, so it is clear who has to be replaced.
  const options = [
    ...(people.data?.items ?? saved.approvers.filter((a) => a.active)).map((p) => ({ value: p.id, label: p.name })),
    ...saved.approvers.filter((a) => !a.active).map((a) => ({ value: a.id, label: `${a.name} (not available)` })),
  ];
  const save = useMutation({
    mutationFn: () => overtime.saveSettings({
      thresholdHours: Number(form.thresholdHours), rate: Number(form.rate), approvalLevels: levels,
      approverIds: Array.from({ length: levels }, (_, i) => form[`approver${i}`]).filter(Boolean),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["overtime"] }); toast({ title: "Overtime rules saved", tone: "success" }); },
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="pr-panel max-w-2xl p-5">
      <fieldset disabled={!canFull} className="space-y-6">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="thresholdHours" label="Daily limit without a shift (hours)" type="number" required hint="Used only on days with no matching shift" />
          <TextInput form={form} set={set} name="rate" label="Overtime rate (times normal pay)" type="number" required hint="For example 1.5 or 2" />
        </div>
        <p className="text-xs" style={muted}>On a day with a shift, overtime starts after the shift&apos;s length. It is the &quot;beyond shift&quot; time shown in attendance. Claims already made do not change.</p>
        <fieldset className="space-y-4">
          <legend className="text-sm font-medium">Approval</legend>
          <SelectInput form={form} set={set} name="approvalLevels" label="Levels" options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))} hint="The reporting manager is the first level. The people below follow, in order." />
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: levels }, (_, i) => (
              <SelectInput key={i} form={form} set={set} name={`approver${i}`} label={`Approver ${i + 1}`} empty="None" options={options}
                hint={i === levels - 1 ? "Needed only when somebody has no manager" : undefined} />
            ))}
          </div>
          <p className="text-xs" style={muted}>Levels with nobody chosen are skipped. If an approver is not available, HR decides that level.</p>
        </fieldset>
        {canFull && <Button type="submit" loading={save.isPending}>Save rules</Button>}
      </fieldset>
    </form>
  );
}
