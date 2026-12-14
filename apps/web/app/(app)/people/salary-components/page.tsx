"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IndianRupee, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/apiClient";
import { errorText } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { looksBuiltIn, rupees, salary, type ComponentType, type SalaryComponent } from "@/lib/payroll";
import { usePermStore } from "@/stores/permStore";

const TYPES: Array<{ type: ComponentType; title: string }> = [
  { type: "earning", title: "Earnings" }, { type: "deduction", title: "Deductions" }, { type: "employer_contribution", title: "Employer contributions" },
];
const TYPE_LABEL: Record<ComponentType, string> = { earning: "Earning", deduction: "Deduction", employer_contribution: "Employer contribution" };
/** Only these are worked out. HRMS also offered other codes, which always came to nothing. */
const BASES = [{ value: "BASIC", label: "Basic (BASIC)" }, { value: "GROSS", label: "Gross, all earnings (GROSS)" }];

export default function SalaryComponentsPage() {
  return <ModuleGuard module="hr_ctc_components"><Body /></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_ctc_components");
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_ctc_components", "write"), canFull = can("hr_ctc_components", "full");
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["salary-components"], queryFn: () => salary.components(), enabled: companyHr });
  const [editing, setEditing] = useState<SalaryComponent | "new" | null>(null);
  const [removing, setRemoving] = useState<SalaryComponent | null>(null);
  const standard = useMutation({
    mutationFn: salary.addStandard,
    onSuccess: ({ added }) => {
      void qc.invalidateQueries({ queryKey: ["salary-components"] });
      toast({ title: added.length ? `${added.length} component${added.length === 1 ? "" : "s"} added` : "You already have all of them", description: added.join(", ") || undefined, tone: "success" });
    },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });

  if (!companyHr) return <EmptyState Icon={IndianRupee} title="Company admins and HR only" description="Ask your company admin for access." />;
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const items = q.data.items;
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="Salary components"
        description="The earnings, deductions and employer contributions that salaries are made of."
        actions={canWrite && (
          <>
            <Button variant="secondary" loading={standard.isPending} onClick={() => standard.mutate()}>Add the standard ones</Button>
            <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add component</Button>
          </>
        )}
      />
      {items.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([["Components", items.length], ["Earnings", items.filter((c) => c.type === "earning").length],
            ["Deductions", items.filter((c) => c.type === "deduction").length], ["Mandatory", items.filter((c) => c.isMandatory).length]] as const).map(([label, n]) => (
            <div key={label} className="pr-panel p-4 text-center"><div className="text-2xl font-semibold tabular-nums">{n}</div><div className="text-xs" style={muted}>{label}</div></div>
          ))}
        </div>
      )}
      <p className="text-sm" style={muted}>
        Payroll finds basic salary, HRA and professional tax by the codes BASIC, HRA and PTAX. It works out PF, ESI and TDS itself, so deductions with the codes PF, ESI and TDS are not taken again.
      </p>
      {items.length === 0 ? (
        <EmptyState Icon={IndianRupee} title="No salary components yet" description={canWrite ? "Add the standard ones to start with Basic, HRA, PF, ESI and the others HRMS uses." : "Ask HR to add them."} />
      ) : TYPES.map(({ type, title }) => {
        const list = items.filter((c) => c.type === type);
        return (
          <section key={type} aria-label={title} className="space-y-2">
            <h2 className="text-base font-semibold">{title} <span className="text-sm font-normal" style={muted}>({list.length})</span></h2>
            {list.length === 0 ? <p className="text-sm" style={muted}>None yet.</p> : (
              <Table head={["Code", "Name", "Worked out as", "Default", "Taxable", "Mandatory", ...(type === "earning" ? ["PF wages (Code)", "Paid from claims"] : []), "Status", ""]}>
                {list.map((c) => {
                  const warn = looksBuiltIn(c.code, c.type);
                  return (
                    <Row key={c.id}>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">{c.code}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium">{c.name}</div>
                        {warn && <div className="text-xs" style={{ color: "var(--pr-warning-600)" }}>Looks like {warn}. It would be taken as well as the {warn} payroll works out.</div>}
                      </td>
                      <td className="px-4 py-3">{c.calculationType === "percentage" ? `Percentage of ${c.percentageOf}` : "Fixed amount"}</td>
                      <td className="px-4 py-3 tabular-nums">
                        {c.calculationType === "percentage" ? `${c.defaultValue}%` : <>{rupees(c.defaultValue * 12)} a year<div className="text-xs" style={muted}>{rupees(c.defaultValue)} a month</div></>}
                      </td>
                      <td className="px-4 py-3">{c.isTaxable ? "Yes" : "No"}</td>
                      <td className="px-4 py-3">{c.isMandatory ? "Yes" : "No"}</td>
                      {type === "earning" && (
                        <td className="px-4 py-3">
                          {c.countsAsWages ? "Yes" : "No"}
                          <div className="text-xs" style={muted}>{c.codeWages === null || c.code === "BASIC" ? "By the Code" : "Marked by HR"}</div>
                        </td>
                      )}
                      {type === "earning" && <td className="px-4 py-3">{c.variable ? <Badge tone="info">Yes</Badge> : "No"}</td>}
                      <td className="px-4 py-3"><Badge tone={c.isActive ? "success" : "neutral"}>{c.isActive ? "Active" : "Inactive"}</Badge></td>
                      <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                        {canWrite && <Button size="sm" variant="secondary" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>Edit</Button>}
                        {canFull && <Button size="sm" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => setRemoving(c)}>Delete</Button>}
                      </td>
                    </Row>
                  );
                })}
              </Table>
            )}
          </section>
        );
      })}
      {editing && <ComponentModal component={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {removing && <DeleteModal component={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

function ComponentModal({ component, onClose }: { component: SalaryComponent | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Fixed amounts are shown and typed for a year, as in HRMS. A month's amount is saved.
  const [form, setForm] = useState<FormValues>({
    name: component?.name ?? "", code: component?.code ?? "", type: component?.type ?? "earning",
    calculationType: component?.calculationType ?? "fixed", percentageOf: component?.percentageOf ?? "",
    defaultValue: component ? String(component.calculationType === "fixed" ? Math.round(component.defaultValue * 12 * 100) / 100 : component.defaultValue) : "",
    displayOrder: String(component?.displayOrder ?? ""), isTaxable: String(component?.isTaxable ?? true),
    isMandatory: String(component?.isMandatory ?? false), isActive: String(component?.isActive ?? true),
    codeWages: component?.codeWages == null ? "" : String(component.codeWages),
    variable: String(component?.variable ?? false),
  });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: key === "code" ? value.toUpperCase() : value }));
  const percentage = form.calculationType === "percentage";
  const entered = Number(form.defaultValue) || 0;
  const bases = BASES.some((b) => b.value === form.percentageOf) || !form.percentageOf
    ? BASES : [...BASES, { value: form.percentageOf!, label: `${form.percentageOf} (not worked out, always 0)` }];
  const warn = looksBuiltIn(form.code ?? "", form.type as ComponentType);
  const save = useMutation({
    mutationFn: () => salary.saveComponent(component?.id ?? null, {
      name: form.name, code: form.code, type: form.type, calculationType: form.calculationType,
      percentageOf: percentage ? form.percentageOf : null,
      defaultValue: percentage ? entered : Math.round((entered / 12) * 100) / 100,
      displayOrder: Number(form.displayOrder) || 0, isTaxable: form.isTaxable === "true", isMandatory: form.isMandatory === "true",
      codeWages: form.codeWages === "" ? null : form.codeWages === "true",
      ...(form.type === "earning" ? { variable: form.variable === "true" } : {}),
      ...(component ? { isActive: form.isActive === "true" } : {}),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["salary-components"] }); toast({ title: "Component saved", tone: "success" }); onClose(); },
  });
  const yesNo = [{ value: "true", label: "Yes" }, { value: "false", label: "No" }];
  return (
    <Modal open onClose={onClose} title={component ? `Edit ${component.name}` : "Add salary component"} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="name" label="Name" required placeholder="Basic Salary" />
          <TextInput form={form} set={set} name="code" label="Code" required placeholder="BASIC" hint="Up to 20 letters, numbers, - or _" />
          <SelectInput form={form} set={set} name="type" label="Type" options={TYPES.map((t) => ({ value: t.type, label: TYPE_LABEL[t.type] }))} />
          <SelectInput form={form} set={set} name="calculationType" label="Worked out as" options={[{ value: "fixed", label: "Fixed amount" }, { value: "percentage", label: "Percentage" }]} />
          {percentage && <SelectInput form={form} set={set} name="percentageOf" label="Percentage of" required empty="Choose…" options={bases} />}
          <TextInput
            form={form} set={set} name="defaultValue" type="number" label={percentage ? "Default percentage" : "Default amount a year (₹)"}
            hint={percentage ? "PF and ESI use the rates in Payroll settings instead" : entered > 0 ? `${rupees(entered / 12)} a month` : "Used when a new salary is filled in"}
          />
          <TextInput form={form} set={set} name="displayOrder" type="number" label="Display order" hint="Smaller numbers come first" />
          <SelectInput form={form} set={set} name="isTaxable" label="Taxable" options={yesNo} />
          <SelectInput form={form} set={set} name="isMandatory" label="Mandatory" options={yesNo} />
          {form.type === "earning" && form.code !== "BASIC" && (
            <SelectInput
              form={form} set={set} name="codeWages" label="Wages for PF under the Code"
              options={[{ value: "", label: "By the Code (house rent, conveyance, bonus, overtime, commission are not)" }, { value: "true", label: "Counts as wages" }, { value: "false", label: "Not wages" }]}
              hint="Used only when Payroll settings work PF out under the Code"
            />
          )}
          {form.type === "earning" && !["BASIC", "HRA", "GROSS"].includes(form.code ?? "") && (
            <SelectInput
              form={form} set={set} name="variable" label="Paid from claims"
              options={[{ value: "false", label: "No, part of salaries" }, { value: "true", label: "Yes, pays approved travel claims and expenses" }]}
              hint="Claims components are never in a salary. Map them in Claims & Incentive Pay."
            />
          )}
          {component && <SelectInput form={form} set={set} name="isActive" label="Status" options={[{ value: "true", label: "Active" }, { value: "false", label: "Inactive" }]} hint="Inactive components are left out of new salaries" />}
        </div>
        {warn && <div className="pr-alert pr-alert-warning text-sm">Payroll works out {warn === "PTAX" ? "professional tax" : warn} itself, from the codes {warn}. A deduction with this code is taken as well, so the person may pay twice. Use the code {warn} if it is the same thing.</div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteModal({ component, onClose }: { component: SalaryComponent; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const done = (title: string) => { void qc.invalidateQueries({ queryKey: ["salary-components"] }); toast({ title, tone: "success" }); onClose(); };
  const remove = useMutation({ mutationFn: () => salary.deleteComponent(component.id), onSuccess: () => done("Component deleted") });
  const deactivate = useMutation({ mutationFn: () => salary.saveComponent(component.id, { isActive: false }), onSuccess: () => done("Component made inactive") });
  // As in HRMS: one used in a salary cannot be deleted, so making it inactive is offered instead.
  const linked = remove.error instanceof ApiError && (remove.error.details as { error?: string; code?: string } | undefined)?.error === "LINKED_RECORDS";
  return (
    <Modal open onClose={onClose} title={`Delete ${component.name}?`} description={linked ? undefined : "This cannot be undone."}>
      <div className="space-y-4">
        <FormError message={remove.isError ? errorText(remove.error) : deactivate.isError ? errorText(deactivate.error) : null} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          {linked
            ? <Button loading={deactivate.isPending} onClick={() => deactivate.mutate()}>Make inactive</Button>
            : <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>}
        </div>
      </div>
    </Modal>
  );
}
