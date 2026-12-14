"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Eye } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Details, OrganisationFields, SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import {
  PAY_BASIS_LABEL, PAY_BASIS_OPTIONS, ROLE_LABEL, needsPayBasisReason, SIGN_IN_TONE, STAFF_TYPE_OPTIONS, STATUS_LABEL, STATUS_TONE, TYPE_LABEL, canRestoreSignIn, changedFields, errorText, fmtDay, hr,
  isIfsc, signInLabel, toForm, type EmployeeRecord, type EmploymentStatus,
} from "@/lib/hr";
import { documents, latestPhoto } from "@/lib/hrTools";
import { DocumentsPanel } from "@/components/people/documents";
import { PersonRoles } from "@/components/people/person-roles";
import { SalaryPanel } from "@/components/people/salary";
import { useCompanyHr } from "@/lib/hrTools";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const REVEAL_SECONDS = 30;

type Input = { name: string; label: string; type?: "text" | "date" | "number"; required?: boolean; placeholder?: string };
const SECTIONS: Array<{ title: string; hint?: string; inputs: Input[] }> = [
  { title: "Employment dates", inputs: [
    { name: "joiningDate", label: "Joining date", type: "date", required: true },
    { name: "probationEndDate", label: "Probation ends", type: "date" },
    { name: "confirmationDate", label: "Confirmed on", type: "date" },
    { name: "contractEndDate", label: "Contract ends", type: "date" },
    { name: "noticePeriodDays", label: "Notice period (days)", type: "number", required: true },
    { name: "previousEmployer", label: "Previous employer" },
    { name: "totalExperienceYears", label: "Total experience (years)", type: "number" },
  ] },
  { title: "Personal", inputs: [
    { name: "phone", label: "Phone" }, { name: "dateOfBirth", label: "Date of birth", type: "date" },
    { name: "gender", label: "Gender" }, { name: "maritalStatus", label: "Marital status" },
    { name: "bloodGroup", label: "Blood group" }, { name: "nationality", label: "Nationality" },
    { name: "fatherName", label: "Father's name" }, { name: "motherName", label: "Mother's name" }, { name: "spouseName", label: "Spouse's name" },
  ] },
  { title: "Address and emergency contact", inputs: [
    { name: "address", label: "Current address" }, { name: "city", label: "City" }, { name: "state", label: "State" }, { name: "pincode", label: "PIN code" },
    { name: "permanentAddress", label: "Permanent address" },
    { name: "emergencyContactName", label: "Emergency contact" }, { name: "emergencyContactRelation", label: "Relationship" }, { name: "emergencyContactPhone", label: "Emergency phone" },
  ] },
  { title: "Bank and statutory", inputs: [
    { name: "bankIfsc", label: "IFSC", placeholder: "Fills in the bank and branch" }, { name: "bankName", label: "Bank" }, { name: "bankBranch", label: "Branch" },
    { name: "uanNumber", label: "UAN (PF)" }, { name: "esiNumber", label: "ESI number" },
  ] },
];
const SECRETS = [{ name: "aadhaar", label: "Aadhaar" }, { name: "pan", label: "PAN" }, { name: "bankAccount", label: "Bank account number" }] as const;
const FORM_KEYS = [
  "wfhLeaveEligible", "name", "designation", "employmentType", "dailyWageRate", "payBasis", "payBasisReason", "minimumMonthlyWage", "departmentId", "divisionId", "gradeId", "workLocationId", "managerId",
  ...SECTIONS.flatMap((s) => s.inputs.map((i) => i.name)), ...SECRETS.map((s) => s.name),
];

export default function EmployeePage() {
  return <ModuleGuard module="hr_employees"><Employee /></ModuleGuard>;
}

function Employee() {
  const { id } = useParams<{ id: string }>();
  const me = useAuthStore((s) => s.user);
  const can = usePermStore((s) => s.can);
  const q = useQuery({ queryKey: ["hr", "employee", id], queryFn: () => hr.get(id) });
  const [editing, setEditing] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const companyHr = useCompanyHr("hr_employees");
  const companyPay = useCompanyHr("hr_compensation");

  const back = <Link href="/people/employees" className="inline-flex items-center gap-1 text-sm hover:underline"><ArrowLeft size={14} aria-hidden /> Employees</Link>;
  if (q.isError) return <div className="space-y-4">{back}<div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(q.error)}</div></div>;
  if (!q.data) return <p role="status" className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;

  const { employee: e } = q.data;
  const full = q.data.access === "full" ? q.data.employee : null;
  // The same rules the API enforces, so nobody is offered a button that will be refused.
  const isOwner = me?.role === "super_admin";
  const mayChange = !!full && !full.externallyManaged && (full.role !== "super_admin" || isOwner);
  const canEdit = mayChange && can("hr_employees", "write") && (me?.id !== e.id || isOwner);
  const canChangeStatus = mayChange && can("hr_employees", "full") && me?.id !== e.id;
  const isAdmin = me?.role === "admin" || me?.role === "super_admin";

  return (
    <div className="space-y-6">
      {back}
      <div className="flex items-start gap-4">
      {full && companyHr && <Photo userId={e.id} name={e.name} />}
      <div className="min-w-0 flex-1">
      <PageHeader
        eyebrow={e.employeeCode}
        title={e.name}
        description={[e.designation, e.department?.name].filter(Boolean).join(" · ") || (e.email ?? undefined)}
        actions={
          <>
            <Badge tone={STATUS_TONE[e.status]} withIcon>{STATUS_LABEL[e.status]}</Badge>
            {canChangeStatus && e.employmentType !== "wage" && <Button variant="secondary" onClick={() => setChangingEmail(true)}>Change email</Button>}
            {canChangeStatus && e.role !== "super_admin" && <Button variant="secondary" onClick={() => setDeleting(true)}>Delete</Button>}
            {canChangeStatus && <Button variant="secondary" onClick={() => setChangingStatus(true)}>Change status</Button>}
            {canEdit && <Button onClick={() => setEditing(true)}>Edit</Button>}
          </>
        }
      />
      </div>
      </div>
      {/* Sign-in and the record are kept in step; these name the cases where they still differ. */}
      {full && e.signIn.state === "review" && (
        <div role="status" className="pr-alert pr-alert-warning text-sm">
          <div>
            Sign-in is stopped by a compliance review{e.signIn.caseId ? ` (case ${e.signIn.caseId})` : ""}. It is decided in{" "}
            <Link href="/access-reviews" className="font-medium underline">Access Reviews</Link>, not here.
          </div>
        </div>
      )}
      {full && canRestoreSignIn(e) && (
        <div role="status" className="pr-alert pr-alert-warning flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>The employee record is active, but they cannot sign in. Restore sign-in, or change their status if they have left.</div>
          {canChangeStatus && <Button size="sm" onClick={() => setRestoring(true)}>Restore sign-in</Button>}
        </div>
      )}
      {full?.externallyManaged && <div className="pr-alert pr-alert-info text-sm">This person is managed by the connected HRMS. Change their record there.</div>}

      <div className="grid gap-5 lg:grid-cols-2">
        <Details title="Work" rows={[
          ["Email", e.employmentType === "wage" ? "None: wage workers do not sign in" : e.email], ["Phone", e.phone],
          ...(e.signIn.state === "none" ? [] : [["Sign-in", (
            <span key="sign-in" className="inline-flex flex-wrap items-center gap-2">
              {ROLE_LABEL[e.role] ?? e.role}
              <Badge tone={SIGN_IN_TONE[e.signIn.state]} withIcon>{signInLabel(e.signIn)}</Badge>
              {isAdmin && <Link href="/users" className="text-xs underline">Change role</Link>}
            </span>
          )]] as Array<[string, React.ReactNode]>), ["Employment type", TYPE_LABEL[e.employmentType]], ["Joined", fmtDay(e.joiningDate)],
          ...(full?.dailyWageRate ? [["Daily rate", `₹${full.dailyWageRate.toLocaleString("en-IN")}`]] as Array<[string, React.ReactNode]> : []),
          ...(full && e.employmentType !== "wage" ? [["Pay basis", PAY_BASIS_LABEL[full.payBasis] ?? full.payBasis]] as Array<[string, React.ReactNode]> : []),
          ...(full?.minimumMonthlyWage ? [["Minimum monthly wage", `₹${full.minimumMonthlyWage.toLocaleString("en-IN")}`]] as Array<[string, React.ReactNode]> : []),
          ["Department", e.department?.name], ["Reporting manager", e.manager?.name], ["Work location", e.workLocation?.name],
          ...(full ? [["Division", full.division?.name], ["Grade", full.grade?.name], ["Category", full.category?.name]] as Array<[string, React.ReactNode]> : []),
          ...(full?.exitDate ? [["Last working day", fmtDay(full.exitDate)]] as Array<[string, React.ReactNode]> : []),
          ...(full?.statusReason ? [["Reason for last status change", full.statusReason]] as Array<[string, React.ReactNode]> : []),
        ]} />
        {full && SECTIONS.map((s) => (
          <Details key={s.title} title={s.title} rows={s.inputs.filter((i) => !["joiningDate", "phone"].includes(i.name)).map((i) => {
            const value = (full as unknown as Record<string, string | number | null>)[i.name];
            return [i.label, i.type === "date" ? fmtDay(value as string | null) : value];
          })} />
        ))}
        {full && <Identity key={full.id} employee={full} canReveal={can("hr_employees", "full")} />}
      </div>

      {/* Documents are personal: HR only, not the reporting manager. */}
      {full && companyHr && (
        <DocumentsPanel userId={e.id} myId={me?.id} canAdd={can("hr_employees", "write")} canVerify={can("hr_employees", "write")} canDelete={can("hr_employees", "full")} />
      )}
      {/* Salary, as on the HRMS employee page. Its own permission: seeing salaries is more sensitive than a record. */}
      {companyPay && can("hr_compensation", "read") && e.employmentType !== "wage" && full?.payBasis !== "agent" && (
        <SalaryPanel userId={e.id} canEdit={can("hr_compensation", "write") && (me?.id !== e.id || isOwner)} />
      )}
      {(me?.role === "admin" || me?.role === "super_admin") && can("hr_roles", "full") && <PersonRoles userId={e.id} />}

      {editing && full && <EditEmployee employee={full} onClose={() => setEditing(false)} />}
      {changingStatus && full && <StatusModal employee={full} onClose={() => setChangingStatus(false)} />}
      {restoring && full && <RestoreModal employee={full} onClose={() => setRestoring(false)} />}
      {changingEmail && full && <EmailModal employee={full} onClose={() => setChangingEmail(false)} />}
      {deleting && full && <DeleteModal employee={full} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function Identity({ employee, canReveal }: { employee: EmployeeRecord; canReveal: boolean }) {
  // Kept in this component only, never in the query cache, and cleared after a short time.
  const [shown, setShown] = useState<Record<string, string | null> | null>(null);
  const reveal = useMutation({ mutationFn: () => hr.reveal(employee.id), gcTime: 0, onSuccess: setShown });
  const resetReveal = reveal.reset;
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => { setShown(null); resetReveal(); }, REVEAL_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [shown, resetReveal]);
  const any = SECRETS.some((s) => employee[s.name]);

  return (
    <div className="space-y-2">
      <Details title="Identity and bank numbers" rows={SECRETS.map((s) => [s.label, shown ? shown[s.name] : employee[s.name]])} />
      <FormError message={reveal.isError ? errorText(reveal.error) : null} />
      {canReveal && any && (
        <div className="flex flex-wrap items-center gap-3 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          <Button size="sm" variant="secondary" loading={reveal.isPending} disabled={!!shown} onClick={() => reveal.mutate()}><Eye size={14} aria-hidden /> Show full numbers</Button>
          <span>Each view is recorded in the audit log. Hidden again after {REVEAL_SECONDS} seconds.</span>
        </div>
      )}
    </div>
  );
}

function EditEmployee({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [before] = useState(() => toForm(employee, FORM_KEYS));
  const [form, setForm] = useState<FormValues>(before);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const changes = changedFields(before, form);
  // As in HRMS: a complete IFSC fills in the bank and branch.
  const ifsc = (form.bankIfsc ?? "").trim().toUpperCase();
  const savedIfsc = (before.bankIfsc ?? "").trim().toUpperCase();
  const [bankNote, setBankNote] = useState<string | null>(null);
  useEffect(() => {
    if (!isIfsc(ifsc) || ifsc === savedIfsc) { setBankNote(null); return; }
    let current = true;
    setBankNote("Looking up the IFSC…");
    hr.ifsc(ifsc).then(
      (b) => {
        if (!current) return;
        setForm((f) => ({ ...f, bankName: b.bank, bankBranch: b.branch }));
        setBankNote(`Found ${b.bank}, ${b.branch}${b.city ? `, ${b.city}` : ""}.`);
      },
      (err) => { if (current) setBankNote(errorText(err, "The IFSC could not be looked up. Type the bank and branch yourself.")); },
    );
    return () => { current = false; };
  }, [ifsc, savedIfsc]);
  const save = useMutation({
    mutationFn: () => hr.update(employee.id, changes),
    onSuccess: (res) => {
      qc.setQueryData(["hr", "employee", employee.id], res);
      void qc.invalidateQueries({ queryKey: ["hr", "employees"] });
      toast({ title: "Employee saved", tone: "success" });
      onClose();
    },
  });

  return (
    <Modal open onClose={onClose} title={`Edit ${employee.name}`} description="Email, employee code and category cannot be changed here." maxWidth={820} protectUnsaved dirty={Object.keys(changes).length > 0}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-6">
        <section aria-label="Work" className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="name" label="Full name" required />
          <TextInput form={form} set={set} name="designation" label="Designation" />
          {employee.employmentType === "wage"
            ? <TextInput form={form} set={set} name="dailyWageRate" label="Daily rate (₹)" type="number" required hint="Entries already generated keep their rate. Generate them again to use the new one." />
            : <SelectInput form={form} set={set} name="employmentType" label="Employment type" options={STAFF_TYPE_OPTIONS} />}
          {employee.employmentType !== "wage" && (
            <SelectInput form={form} set={set} name="payBasis" label="Pay basis" options={PAY_BASIS_OPTIONS} />
          )}
          {needsPayBasisReason(employee.payBasis, form.payBasis) && (
            <TextInput
              form={form} set={set} name="payBasisReason" label="Reason for the change" required
              hint={form.payBasis === "agent"
                ? "An agent is not an employee: no payroll, PF or ESI. Their salary ends today, and approved incentives are paid from Agent payouts after TDS."
                : "They go back into payroll. Give them a salary before the next payroll run."}
            />
          )}
          {employee.employmentType !== "wage" && (form.payBasis === "commission" || form.minimumMonthlyWage) && (
            <TextInput
              form={form} set={set} name="minimumMonthlyWage" label="Minimum monthly wage (₹)" type="number" required={form.payBasis === "commission"}
              hint="The notified minimum for their state and job. In a month when fixed pay and commission fall short, payroll adds a top-up to reach it."
            />
          )}
          <SelectInput form={form} set={set} name="wfhLeaveEligible" label="Work-from-home leave" options={[{ value: "false", label: "Not allowed" }, { value: "true", label: "Allowed" }]} />
          <OrganisationFields
            form={form} set={set} excludeId={employee.id}
            current={{ departmentId: employee.department, divisionId: employee.division, gradeId: employee.grade, workLocationId: employee.workLocation, managerId: employee.manager }}
          />
        </section>
        {SECTIONS.map((s) => (
          <fieldset key={s.title}>
            <legend className="mb-3 text-sm font-semibold">{s.title}</legend>
            <div className="grid gap-4 sm:grid-cols-2">{s.inputs.map((i) => <TextInput key={i.name} form={form} set={set} {...i} />)}</div>
            {s.title === "Bank and statutory" && bankNote && <p role="status" className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{bankNote}</p>}
          </fieldset>
        ))}
        <fieldset>
          <legend className="mb-1 text-sm font-semibold">Identity and bank numbers</legend>
          <p className="mb-3 text-xs" style={{ color: "var(--pr-text-secondary)" }}>Stored encrypted. Leave a box empty to keep the saved number, or type a new one to replace it.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {SECRETS.map((s) => <TextInput key={s.name} form={form} set={set} name={s.name} label={s.label} placeholder={employee[s.name] ?? "Not saved"} />)}
          </div>
        </fieldset>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!Object.keys(changes).length}>Save changes</Button>
        </div>
      </form>
    </Modal>
  );
}

function StatusModal({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const options = (Object.keys(STATUS_LABEL) as EmploymentStatus[]).filter((s) => s !== employee.status);
  const [form, setForm] = useState<FormValues>({ status: options[0]!, reason: "", exitDate: employee.exitDate?.slice(0, 10) ?? "" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const leaving = form.status === "inactive" || form.status === "terminated";
  const save = useMutation({
    mutationFn: () => hr.setStatus(employee.id, { status: form.status, reason: form.reason, ...(leaving && form.exitDate ? { exitDate: form.exitDate } : {}) }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
      if (res.approvalRequired) {
        toast({ title: "Sent for approval", description: "The company needs one more person to approve making them active again. You will get a notification.", tone: "success" });
        onClose();
        return;
      }
      const { change } = res;
      const moved = change.movedReports;
      toast({
        title: `Status changed to ${STATUS_LABEL[change.to]}`,
        description: !moved ? undefined : change.newManagerId
          ? `${moved} team member${moved === 1 ? "" : "s"} moved to the next active manager.`
          : `${moved} team member${moved === 1 ? " has" : "s have"} no manager now. Please choose one.`,
        tone: moved && !change.newManagerId ? "warning" : "success",
      });
      onClose();
    },
  });

  return (
    <Modal open onClose={onClose} title={`Change status of ${employee.name}`} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <SelectInput form={form} set={set} name="status" label="New status" options={options.map((s) => ({ value: s, label: STATUS_LABEL[s] }))} />
        {form.status === "active" ? (
          <p className="text-sm">They can sign in again, which uses one user from your plan. If your company asks for approval, this goes to the approver first. Their earlier team is not moved back. An account locked for a compliance review stays locked until that review ends.</p>
        ) : (
          <div className="pr-alert pr-alert-warning text-sm">
            <div>They are signed out now and cannot sign in. Their direct reports move to the next active manager above them. Leave requests move with them. Other approvals, such as orders and expenses, do not: reassign those on each screen.</div>
          </div>
        )}
        {leaving && <TextInput form={form} set={set} name="exitDate" label="Last working day" type="date" hint="Leave empty to use today. Access ends now, whatever the date." />}
        <TextInput form={form} set={set} name="reason" label="Reason" required hint="For HR only. The employee cannot see it." />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" variant={form.status === "active" ? "primary" : "destructive"} loading={save.isPending}>Change status</Button>
        </div>
      </form>
    </Modal>
  );
}

function RestoreModal({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ reason: "" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => hr.restoreSignIn(employee.id, form.reason ?? ""),
    onSuccess: (res) => {
      qc.setQueryData(["hr", "employee", employee.id], res);
      void qc.invalidateQueries({ queryKey: ["hr", "employees"] });
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ title: "Sign-in restored", description: "If they no longer know their password, they can use Forgot password on the sign-in page.", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={`Restore sign-in for ${employee.name}`} protectUnsaved dirty={!!form.reason}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <p className="text-sm">They can sign in again with their {ROLE_LABEL[employee.role] ?? employee.role} access. This uses one user from your plan.</p>
        <TextInput form={form} set={set} name="reason" label="Reason" required hint="Kept in the audit log." />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Restore sign-in</Button>
        </div>
      </form>
    </Modal>
  );
}

function EmailModal({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ email: employee.email ?? "", reason: "" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => hr.changeEmail(employee.id, form.email ?? "", form.reason ?? ""),
    onSuccess: (res) => {
      qc.setQueryData(["hr", "employee", employee.id], res);
      void qc.invalidateQueries({ queryKey: ["hr", "employees"] });
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ title: "Email changed", description: "An invitation has gone to the new address. They sign in with it from now on.", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={`Change email of ${employee.name}`} protectUnsaved dirty={form.email !== employee.email || !!form.reason}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <p className="text-sm">They sign in with the new email from now on. They are signed out everywhere, and an invitation goes to the new address.</p>
        <TextInput form={form} set={set} name="email" label="New email" type="email" required />
        <TextInput form={form} set={set} name="reason" label="Reason" required hint="Kept in the audit log." />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Change email</Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteModal({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ reason: "" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => hr.remove(employee.id, form.reason ?? ""),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ["hr", "employee", employee.id] });
      void qc.invalidateQueries({ queryKey: ["hr", "employees"] });
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ title: `${employee.name} deleted`, tone: "success" });
      onClose();
      router.push("/people/employees");
    },
  });
  return (
    <Modal open onClose={onClose} title={`Delete ${employee.name}`} protectUnsaved dirty={!!form.reason}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="pr-alert pr-alert-warning text-sm">
          <div>For a record added by mistake. The person and their sign-in are removed for good. If any work is already recorded for them, such as attendance, leave, visits or payslips, the record is kept: change their status instead.</div>
        </div>
        <TextInput form={form} set={set} name="reason" label="Reason" required hint="Kept in the audit log." />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" variant="destructive" loading={save.isPending}>Delete</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The newest passport photo from the person's documents, if there is one. */
function Photo({ userId, name }: { userId: string; name: string }) {
  const docs = useQuery({ queryKey: ["hr", "documents", userId], queryFn: () => documents.list(userId) });
  const photo = latestPhoto(docs.data?.items ?? []);
  const [url, setUrl] = useState<string | null>(null);
  const photoId = photo?.id ?? null;
  useEffect(() => {
    if (!photoId) { setUrl(null); return; }
    let current = true;
    let made: string | null = null;
    documents.file(photoId, false).then(
      (blob) => { if (!current) return; made = URL.createObjectURL(blob); setUrl(made); },
      () => { if (current) setUrl(null); },
    );
    return () => { current = false; if (made) URL.revokeObjectURL(made); };
  }, [photoId]);
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element -- a private blob URL; next/image cannot load it
  return <img src={url} alt={`Photo of ${name}`} className="h-20 w-20 shrink-0 rounded-full border object-cover" style={{ borderColor: "var(--pr-border)" }} />;
}
