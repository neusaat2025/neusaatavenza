"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { TextInput, type FormValues } from "@/components/people/fields";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText, hr, type MasterItem, type MasterKind } from "@/lib/hr";
import { rupees } from "@/lib/platform";
import { ReactivationSettings } from "@/components/people/reactivations";
import { useCompanyHr } from "@/lib/hrTools";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

interface Column { name: keyof MasterItem & string; label: string; required?: boolean; number?: boolean; hint?: string }
const CODE: Column = { name: "code", label: "Code", required: true, hint: "Short and unique, for example ACC" };
const KINDS: Record<MasterKind, { label: string; one: string; extra: Column[] }> = {
  departments: { label: "Departments", one: "department", extra: [CODE] },
  divisions: { label: "Divisions", one: "division", extra: [CODE] },
  grades: { label: "Grades", one: "grade", extra: [
    { name: "level", label: "Level", required: true, number: true, hint: "Sets the order of the list" },
    { name: "minSalary", label: "Minimum salary (₹)", number: true }, { name: "maxSalary", label: "Maximum salary (₹)", number: true },
  ] },
  locations: { label: "Work locations", one: "work location", extra: [
    CODE, { name: "address", label: "Address" }, { name: "city", label: "City" }, { name: "state", label: "State" }, { name: "pincode", label: "PIN code" },
  ] },
  categories: { label: "Employee ID series", one: "category", extra: [
    { name: "prefix", label: "Prefix", required: true, hint: "Codes look like OFF001, OFF002. Changing it affects new employees only" },
  ] },
};
const TABS = (Object.keys(KINDS) as MasterKind[]).map((id) => ({ id, label: KINDS[id].label }));

export default function HrSetupPage() {
  return <ModuleGuard module="hr_setup"><Setup /></ModuleGuard>;
}

function Setup() {
  const [kind, setKind] = useState<MasterKind>("departments");
  const employeesHr = useCompanyHr("hr_employees");
  const isOwner = useAuthStore((s) => s.user?.role) === "super_admin";
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="HR setup" description="The lists used in employee records. Make an item inactive to stop new use; people who already have it keep it." />
      <Tabs tabs={TABS} value={kind} onChange={(v) => setKind(v as MasterKind)} aria-label="HR lists" />
      <MasterList key={kind} kind={kind} />
      {employeesHr && <ReactivationSettings isOwner={isOwner} />}
    </div>
  );
}

const keyText = (item: MasterItem) => item.code ?? item.prefix ?? (item.level !== undefined ? `Level ${item.level}` : "");
function noteText(item: MasterItem) {
  if (item.prefix) return `Next: ${item.prefix}${String(item.nextSequence ?? 1).padStart(3, "0")}`;
  if (item.minSalary != null || item.maxSalary != null) return `${item.minSalary != null ? rupees(item.minSalary) : "Any"} to ${item.maxSalary != null ? rupees(item.maxSalary) : "any"}`;
  return [item.city, item.state].filter(Boolean).join(", ");
}

function MasterList({ kind }: { kind: MasterKind }) {
  const meta = KINDS[kind];
  const qc = useQueryClient();
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const isAdmin = useCompanyHr("hr_setup");
  const canWrite = isAdmin && can("hr_setup", "write");
  const canDelete = isAdmin && can("hr_setup", "full");
  const q = useQuery({ queryKey: ["hr", "master", kind, "all"], queryFn: () => hr.master(kind) });
  const [editing, setEditing] = useState<MasterItem | "new" | null>(null);
  const [removing, setRemoving] = useState<MasterItem | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["hr"] });
  const onError = (e: unknown) => toast({ title: errorText(e), tone: "danger" });
  const toggle = useMutation({ mutationFn: (i: MasterItem) => hr.saveMaster(kind, i.id, { isActive: !i.isActive }), onSuccess: refresh, onError });
  const remove = useMutation({
    mutationFn: (i: MasterItem) => hr.deleteMaster(kind, i.id),
    onSuccess: () => { void refresh(); setRemoving(null); },
    onError: (e) => { setRemoving(null); onError(e); },
  });

  if (q.isError) return <div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(q.error)}</div>;
  if (!q.data) return <p role="status" className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;

  return (
    <div className="space-y-4" role="tabpanel" aria-label={meta.label}>
      {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add {meta.one}</Button>}
      {q.data.items.length === 0 ? (
        <EmptyState Icon={Layers} title={`No ${meta.label.toLowerCase()} yet`} description="Items you add here can be chosen in employee records." />
      ) : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                <th scope="col" className="px-4 py-3">Name</th><th scope="col" className="px-4 py-3">Details</th>
                <th scope="col" className="px-4 py-3 text-right">Employees</th><th scope="col" className="px-4 py-3">Status</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((item) => (
                <tr key={item.id} className="border-b last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3"><div className="font-medium">{item.name}</div><div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{keyText(item)}</div></td>
                  <td className="px-4 py-3">{noteText(item) || "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{item.employeeCount ?? 0}</td>
                  <td className="px-4 py-3"><Badge tone={item.isActive ? "success" : "neutral"}>{item.isActive ? "Active" : "Inactive"}</Badge></td>
                  <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                    {canWrite && <Button size="sm" variant="secondary" aria-label={`Edit ${item.name}`} onClick={() => setEditing(item)}>Edit</Button>}
                    {canWrite && <Button size="sm" variant="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(item)}>{item.isActive ? "Make inactive" : "Make active"}</Button>}
                    {canDelete && !item.employeeCount && <Button size="sm" variant="destructive" aria-label={`Delete ${item.name}`} onClick={() => setRemoving(item)}>Delete</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <MasterModal kind={kind} item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { void refresh(); setEditing(null); }} />}
      <Modal open={!!removing} onClose={() => setRemoving(null)} title={`Delete ${removing?.name ?? ""}?`} description="This cannot be undone.">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="destructive" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>Delete</Button>
        </div>
      </Modal>
    </div>
  );
}

function MasterModal({ kind, item, onClose, onSaved }: { kind: MasterKind; item: MasterItem | null; onClose: () => void; onSaved: () => void }) {
  const meta = KINDS[kind];
  const columns: Column[] = [{ name: "name", label: "Name", required: true }, ...meta.extra];
  const [form, setForm] = useState<FormValues>(() => Object.fromEntries(columns.map((c) => [c.name, item?.[c.name] == null ? "" : String(item[c.name])])));
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => {
      const entries = columns.map((c) => {
        const value = (form[c.name] ?? "").trim();
        return [c.name, value === "" ? null : c.number ? Number(value) : value];
      });
      return hr.saveMaster(kind, item?.id ?? null, Object.fromEntries(entries));
    },
    onSuccess: onSaved,
  });
  return (
    <Modal open onClose={onClose} title={item ? `Edit ${item.name}` : `Add ${meta.one}`} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        {columns.map((c) => <TextInput key={c.name} form={form} set={set} name={c.name} label={c.label} required={c.required} hint={c.hint} type={c.number ? "number" : "text"} />)}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
