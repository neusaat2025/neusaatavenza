"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Card } from "@/components/ui/Card";
import { useToast } from "@/components/ui/Toast";
import { DowngradeImpactModal, DowngradeImpactNote, impactFromError, type DowngradeImpactItem } from "./DowngradeImpact";
import { PlatformApiError, platformApi, previewEstimate, rupees, type PlanRow, type TenantDetail } from "@/lib/platform";

const num = (v: string): number | null => (v.trim() === "" ? null : Number(v));

export function TenantPlanTab({ detail }: { detail: TenantDetail }) {
  const { tenant: t, usage } = detail;
  const qc = useQueryClient();
  const { toast } = useToast();
  const plans = useQuery({ queryKey: ["platform", "plans"], queryFn: () => platformApi<{ plans: PlanRow[] }>("/plans") });
  const [f, setF] = useState({
    planKey: t.plan?.key ?? "",
    minBillableUsers: String(t.minBillableUsers),
    maxUsers: t.maxUsers === null ? "" : String(t.maxUsers),
    freeWarehouseUsers: String(t.freeWarehouseUsers),
    maxWageWorkers: String(t.maxWageWorkers),
    ratePerUser: t.ratePerUser === null ? "" : String(t.ratePerUser),
    validUntil: t.validUntil ? t.validUntil.slice(0, 10) : "",
    billingContact: t.billingContact ?? "",
    gstin: t.gstin ?? "",
    note: "",
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  const plan = (plans.data?.plans ?? []).find((p) => p.key === f.planKey);
  const rate = num(f.ratePerUser) ?? plan?.listPrice ?? t.plan?.listPrice ?? 0;
  const preview = useMemo(
    () => previewEstimate({
      activeUsers: usage.activeUsers, warehouseUsers: usage.warehouseUsers,
      minBillableUsers: Number(f.minBillableUsers || 0), freeWarehouseUsers: Number(f.freeWarehouseUsers || 0), rate,
    }),
    [usage, f.minBillableUsers, f.freeWarehouseUsers, rate],
  );

  const planChanged = !!f.planKey && f.planKey !== t.plan?.key;
  // Open work the new plan would leave behind, shown while choosing.
  const impact = useQuery({
    queryKey: ["platform", "tenant", t.id, "downgrade-impact", f.planKey],
    queryFn: () => platformApi<{ impact: DowngradeImpactItem[] }>(`/tenants/${t.id}/downgrade-impact?planKey=${encodeURIComponent(f.planKey)}`),
    enabled: planChanged,
  });
  const [confirmImpact, setConfirmImpact] = useState<DowngradeImpactItem[] | null>(null);

  const save = useMutation({
    mutationFn: (acknowledge: boolean) => platformApi<TenantDetail>(`/tenants/${t.id}`, {
      method: "PATCH",
      body: {
        acknowledge: acknowledge || undefined,
        planKey: f.planKey || undefined,
        minBillableUsers: Number(f.minBillableUsers || 0),
        maxUsers: num(f.maxUsers),
        freeWarehouseUsers: Number(f.freeWarehouseUsers || 0),
        maxWageWorkers: Number(f.maxWageWorkers || 0),
        ratePerUser: num(f.ratePerUser),
        validUntil: f.validUntil || null,
        billingContact: f.billingContact || null,
        gstin: f.gstin || null,
        note: f.note || undefined,
      },
    }),
    onSuccess: (d) => {
      qc.setQueryData(["platform", "tenant", t.id], d);
      void qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
      void qc.invalidateQueries({ queryKey: ["platform", "tenant", t.id, "features"] });
      setF((s) => ({ ...s, note: "" }));
      setConfirmImpact(null);
      toast({ title: "Plan and seats saved", description: "Open sessions refresh within a minute.", tone: "success" });
    },
    onError: (e) => {
      const items = impactFromError(e);
      if (items) return setConfirmImpact(items);
      setError(e instanceof PlatformApiError ? e.message : "Could not save.");
    },
  });

  return (
    <form onSubmit={(e) => { e.preventDefault(); setError(null); save.mutate(false); }} className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <FormError message={error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Plan" htmlFor="p-plan" hint={planChanged ? "Changing the plan changes which features this organisation has." : undefined}>
            <select id="p-plan" className="pr-select" value={f.planKey} onChange={set("planKey")}>
              {!t.plan && <option value="">No plan (unrestricted)</option>}
              {(plans.data?.plans ?? []).filter((p) => p.isActive || p.key === t.plan?.key).map((p) => <option key={p.key} value={p.key}>{p.name} · {rupees(p.listPrice)}</option>)}
            </select>
          </Field>
          {planChanged && impact.data && impact.data.impact.length > 0 && <div className="sm:col-span-2"><DowngradeImpactNote items={impact.data.impact} /></div>}
          <Field label="Valid until" htmlFor="p-valid" hint="Empty means no end date. Access stops the day after.">
            <input id="p-valid" type="date" className="pr-input" value={f.validUntil} onChange={set("validUntil")} />
          </Field>
          <Field label="Minimum billable users" htmlFor="p-min"><input id="p-min" type="number" min={0} className="pr-input" value={f.minBillableUsers} onChange={set("minBillableUsers")} /></Field>
          <Field label="Maximum users" htmlFor="p-max" hint="Empty means no limit."><input id="p-max" type="number" min={1} className="pr-input" value={f.maxUsers} onChange={set("maxUsers")} /></Field>
          <Field label="Free warehouse users" htmlFor="p-free"><input id="p-free" type="number" min={0} className="pr-input" value={f.freeWarehouseUsers} onChange={set("freeWarehouseUsers")} /></Field>
          <Field label="Wage workers allowed" htmlFor="p-wage" hint={`They cannot sign in and are not billed as users. ${usage.wageWorkers} working now. 0 means none.`}><input id="p-wage" type="number" min={0} className="pr-input" value={f.maxWageWorkers} onChange={set("maxWageWorkers")} /></Field>
          <Field label="Rate per user (₹)" htmlFor="p-rate" hint={`Empty uses the plan price${plan ? ` (${rupees(plan.listPrice)})` : ""}.`}><input id="p-rate" type="number" min={0} step="0.01" className="pr-input" value={f.ratePerUser} onChange={set("ratePerUser")} /></Field>
          <Field label="GSTIN" htmlFor="p-gst"><input id="p-gst" className="pr-input" maxLength={20} value={f.gstin} onChange={set("gstin")} /></Field>
          <Field label="Billing contact" htmlFor="p-bill"><input id="p-bill" className="pr-input" value={f.billingContact} onChange={set("billingContact")} /></Field>
          <Field label="Note for the history" htmlFor="p-note" className="sm:col-span-2" hint="Saved with this change, for example the invoice number."><input id="p-note" className="pr-input" maxLength={500} value={f.note} onChange={set("note")} /></Field>
        </div>
        <Button type="submit" loading={save.isPending}>Save changes</Button>
        <DowngradeImpactModal items={confirmImpact} pending={save.isPending} onCancel={() => setConfirmImpact(null)} onConfirm={() => save.mutate(true)} />
      </div>

      <Card className="h-fit space-y-3 p-5" aria-label="Monthly estimate">
        <h3 className="text-sm font-semibold">Monthly estimate</h3>
        <dl className="space-y-2 text-sm">
          <Row label="Active users" value={String(usage.activeUsers)} />
          <Row label="Free warehouse users" value={String(preview.freeUsers)} />
          <Row label="Billable users" value={`${preview.billableUsers}${preview.atMinimum ? " (minimum)" : ""}`} />
          <Row label="Rate" value={rupees(rate)} />
          <Row label="Subtotal" value={rupees(preview.subtotal)} />
          <Row label="GST 18%" value={rupees(preview.gst)} />
          <div className="border-t pt-2" style={{ borderColor: "var(--pr-border)" }}><Row label="Total per month" value={rupees(preview.total)} strong /></div>
        </dl>
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Preview of your entries. Billing is manual: invoice outside the app.</p>
      </Card>
    </form>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt style={{ color: "var(--pr-text-secondary)" }}>{label}</dt>
      <dd className={strong ? "font-semibold" : "tabular-nums"}>{value}</dd>
    </div>
  );
}
