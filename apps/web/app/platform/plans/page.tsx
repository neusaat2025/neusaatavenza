"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/components/ui/Toast";
import { PlatformApiError, platformApi, type CatalogueFeature, type PlanRow } from "@/lib/platform";

export default function PlansPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const plans = useQuery({ queryKey: ["platform", "plans"], queryFn: () => platformApi<{ plans: PlanRow[] }>("/plans") });
  const catalogue = useQuery({ queryKey: ["platform", "features"], queryFn: () => platformApi<{ features: CatalogueFeature[] }>("/features") });
  const [draft, setDraft] = useState<Record<string, Set<string>>>({});
  const [meta, setMeta] = useState<Record<string, { name: string; price: string }>>({});
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ plan: PlanRow; problems: string[] } | null>(null);

  useEffect(() => {
    if (!plans.data) return;
    setDraft(Object.fromEntries(plans.data.plans.map((p) => [p.id, new Set(p.featureKeys)])));
    setMeta(Object.fromEntries(plans.data.plans.map((p) => [p.id, { name: p.name, price: String(p.listPrice) }])));
  }, [plans.data]);

  const groups = useMemo(() => {
    const map = new Map<string, CatalogueFeature[]>();
    for (const f of catalogue.data?.features ?? []) {
      const label = `${f.product === "sfa" ? "Field force" : "HRMS"} · ${f.group}`;
      const list = map.get(label) ?? [];
      list.push(f);
      map.set(label, list);
    }
    return [...map];
  }, [catalogue.data]);

  const dirtyFeatures = (p: PlanRow) => {
    const d = draft[p.id];
    if (!d) return false;
    return d.size !== p.featureKeys.length || p.featureKeys.some((k) => !d.has(k));
  };
  const dirtyMeta = (p: PlanRow) => {
    const m = meta[p.id];
    return !!m && (m.name !== p.name || Number(m.price) !== p.listPrice);
  };

  const done = () => { void qc.invalidateQueries({ queryKey: ["platform"] }); toast({ title: "Plan saved", description: "Organisations on this plan refresh within a minute.", tone: "success" }); };

  const saveFeatures = useMutation({
    mutationFn: ({ plan, acknowledge }: { plan: PlanRow; acknowledge: boolean }) =>
      platformApi(`/plans/${plan.id}/features`, { method: "PUT", body: { featureKeys: [...(draft[plan.id] ?? [])], acknowledge } }),
    onSuccess: () => { setConfirm(null); done(); },
    onError: (e, vars) => {
      if (e instanceof PlatformApiError && e.code === "DEPENDENCY_PROBLEMS") {
        setConfirm({ plan: vars.plan, problems: ((e.details as { problems?: string[] })?.problems) ?? [] });
      } else toast({ title: e instanceof Error ? e.message : "Could not save", tone: "danger" });
    },
  });
  const saveMeta = useMutation({
    mutationFn: (plan: PlanRow) => platformApi(`/plans/${plan.id}`, { method: "PATCH", body: { name: meta[plan.id]!.name, listPrice: Number(meta[plan.id]!.price) } }),
    onSuccess: done,
    onError: (e) => toast({ title: e instanceof Error ? e.message : "Could not save", tone: "danger" }),
  });
  const toggleActive = useMutation({
    mutationFn: (plan: PlanRow) => platformApi(`/plans/${plan.id}`, { method: "PATCH", body: { isActive: !plan.isActive } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["platform", "plans"] }),
  });

  const toggle = (planId: string, key: string) =>
    setDraft((d) => {
      const next = new Set(d[planId]);
      if (next.has(key)) next.delete(key); else next.add(key);
      return { ...d, [planId]: next };
    });

  if (plans.isError || catalogue.isError) return <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load plans.</div>;
  if (!plans.data || !catalogue.data) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Plans"
        description="Choose what each plan includes. Changing a plan changes every organisation on it. For one organisation only, use the Features tab on that organisation."
        actions={<Button onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> New plan</Button>}
      />

      <div className="pr-panel overflow-x-auto">
        <table className="w-full min-w-160 text-left text-sm">
          <thead>
            <tr className="border-b align-bottom" style={{ borderColor: "var(--pr-border)" }}>
              <th className="px-4 py-3 text-xs uppercase tracking-wide" style={{ color: "var(--pr-text-secondary)" }}>Feature</th>
              {plans.data.plans.map((p) => (
                <th key={p.id} className="w-44 px-3 py-3 align-top">
                  <input aria-label={`${p.key} name`} className="pr-input mb-2 min-h-9 text-sm font-semibold" value={meta[p.id]?.name ?? ""} onChange={(e) => setMeta((m) => ({ ...m, [p.id]: { ...m[p.id]!, name: e.target.value } }))} />
                  <div className="flex items-center gap-1">
                    <span aria-hidden>₹</span>
                    <input aria-label={`${p.name} price per user per month`} type="number" min={0} className="pr-input min-h-9 text-sm" value={meta[p.id]?.price ?? ""} onChange={(e) => setMeta((m) => ({ ...m, [p.id]: { ...m[p.id]!, price: e.target.value } }))} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1 text-xs font-normal" style={{ color: "var(--pr-text-secondary)" }}>
                    <span>{p.tenantCount} organisation{p.tenantCount === 1 ? "" : "s"}</span>
                    {!p.isActive && <Badge tone="neutral">Inactive</Badge>}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          {groups.map(([group, features]) => (
            <tbody key={group}>
              <tr><th colSpan={plans.data.plans.length + 1} scope="colgroup" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide" style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>{group}</th></tr>
              {features.map((f) => (
                <tr key={f.key} className="border-b last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <th scope="row" className="px-4 py-2 font-normal">
                    <div>{f.name}{!f.wired && <span className="ml-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>not built yet</span>}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{f.tenantCount} organisation{f.tenantCount === 1 ? "" : "s"} use it</div>
                  </th>
                  {plans.data.plans.map((p) => (
                    <td key={p.id} className="px-3 py-2 text-center">
                      <input type="checkbox" className="h-4 w-4" aria-label={`${f.name} in ${p.name}`} checked={draft[p.id]?.has(f.key) ?? false} onChange={() => toggle(p.id, f.key)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot>
            <tr>
              <td className="px-4 py-3" />
              {plans.data.plans.map((p) => (
                <td key={p.id} className="space-y-2 px-3 py-3 text-center">
                  <Button size="sm" disabled={!dirtyFeatures(p) && !dirtyMeta(p)} loading={saveFeatures.isPending || saveMeta.isPending}
                    onClick={() => { if (dirtyMeta(p)) saveMeta.mutate(p); if (dirtyFeatures(p)) saveFeatures.mutate({ plan: p, acknowledge: false }); }}>
                    Save
                  </Button>
                  <button type="button" className="block w-full text-xs underline" onClick={() => toggleActive.mutate(p)}>{p.isActive ? "Make inactive" : "Make active"}</button>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      <NewPlanModal open={creating} onClose={() => setCreating(false)} plans={plans.data.plans} onCreated={() => { setCreating(false); void qc.invalidateQueries({ queryKey: ["platform", "plans"] }); }} />

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title="Some features are missing what they need" description={`${confirm?.plan.name ?? "This plan"} includes features that depend on others it does not have.`}>
        <ul className="list-disc space-y-1 pl-5 text-sm">{confirm?.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(null)}>Go back</Button>
          <Button variant="destructive" loading={saveFeatures.isPending} onClick={() => confirm && saveFeatures.mutate({ plan: confirm.plan, acknowledge: true })}>Save anyway</Button>
        </div>
      </Modal>
    </div>
  );
}

function NewPlanModal({ open, onClose, plans, onCreated }: { open: boolean; onClose: () => void; plans: PlanRow[]; onCreated: () => void }) {
  const [f, setF] = useState({ key: "", name: "", price: "", clone: "" });
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => platformApi("/plans", { method: "POST", body: { key: f.key, name: f.name, listPrice: Number(f.price || 0), cloneFromKey: f.clone || undefined, featureKeys: [] } }),
    onSuccess: () => { setF({ key: "", name: "", price: "", clone: "" }); onCreated(); },
    onError: (e) => setError(e instanceof PlatformApiError ? e.message : "Could not create the plan."),
  });
  return (
    <Modal open={open} onClose={onClose} title="New plan" description="Start empty or copy an existing plan, then tick its features." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); setError(null); create.mutate(); }} className="space-y-4">
        <FormError message={error} />
        <Field label="Name" htmlFor="np-name" required><input id="np-name" className="pr-input" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Key" htmlFor="np-key" required hint="Lowercase letters, numbers, dash. Cannot be changed later."><input id="np-key" className="pr-input" required pattern="[a-z][a-z0-9_-]{1,31}" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} /></Field>
        <Field label="Price per user per month (₹)" htmlFor="np-price" required><input id="np-price" type="number" min={0} className="pr-input" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
        <Field label="Copy features from" htmlFor="np-clone">
          <select id="np-clone" className="pr-select" value={f.clone} onChange={(e) => setF({ ...f, clone: e.target.value })}>
            <option value="">Start empty</option>
            {plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Create plan</Button>
        </div>
      </form>
    </Modal>
  );
}
