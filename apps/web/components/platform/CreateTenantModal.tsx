"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { PlatformApiError, platformApi, rupees, type PlanRow } from "@/lib/platform";

interface Created { tenant: { id: string; name: string; slug: string }; admin: { email: string }; inviteLink: string }

const num = (v: string): number | null => (v.trim() === "" ? null : Number(v));

export function CreateTenantModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ["platform", "plans"], queryFn: () => platformApi<{ plans: PlanRow[] }>("/plans"), enabled: open });
  const active = (plans.data?.plans ?? []).filter((p) => p.isActive);

  const [f, setF] = useState({
    name: "", planKey: "", status: "active", minBillableUsers: "5", maxUsers: "", freeWarehouseUsers: "1", maxWageWorkers: "0",
    ratePerUser: "", validUntil: "", billingContact: "", gstin: "", adminName: "", adminEmail: "", slug: "", codePrefix: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const planKey = f.planKey || active[0]?.key || "";
  const plan = active.find((p) => p.key === planKey);

  function close() {
    setCreated(null); setError(null); setCopied(false);
    setF((s) => ({ ...s, name: "", adminName: "", adminEmail: "", maxUsers: "", ratePerUser: "", validUntil: "", billingContact: "", gstin: "", slug: "", codePrefix: "" }));
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const res = await platformApi<Created>("/tenants", {
        method: "POST",
        body: {
          name: f.name,
          slug: f.slug.trim() || undefined,
          codePrefix: f.codePrefix.trim().toUpperCase() || undefined,
          planKey,
          status: f.status,
          minBillableUsers: Number(f.minBillableUsers || 0),
          maxUsers: num(f.maxUsers),
          freeWarehouseUsers: Number(f.freeWarehouseUsers || 0),
          maxWageWorkers: Number(f.maxWageWorkers || 0),
          ratePerUser: num(f.ratePerUser),
          validUntil: f.validUntil || null,
          billingContact: f.billingContact || null,
          gstin: f.gstin || null,
          admin: { name: f.adminName, email: f.adminEmail },
        },
      });
      setCreated(res);
      void qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
    } catch (err) {
      setError(err instanceof PlatformApiError ? err.message : "Could not create the organisation.");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <Modal open={open} onClose={close} title="Organisation created" maxWidth={560}>
        <div className="space-y-4 text-sm">
          <p><strong>{created.tenant.name}</strong> is ready. An invitation was queued for <strong>{created.admin.email}</strong>.</p>
          <p style={{ color: "var(--pr-text-secondary)" }}>If email is not set up yet, share this link with them. It lets them choose a password and works for 7 days.</p>
          <div className="flex gap-2">
            <input readOnly className="pr-input" value={created.inviteLink} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <Button
              type="button" variant="secondary"
              onClick={async () => { await navigator.clipboard.writeText(created.inviteLink); setCopied(true); }}
            >
              {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Close</Button>
            <Button onClick={() => { const id = created.tenant.id; close(); onCreated(id); }}>Open organisation</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={close} title="Create organisation" description="Sets up the company, its plan and seats, and invites its first admin." maxWidth={680} protectUnsaved>
      <form onSubmit={submit} className="space-y-5">
        <FormError message={error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Organisation name" htmlFor="c-name" required className="sm:col-span-2">
            <input id="c-name" className="pr-input" required minLength={2} value={f.name} onChange={set("name")} />
          </Field>
          <Field label="Organisation code" htmlFor="c-slug" hint="Optional. Used in sign-in links and file names; cannot be changed later. Empty: made from the name.">
            <input id="c-slug" className="pr-input" maxLength={48} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="acme-pharma" value={f.slug} onChange={set("slug")} />
          </Field>
          <Field label="Code prefix" htmlFor="c-prefix" hint="Optional, 2 to 6 letters. Starts every doctor, chemist, stockist and order number; issued codes keep it. Empty: made from the name.">
            <input id="c-prefix" className="pr-input" maxLength={6} pattern="[A-Za-z]{2,6}" placeholder="AC" value={f.codePrefix} onChange={set("codePrefix")} />
          </Field>
          <Field label="Plan" htmlFor="c-plan" required hint={plan ? `List price ${rupees(plan.listPrice)} per user per month, excluding GST.` : undefined}>
            <select id="c-plan" className="pr-select" value={planKey} onChange={set("planKey")} required>
              {active.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Status" htmlFor="c-status">
            <select id="c-status" className="pr-select" value={f.status} onChange={set("status")}>
              <option value="active">Active</option>
              <option value="trial">Trial</option>
            </select>
          </Field>
          <Field label="Minimum billable users" htmlFor="c-min" hint="The customer is billed for at least this many.">
            <input id="c-min" type="number" min={0} className="pr-input" value={f.minBillableUsers} onChange={set("minBillableUsers")} />
          </Field>
          <Field label="Maximum users" htmlFor="c-max" hint="Leave empty for no limit.">
            <input id="c-max" type="number" min={1} className="pr-input" value={f.maxUsers} onChange={set("maxUsers")} />
          </Field>
          <Field label="Free warehouse users" htmlFor="c-free">
            <input id="c-free" type="number" min={0} className="pr-input" value={f.freeWarehouseUsers} onChange={set("freeWarehouseUsers")} />
          </Field>
          <Field label="Wage workers allowed" htmlFor="c-wage" hint="Enterprise. They cannot sign in and are not billed as users.">
            <input id="c-wage" type="number" min={0} className="pr-input" value={f.maxWageWorkers} onChange={set("maxWageWorkers")} />
          </Field>
          <Field label="Rate per user (₹)" htmlFor="c-rate" hint="Leave empty to use the plan price.">
            <input id="c-rate" type="number" min={0} step="0.01" className="pr-input" value={f.ratePerUser} onChange={set("ratePerUser")} />
          </Field>
          <Field label="Valid until" htmlFor="c-valid" hint="Leave empty for no end date.">
            <input id="c-valid" type="date" className="pr-input" value={f.validUntil} onChange={set("validUntil")} />
          </Field>
          <Field label="GSTIN" htmlFor="c-gst">
            <input id="c-gst" className="pr-input" maxLength={20} value={f.gstin} onChange={set("gstin")} />
          </Field>
          <Field label="Billing contact" htmlFor="c-bill" className="sm:col-span-2">
            <input id="c-bill" className="pr-input" value={f.billingContact} onChange={set("billingContact")} />
          </Field>
        </div>
        <fieldset className="space-y-3 rounded-(--pr-radius-sm) border p-4" style={{ borderColor: "var(--pr-border)" }}>
          <legend className="px-1 text-sm font-semibold">First admin</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="c-an" required><input id="c-an" className="pr-input" required minLength={2} value={f.adminName} onChange={set("adminName")} /></Field>
            <Field label="Email" htmlFor="c-ae" required><input id="c-ae" type="email" className="pr-input" required value={f.adminEmail} onChange={set("adminEmail")} /></Field>
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!planKey}>Create organisation</Button>
        </div>
      </form>
    </Modal>
  );
}
