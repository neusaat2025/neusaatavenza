"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Details, TextInput, type FormValues } from "@/components/people/fields";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { DocumentsPanel } from "@/components/people/documents";
import { ReactivationsForMe } from "@/components/people/reactivations";
import { ApiError } from "@/lib/apiClient";
import { usePermStore } from "@/stores/permStore";
import { TYPE_LABEL, changedFields, errorText, fmtDay, hr, toForm, type EmployeeRecord } from "@/lib/hr";

const CONTACT = [
  { name: "phone", label: "Phone" }, { name: "address", label: "Address" }, { name: "city", label: "City" },
  { name: "state", label: "State" }, { name: "pincode", label: "PIN code" },
  { name: "emergencyContactName", label: "Emergency contact" }, { name: "emergencyContactRelation", label: "Relationship" },
  { name: "emergencyContactPhone", label: "Emergency phone" },
];

export default function MyHrProfilePage() {
  return <ModuleGuard module="hr_self"><MyProfile /></ModuleGuard>;
}

function MyProfile() {
  const q = useQuery({
    queryKey: ["hr", "me"],
    queryFn: hr.me,
    // No record yet is an answer, not a failure to retry.
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 2,
  });
  const [editing, setEditing] = useState(false);
  const canWriteSelf = usePermStore((s) => s.can)("hr_self", "write");

  if (q.isError) {
    return q.error instanceof ApiError && q.error.status === 404
      ? <EmptyState Icon={UserRound} title="No employee record yet" description="Ask your HR team to add your employee record. It will appear here." />
      : <div role="alert" className="pr-alert pr-alert-danger text-sm">{errorText(q.error)}</div>;
  }
  if (!q.data) return <p role="status" className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;
  const e = q.data.employee;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={e.employeeCode}
        title="My HR profile"
        description="You can update your contact details. Ask HR to change anything else."
        actions={e.externallyManaged ? undefined : <Button onClick={() => setEditing(true)}>Update contact details</Button>}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Details title="Work" rows={[
          ["Name", e.name], ["Email", e.email], ["Designation", e.designation], ["Department", e.department?.name],
          ["Reporting manager", e.manager?.name], ["Work location", e.workLocation?.name],
          ["Employment type", TYPE_LABEL[e.employmentType]], ["Joined", fmtDay(e.joiningDate)],
        ]} />
        <Details title="Contact" rows={CONTACT.map((c) => [c.label, (e as unknown as Record<string, string | null>)[c.name]])} />
        <Details title="Personal" rows={[
          ["Date of birth", fmtDay(e.dateOfBirth)], ["Gender", e.gender], ["Blood group", e.bloodGroup], ["Marital status", e.maritalStatus],
        ]} />
        <Details title="Bank and identity" rows={[
          ["Bank", e.bankName], ["Account number", e.bankAccount], ["IFSC", e.bankIfsc], ["PAN", e.pan],
          ["Aadhaar", e.aadhaar], ["UAN (PF)", e.uanNumber], ["ESI number", e.esiNumber],
        ]} />
      </div>
      <ReactivationsForMe />
      <DocumentsPanel userId={null} canAdd={canWriteSelf} canVerify={false} canDelete={false} />
      {editing && <EditContact employee={e} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditContact({ employee, onClose }: { employee: EmployeeRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [before] = useState(() => toForm(employee, CONTACT.map((c) => c.name)));
  const [form, setForm] = useState<FormValues>(before);
  const changes = changedFields(before, form);
  const save = useMutation({
    mutationFn: () => hr.updateMe(changes),
    onSuccess: (res) => {
      qc.setQueryData(["hr", "me"], res);
      toast({ title: "Contact details saved", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title="Update contact details" maxWidth={640} protectUnsaved dirty={Object.keys(changes).length > 0}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          {CONTACT.map((c) => <TextInput key={c.name} form={form} set={(k, v) => setForm((f) => ({ ...f, [k]: v }))} {...c} />)}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!Object.keys(changes).length}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
