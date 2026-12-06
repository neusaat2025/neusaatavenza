"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Warehouse } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { api } from "@/lib/apiClient";
import { errorText } from "@/lib/hr";

interface Person { id: string; name: string; email: string; role: string; accountStatus: string }
interface StaffList { available: boolean; usesHrmsDepartments: boolean; staff: Person[]; candidates: Array<Person & { teamSize: number }> }

const isAdminRole = (role: string) => role === "admin" || role === "super_admin";

export default function WarehouseStaffPage() {
  return <ModuleGuard module="users"><WarehouseStaff /></ModuleGuard>;
}

function WarehouseStaff() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["warehouse-staff"], queryFn: () => api<StaffList>("/admin/warehouse-staff") });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Person | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["warehouse-staff"] });
  const remove = useMutation({
    mutationFn: (p: Person) => api(`/admin/warehouse-staff/${p.id}`, { method: "DELETE" }),
    onSuccess: () => { void refresh(); setRemoving(null); },
    onError: (e) => { setRemoving(null); toast({ title: errorText(e), tone: "danger" }); },
  });

  if (q.isError) return <div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(q.error)}</div>;
  if (!q.data) return <p role="status" className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;
  const { available, usesHrmsDepartments, staff } = q.data;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Warehouse staff"
        description="The people who allocate, dispatch and receive stock. Approved orders need at least one active person here."
        actions={available ? <Button onClick={() => setAdding(true)}>Add warehouse staff</Button> : undefined}
      />
      {!available && <div className="pr-alert pr-alert-info text-sm">Your plan does not include orders or inventory, so you can remove people here but not add them.</div>}
      {usesHrmsDepartments && <div className="pr-alert pr-alert-info text-sm">Members of the store departments chosen in HRMS integration also have warehouse access. They are not listed here.</div>}

      {staff.length === 0 ? (
        <EmptyState Icon={Warehouse} title="No warehouse staff chosen" description={usesHrmsDepartments ? "Only members of your HRMS store departments have warehouse access." : "Approved orders cannot be fulfilled until you add someone."} />
      ) : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                <th scope="col" className="px-4 py-3">Name</th><th scope="col" className="px-4 py-3">Opens</th>
                <th scope="col" className="px-4 py-3">Account</th><th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {staff.map((p) => (
                <tr key={p.id} className="border-b last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3"><div className="font-medium">{p.name}</div><div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{p.email}</div></td>
                  <td className="px-4 py-3">{isAdminRole(p.role) ? "Full admin workspace" : "Warehouse workspace only"}</td>
                  <td className="px-4 py-3"><Badge tone={p.accountStatus === "ACTIVE" ? "success" : "neutral"}>{p.accountStatus === "ACTIVE" ? "Active" : "Inactive"}</Badge></td>
                  <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>Remove</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding && <AddStaff candidates={q.data.candidates} onClose={() => setAdding(false)} onSaved={(title) => { void refresh(); setAdding(false); toast({ title, tone: "success" }); }} />}
      <Modal
        open={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.name ?? ""}?`}
        description={
          removing?.role === "employee"
            ? "They lose warehouse access now. Their account stays active and still uses a seat. Deactivate it in Users if they have left."
            : "They lose warehouse access now and go back to the normal access for their role."
        }
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="destructive" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>Remove</Button>
        </div>
      </Modal>
    </div>
  );
}

function AddStaff({ candidates, onClose, onSaved }: { candidates: StaffList["candidates"]; onClose: () => void; onSaved: (title: string) => void }) {
  const [existing, setExisting] = useState(false);
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const chosen = candidates.find((c) => c.id === form.userId);
  const save = useMutation({
    mutationFn: () => existing
      ? api("/admin/warehouse-staff", { method: "POST", body: { userId: form.userId } })
      : api("/admin/warehouse-staff/invite", { method: "POST", body: { name: form.name, email: form.email } }),
    onSuccess: () => onSaved(existing ? "Warehouse access added" : "Warehouse user added. They will get an email to choose a password."),
  });
  return (
    <Modal open onClose={onClose} title="Add warehouse staff" protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <fieldset className="flex flex-wrap gap-5 text-sm">
          <legend className="sr-only">Who are you adding?</legend>
          <label className="flex items-center gap-2"><input type="radio" name="who" checked={!existing} onChange={() => setExisting(false)} /> New warehouse user</label>
          <label className="flex items-center gap-2"><input type="radio" name="who" checked={existing} onChange={() => setExisting(true)} /> Existing user</label>
        </fieldset>
        {existing ? (
          <>
            <SelectInput
              form={form} set={set} name="userId" label="User" required empty="Choose a user"
              options={candidates.map((c) => ({ value: c.id, label: `${c.name} (${c.email})` }))}
            />
            {chosen && !isAdminRole(chosen.role) && (
              <div className="pr-alert pr-alert-warning text-sm">
                <div>
                  {chosen.teamSize > 0
                    ? `${chosen.name} has ${chosen.teamSize} people reporting to them. Give those people another manager first.`
                    : `${chosen.name} will see only the warehouse workspace, and will lose the field screens they use now.`}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <TextInput form={form} set={set} name="name" label="Full name" required />
            <TextInput form={form} set={set} name="email" label="Email" type="email" required hint="Warehouse users see only the warehouse workspace, and never count as field reps." />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={existing && !!chosen && !isAdminRole(chosen.role) && chosen.teamSize > 0}>Add</Button>
        </div>
      </form>
    </Modal>
  );
}
