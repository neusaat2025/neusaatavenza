"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { ProofList } from "@/components/people/tax-proofs";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import {
  DECLARED, DECL_STATUS_LABEL, DECL_STATUS_TONE, declaredLines, formSections, myTax, rupee,
  type Declaration, type Declared, type Regime, type YearConfig,
} from "@/lib/tax";

/** HRMS Tax Declarations, for the signed-in person. */
export default function MyTaxPage() {
  return <ModuleGuard module="hr_my_tax"><Body /></ModuleGuard>;
}

function Body() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const config = useQuery({ queryKey: ["my-tax", "config"], queryFn: myTax.config });
  const list = useQuery({ queryKey: ["my-tax", "list"], queryFn: myTax.list });
  const [editing, setEditing] = useState<Declaration | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Declaration | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["my-tax"] });
  const submit = useMutation({
    mutationFn: (id: string) => myTax.submit(id),
    onSuccess: () => { toast({ title: "Declaration submitted for verification", tone: "success" }); refresh(); },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  const remove = useMutation({ mutationFn: (id: string) => myTax.remove(id), onSuccess: () => { setRemoving(null); toast({ title: "Draft deleted", tone: "success" }); refresh(); } });

  if (config.isError) return <LoadError error={config.error} />;
  if (list.isError) return <LoadError error={list.error} />;
  if (!config.data || !list.data) return <Loading />;
  const fy = config.data.financialYear;
  const items = list.data.items;
  const declaredThisYear = !!fy && items.some((d) => d.financialYear === fy.code && d.status !== "rejected");
  const count = (s: string) => items.filter((d) => d.status === s).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Personal" title="My tax" description={`Your income tax declarations and proofs${fy ? `, ${fy.label}` : ""}.`}
        actions={<Button disabled={declaredThisYear} onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> New declaration</Button>}
      />
      {declaredThisYear && <p className="text-xs" style={muted}>You already have a declaration for {fy!.label}. Edit the draft, or wait for it to be verified.</p>}
      {fy && config.data.regimes.length > 0 && (
        <div className="pr-alert pr-alert-info text-sm">
          <div>
            Payroll takes tax under your <strong>verified</strong> declaration&apos;s regime. Without one, it uses the {config.data.regimes.find((r) => r.isDefault)?.regime ?? "new"} regime.
            Declared deductions lower your tax only in the old regime.
          </div>
        </div>
      )}
      <div className="grid grid-cols-3 gap-3">
        {([["Drafts", count("draft")], ["Waiting", count("submitted")], ["Verified", count("verified")]] as const).map(([k, v]) => (
          <div key={k} className="pr-panel p-4"><div className="text-xs" style={muted}>{k}</div><div className="text-xl font-semibold tabular-nums">{v}</div></div>
        ))}
      </div>
      {items.length === 0 ? <EmptyState Icon={Calculator} title="No tax declarations yet" description="Declare your investments and deductions so the right tax is taken each month." /> : (
        <ul className="space-y-3">
          {items.map((d) => (
            <li key={d.id} className="pr-panel">
              <button type="button" className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                <span>
                  <span className="font-semibold">FY {d.financialYear}</span>
                  <span className="block text-xs" style={muted}>Created {fmtDay(d.createdAt)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone="brand">{d.regime === "old" ? "Old regime" : "New regime"}</Badge>
                  <Badge tone={DECL_STATUS_TONE[d.status]} withIcon>{DECL_STATUS_LABEL[d.status]}</Badge>
                  <span className="text-lg font-semibold tabular-nums">{rupee(d.totalDeclared)}</span>
                </span>
              </button>
              {open === d.id && (
                <div className="space-y-4 border-t p-4" style={{ borderColor: "var(--pr-border)" }}>
                  <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {declaredLines(d).map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-3 rounded-md p-2 text-sm" style={{ background: "var(--pr-surface-2)" }}><dt style={muted}>{label}</dt><dd className="tabular-nums">{rupee(value)}</dd></div>
                    ))}
                    {declaredLines(d).length === 0 && <p className="text-sm" style={muted}>Nothing declared.</p>}
                  </dl>
                  {d.remarks && <p className="pr-alert pr-alert-warning text-sm"><span><strong>Remarks:</strong> {d.remarks}</span></p>}
                  {d.verifiedBy && <p className="text-xs" style={muted}>{d.status === "verified" ? "Verified" : "Decided"} by {d.verifiedBy}{d.verifiedAt ? ` on ${fmtDay(d.verifiedAt)}` : ""}.</p>}
                  {d.status === "draft" && (
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button variant="ghost" onClick={() => setRemoving(d)}>Delete</Button>
                      <Button variant="secondary" onClick={() => setEditing(d)}>Edit</Button>
                      <Button loading={submit.isPending} onClick={() => submit.mutate(d.id)}>Submit for verification</Button>
                    </div>
                  )}
                  <ProofList declaration={d} own regime={config.data.regimes.find((r) => r.regime === d.regime)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <DeclarationForm config={config.data} editing={editing === "new" ? null : editing} onClose={() => { setEditing(null); refresh(); }} />}
      {removing && (
        <Modal open onClose={() => setRemoving(null)} title={`Delete the draft for FY ${removing.financialYear}?`} description="This cannot be undone.">
          <div className="flex justify-end gap-2">
            <Button variant="secondary" data-modal-close>Cancel</Button>
            <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate(removing.id)}>Delete</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** HRMS CreateDeclarationForm: the regime's sections, each up to its limit, and other deductions. */
function DeclarationForm({ config, editing, onClose }: { config: YearConfig & { financialYears: Array<{ code: string; label: string; isActive: boolean }> }; editing: Declaration | null; onClose: () => void }) {
  const { toast } = useToast();
  const defaultRegime = (config.regimes.find((r) => r.isDefault)?.regime ?? "new") as "old" | "new";
  const [year, setYear] = useState(editing?.financialYear ?? config.financialYear?.code ?? config.financialYears[0]?.code ?? "");
  const [regime, setRegime] = useState<"old" | "new">(editing?.regime ?? defaultRegime);
  const chosen: Regime | undefined = config.regimes.find((r) => r.regime === regime);
  const sections = formSections(chosen);
  // Values by section code, plus "other".
  const [values, setValues] = useState<Record<string, string>>(() => {
    if (!editing) return {};
    const v: Record<string, string> = {};
    for (const s of formSections(config.regimes.find((r) => r.regime === editing.regime))) {
      const n = s.column ? editing[s.column] : editing.otherDeductions[s.code] ?? 0;
      if (n) v[s.code] = String(n);
    }
    const shown = new Set(Object.keys(v));
    const rest = Object.entries(editing.otherDeductions).filter(([k]) => !shown.has(k)).reduce((t, [, n]) => t + n, 0);
    if (rest) v.other = String(rest);
    return v;
  });
  const set = (code: string, value: string, max: number | null) => {
    // As HRMS: never more than the section allows.
    const n = Number(value);
    setValues((x) => ({ ...x, [code]: max !== null && value !== "" && n > max ? String(max) : value }));
  };
  const total = sections.reduce((t, s) => t + (Number(values[s.code]) || 0), 0) + (Number(values.other) || 0);
  const save = useMutation({
    mutationFn: () => {
      const columns = Object.fromEntries(DECLARED.map((k) => [k, 0])) as Record<Declared, number>;
      const other: Record<string, number> = {};
      for (const s of sections) {
        const n = Number(values[s.code]) || 0;
        if (s.column) columns[s.column] += n;
        else if (n > 0) other[s.code] = n;
      }
      if (Number(values.other) > 0) other.other = Number(values.other);
      const body = { financialYear: year, regime, ...columns, otherDeductions: other };
      return editing ? myTax.update(editing.id, body) : myTax.create(body);
    },
    onSuccess: () => { toast({ title: editing ? "Declaration updated" : "Declaration created", description: "Submit it for verification when it is complete.", tone: "success" }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={editing ? "Edit tax declaration" : "New tax declaration"} maxWidth={720} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Financial year" htmlFor="tax-year" required>
            <select id="tax-year" className="pr-select" value={year} onChange={(e) => setYear(e.target.value)}>
              {config.financialYears.map((y) => <option key={y.code} value={y.code}>{y.code}{y.isActive ? " (active)" : ""}</option>)}
            </select>
          </Field>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Tax regime</legend>
            <div className="flex gap-2">
              {(["old", "new"] as const).map((r) => (
                <Button key={r} type="button" variant={regime === r ? "primary" : "secondary"} className="flex-1" aria-pressed={regime === r} onClick={() => setRegime(r)}>
                  {r === "old" ? "Old" : "New"} regime{config.regimes.find((c) => c.regime === r)?.isDefault ? " (default)" : ""}
                </Button>
              ))}
            </div>
          </fieldset>
        </div>
        {chosen && (
          <div className="grid grid-cols-3 gap-3 rounded-md p-3 text-xs" style={{ background: "var(--pr-surface-2)" }}>
            <div><div style={muted}>Standard deduction</div><div className="font-semibold">{rupee(chosen.standardDeduction)}</div></div>
            <div><div style={muted}>Basic exemption</div><div className="font-semibold">{rupee(chosen.basicExemptionLimit)}</div></div>
            <div><div style={muted}>Rebate u/s 87A</div><div className="font-semibold">{rupee(chosen.rebate87aAmount)}</div></div>
          </div>
        )}
        {regime === "new" && <p className="text-xs" style={muted}>In the new regime, payroll does not take declared deductions off your taxable income, as in HRMS.</p>}
        <div className="flex items-center justify-between rounded-md p-3" style={{ background: "var(--pr-brand-subtle)" }}>
          <span className="font-medium">Total declared</span><span className="text-xl font-semibold tabular-nums">{rupee(total)}</span>
        </div>
        <div className="space-y-3">
          {sections.map((s) => (
            <div key={s.code} className="flex flex-wrap items-center justify-between gap-3">
              <label htmlFor={`sec-${s.code}`} className="min-w-0 flex-1 text-sm">
                <span className="font-medium">{s.label}</span>
                <span className="block text-xs" style={muted}>{s.hint}{s.max !== null ? ` (most ${rupee(s.max)})` : ""}</span>
              </label>
              <input id={`sec-${s.code}`} type="number" min={0} max={s.max ?? undefined} className="pr-input w-40 text-right" placeholder="0"
                value={values[s.code] ?? ""} onChange={(e) => set(s.code, e.target.value, s.max)} />
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label htmlFor="sec-other" className="flex-1 text-sm font-medium">Other deductions</label>
            <input id="sec-other" type="number" min={0} className="pr-input w-40 text-right" placeholder="0" value={values.other ?? ""} onChange={(e) => set("other", e.target.value, null)} />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{editing ? "Save" : "Create declaration"}</Button>
        </div>
      </form>
    </Modal>
  );
}
