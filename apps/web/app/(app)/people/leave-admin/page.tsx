"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Plus, ScrollText } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { CompOffDecisionModal, CompOffTable } from "@/components/people/comp-off";
import { HolidayUpload } from "@/components/people/holiday-upload";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { BalanceTable, DecisionModal, LoadError, Loading, Row, StatusCell, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay, hr, type MasterKind } from "@/lib/hr";
import {
  HOLIDAY_LABEL, HOLIDAY_TYPES, LEAVE_LABEL, LEAVE_STATUS_LABEL, LEAVE_TYPES, dayCount, leave, leaveDates, waitingRevocation,
  type CompOff, type Holiday, type LeavePolicy, type LeaveRequest, type LeaveSettings, type LeaveType,
} from "@/lib/leave";
import { useAuthStore } from "@/stores/authStore";
import { useCompanyHr } from "@/lib/hrTools";
import { usePermStore } from "@/stores/permStore";

const TABS = [
  { id: "requests", label: "Requests" }, { id: "comp-off", label: "Comp-off" }, { id: "balances", label: "Balances" }, { id: "policies", label: "Policies" },
  { id: "holidays", label: "Holidays" }, { id: "settings", label: "Rules" },
];
const typeOptions = LEAVE_TYPES.map((value) => ({ value, label: LEAVE_LABEL[value] }));

export default function LeaveAdminPage() {
  return <ModuleGuard module="hr_leave"><LeaveAdmin /></ModuleGuard>;
}

/** The API allows only admins, whatever the role's permission says. */
function useAccess() {
  const companyHr = useCompanyHr("hr_leave");
  const can = usePermStore((s) => s.can);
  return { isAdmin: companyHr, canWrite: can("hr_leave", "write"), canFull: can("hr_leave", "full") };
}

function LeaveAdmin() {
  const { isAdmin } = useAccess();
  const [tab, setTab] = useState("requests");
  if (!isAdmin) return <EmptyState Icon={CalendarDays} title="Company admins and HR only" description="Use My leave to apply, or to decide your team's requests." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Leave management" description="Requests, balances, policies and holidays for the whole company." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Leave sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "requests" && <Requests />}
        {tab === "comp-off" && <CompOffs />}
        {tab === "balances" && <Balances />}
        {tab === "policies" && <Policies />}
        {tab === "holidays" && <Holidays />}
        {tab === "settings" && <Rules />}
      </div>
    </div>
  );
}

/** Refreshes every leave screen, and shows any error. */
function useLeaveAction<T>(fn: (value: T) => Promise<unknown>, done?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => done?.(),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave"] }),
  });
}

/* --------------------------------------------------------------- requests */

function Requests() {
  const { canWrite, canFull } = useAccess();
  const myId = useAuthStore((s) => s.user?.id);
  const [status, setStatus] = useState("pending");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<LeaveRequest | null>(null);
  const q = useQuery({
    queryKey: ["leave", "all", status, page],
    queryFn: () => leave.all({ status: status || undefined, page, pageSize: 25 }),
    placeholderData: (prev) => prev,
  });
  const reopen = useLeaveAction((id: string) => leave.reopen(id));
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total, pageSize } = q.data;
  return (
    <div className="space-y-4">
      <select aria-label="Status" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="pending">Waiting for a decision</option>
        {(["approved", "rejected", "cancelled"] as const).map((s) => <option key={s} value={s}>{LEAVE_STATUS_LABEL[s]}</option>)}
        <option value="">All</option>
      </select>
      {items.length === 0 ? <EmptyState Icon={CalendarDays} title="No requests" description="Nothing matches this status." /> : (
        <Table head={["Name", "Leave", "Dates", "Status", ""]}>
          {items.map((r) => {
            const waiting = r.status === "pending" || !!waitingRevocation(r);
            const own = r.user.id === myId;
            return (
              <Row key={r.id}>
                <td className="px-4 py-3">
                  <div className="font-medium">{r.user.name}</div>
                  {waiting && <div className="text-xs" style={muted}>{r.approverName ? `Waiting for ${r.approverName}` : "No working manager. An admin must decide."}</div>}
                </td>
                <td className="px-4 py-3">{LEAVE_LABEL[r.leaveType]}, {dayCount(r.days)}</td>
                <td className="px-4 py-3">{leaveDates(r)}</td>
                <StatusCell request={r} />
                <td className="px-4 py-3 text-right">
                  {own && waiting && <span className="text-xs" style={muted}>Somebody else must decide</span>}
                  {!own && waiting && canWrite && <Button size="sm" aria-label={`Review ${r.user.name}'s request`} onClick={() => setOpen(r)}>Review</Button>}
                  {!own && !waiting && canFull && (r.status === "approved" || r.status === "rejected") && (
                    <Button size="sm" variant="secondary" disabled={reopen.isPending} aria-label={`Reopen ${r.user.name}'s request`} onClick={() => reopen.mutate(r.id)}>Reopen</Button>
                  )}
                </td>
              </Row>
            );
          })}
        </Table>
      )}
      {total > pageSize && <Pagination page={page} pageCount={Math.ceil(total / pageSize)} onPageChange={setPage} totalItems={total} pageSize={pageSize} />}
      {open && <DecisionModal request={open} asAdmin onClose={() => setOpen(null)} />}
    </div>
  );
}

/* --------------------------------------------------------------- comp-off */

function CompOffs() {
  const { canWrite } = useAccess();
  const myId = useAuthStore((s) => s.user?.id);
  const [status, setStatus] = useState("pending");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<CompOff | null>(null);
  const q = useQuery({
    queryKey: ["leave", "comp-off", "all", status, page],
    queryFn: () => leave.allCompOff({ status: status || undefined, page, pageSize: 25 }),
    placeholderData: (prev) => prev,
  });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total, pageSize } = q.data;
  return (
    <div className="space-y-4">
      <select aria-label="Status" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="pending">Waiting for a decision</option>
        {(["approved", "rejected"] as const).map((s) => <option key={s} value={s}>{LEAVE_STATUS_LABEL[s]}</option>)}
        <option value="">All</option>
      </select>
      {items.length === 0 ? <EmptyState Icon={CalendarDays} title="No comp-off claims" description="Nothing matches this status." /> : (
        <CompOffTable items={items} showName action={(c) => {
          if (c.status !== "pending") return null;
          if (c.user.id === myId) return <span className="text-xs" style={muted}>Somebody else must decide</span>;
          return canWrite && <Button size="sm" aria-label={`Review ${c.user.name}'s comp-off`} onClick={() => setOpen(c)}>Review</Button>;
        }} />
      )}
      {total > pageSize && <Pagination page={page} pageCount={Math.ceil(total / pageSize)} onPageChange={setPage} totalItems={total} pageSize={pageSize} />}
      {open && <CompOffDecisionModal item={open} asAdmin onClose={() => setOpen(null)} />}
    </div>
  );
}

/* --------------------------------------------------------------- balances */

function Balances() {
  const { canFull } = useAccess();
  const myId = useAuthStore((s) => s.user?.id);
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [adjusting, setAdjusting] = useState(false);
  const people = useQuery({
    queryKey: ["hr", "employees", "leave-search", search],
    queryFn: () => hr.list({ q: search, page: 1, pageSize: 10 }),
    enabled: search.trim().length > 1,
  });
  const sheet = useQuery({ queryKey: ["leave", "balances", person?.id, year], queryFn: () => leave.balances(person!.id, year), enabled: !!person });
  return (
    <div className="space-y-4">
      <div className="max-w-sm">
        <SearchInput aria-label="Find an employee" placeholder="Employee name or code" value={search} onChange={(e) => { setSearch(e.target.value); setPerson(null); }} />
      </div>
      {people.isError && <LoadError error={people.error} />}
      {!person && people.data && (
        people.data.items.length === 0 ? <p className="text-sm" style={muted}>No employee found.</p> : (
          <ul className="pr-panel divide-y text-sm" style={{ borderColor: "var(--pr-border)" }}>
            {people.data.items.map((p) => (
              <li key={p.id}><button type="button" className="w-full px-4 py-3 text-left" onClick={() => setPerson(p)}>{p.name} <span style={muted}>{p.employeeCode}</span></button></li>
            ))}
          </ul>
        )
      )}
      {person && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">{person.name}</h2>
            <YearInput year={year} onChange={setYear} />
            {canFull && person.id !== myId && <Button size="sm" variant="secondary" onClick={() => setAdjusting(true)}>Adjust balance</Button>}
          </div>
          {sheet.isError ? <LoadError error={sheet.error} /> : sheet.data ? <BalanceTable sheet={sheet.data} /> : <Loading />}
          {adjusting && <AdjustModal person={person} year={year} onClose={() => setAdjusting(false)} />}
        </>
      )}
    </div>
  );
}

function YearInput({ year, onChange }: { year: number; onChange: (year: number) => void }) {
  const now = new Date().getFullYear();
  return (
    <select aria-label="Year" className="pr-select max-w-32" value={year} onChange={(e) => onChange(Number(e.target.value))}>
      {[now - 1, now, now + 1].map((y) => <option key={y} value={y}>{y}</option>)}
    </select>
  );
}

function AdjustModal({ person, year, onClose }: { person: { id: string; name: string }; year: number; onClose: () => void }) {
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useLeaveAction(
    () => leave.adjust(person.id, { leaveType: form.leaveType, year, days: Number(form.days) * (form.direction === "remove" ? -1 : 1), reason: form.reason }),
    onClose,
  );
  return (
    <Modal open onClose={onClose} title={`Adjust ${person.name}'s balance for ${year}`} description="The change is kept with your name. To undo it, add the opposite change." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <SelectInput form={form} set={set} name="leaveType" label="Type of leave" required empty="Choose a type" options={typeOptions.filter((o) => o.value !== "LWP")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectInput form={form} set={set} name="direction" label="Change" options={[{ value: "add", label: "Add days" }, { value: "remove", label: "Remove days" }]} />
          <TextInput form={form} set={set} name="days" label="Days" type="number" required />
        </div>
        <TextInput form={form} set={set} name="reason" label="Reason" required />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

/* --------------------------------------------------------------- policies */

function Policies() {
  const { canWrite, canFull } = useAccess();
  const q = useQuery({ queryKey: ["leave", "policies"], queryFn: leave.policies });
  const [editing, setEditing] = useState<LeavePolicy | "new" | null>(null);
  const [removing, setRemoving] = useState<LeavePolicy | null>(null);
  const toggle = useLeaveAction((p: LeavePolicy) => leave.savePolicy(p.id, { isActive: !p.isActive }));
  const remove = useLeaveAction((p: LeavePolicy) => leave.deletePolicy(p.id));
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <div className="space-y-4">
      <p className="text-sm" style={muted}>If several policies could apply, one for the person's grade is used first, then their department, then one for everyone. Changes affect balances straight away.</p>
      {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add policy</Button>}
      {q.data.items.length === 0 ? <EmptyState Icon={ScrollText} title="No leave policies yet" description="Until you add one, people can apply only for leave without pay." /> : (
        <Table head={["Policy", "Days a year", "Applies to", "Status", ""]}>
          {q.data.items.map((p) => (
            <Row key={p.id}>
              <td className="px-4 py-3"><div className="font-medium">{p.name}</div><div className="text-xs" style={muted}>{LEAVE_LABEL[p.leaveType]}, {p.code}</div></td>
              <td className="px-4 py-3">{p.leaveType === "LWP" ? "No limit" : `${p.annualQuota}${p.accrual === "monthly" ? ", added each month" : ""}`}</td>
              <td className="px-4 py-3">
                {p.gradeIds.length || p.departmentIds.length
                  ? [p.gradeIds.length && `Grades: ${p.gradeIds.length}`, p.departmentIds.length && `Departments: ${p.departmentIds.length}`].filter(Boolean).join(", ")
                  : "Everyone"}
              </td>
              <td className="px-4 py-3"><Badge tone={p.isActive ? "success" : "neutral"}>{p.isActive ? "Active" : "Inactive"}</Badge></td>
              <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                {canWrite && <Button size="sm" variant="secondary" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>Edit</Button>}
                {canWrite && <Button size="sm" variant="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(p)}>{p.isActive ? "Make inactive" : "Make active"}</Button>}
                {canFull && !p.isActive && <Button size="sm" variant="destructive" aria-label={`Delete ${p.name}`} onClick={() => setRemoving(p)}>Delete</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
      {editing && <PolicyModal policy={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <Modal open={!!removing} onClose={() => setRemoving(null)} title={`Delete ${removing?.name ?? ""}?`} description="Only a policy that has never been used can be deleted. This cannot be undone.">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="destructive" loading={remove.isPending} onClick={() => removing && remove.mutate(removing, { onSettled: () => setRemoving(null) })}>Delete</Button>
        </div>
      </Modal>
    </div>
  );
}

function PolicyModal({ policy, onClose }: { policy: LeavePolicy | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<FormValues>({
    name: policy?.name ?? "", leaveType: policy?.leaveType ?? "", annualQuota: policy ? String(policy.annualQuota) : "",
    accrual: policy?.accrual ?? "annual", minDays: String(policy?.minDays ?? 0.5),
    maxDays: policy?.maxDays == null ? "" : String(policy.maxDays), noticeDays: String(policy?.noticeDays ?? 0),
    code: "", carryForwardLimit: String(policy?.carryForwardLimit ?? 0), encashmentAllowed: String(policy?.encashmentAllowed ?? false),
    applicableFrom: policy?.applicableFrom?.slice(0, 10) ?? "", description: policy?.description ?? "",
  });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const [prorate, setProrate] = useState(policy?.prorateOnJoining ?? true);
  const [gradeIds, setGradeIds] = useState(policy?.gradeIds ?? []);
  const [departmentIds, setDepartmentIds] = useState(policy?.departmentIds ?? []);
  const save = useMutation({
    mutationFn: () => leave.savePolicy(policy?.id ?? null, {
      ...(policy ? {} : { leaveType: form.leaveType, ...(form.code ? { code: form.code } : {}) }),
      name: form.name, annualQuota: Number(form.annualQuota), accrual: form.accrual, prorateOnJoining: prorate,
      minDays: Number(form.minDays), maxDays: form.maxDays ? Number(form.maxDays) : null, noticeDays: Number(form.noticeDays),
      gradeIds, departmentIds, carryForwardLimit: Number(form.carryForwardLimit), encashmentAllowed: form.encashmentAllowed === "true",
      applicableFrom: form.applicableFrom || null, description: form.description || null,
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["leave"] }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={policy ? `Edit ${policy.name}` : "Add leave policy"} maxWidth={640} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="name" label="Name" required />
          {policy
            ? <div className="text-sm"><div className="font-medium">Type of leave</div><div className="mt-2" style={muted}>{LEAVE_LABEL[policy.leaveType]}. This cannot be changed.</div></div>
            : <SelectInput form={form} set={set} name="leaveType" label="Type of leave" required empty="Choose a type" options={typeOptions} />}
          <TextInput form={form} set={set} name="annualQuota" label="Days a year" type="number" required />
          <SelectInput form={form} set={set} name="accrual" label="When days are added" options={[{ value: "annual", label: "All at the start of the year" }, { value: "monthly", label: "A share each month" }]} />
          <TextInput form={form} set={set} name="minDays" label="Minimum days per request" type="number" required />
          <TextInput form={form} set={set} name="maxDays" label="Maximum days per request" type="number" hint="Leave empty for no maximum" />
          <TextInput form={form} set={set} name="noticeDays" label="Days of notice needed" type="number" required />
          {!policy && <TextInput form={form} set={set} name="code" label="Code" hint="Leave empty to create one. It cannot be changed later." />}
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">For your records</legend>
          <p className="text-xs" style={muted}>These are saved but do not change balances yet.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextInput form={form} set={set} name="carryForwardLimit" label="Carry-forward limit (days)" type="number" required />
            <SelectInput form={form} set={set} name="encashmentAllowed" label="Encashment" options={[{ value: "false", label: "Not allowed" }, { value: "true", label: "Allowed" }]} />
            <TextInput form={form} set={set} name="applicableFrom" label="Applies from" type="date" />
            <TextInput form={form} set={set} name="description" label="Description" />
          </div>
        </fieldset>
        {form.accrual === "annual" && <Check label="Give people who join during the year a reduced share" checked={prorate} onChange={setProrate} />}
        <Picker kind="grades" label="Grades" chosen={gradeIds} onChange={setGradeIds} />
        <Picker kind="departments" label="Departments" chosen={departmentIds} onChange={setDepartmentIds} />
        <p className="text-xs" style={muted}>With nothing ticked, the policy covers everyone. If you tick both grades and departments, it covers people in any of them.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
}

const toggled = <T,>(list: T[], item: T, on: boolean) => (on ? [...list, item] : list.filter((x) => x !== item));

function Picker({ kind, label, chosen, onChange }: { kind: MasterKind; label: string; chosen: string[]; onChange: (ids: string[]) => void }) {
  const q = useQuery({ queryKey: ["hr", "master", kind, "all"], queryFn: () => hr.master(kind) });
  // Inactive items stay visible while chosen, so they can be unticked.
  const items = (q.data?.items ?? []).filter((i) => i.isActive || chosen.includes(i.id));
  if (q.isError) return <LoadError error={q.error} />;
  if (!items.length) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {items.map((i) => <Check key={i.id} label={i.name} checked={chosen.includes(i.id)} onChange={(on) => onChange(toggled(chosen, i.id, on))} />)}
      </div>
    </fieldset>
  );
}

/* --------------------------------------------------------------- holidays */

function Holidays() {
  const { canWrite, canFull } = useAccess();
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const q = useQuery({ queryKey: ["leave", "holidays", year], queryFn: () => leave.holidays(year) });
  const locations = useQuery({ queryKey: ["hr", "master", "locations", "active"], queryFn: () => hr.master("locations", true) });
  const [editing, setEditing] = useState<Holiday | null>(null);
  const [uploading, setUploading] = useState(false);
  const reset = () => { setEditing(null); setForm({ workLocationId: form.workLocationId ?? "", type: "public" }); };
  const add = useLeaveAction(
    () => {
      const body = { date: form.date, name: form.name, type: form.type || "public", description: form.description || null, workLocationId: form.workLocationId || null };
      return editing ? leave.updateHoliday(editing.id, body) : leave.addHoliday(body);
    },
    () => { if (form.date) setYear(Number(form.date.slice(0, 4))); reset(); },
  );
  const edit = (h: Holiday) => {
    setEditing(h);
    setForm({ date: h.date, name: h.name, type: h.type, description: h.description ?? "", workLocationId: h.workLocation?.id ?? "" });
  };
  const locationOptions = (locations.data?.items ?? []).map((l) => ({ value: l.id, label: l.name }));
  const remove = useLeaveAction((id: string) => leave.deleteHoliday(id));
  return (
    <div className="space-y-4">
      <p className="text-sm" style={muted}>Changes affect new requests only. Leave people have already applied for keeps the same number of days.</p>
      {canWrite && (
        <form onSubmit={(e) => { e.preventDefault(); add.mutate(undefined); }} className="pr-panel grid items-end gap-4 p-4 sm:grid-cols-3">
          <TextInput form={form} set={set} name="date" label="Date" type="date" required />
          <TextInput form={form} set={set} name="name" label="Holiday" required />
          <SelectInput form={form} set={set} name="type" label="Type" options={HOLIDAY_TYPES.map((value) => ({ value, label: HOLIDAY_LABEL[value] }))} hint="Every type counts as a day off" />
          <SelectInput form={form} set={set} name="workLocationId" label="Work location" empty="Every location" options={locationOptions} />
          <TextInput form={form} set={set} name="description" label="Notes" />
          <div className="flex gap-2">
            <Button type="submit" loading={add.isPending}>{editing ? "Save holiday" : "Add holiday"}</Button>
            {editing && <Button type="button" variant="secondary" onClick={reset}>Cancel</Button>}
          </div>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <YearInput year={year} onChange={setYear} />
        {canFull && <Button size="sm" variant="secondary" onClick={() => setUploading(true)}>Upload from Excel</Button>}
      </div>
      {uploading && <HolidayUpload year={year} locations={locationOptions} onClose={() => setUploading(false)} />}
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0 ? (
        <EmptyState Icon={CalendarDays} title={`No holidays in ${year}`} description="Holidays are not counted as leave." />
      ) : (
        <Table head={["Date", "Holiday", "Type", "Work location", ""]}>
          {q.data.items.map((h) => (
            <Row key={h.id}>
              <td className="px-4 py-3">{fmtDay(h.date)}</td>
              <td className="px-4 py-3"><div className="font-medium">{h.name}</div>{h.description && <div className="max-w-72 break-words text-xs" style={muted}>{h.description}</div>}</td>
              <td className="px-4 py-3">{HOLIDAY_LABEL[h.type]}</td>
              <td className="px-4 py-3">{h.workLocation?.name ?? "Every location"}</td>
              <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                {canWrite && <Button size="sm" variant="secondary" aria-label={`Edit ${h.name}, ${fmtDay(h.date)}`} onClick={() => edit(h)}>Edit</Button>}
                {canFull && <Button size="sm" variant="secondary" disabled={remove.isPending} aria-label={`Remove ${h.name}, ${fmtDay(h.date)}`} onClick={() => remove.mutate(h.id)}>Remove</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ rules */

const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function Rules() {
  const q = useQuery({ queryKey: ["leave", "settings"], queryFn: leave.settings });
  if (q.isError) return <LoadError error={q.error} />;
  return q.data ? <RulesForm saved={q.data} /> : <Loading />;
}

function RulesForm({ saved }: { saved: LeaveSettings }) {
  const { canFull } = useAccess();
  const { toast } = useToast();
  const [value, setValue] = useState(saved);
  const [cutoff, setCutoff] = useState<FormValues>({
    joiningCutoffDay: String(saved.joiningCutoffDay), compOffExpiryMonths: String(saved.compOffExpiryMonths), compOffLeaveType: saved.compOffLeaveType,
  });
  const setText = (key: string, v: string) => setCutoff((f) => ({ ...f, [key]: v }));
  const managers = useQuery({ queryKey: ["hr", "managers"], queryFn: hr.managers });
  const change = (patch: Partial<LeaveSettings>) => setValue((v) => ({ ...v, ...patch }));
  const save = useLeaveAction(
    () => leave.saveSettings({
      ...value, joiningCutoffDay: Number(cutoff.joiningCutoffDay),
      compOffExpiryMonths: Number(cutoff.compOffExpiryMonths), compOffLeaveType: cutoff.compOffLeaveType as LeaveType,
    }),
    () => toast({ title: "Leave rules saved", tone: "success" }),
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="pr-panel max-w-2xl p-5">
      <fieldset disabled={!canFull} className="space-y-6">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Working days</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {WEEK.map((name, d) => <Check key={name} label={name} checked={value.workingDays.includes(d)} onChange={(on) => change({ workingDays: toggled(value.workingDays, d, on) })} />)}
          </div>
        </fieldset>
        <div className="space-y-3">
          <Check label="Reduce the first year's leave for people who join during the year" checked={value.prorationEnabled} onChange={(prorationEnabled) => change({ prorationEnabled })} />
          {value.prorationEnabled && (
            <TextInput form={cutoff} set={setText} name="joiningCutoffDay" label="Count the joining month if they join by day" type="number" required hint="1 to 28" />
          )}
        </div>
        <div className="space-y-3">
          <Check label="Limit the types of leave during probation" checked={value.probationRestricted} onChange={(probationRestricted) => change({ probationRestricted })} />
          {value.probationRestricted && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Allowed during probation</legend>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {LEAVE_TYPES.map((t) => <Check key={t} label={LEAVE_LABEL[t]} checked={value.probationTypes.includes(t)} onChange={(on) => change({ probationTypes: toggled(value.probationTypes, t, on) })} />)}
              </div>
            </fieldset>
          )}
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">Comp-off</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextInput form={cutoff} set={setText} name="compOffExpiryMonths" label="Expires after (months)" type="number" required hint="1 to 24, counted from the date worked" />
            <SelectInput form={cutoff} set={setText} name="compOffLeaveType" label="Add the days to" options={typeOptions.filter((o) => o.value !== "LWP" && o.value !== "WFH")} />
          </div>
          <Check label="Allow comp-off during probation" checked={value.probationCompOff} onChange={(probationCompOff) => change({ probationCompOff })} />
          <Check label="Approve every claim automatically, without anyone checking it" checked={value.compOffAutoApprove} onChange={(compOffAutoApprove) => change({ compOffAutoApprove })} />
          <p className="text-xs" style={muted}>Changes affect new claims only.</p>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">Notifications</legend>
          <Check label="Tell admins when somebody applies" checked={value.notifyAdminsOnApply} onChange={(notifyAdminsOnApply) => change({ notifyAdminsOnApply })} />
          <Check label="Tell the approving manager's own manager when leave is approved" checked={value.notifySkipLevel} onChange={(notifySkipLevel) => change({ notifySkipLevel })} />
          {(managers.data?.items.length ?? 0) > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm">Also tell these people when leave is approved, for anyone below them</legend>
              <div className="flex max-h-48 flex-wrap gap-x-5 gap-y-2 overflow-y-auto">
                {managers.data!.items.map((m) => (
                  <Check key={m.id} label={m.name} checked={value.approvalRecipientIds.includes(m.id)} onChange={(on) => change({ approvalRecipientIds: toggled(value.approvalRecipientIds, m.id, on) })} />
                ))}
              </div>
            </fieldset>
          )}
        </fieldset>
        {canFull && <Button type="submit" loading={save.isPending}>Save rules</Button>}
      </fieldset>
    </form>
  );
}
