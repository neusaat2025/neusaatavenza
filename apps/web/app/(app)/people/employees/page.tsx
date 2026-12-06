"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Plus, UsersRound } from "lucide-react";
import { EmployeeImport } from "@/components/people/employee-import";
import { ExpiringDocuments, ReactivationsForMe, WaitingReactivations } from "@/components/people/reactivations";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { OrganisationFields, SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { useToast } from "@/components/ui/Toast";
import { ROLE_LABEL, SIGN_IN_TONE, STAFF_TYPE_OPTIONS, STATUS_LABEL, STATUS_TONE, TYPE_LABEL, changedFields, errorText, fmtDay, hr, signInLabel } from "@/lib/hr";
import { AddWageWorker } from "@/components/people/wage-worker";
import { useCompanyHr } from "@/lib/hrTools";
import { usePermStore } from "@/stores/permStore";

const toOptions = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

export default function EmployeesPage() {
  return <ModuleGuard module="hr_employees"><Employees /></ModuleGuard>;
}

function Employees() {
  const can = usePermStore((s) => s.can);
  const isAdmin = useCompanyHr("hr_employees");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [type, setType] = useState("");
  const [addingWage, setAddingWage] = useState(false);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const list = useQuery({
    queryKey: ["hr", "employees", { q, status, type, page }],
    queryFn: () => hr.list({ q, status, type: type || undefined, page, pageSize: 25 }),
    placeholderData: (prev) => prev,
  });
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const canAdd = isAdmin && can("hr_employees", "write");
  // Wage workers come with the wage register (Enterprise).
  const wagesOn = can("hr_wage_register", "read");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People"
        title="Employees"
        description={isAdmin ? "Everyone in your organisation with an employee record." : "The people who report to you, directly or through others."}
        actions={canAdd ? (
          <>
            <Button variant="secondary" onClick={() => setImporting(true)}><FileSpreadsheet size={16} aria-hidden /> Import from Excel</Button>
            {wagesOn && <Button variant="secondary" onClick={() => setAddingWage(true)}><Plus size={16} aria-hidden /> Add wage worker</Button>}
            <Button onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add employee</Button>
          </>
        ) : undefined}
      />
      <ReactivationsForMe />
      {isAdmin && <WaitingReactivations />}
      {isAdmin && <ExpiringDocuments />}
      <div className="flex flex-wrap gap-3">
        <div className="w-full max-w-xs">
          <SearchInput aria-label="Search employees" placeholder="Name, code, email or designation" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        </div>
        <select aria-label="Status" className="pr-select max-w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {toOptions(STATUS_LABEL).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {wagesOn && (
          <select aria-label="Type" className="pr-select max-w-52" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">Everybody</option>
            <option value="staff">Employees who sign in</option>
            <option value="wage">Wage workers</option>
          </select>
        )}
      </div>

      {list.isError ? (
        <div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(list.error)} <button type="button" className="underline" onClick={() => list.refetch()}>Retry</button></div>
      ) : !data ? (
        <p role="status" className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>
      ) : data.items.length === 0 ? (
        <EmptyState Icon={UsersRound} title="No employees found" description={canAdd ? "Add your first employee, or change the filters." : "Nobody matches these filters."} />
      ) : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                {["Employee", "Designation", "Department", "Manager", "Joined", "Sign-in", "Status"].map((h) => <th key={h} scope="col" className="px-4 py-3">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id} className="border-b last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3">
                    <Link href={`/people/employees/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{e.employeeCode} · {TYPE_LABEL[e.employmentType]}</div>
                  </td>
                  <td className="px-4 py-3">{e.designation ?? "—"}</td>
                  <td className="px-4 py-3">{e.department?.name ?? "—"}</td>
                  <td className="px-4 py-3">{e.manager?.name ?? "—"}</td>
                  <td className="whitespace-nowrap px-4 py-3">{fmtDay(e.joiningDate)}</td>
                  <td className="px-4 py-3">
                    {e.signIn.state === "none" ? "—" : (
                      <>
                        <div className="whitespace-nowrap">{ROLE_LABEL[e.role] ?? e.role}</div>
                        {/* Only the exceptions are flagged, so a mismatch stands out. */}
                        {e.signIn.state !== "on" && <Badge tone={SIGN_IN_TONE[e.signIn.state]} withIcon>{signInLabel(e.signIn)}</Badge>}
                      </>
                    )}
                  </td>
                  <td className="px-4 py-3"><Badge tone={STATUS_TONE[e.status]} withIcon>{STATUS_LABEL[e.status]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page} of {pages} ({data.total})</span>
          <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      {adding && <AddEmployee onClose={() => setAdding(false)} />}
      {addingWage && <AddWageWorker onClose={() => setAddingWage(false)} />}
      {importing && <EmployeeImport onClose={() => setImporting(false)} />}
    </div>
  );
}

function AddEmployee({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [existing, setExisting] = useState(false);
  const [form, setForm] = useState<FormValues>({ role: "employee", employmentType: "full_time", joiningDate: "" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const candidates = useQuery({ queryKey: ["hr", "candidates"], queryFn: hr.candidates });
  const categories = useQuery({ queryKey: ["hr", "master", "categories", "active"], queryFn: () => hr.master("categories", true) });

  const create = useMutation({
    mutationFn: () => {
      const { userId, name, email, role, ...rest } = form;
      return hr.create({ ...changedFields({}, rest), ...(existing ? { userId } : { name, email, role }) });
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
      toast({ title: `${res.employee.name} added as ${res.employee.employeeCode}`, description: existing ? undefined : "They will get an email to choose a password.", tone: "success" });
      router.push(`/people/employees/${res.employee.id}`);
    },
  });

  // Empty optional boxes are left out, so the server applies its own defaults.
  const submit = (e: React.FormEvent) => { e.preventDefault(); create.mutate(); };
  const people = candidates.data?.items ?? [];

  return (
    <Modal open onClose={onClose} title="Add employee" description="You can fill in personal, bank and identity details afterwards." maxWidth={720} protectUnsaved>
      <form onSubmit={submit} className="space-y-5">
        <FormError message={create.isError ? errorText(create.error) : null} />
        <fieldset className="flex flex-wrap gap-5 text-sm">
          <legend className="sr-only">Who are you adding?</legend>
          <label className="flex items-center gap-2"><input type="radio" name="who" checked={!existing} onChange={() => setExisting(false)} /> New person</label>
          <label className="flex items-center gap-2">
            <input type="radio" name="who" checked={existing} disabled={!people.length} onChange={() => setExisting(true)} />
            Existing user without an employee record ({people.length})
          </label>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {existing ? (
            <SelectInput form={form} set={set} name="userId" label="User" required empty="Choose a user" options={people.map((p) => ({ value: p.id, label: `${p.name} (${p.email})` }))} hint="Their email, role and password stay the same." />
          ) : (
            <>
              <TextInput form={form} set={set} name="name" label="Full name" required />
              <TextInput form={form} set={set} name="email" label="Email" type="email" required hint="Used to sign in. It cannot be changed later." />
              <SelectInput
                form={form} set={set} name="role" label="Access" hint="Office employees see only their own HR profile."
                options={[{ value: "employee", label: "Office employee" }, { value: "mr", label: "MR (field rep)" }, { value: "manager", label: "Manager" }]}
              />
            </>
          )}
          <TextInput form={form} set={set} name="joiningDate" label="Joining date" type="date" required />
          <SelectInput form={form} set={set} name="employmentType" label="Employment type" options={STAFF_TYPE_OPTIONS} />
          <SelectInput
            form={form} set={set} name="categoryId" label="Category (ID series)" empty="Standard (EMP-0001)"
            options={(categories.data?.items ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.prefix}…)` }))}
          />
          <TextInput form={form} set={set} name="employeeCode" label="Employee code" hint="Leave empty to take the next code in the series." />
          <TextInput form={form} set={set} name="designation" label="Designation" />
          <OrganisationFields form={form} set={set} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Add employee</Button>
        </div>
      </form>
    </Modal>
  );
}
