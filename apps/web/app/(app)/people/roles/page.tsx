"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, ShieldCheck } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import { LEVEL_LABEL, ROLE_MODULES, hrRoles, type HrRole, type Level } from "@/lib/hrTools";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

export default function HrRolesPage() {
  return <ModuleGuard module="hr_roles"><HrRoles /></ModuleGuard>;
}

function HrRoles() {
  const role = useAuthStore((s) => s.user?.role);
  const canFull = usePermStore((s) => s.can)("hr_roles", "full");
  const isAdmin = role === "admin" || role === "super_admin";
  const q = useQuery({ queryKey: ["hr", "roles"], queryFn: hrRoles.list, enabled: isAdmin });
  const [open, setOpen] = useState<HrRole | "new" | null>(null);
  const [members, setMembers] = useState<HrRole | null>(null);
  if (!isAdmin) return <EmptyState Icon={ShieldCheck} title="Company admins only" description="Ask a company admin about HR roles." />;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="HR roles"
        description="Let people who are not company admins run HR, for example an HR executive. A role adds access for the whole company to the screens you choose, on top of the person's own role. Give roles to people on their employee page."
        actions={canFull ? <Button onClick={() => setOpen("new")}><Plus size={16} aria-hidden /> New role</Button> : undefined}
      />
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0 ? (
        <EmptyState Icon={ShieldCheck} title="No HR roles yet" description="Create one, such as HR executive, then give it to people on their employee page." />
      ) : (
        <Table head={["Role", "Access", "People", ""]}>
          {q.data.items.map((r) => (
            <Row key={r.id}>
              <td className="px-4 py-3">
                <div className="font-medium">{r.name} {!r.isActive && <Badge tone="neutral">Off</Badge>}</div>
                {r.description && <div className="max-w-80 text-xs" style={muted}>{r.description}</div>}
              </td>
              <td className="px-4 py-3">
                <ul className="space-y-0.5 text-xs">
                  {ROLE_MODULES.filter((m) => r.permissions[m.id]).map((m) => <li key={m.id}>{m.label}: <span className="font-medium">{LEVEL_LABEL[r.permissions[m.id]!]}</span></li>)}
                </ul>
              </td>
              <td className="px-4 py-3">
                <button type="button" className="underline" disabled={!r.members} onClick={() => setMembers(r)} aria-label={`People with ${r.name}`}>{r.members}</button>
              </td>
              <td className="px-4 py-3 text-right">{canFull && <Button size="sm" variant="secondary" aria-label={`Edit ${r.name}`} onClick={() => setOpen(r)}>Edit</Button>}</td>
            </Row>
          ))}
        </Table>
      )}
      <section className="pr-panel space-y-1 p-4 text-sm" aria-label="What the levels mean">
        <h2 className="font-semibold">What the levels mean</h2>
        <p style={muted}><b>View</b> sees everyone. <b>Change</b> also adds and edits (records, leave decisions, marking days). <b>Full</b> also deletes, changes rules and status, and reveals identity numbers.</p>
        <p style={muted}>Roles cannot hand out roles, and they never open field screens such as visits or orders. Those stay with each person&apos;s own role.</p>
      </section>
      {open && <RoleModal role={open === "new" ? null : open} onClose={() => setOpen(null)} />}
      {members && <Members role={members} onClose={() => setMembers(null)} />}
    </div>
  );
}

function RoleModal({ role, onClose }: { role: HrRole | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const [form, setForm] = useState<FormValues>({ name: role?.name ?? "", description: role?.description ?? "" });
  const [access, setAccess] = useState<Record<string, Level | "none">>(() => Object.fromEntries(ROLE_MODULES.map((m) => [m.id, role?.permissions[m.id] ?? "none"])));
  const [active, setActive] = useState(role?.isActive ?? true);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const done = (title: string) => { void qc.invalidateQueries({ queryKey: ["hr", "roles"] }); toast({ title, tone: "success" }); onClose(); };
  const save = useMutation({
    mutationFn: () => hrRoles.save(role?.id ?? null, { name: form.name, description: form.description || null, permissions: access, ...(role ? { isActive: active } : {}) }),
    onSuccess: () => done(role ? "Role saved" : "Role created"),
  });
  const remove = useMutation({ mutationFn: () => hrRoles.remove(role!.id), onSuccess: () => done("Role deleted") });
  const failed = save.isError ? save.error : remove.isError ? remove.error : null;

  return (
    <Modal open onClose={onClose} title={role ? `Edit ${role.name}` : "New HR role"} maxWidth={620} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={failed ? errorText(failed) : null} />
        <TextInput form={form} set={set} name="name" label="Name" required placeholder="HR executive" />
        <TextInput form={form} set={set} name="description" label="What is it for?" />
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold">Access for the whole company</legend>
          {/* Admins cannot open what the plan leaves out. Anything already given stays visible. */}
          {ROLE_MODULES.filter((m) => can(m.id) || role?.permissions[m.id]).map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0" style={{ borderColor: "var(--pr-border)" }}>
              <div className="text-sm"><div className="font-medium">{m.label}</div><div className="text-xs" style={muted}>{m.hint}</div></div>
              <select aria-label={`${m.label} access`} className="pr-select w-32" value={access[m.id]} onChange={(e) => setAccess((a) => ({ ...a, [m.id]: e.target.value as Level }))}>
                <option value="none">None</option>
                {(Object.keys(LEVEL_LABEL) as Level[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </select>
            </div>
          ))}
        </fieldset>
        {role && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Role is on (switching it off removes the access at once, and keeps who holds it)
          </label>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          {role ? <Button type="button" variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete role</Button> : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
            <Button type="submit" loading={save.isPending}>Save</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function Members({ role, onClose }: { role: HrRole; onClose: () => void }) {
  const q = useQuery({ queryKey: ["hr", "roles", role.id, "members"], queryFn: () => hrRoles.members(role.id) });
  return (
    <Modal open onClose={onClose} title={`People with ${role.name}`} description="Change this on each person's employee page.">
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : (
        <ul className="space-y-1 text-sm">{q.data.items.map((p) => <li key={p.id}><a className="underline" href={`/people/employees/${p.id}`}>{p.name}</a> <span style={muted}>{p.email}</span></li>)}</ul>
      )}
    </Modal>
  );
}
