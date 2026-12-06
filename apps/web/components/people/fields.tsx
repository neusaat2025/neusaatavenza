"use client";

import { useQuery } from "@tanstack/react-query";
import { Field } from "@/components/ui/Field";
import { hr, type MasterKind } from "@/lib/hr";

export type FormValues = Record<string, string>;
export type SetValue = (key: string, value: string) => void;

export function TextInput({ form, set, name, label, type = "text", required, hint, placeholder, disabled }: {
  form: FormValues; set: SetValue; name: string; label: string; type?: "text" | "date" | "number" | "email";
  required?: boolean; hint?: string; placeholder?: string; disabled?: boolean;
}) {
  const id = `f-${name}`;
  return (
    <Field label={label} htmlFor={id} required={required} hint={hint}>
      <input
        id={id} type={type} required={required} placeholder={placeholder} disabled={disabled} autoComplete="off"
        {...(type === "number" ? { min: 0, step: "any" } : {})}
        className="pr-input" value={form[name] ?? ""} onChange={(e) => set(name, e.target.value)}
      />
    </Field>
  );
}

export function SelectInput({ form, set, name, label, options, empty, hint, required }: {
  form: FormValues; set: SetValue; name: string; label: string; options: Array<{ value: string; label: string }>;
  empty?: string; hint?: string; required?: boolean;
}) {
  const id = `f-${name}`;
  return (
    <Field label={label} htmlFor={id} hint={hint} required={required}>
      <select id={id} required={required} className="pr-select" value={form[name] ?? ""} onChange={(e) => set(name, e.target.value)}>
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
}

const LISTS: Array<{ kind: MasterKind; name: string; label: string }> = [
  { kind: "departments", name: "departmentId", label: "Department" },
  { kind: "divisions", name: "divisionId", label: "Division" },
  { kind: "grades", name: "gradeId", label: "Grade" },
  { kind: "locations", name: "workLocationId", label: "Work location" },
];

/** Department, division, grade, work location and reporting manager. */
export function OrganisationFields({ form, set, current = {}, excludeId }: {
  form: FormValues; set: SetValue;
  /** What the person has now, kept selectable even if it has since become inactive. */
  current?: Partial<Record<string, { id: string; name: string } | null>>;
  excludeId?: string;
}) {
  const managers = useQuery({ queryKey: ["hr", "managers"], queryFn: hr.managers });
  const options = (managers.data?.items ?? []).filter((m) => m.id !== excludeId).map((m) => ({ value: m.id, label: m.designation ? `${m.name} (${m.designation})` : m.name }));
  return (
    <>
      {LISTS.map((l) => <MasterSelect key={l.kind} {...l} form={form} set={set} current={current[l.name]} />)}
      <SelectInput form={form} set={set} name="managerId" label="Reporting manager" empty="None" options={withCurrent(options, current.managerId)} />
    </>
  );
}

function MasterSelect({ kind, name, label, form, set, current }: {
  kind: MasterKind; name: string; label: string; form: FormValues; set: SetValue; current?: { id: string; name: string } | null;
}) {
  const q = useQuery({ queryKey: ["hr", "master", kind, "active"], queryFn: () => hr.master(kind, true) });
  return <SelectInput form={form} set={set} name={name} label={label} empty="Not set" options={withCurrent((q.data?.items ?? []).map((i) => ({ value: i.id, label: i.name })), current)} />;
}

function withCurrent(options: Array<{ value: string; label: string }>, current?: { id: string; name: string } | null) {
  if (!current || options.some((o) => o.value === current.id)) return options;
  return [...options, { value: current.id, label: `${current.name} (inactive)` }];
}

export function Details({ title, rows }: { title: string; rows: Array<[label: string, value: React.ReactNode]> }) {
  return (
    <section aria-label={title} className="pr-panel p-5">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{label}</dt>
            <dd className="break-words">{value === null || value === undefined || value === "" ? "—" : value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
