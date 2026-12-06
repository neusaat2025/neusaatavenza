"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OrganisationFields, SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { changedFields, errorText, hr } from "@/lib/hr";
import { wages } from "@/lib/wages";

/**
 * HRMS "Wage / Contract" employees: daily wage times days worked. No email, no
 * sign-in, no PF, ESI or salary. Not a paid seat: the company has its own
 * limit of wage workers. Bank and identity details are kept, as in HRMS.
 */
export function AddWageWorker({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ joiningDate: "", dailyWageRate: "", workingDays: "26" });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const categories = useQuery({ queryKey: ["hr", "master", "categories", "active"], queryFn: () => hr.master("categories", true) });
  const rate = Number(form.dailyWageRate) || 0;
  const days = Math.min(31, Math.max(1, Number(form.workingDays) || 26));
  const create = useMutation({
    mutationFn: () => {
      const { workingDays: _shown, dailyWageRate, ...rest } = form;
      return wages.addWorker({ ...changedFields({}, rest), dailyWageRate: Number(dailyWageRate) });
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
      toast({ title: `${res.employee.name} added as ${res.employee.employeeCode}`, description: "Wage worker: no sign-in, paid through the wage register.", tone: "success" });
      router.push(`/people/employees/${res.employee.id}`);
    },
  });
  return (
    <Modal open onClose={onClose} title="Add wage worker" maxWidth={760} protectUnsaved
      description="Paid days worked times a daily rate, through the wage register. No email or sign-in, and no PF, ESI or salary. Wage workers are not paid seats: your plan has its own limit for them.">
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} className="space-y-5">
        <FormError message={create.isError ? errorText(create.error) : null} />
        <div className="grid gap-4 sm:grid-cols-3">
          <TextInput form={form} set={set} name="dailyWageRate" label="Daily rate (₹)" type="number" required placeholder="750" />
          <TextInput form={form} set={set} name="workingDays" label="Working days a month" type="number" hint="Only for the estimate. Pay is for days actually worked." />
          <div className="text-sm">
            <div className="text-xs font-medium" style={muted}>About a month</div>
            <div className="mt-2 text-lg font-semibold tabular-nums">{rate > 0 ? (rate * days).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }) : "—"}</div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="name" label="Full name" required />
          <TextInput form={form} set={set} name="phone" label="Phone" />
          <TextInput form={form} set={set} name="joiningDate" label="Joining date" type="date" required />
          <TextInput form={form} set={set} name="contractEndDate" label="Contract ends" type="date" />
          <SelectInput
            form={form} set={set} name="categoryId" label="Category (ID series)" empty="Standard (EMP-0001)"
            options={(categories.data?.items ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.prefix}…)` }))}
          />
          <TextInput form={form} set={set} name="employeeCode" label="Employee code" hint="Leave empty to take the next code in the series." />
          <TextInput form={form} set={set} name="designation" label="Designation" />
          <OrganisationFields form={form} set={set} />
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold">Bank and identity</legend>
          <p className="mb-3 text-xs" style={muted}>For the wage register&apos;s bank columns. Numbers are stored encrypted.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextInput form={form} set={set} name="bankName" label="Bank" />
            <TextInput form={form} set={set} name="bankBranch" label="Branch" />
            <TextInput form={form} set={set} name="bankIfsc" label="IFSC" />
            <TextInput form={form} set={set} name="bankAccount" label="Account number" />
            <TextInput form={form} set={set} name="aadhaar" label="Aadhaar" />
            <TextInput form={form} set={set} name="pan" label="PAN" />
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={create.isPending}>Add wage worker</Button>
        </div>
      </form>
    </Modal>
  );
}
