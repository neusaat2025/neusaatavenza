"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { DowngradeImpactNote, impactFromError, type DowngradeImpactItem } from "./DowngradeImpact";
import { Field, FormError } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import {
  BADGE_LABEL, BADGE_TONE, PlatformApiError, fmtDate, platformApi,
  type DescribedFeature, type TenantFeatures, type TenantList,
} from "@/lib/platform";

type Choice = "plan" | "on" | "off";

export function TenantFeaturesTab({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["platform", "tenant", tenantId, "features"];
  const q = useQuery({ queryKey: key, queryFn: () => platformApi<TenantFeatures>(`/tenants/${tenantId}/features`) });
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [editing, setEditing] = useState<DescribedFeature | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);

  const refresh = (data: TenantFeatures) => {
    qc.setQueryData(key, data);
    void qc.invalidateQueries({ queryKey: ["platform", "tenant", tenantId], exact: true });
  };

  // Resetting can switch off features added for this company; a refusal with
  // open work shows the list in the dialog and the next click goes ahead.
  const [resetImpact, setResetImpact] = useState<DowngradeImpactItem[] | null>(null);
  const reset = useMutation({
    mutationFn: () => platformApi<TenantFeatures>(`/tenants/${tenantId}/features/reset`, { method: "POST", body: { acknowledge: !!resetImpact || undefined } }),
    onSuccess: (d) => { refresh(d); setResetOpen(false); setResetImpact(null); toast({ title: "Features reset to the plan", tone: "success" }); },
    onError: (e) => {
      const items = impactFromError(e);
      if (items) return setResetImpact(items);
      toast({ title: e instanceof Error ? e.message : "Could not reset", tone: "danger" });
    },
  });

  const groups = useMemo(() => {
    const rows = (q.data?.features ?? []).filter((f) => !onlyDiff || ["added", "trial", "removed"].includes(f.badge));
    const map = new Map<string, DescribedFeature[]>();
    for (const f of rows) {
      const label = `${f.product === "sfa" ? "Field force" : "HRMS"} · ${f.group}`;
      const list = map.get(label) ?? [];
      list.push(f);
      map.set(label, list);
    }
    return [...map];
  }, [q.data, onlyDiff]);

  if (q.isError) return <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load features. <button className="underline" onClick={() => q.refetch()}>Retry</button></div>;
  if (!q.data) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          Show only differences from the plan <span style={{ color: "var(--pr-text-secondary)" }}>({q.data.differences})</span>
        </label>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setCopyOpen(true)}>Copy from another organisation</Button>
          <Button size="sm" variant="secondary" disabled={q.data.differences === 0} onClick={() => setResetOpen(true)}>Reset to plan</Button>
        </div>
      </div>

      {q.data.problems.length > 0 && (
        <div role="alert" className="pr-alert pr-alert-warning text-sm">
          <AlertTriangle size={16} className="pr-alert-icon" aria-hidden />
          <div>
            <div className="font-medium">Some enabled features need others that are off:</div>
            <ul className="mt-1 list-disc pl-5">{q.data.problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        </div>
      )}

      {groups.length === 0 && <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No differences from the plan.</p>}

      {groups.map(([group, features]) => (
        <section key={group} aria-label={group} className="pr-panel">
          <h3 className="border-b px-4 py-3 text-sm font-semibold" style={{ borderColor: "var(--pr-border)" }}>{group}</h3>
          <ul>
            {features.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{f.name}</span>
                    <Badge tone={BADGE_TONE[f.badge]}>{BADGE_LABEL[f.badge]}{f.badge === "trial" && f.override?.expiresAt ? ` until ${fmtDate(f.override.expiresAt)}` : ""}</Badge>
                    {!f.wired && <Badge tone="neutral">Not built yet</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{f.description}</p>
                  {f.override?.reason && <p className="mt-0.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>Reason: {f.override.reason}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-sm font-medium" style={{ color: f.effective ? "var(--pr-success-600)" : "var(--pr-text-muted)" }}>{f.effective ? "On" : "Off"}</span>
                  <Button size="sm" variant="secondary" onClick={() => setEditing(f)} aria-label={`Change ${f.name}`}>Change</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {editing && <FeatureChangeModal tenantId={tenantId} feature={editing} onClose={() => setEditing(null)} onSaved={(d) => { refresh(d); setEditing(null); toast({ title: "Feature updated", tone: "success" }); }} />}
      <CopyModal open={copyOpen} onClose={() => setCopyOpen(false)} tenantId={tenantId} tenantName={tenantName} onDone={(d) => { refresh(d); setCopyOpen(false); toast({ title: "Features copied", tone: "success" }); }} />
      <Modal open={resetOpen} onClose={() => { setResetOpen(false); setResetImpact(null); }} title="Reset to plan?" description={`Removes every added, trial and removed setting for ${tenantName}. Features will follow the plan again.`}>
        {resetImpact && <div className="mb-4"><DowngradeImpactNote items={resetImpact} /></div>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => { setResetOpen(false); setResetImpact(null); }}>Cancel</Button>
          <Button variant="destructive" loading={reset.isPending} onClick={() => reset.mutate()}>{resetImpact ? "Reset anyway" : "Reset"}</Button>
        </div>
      </Modal>
    </div>
  );
}

function FeatureChangeModal({ tenantId, feature, onClose, onSaved }: { tenantId: string; feature: DescribedFeature; onClose: () => void; onSaved: (d: TenantFeatures) => void }) {
  const initial: Choice = feature.badge === "added" || feature.badge === "trial" ? "on" : feature.badge === "removed" ? "off" : "plan";
  const [choice, setChoice] = useState<Choice>(initial);
  const [reason, setReason] = useState(feature.override?.reason ?? "");
  const [expires, setExpires] = useState(feature.override?.expiresAt?.slice(0, 10) ?? "");
  const [error, setError] = useState<string | null>(null);
  // Switching off (or back to a plan without it) can leave open work behind;
  // shown here before saving, and the save then goes ahead with `acknowledge`.
  const impactQuery = useQuery({
    queryKey: ["platform", "tenant", tenantId, "downgrade-impact", feature.key, choice],
    queryFn: () => platformApi<{ impact: DowngradeImpactItem[] }>(`/tenants/${tenantId}/downgrade-impact?featureKey=${encodeURIComponent(feature.key)}&state=${choice}`),
    enabled: choice !== "on" && feature.effective,
  });
  const [refused, setRefused] = useState<DowngradeImpactItem[] | null>(null);
  const impact = refused ?? (choice !== "on" ? impactQuery.data?.impact ?? [] : []);
  const save = useMutation({
    mutationFn: () => platformApi<TenantFeatures>(`/tenants/${tenantId}/features/${encodeURIComponent(feature.key)}`, {
      method: "PUT",
      body: {
        state: choice, reason: choice === "plan" ? undefined : reason, expiresAt: choice === "on" && !feature.inPlan && expires ? expires : null,
        acknowledge: impact.length > 0 || undefined,
      },
    }),
    onSuccess: onSaved,
    onError: (e) => {
      const items = impactFromError(e);
      if (items) return setRefused(items);
      setError(e instanceof PlatformApiError ? e.message : "Could not save.");
    },
  });

  const options: Array<{ id: Choice; label: string; hint: string }> = [
    { id: "plan", label: "Follow the plan", hint: feature.inPlan ? "On, because the plan includes it." : "Off, because the plan does not include it." },
    { id: "on", label: "Switch on", hint: feature.inPlan ? "Already on through the plan." : "Add it for this organisation only." },
    { id: "off", label: "Switch off", hint: feature.inPlan ? "Remove it for this organisation only." : "Already off." },
  ];

  return (
    <Modal open onClose={onClose} title={feature.name} description={feature.description} maxWidth={520} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); setError(null); save.mutate(); }} className="space-y-4">
        <FormError message={error} />
        <fieldset className="space-y-2">
          <legend className="sr-only">Setting for {feature.name}</legend>
          {options.map((o) => (
            <label key={o.id} className="flex cursor-pointer gap-3 rounded-(--pr-radius-sm) border p-3" style={{ borderColor: choice === o.id ? "var(--pr-brand-500)" : "var(--pr-border)" }}>
              <input type="radio" name="choice" checked={choice === o.id} onChange={() => { setChoice(o.id); setRefused(null); }} className="mt-1" />
              <span><span className="block text-sm font-medium">{o.label}</span><span className="block text-xs" style={{ color: "var(--pr-text-secondary)" }}>{o.hint}</span></span>
            </label>
          ))}
        </fieldset>
        {choice !== "plan" && (
          <Field label="Reason" htmlFor="f-reason" required hint="Saved in the audit log.">
            <input id="f-reason" className="pr-input" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        {choice === "on" && !feature.inPlan && (
          <Field label="Trial ends on" htmlFor="f-exp" hint="Optional. The feature switches off after this date.">
            <input id="f-exp" type="date" className="pr-input" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </Field>
        )}
        <DowngradeImpactNote items={impact} />
        {feature.dependsOn.length > 0 && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Needs: {feature.dependsOn.join(", ")}</p>}
        {!feature.wired && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>This feature is not built yet, so changing it has no effect for now.</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" variant={impact.length ? "destructive" : undefined} loading={save.isPending}>{impact.length ? "Change anyway" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function CopyModal({ open, onClose, tenantId, tenantName, onDone }: { open: boolean; onClose: () => void; tenantId: string; tenantName: string; onDone: (d: TenantFeatures) => void }) {
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [impact, setImpact] = useState<DowngradeImpactItem[] | null>(null);
  const list = useQuery({ queryKey: ["platform", "tenants", "all"], queryFn: () => platformApi<TenantList>("/tenants", { query: { pageSize: 100 } }), enabled: open });
  const others = (list.data?.items ?? []).filter((t) => t.id !== tenantId);
  const copy = useMutation({
    mutationFn: () => platformApi<TenantFeatures>(`/tenants/${tenantId}/features/copy-from/${from}`, { method: "POST", body: { acknowledge: !!impact || undefined } }),
    onSuccess: (d) => { setImpact(null); onDone(d); },
    onError: (e) => {
      const items = impactFromError(e);
      if (items) return setImpact(items);
      setError(e instanceof PlatformApiError ? e.message : "Could not copy.");
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="Copy from another organisation" description={`${tenantName} will end up with the same features as the organisation you choose. Its current added and removed settings are replaced.`}>
      <div className="space-y-4">
        <FormError message={error} />
        <Field label="Copy from" htmlFor="copy-from">
          <select id="copy-from" className="pr-select" value={from} onChange={(e) => { setFrom(e.target.value); setImpact(null); }}>
            <option value="">Choose an organisation</option>
            {others.map((t) => <option key={t.id} value={t.id}>{t.name}{t.plan ? ` (${t.plan.name})` : ""}</option>)}
          </select>
        </Field>
        {impact && <DowngradeImpactNote items={impact} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={impact ? "destructive" : undefined} disabled={!from} loading={copy.isPending} onClick={() => { setError(null); copy.mutate(); }}>{impact ? "Copy anyway" : "Copy features"}</Button>
        </div>
      </div>
    </Modal>
  );
}
