"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, Plus, Trash2 } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { ProofList } from "@/components/people/tax-proofs";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay, hr } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import {
  DECL_STATUS_LABEL, DECL_STATUS_TONE, declaredLines, rupee, tax,
  type Declaration, type DeclarationStatus, type Regime, type Section, type Slab, type Surcharge,
} from "@/lib/tax";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const TABS = [{ id: "declarations", label: "Declarations" }, { id: "settings", label: "Tax settings" }, { id: "approver", label: "Approver" }];
const PAGE = 25;

export default function TaxPage() {
  return <ModuleGuard module="hr_tax"><Suspense fallback={<Loading />}><Body /></Suspense></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_tax");
  const params = useSearchParams();
  const [tab, setTab] = useState("declarations");
  if (!companyHr) return <EmptyState Icon={Calculator} title="Company admins and HR only" description="Your own declarations are in My Tax." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Tax" description="Everybody's income tax declarations and proofs, and the tax settings payroll uses." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Tax sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "declarations" && <Declarations reviewId={params.get("review")} />}
        {tab === "settings" && <Settings />}
        {tab === "approver" && <Approver />}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- declarations */

function Declarations({ reviewId }: { reviewId: string | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const canWrite = usePermStore((s) => s.can("hr_tax", "write"));
  const years = useQuery({ queryKey: ["tax", "years"], queryFn: tax.years });
  const approval = useQuery({ queryKey: ["tax", "approval"], queryFn: tax.approval });
  const [year, setYear] = useState("");
  const [status, setStatus] = useState(reviewId ? "" : "submitted");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(reviewId);
  const [deciding, setDeciding] = useState<{ d: Declaration; status: "verified" | "rejected" } | null>(null);
  const [remarks, setRemarks] = useState("");
  const list = useQuery({
    queryKey: ["tax", "declarations", year, status, search, page],
    queryFn: () => tax.declarations({ financialYear: year || undefined, status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const verify = useMutation({
    mutationFn: () => tax.verify(deciding!.d.id, deciding!.status, remarks.trim() || undefined),
    onSuccess: () => {
      toast({ title: `Declaration ${deciding!.status === "verified" ? "verified" : "rejected"}`, description: "The employee is told.", tone: "success" });
      setDeciding(null);
      void qc.invalidateQueries({ queryKey: ["tax", "declarations"] });
    },
  });
  const canApprove = !!approval.data?.canApprove && canWrite;
  if (list.isError) return <LoadError error={list.error} />;
  const items = list.data?.items ?? [];
  return (
    <div className="space-y-4">
      {approval.data && (
        <p className="text-xs" style={muted}>
          {approval.data.approver ? `${approval.data.approver.name} verifies declarations, or the company owner.` : "Anybody who can review tax verifies declarations. Choose an approver in the Approver tab."}
          {" "}Payroll uses a person&apos;s verified declaration for the payslip&apos;s financial year. Nobody verifies their own.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Financial year" className="pr-select max-w-40" value={year} onChange={(e) => { setYear(e.target.value); setPage(1); }}>
          <option value="">All years</option>
          {(years.data?.items ?? []).map((y) => <option key={y.id} value={y.code}>{y.code}</option>)}
        </select>
        <select aria-label="Status" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {(Object.keys(DECL_STATUS_LABEL) as DeclarationStatus[]).map((k) => <option key={k} value={k}>{DECL_STATUS_LABEL[k]}</option>)}
        </select>
        <input type="search" aria-label="Search by name or employee ID" placeholder="Search by name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      </div>
      {!list.data ? <Loading /> : items.length === 0 ? <EmptyState Icon={Calculator} title="No declarations" description="Nothing matches these filters." /> : (
        <ul className="space-y-3">
          {items.map((d) => {
            const mine = d.user.id === me?.id;
            return (
              <li key={d.id} className="pr-panel">
                <button type="button" className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                  <span>
                    <span className="font-semibold">{d.user.name}</span>
                    <span className="block text-xs" style={muted}>{[d.user.employeeCode, d.user.department, `FY ${d.financialYear}`].filter(Boolean).join(" · ")}{d.submittedAt ? ` · submitted ${fmtDay(d.submittedAt)}` : ""}</span>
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
                    </dl>
                    {d.remarks && <p className="text-sm"><strong>Remarks:</strong> {d.remarks}</p>}
                    {d.verifiedBy && <p className="text-xs" style={muted}>Decided by {d.verifiedBy}{d.verifiedAt ? ` on ${fmtDay(d.verifiedAt)}` : ""}.</p>}
                    <ProofList declaration={d} own={false} canReview={canWrite && !mine} />
                    {d.status === "submitted" && (mine
                      ? <p className="text-xs" style={muted}>Somebody else must verify your own declaration.</p>
                      : canApprove && (
                        <div className="flex justify-end gap-2">
                          <Button variant="ghost" onClick={() => { setRemarks(""); verify.reset(); setDeciding({ d, status: "rejected" }); }}>Reject</Button>
                          <Button onClick={() => { setRemarks(""); verify.reset(); setDeciding({ d, status: "verified" }); }}>Verify</Button>
                        </div>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {list.data && list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
      {deciding && (
        <Modal open onClose={() => setDeciding(null)} title={`${deciding.status === "verified" ? "Verify" : "Reject"} ${deciding.d.user.name}'s declaration?`}
          description={deciding.status === "verified" ? "Payroll will take tax under this declaration from the next payslip generated." : "They can make a new declaration for the year."}>
          <div className="space-y-4">
            <Field label="Remarks" htmlFor="tax-remarks" hint={deciding.status === "rejected" ? "Say what to change." : "Optional."}>
              <textarea id="tax-remarks" className="pr-input min-h-20" maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
            <FormError message={verify.isError ? errorText(verify.error) : null} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" data-modal-close>Back</Button>
              <Button variant={deciding.status === "rejected" ? "destructive" : "primary"} loading={verify.isPending} onClick={() => verify.mutate()}>{deciding.status === "verified" ? "Verify" : "Reject"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- settings */

function Settings() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canFull = usePermStore((s) => s.can("hr_tax", "full"));
  const years = useQuery({ queryKey: ["tax", "years"], queryFn: tax.years });
  const [chosen, setChosen] = useState<string | null>(null);
  const [newYear, setNewYear] = useState("");
  const yearId = chosen ?? years.data?.items.find((y) => y.isActive)?.id ?? years.data?.items[0]?.id ?? null;
  const config = useQuery({ queryKey: ["tax", "regimes", yearId], queryFn: () => tax.regimesOf(yearId!), enabled: !!yearId });
  const log = useQuery({ queryKey: ["tax", "changelog"], queryFn: tax.changelog });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["tax"] });
  const activate = useMutation({ mutationFn: (id: string) => tax.activateYear(id), onSuccess: () => { toast({ title: "Active year changed", tone: "success" }); refresh(); } });
  const addYear = useMutation({
    mutationFn: () => tax.addYear(newYear.trim()),
    onSuccess: (r) => { setNewYear(""); setChosen(r.financialYear.id); toast({ title: `FY ${r.financialYear.code} added`, description: "Set up its regimes below.", tone: "success" }); refresh(); },
  });
  if (years.isError) return <LoadError error={years.error} />;
  if (!years.data) return <Loading />;
  const year = years.data.items.find((y) => y.id === yearId);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Financial year" htmlFor="tax-settings-year">
          <select id="tax-settings-year" className="pr-select" value={yearId ?? ""} onChange={(e) => setChosen(e.target.value)}>
            {years.data.items.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isActive ? " (active)" : ""}</option>)}
          </select>
        </Field>
        {canFull && year && !year.isActive && <Button variant="secondary" loading={activate.isPending} onClick={() => activate.mutate(year.id)}>Make this year active</Button>}
        {canFull && (
          <form onSubmit={(e) => { e.preventDefault(); addYear.mutate(); }} className="flex items-end gap-2">
            <Field label="Add a year" htmlFor="tax-new-year"><input id="tax-new-year" className="pr-input w-32" placeholder="2027-28" value={newYear} onChange={(e) => setNewYear(e.target.value)} /></Field>
            <Button type="submit" variant="secondary" loading={addYear.isPending} disabled={!newYear.trim()}>Add</Button>
          </form>
        )}
      </div>
      <FormError message={addYear.isError ? errorText(addYear.error) : activate.isError ? errorText(activate.error) : null} />
      <p className="text-xs" style={muted}>
        Payroll uses the active year&apos;s settings, as in HRMS. A new year is created on its own on 1 April, with the previous year&apos;s settings. Check them against each year&apos;s Budget.
        {!canFull && " Only full access can change them."}
      </p>
      {config.isError ? <LoadError error={config.error} /> : !config.data ? (yearId ? <Loading /> : null) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {(["new", "old"] as const).map((kind) => {
            const r = config.data.regimes.find((x) => x.regime === kind);
            return r
              ? <RegimeEditor key={`${r.id}-${r.updatedAt}`} regime={r} canEdit={canFull} onSaved={refresh} />
              : <MissingRegime key={kind} kind={kind} yearId={yearId!} canEdit={canFull} onSaved={refresh} />;
          })}
        </div>
      )}
      <details className="pr-panel p-4 text-sm">
        <summary className="cursor-pointer font-medium">Changes to the tax settings</summary>
        {log.isError ? <LoadError error={log.error} /> : (
          <ul className="mt-3 space-y-1 text-xs">
            {(log.data?.items ?? []).map((e) => (
              <li key={e.id}><span className="tabular-nums" style={muted}>{new Date(e.changedAt).toLocaleString("en-IN")}</span> · {e.changedBy ?? "Automatic"} · {e.entityType.replace("_", " ")} {e.action}{e.changedFields ? `: ${JSON.stringify(e.changedFields)}` : ""}</li>
            ))}
            {log.data?.items.length === 0 && <li style={muted}>No changes yet.</li>}
          </ul>
        )}
      </details>
    </div>
  );
}

const num = (v: string) => (v.trim() === "" ? null : Number(v));

/** HRMS tax configurator: one regime, its slabs, surcharge and deduction sections. */
function RegimeEditor({ regime, canEdit, onSaved }: { regime: Regime; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const [f, setF] = useState({
    basicExemptionLimit: String(regime.basicExemptionLimit), standardDeduction: String(regime.standardDeduction), rebate87aLimit: String(regime.rebate87aLimit),
    rebate87aAmount: String(regime.rebate87aAmount), cessRate: String(regime.cessRate), isDefault: regime.isDefault, notes: regime.notes ?? "",
  });
  const [slabs, setSlabs] = useState(regime.slabs.map((s) => ({ from: String(s.incomeFrom), to: s.incomeTo === null ? "" : String(s.incomeTo), rate: String(s.taxRate) })));
  const [surcharges, setSurcharges] = useState(regime.surchargeRules.map((s) => ({ from: String(s.incomeFrom), to: s.incomeTo === null ? "" : String(s.incomeTo), rate: String(s.surchargeRate) })));
  const [sections, setSections] = useState(regime.deductionSections.map((s) => ({ ...s, max: s.maxLimit === null ? "" : String(s.maxLimit) })));
  const [dirty, setDirty] = useState(false);
  const save = useMutation({
    mutationFn: () => tax.saveRegime(regime.id, {
      basicExemptionLimit: Number(f.basicExemptionLimit) || 0, standardDeduction: Number(f.standardDeduction) || 0, rebate87aLimit: Number(f.rebate87aLimit) || 0,
      rebate87aAmount: Number(f.rebate87aAmount) || 0, cessRate: Number(f.cessRate) || 0, isDefault: f.isDefault, notes: f.notes.trim() || null,
      slabs: slabs.map((s): Slab => ({ incomeFrom: Number(s.from) || 0, incomeTo: num(s.to), taxRate: Number(s.rate) || 0 })),
      surchargeRules: surcharges.map((s): Surcharge => ({ incomeFrom: Number(s.from) || 0, incomeTo: num(s.to), surchargeRate: Number(s.rate) || 0 })),
      deductionSections: sections.map(({ max, ...s }): Section => ({ ...s, maxLimit: num(max) })),
    }),
    onSuccess: () => { setDirty(false); toast({ title: `${regime.regime === "old" ? "Old" : "New"} regime saved`, description: "Payslips generated from now on use it. Approved ones do not change.", tone: "success" }); onSaved(); },
  });
  const touch = () => setDirty(true);
  const field = (k: keyof typeof f, label: string, hint?: string) => (
    <Field label={label} htmlFor={`${regime.id}-${k}`} hint={hint}>
      <input id={`${regime.id}-${k}`} type="number" min={0} step="0.01" className="pr-input" value={f[k] as string} onChange={(e) => { setF((x) => ({ ...x, [k]: e.target.value })); touch(); }} />
    </Field>
  );
  const bands = (rows: typeof slabs, set: (r: typeof slabs) => void, label: string, rateLabel: string) => (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{label}</legend>
      <div className="grid grid-cols-[1fr_1fr_5rem_2rem] gap-2 text-xs" style={muted}><span>From (₹ a year)</span><span>To (empty: no limit)</span><span>{rateLabel}</span><span /></div>
      {rows.map((row, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_5rem_2rem] items-center gap-2">
          {(["from", "to", "rate"] as const).map((k) => (
            <input key={k} aria-label={`${label} ${i + 1} ${k}`} type="number" min={0} step="0.01" className="pr-input" value={row[k]} onChange={(e) => { set(rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r))); touch(); }} />
          ))}
          {canEdit && <button type="button" aria-label={`Remove ${label} ${i + 1}`} className="justify-self-center" onClick={() => { set(rows.filter((_, j) => j !== i)); touch(); }}><Trash2 size={14} aria-hidden /></button>}
        </div>
      ))}
      {canEdit && <Button type="button" size="sm" variant="ghost" onClick={() => { set([...rows, { from: "", to: "", rate: "" }]); touch(); }}><Plus size={14} aria-hidden /> Add a row</Button>}
    </fieldset>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="pr-panel space-y-5 p-5" aria-label={`${regime.regime} regime`}>
      <fieldset disabled={!canEdit} className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{regime.regime === "old" ? "Old" : "New"} regime</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isDefault} onChange={(e) => { setF((x) => ({ ...x, isDefault: e.target.checked })); touch(); }} /> Default for people without a verified declaration</label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {field("basicExemptionLimit", "Basic exemption (₹)")}
          {field("standardDeduction", "Standard deduction (₹)")}
          {field("cessRate", "Cess (%)")}
          {field("rebate87aLimit", "87A rebate up to income (₹)")}
          {field("rebate87aAmount", "87A rebate, most (₹)")}
        </div>
        {bands(slabs, setSlabs, "Tax slabs", "Rate %")}
        {bands(surcharges, setSurcharges, "Surcharge", "Rate %")}
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Deductions people can declare</legend>
          {sections.map((s, i) => (
            <div key={i} className="grid grid-cols-[8rem_1fr_7rem_auto_2rem] items-center gap-2">
              <input aria-label={`Section ${i + 1} code`} className="pr-input font-mono" value={s.sectionCode} onChange={(e) => { setSections(sections.map((x, j) => (j === i ? { ...x, sectionCode: e.target.value.toUpperCase() } : x))); touch(); }} />
              <input aria-label={`Section ${i + 1} name`} className="pr-input" value={s.sectionName} onChange={(e) => { setSections(sections.map((x, j) => (j === i ? { ...x, sectionName: e.target.value } : x))); touch(); }} />
              <input aria-label={`Section ${i + 1} most`} type="number" min={0} placeholder="No limit" className="pr-input" value={s.max} onChange={(e) => { setSections(sections.map((x, j) => (j === i ? { ...x, max: e.target.value } : x))); touch(); }} />
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={s.isActive} onChange={(e) => { setSections(sections.map((x, j) => (j === i ? { ...x, isActive: e.target.checked } : x))); touch(); }} /> On</label>
              {canEdit && <button type="button" aria-label={`Remove section ${i + 1}`} onClick={() => { setSections(sections.filter((_, j) => j !== i)); touch(); }}><Trash2 size={14} aria-hidden /></button>}
            </div>
          ))}
          {canEdit && <Button type="button" size="sm" variant="ghost" onClick={() => { setSections([...sections, { sectionCode: "", sectionName: "", maxLimit: null, max: "", description: null, isActive: true }]); touch(); }}><Plus size={14} aria-hidden /> Add a section</Button>}
        </fieldset>
        <Field label="Notes" htmlFor={`${regime.id}-notes`}>
          <input id={`${regime.id}-notes`} className="pr-input" maxLength={500} value={f.notes} onChange={(e) => { setF((x) => ({ ...x, notes: e.target.value })); touch(); }} />
        </Field>
      </fieldset>
      <FormError message={save.isError ? errorText(save.error) : null} />
      {canEdit && <Button type="submit" loading={save.isPending} disabled={!dirty}>Save {regime.regime} regime</Button>}
    </form>
  );
}

/** A year without one of the regimes: start it from the active year's, or empty. */
function MissingRegime({ kind, yearId, canEdit, onSaved }: { kind: "old" | "new"; yearId: string; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const years = useQuery({ queryKey: ["tax", "years"], queryFn: tax.years });
  const activeId = years.data?.items.find((y) => y.isActive)?.id;
  const template = useQuery({ queryKey: ["tax", "regimes", activeId], queryFn: () => tax.regimesOf(activeId!), enabled: !!activeId && activeId !== yearId });
  const from = template.data?.regimes.find((r) => r.regime === kind);
  const create = useMutation({
    mutationFn: () => tax.createRegime({
      financialYearId: yearId, regime: kind, basicExemptionLimit: from?.basicExemptionLimit ?? 0, standardDeduction: from?.standardDeduction ?? 0,
      rebate87aLimit: from?.rebate87aLimit ?? 0, rebate87aAmount: from?.rebate87aAmount ?? 0, cessRate: from?.cessRate ?? 4, isDefault: from?.isDefault ?? false,
      notes: from ? "Copied from the active year" : null, slabs: from?.slabs ?? [], surchargeRules: from?.surchargeRules ?? [], deductionSections: from?.deductionSections ?? [],
    }),
    onSuccess: () => { toast({ title: `${kind === "old" ? "Old" : "New"} regime set up`, tone: "success" }); onSaved(); },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  return (
    <div className="pr-panel space-y-3 p-5">
      <h2 className="text-base font-semibold">{kind === "old" ? "Old" : "New"} regime</h2>
      <p className="text-sm" style={muted}>Not set up for this year.</p>
      {canEdit && <Button variant="secondary" loading={create.isPending} onClick={() => create.mutate()}>{from ? "Copy from the active year" : "Set it up"}</Button>}
    </div>
  );
}

/* --------------------------------------------------------------- approver */

function Approver() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const canSave = usePermStore((s) => s.can("hr_tax", "full")) && (me?.role === "admin" || me?.role === "super_admin");
  const q = useQuery({ queryKey: ["tax", "approval"], queryFn: tax.approval });
  const [search, setSearch] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const people = useQuery({ queryKey: ["tax", "approver-search", search], enabled: canSave, queryFn: () => hr.list({ q: search || undefined, status: "active", type: "staff", pageSize: 20 }) });
  const save = useMutation({
    mutationFn: () => tax.saveApproval(choice || null),
    onSuccess: () => { toast({ title: "Approver saved", tone: "success" }); void qc.invalidateQueries({ queryKey: ["tax"] }); },
  });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const current = q.data.approver;
  const value = choice ?? current?.id ?? "";
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="pr-panel max-w-2xl space-y-4 p-5">
      <p className="text-sm" style={muted}>
        As in HRMS: with an approver chosen, only they or the company owner verify declarations. Without one, anybody who can review tax does. Nobody verifies their own.
      </p>
      {!canSave && <div className="pr-alert pr-alert-info text-sm">Only a company admin with full tax access can change this.</div>}
      <fieldset disabled={!canSave} className="grid gap-4 sm:grid-cols-2">
        <Field label="Find a person" htmlFor="tax-approver-search">
          <input id="tax-approver-search" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="Approver" htmlFor="tax-approver" hint="They need an HR role that can review tax.">
          <select id="tax-approver" className="pr-select" value={value} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Nobody: anybody who can review tax</option>
            {current && !people.data?.items.some((p) => p.id === current.id) && <option value={current.id}>{current.name}{current.active ? "" : " (not available)"}</option>}
            {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeCode})</option>)}
          </select>
        </Field>
      </fieldset>
      <FormError message={save.isError ? errorText(save.error) : null} />
      {canSave && <Button type="submit" loading={save.isPending} disabled={value === (current?.id ?? "")}>Save approver</Button>}
    </form>
  );
}
