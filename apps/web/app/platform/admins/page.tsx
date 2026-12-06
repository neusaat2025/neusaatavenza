"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import { PlatformApiError, fmtDateTime, platformApi, platformSession, type AdminRow } from "@/lib/platform";

export default function AdminsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = platformSession.admin();
  const q = useQuery({ queryKey: ["platform", "admins"], queryFn: () => platformApi<{ admins: AdminRow[] }>("/admins") });
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<AdminRow | null>(null);

  const toggle = useMutation({
    mutationFn: (a: AdminRow) => platformApi(`/admins/${a.id}`, { method: "PATCH", body: { isActive: !a.isActive } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["platform", "admins"] }),
    onError: (e) => toast({ title: e instanceof Error ? e.message : "Could not change", tone: "danger" }),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Platform admins"
        description="People who can manage organisations, plans and features. They are separate from the users of any organisation."
        actions={<Button onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add admin</Button>}
      />
      {q.isError ? <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load admins.</div> : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
              <th className="px-4 py-3">Name</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Last sign-in</th><th className="px-4 py-3" />
            </tr></thead>
            <tbody>
              {(q.data?.admins ?? []).map((a) => (
                <tr key={a.id} className="border-b last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3"><div className="font-medium">{a.name}{a.id === me?.id && " (you)"}</div><div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{a.email}</div></td>
                  <td className="px-4 py-3"><Badge tone={a.isActive ? "success" : "neutral"}>{a.isActive ? "Active" : "Disabled"}</Badge></td>
                  <td className="px-4 py-3">{a.lastLoginAt ? fmtDateTime(a.lastLoginAt) : "Never"}</td>
                  <td className="space-x-2 px-4 py-3 text-right">
                    <Button size="sm" variant="secondary" onClick={() => setResetting(a)}>Reset password</Button>
                    {a.id !== me?.id && <Button size="sm" variant={a.isActive ? "destructive" : "secondary"} onClick={() => toggle.mutate(a)}>{a.isActive ? "Disable" : "Enable"}</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AdminModal open={adding} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void qc.invalidateQueries({ queryKey: ["platform", "admins"] }); toast({ title: "Admin added", tone: "success" }); }} />
      <AdminModal open={!!resetting} admin={resetting ?? undefined} onClose={() => setResetting(null)} onSaved={() => { setResetting(null); toast({ title: "Password changed", tone: "success" }); }} />
    </div>
  );
}

function AdminModal({ open, admin, onClose, onSaved }: { open: boolean; admin?: AdminRow; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => admin
      ? platformApi(`/admins/${admin.id}`, { method: "PATCH", body: { password: f.password } })
      : platformApi("/admins", { method: "POST", body: f }),
    onSuccess: () => { setF({ name: "", email: "", password: "" }); onSaved(); },
    onError: (e) => setError(e instanceof PlatformApiError ? e.message : "Could not save."),
  });
  return (
    <Modal open={open} onClose={onClose} title={admin ? `Reset password for ${admin.name}` : "Add platform admin"} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); setError(null); save.mutate(); }} className="space-y-4">
        <FormError message={error} />
        {!admin && (
          <>
            <Field label="Name" htmlFor="a-name" required><input id="a-name" className="pr-input" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Email" htmlFor="a-email" required><input id="a-email" type="email" className="pr-input" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          </>
        )}
        <Field label={admin ? "New password" : "Password"} htmlFor="a-pass" required hint="At least 12 characters.">
          <input id="a-pass" type="password" autoComplete="new-password" className="pr-input" required minLength={12} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{admin ? "Change password" : "Add admin"}</Button>
        </div>
      </form>
    </Modal>
  );
}
