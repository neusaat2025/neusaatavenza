"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import { errorText, hr } from "@/lib/hr";
import { money, payroll, rupees, type PaymentDayRule, type PayrollSettings } from "@/lib/payroll";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

/** HRMS Settings → Payroll Cycle, Statutory Rules and Payroll Approval, on one tab. */
export function PayrollSettingsTab() {
  const q = useQuery({ queryKey: ["payroll", "settings"], queryFn: payroll.settings });
  if (q.isError) return <LoadError error={q.error} />;
  return q.data ? <SettingsForm key={JSON.stringify(q.data)} saved={q.data} /> : <Loading />;
}

type Form = Pick<PayrollSettings, "cycle" | "pf" | "esi" | "emailPayslipPdf"> & { approverId: string; oneOffTax: "at_once" | "spread" };

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

function SettingsForm({ saved }: { saved: PayrollSettings }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const full = usePermStore((s) => s.can("hr_payroll", "full"));
  // Admins only, as the API: these choose who approves pay.
  const canSave = full && (me?.role === "admin" || me?.role === "super_admin");
  const start: Form = { cycle: saved.cycle, pf: saved.pf, esi: saved.esi, approverId: saved.approver?.id ?? "", emailPayslipPdf: saved.emailPayslipPdf ?? false, oneOffTax: saved.oneOffTax ?? "at_once" };
  const [form, setForm] = useState<Form>(start);
  const [search, setSearch] = useState("");
  const people = useQuery({
    queryKey: ["payroll", "approver-search", search], enabled: canSave,
    queryFn: () => hr.list({ q: search || undefined, status: "active", pageSize: 20 }),
  });
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const cycleChanged = JSON.stringify(form.cycle) !== JSON.stringify(saved.cycle);
  const save = useMutation({
    mutationFn: () => payroll.saveSettings({ cycle: form.cycle, pf: form.pf, esi: form.esi, approverId: form.approverId || null, emailPayslipPdf: form.emailPayslipPdf, oneOffTax: form.oneOffTax }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["payroll"] }); toast({ title: "Payroll settings saved", tone: "success" }); },
  });
  const num = (v: string) => (v === "" ? 0 : Number(v));
  const setCycle = (patch: Partial<Form["cycle"]>) => setForm((f) => ({ ...f, cycle: { ...f.cycle, ...patch } }));
  const setPf = (patch: Partial<Form["pf"]>) => setForm((f) => ({ ...f, pf: { ...f.pf, ...patch } }));
  const setEsi = (patch: Partial<Form["esi"]>) => setForm((f) => ({ ...f, esi: { ...f.esi, ...patch } }));
  const options = [
    ...(saved.approver && !people.data?.items.some((p) => p.id === saved.approver!.id)
      ? [{ id: saved.approver.id, label: `${saved.approver.name}${saved.approver.active ? "" : " (not available)"}` }] : []),
    ...(people.data?.items ?? []).map((p) => ({ id: p.id, label: `${p.name} (${p.employeeCode})` })),
  ];
  const number = (id: string, label: string, value: number, set: (n: number) => void, hint?: string, attrs: { min?: number; max?: number; step?: string } = {}) => (
    <Field label={label} htmlFor={id} hint={hint}>
      <input id={id} type="number" className="pr-input" min={attrs.min ?? 0} max={attrs.max} step={attrs.step ?? "1"} value={value} onChange={(e) => set(num(e.target.value))} />
    </Field>
  );
  const c = form.cycle;

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="max-w-3xl space-y-5">
      {!canSave && <div className="pr-alert pr-alert-info text-sm">Only a company admin with full payroll access can change these.</div>}
      <fieldset disabled={!canSave} className="space-y-5">
        <section className="pr-panel space-y-4 p-5" aria-label="Pay cycle">
          <h2 className="text-base font-semibold">Pay cycle</h2>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={c.enabled} onChange={(e) => setCycle({ enabled: e.target.checked })} />
            <span><span className="font-medium">Use a custom pay cycle</span><span className="block text-xs" style={muted}>For example the 26th to the 25th. Without it, each month is paid from the 1st to its last day.</span></span>
          </label>
          {c.enabled && (
            <div className="grid gap-4 sm:grid-cols-2">
              {number("cutoffDay", "Last day of the cycle", c.cutoffDay, (n) => setCycle({ cutoffDay: n }), `A month's pay covers the ${ordinal(Math.min(28, c.cutoffDay + 1))} of the month before to the ${ordinal(c.cutoffDay)}. 1 to 28.`, { min: 1, max: 28 })}
              <Field label="Payment date" htmlFor="paymentDayRule">
                <select id="paymentDayRule" className="pr-select" value={c.paymentDayRule} onChange={(e) => setCycle({ paymentDayRule: e.target.value as PaymentDayRule })}>
                  <option value="last_working_day">Last working day of the month</option>
                  <option value="fixed">A fixed day of the month</option>
                  <option value="offset">Some days after the cycle ends</option>
                </select>
              </Field>
              {c.paymentDayRule === "fixed" && number("paymentFixedDay", "Payment day", c.paymentFixedDay, (n) => setCycle({ paymentFixedDay: n }), "1 to 28", { min: 1, max: 28 })}
              {c.paymentDayRule === "offset" && number("paymentOffsetDays", "Days after the cycle ends", c.paymentOffsetDays, (n) => setCycle({ paymentOffsetDays: n }), "0 to 60", { max: 60 })}
            </div>
          )}
          <p className="text-xs" style={muted}>Payslips already generated keep their dates. Attendance, leave and unpaid days are counted within the cycle.</p>
          {cycleChanged && (
            <div className="pr-alert pr-alert-warning text-sm">
              <div>
                Change the cycle only between pay runs. If some of a month&apos;s payslips were generated with the old cycle and the rest with the new one, they cover different days.
                Months on either side of the change can also overlap or leave days out. Check the dates on the next payslips.
              </div>
            </div>
          )}
        </section>

        <section className="pr-panel space-y-4 p-5" aria-label="Provident Fund">
          <h2 className="text-base font-semibold">Provident Fund (PF)</h2>
          <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={form.pf.enabled} onChange={(e) => setPf({ enabled: e.target.checked })} /> Deduct PF</label>
          {form.pf.enabled && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">PF is worked out on</legend>
              <label className="flex items-start gap-3 text-sm">
                <input type="radio" name="pfWageBasis" className="mt-1" checked={(form.pf.wageBasis ?? "basic") === "basic"} onChange={() => setPf({ wageBasis: "basic" })} />
                <span>Basic salary <span style={muted}>(as before)</span></span>
              </label>
              <label className="flex items-start gap-3 text-sm">
                <input type="radio" name="pfWageBasis" className="mt-1" checked={form.pf.wageBasis === "code"} onChange={() => setPf({ wageBasis: "code" })} />
                <span>
                  Wages under the Code on Social Security
                  <span className="block text-xs" style={muted}>
                    Everything except house rent, conveyance, bonus, overtime and commission (mark components under Salary components). If those are more than half of the pay, the extra counts as wages too. Check with your CA before choosing this.
                  </span>
                </span>
              </label>
            </fieldset>
          )}
          {form.pf.enabled && (
            <div className="grid gap-4 sm:grid-cols-3">
              {number("pfEmployee", "Employee rate (%)", form.pf.employeeRate, (n) => setPf({ employeeRate: n }), "Usually 12", { max: 100, step: "0.01" })}
              {number("pfEmployer", "Employer rate (%)", form.pf.employerRate, (n) => setPf({ employerRate: n }), "Usually 12", { max: 100, step: "0.01" })}
              {number("pfCeiling", form.pf.wageBasis === "code" ? "Wage limit a month (₹)" : "Basic limit a month (₹)", form.pf.ceilingBasic, (n) => setPf({ ceilingBasic: n }),
                form.pf.wageBasis === "code" ? "PF is worked out on wages up to this. 15,000 before; reported as 25,000 from September 2026, so confirm with your CA" : "PF is worked out on basic up to this. Usually 15,000", { step: "0.01" })}
            </div>
          )}
          {form.pf.enabled && <p className="text-xs" style={muted}>Most a month: {rupees(Math.round(form.pf.ceilingBasic * form.pf.employeeRate / 100))} from the employee and {rupees(Math.round(form.pf.ceilingBasic * form.pf.employerRate / 100))} from the company.</p>}
          {form.pf.enabled && form.pf.wageBasis !== (saved.pf.wageBasis ?? "basic") && <PfPreview to={form.pf.wageBasis ?? "basic"} />}
        </section>

        <section className="pr-panel space-y-4 p-5" aria-label="Employees' State Insurance">
          <h2 className="text-base font-semibold">Employees&apos; State Insurance (ESI)</h2>
          <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={form.esi.enabled} onChange={(e) => setEsi({ enabled: e.target.checked })} /> Deduct ESI</label>
          {form.esi.enabled && (
            <div className="grid gap-4 sm:grid-cols-3">
              {number("esiEmployee", "Employee rate (%)", form.esi.employeeRate, (n) => setEsi({ employeeRate: n }), "Usually 0.75", { max: 100, step: "0.01" })}
              {number("esiEmployer", "Employer rate (%)", form.esi.employerRate, (n) => setEsi({ employerRate: n }), "Usually 3.25", { max: 100, step: "0.01" })}
              {number("esiLimit", "Gross limit a month (₹)", form.esi.grossThreshold, (n) => setEsi({ grossThreshold: n }), "Only people earning up to this pay ESI. Usually 21,000", { step: "0.01" })}
            </div>
          )}
          <p className="text-xs" style={muted}>New rates also become the defaults of the PF and ESI salary components. Salaries already saved do not change.</p>
        </section>

        <section className="pr-panel space-y-4 p-5" aria-label="Approver">
          <h2 className="text-base font-semibold">Payroll approver</h2>
          <p className="text-sm" style={muted}>
            Reviewed payslips wait for this person. The company owner can always approve. Choose somebody with an HR role that can change payroll.
            With nobody chosen, only the owner approves, and the owner is told.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Find a person" htmlFor="approverSearch">
              <input id="approverSearch" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} />
            </Field>
            <Field label="Approver" htmlFor="approverId">
              <select id="approverId" className="pr-select" value={form.approverId} onChange={(e) => setForm((f) => ({ ...f, approverId: e.target.value }))}>
                <option value="">Nobody: the company owner approves</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </Field>
          </div>
          {saved.approver && !saved.approver.active && <div className="pr-alert pr-alert-warning text-sm">{saved.approver.name} can no longer sign in. Choose somebody else.</div>}
        </section>

        <section className="pr-panel space-y-4 p-5" aria-label="Tax on one-off pay">
          <h2 className="text-base font-semibold">Tax on one-off pay</h2>
          <p className="text-sm" style={muted}>
            Incentives, commission, taxable claims and minimum wage top-ups add to the year&apos;s income, so they add income tax. Choose when that extra tax is taken.
          </p>
          {([
            ["at_once", "All in the month it is paid", "The month with the incentive takes all of its tax, so that month's take-home is lower. Later months are unchanged."],
            ["spread", "Spread over the rest of the financial year", "The extra tax is shared equally over the months left until March, so take-home drops a little each month. Paid in March, it is all taken in March."],
          ] as const).map(([value, label, hint]) => (
            <label key={value} className="flex items-start gap-3 text-sm">
              <input type="radio" name="oneOffTax" className="mt-1" checked={form.oneOffTax === value} onChange={() => setForm((f) => ({ ...f, oneOffTax: value }))} />
              <span><span className="font-medium">{label}</span><span className="block text-xs" style={muted}>{hint}</span></span>
            </label>
          ))}
          <p className="text-xs" style={muted}>Payslips already generated must be generated again after a change. Approved and paid payslips keep what they took; spreading counts it.</p>
        </section>

        <section className="pr-panel space-y-4 p-5" aria-label="Payslip email">
          <h2 className="text-base font-semibold">Payslip email</h2>
          <p className="text-sm" style={muted}>
            When a payslip is marked paid, the employee is emailed their gross pay, deductions and net pay, with your company name and logo.
          </p>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={form.emailPayslipPdf} onChange={(e) => setForm((f) => ({ ...f, emailPayslipPdf: e.target.checked }))} />
            <span>
              <span className="font-medium">Attach the payslip PDF to that email</span>
              <span className="block text-xs" style={muted}>
                The PDF is locked. It opens with the employee ID followed by the date of birth as DDMMYYYY, for example AV0012 born 15 March 1990: AV001215031990.
                The email tells the employee the rule, never the password.
              </span>
            </span>
          </label>
          {saved.emailPayslipPdf && saved.withoutBirthDate.length > 0 && (
            <div className="pr-alert pr-alert-warning text-sm">
              <div>
                {saved.withoutBirthDate.length === 100 ? "At least 100" : saved.withoutBirthDate.length} {saved.withoutBirthDate.length === 1 ? "person has" : "people have"} no date of birth, so their email has no PDF until it is added in their employee record:{" "}
                {saved.withoutBirthDate.slice(0, 10).map((p) => `${p.name} (${p.employeeCode})`).join(", ")}{saved.withoutBirthDate.length > 10 ? " and others." : "."}
              </div>
            </div>
          )}
        </section>
      </fieldset>
      <FormError message={save.isError ? errorText(save.error) : null} />
      {canSave && <Button type="submit" loading={save.isPending} disabled={!dirty}>Save settings</Button>}
    </form>
  );
}

/**
 * What a change of PF basis does to each person, for a full month at the saved
 * rates and limit, before anything is saved.
 */
function PfPreview({ to }: { to: "basic" | "code" }) {
  const q = useQuery({ queryKey: ["payroll", "pf-preview"], queryFn: payroll.pfPreview });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const preview = q.data;
  const from = to === "code" ? "basic" : "code";
  const changed = preview.rows.filter((r) => r[to].pf !== r[from].pf);
  return (
    <div className="pr-alert pr-alert-warning space-y-3 text-sm">
      <p>
        <strong>This changes PF for {changed.length} of {preview.rows.length} people.</strong>{" "}
        For a full month at the saved rates and limit: employees pay {money(preview.totals[to].pf)} instead of {money(preview.totals[from].pf)},
        and the company {money(preview.totals[to].employerPf)} instead of {money(preview.totals[from].employerPf)}.
        It applies to payslips generated after you save. Approved and paid payslips never change; generated ones change when generated again.
      </p>
      {changed.length > 0 && (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left"><th className="py-1 pr-3">Employee</th><th className="py-1 pr-3 text-right">PF now</th><th className="py-1 pr-3 text-right">PF after</th><th className="py-1 text-right">Company PF after</th></tr></thead>
            <tbody>
              {changed.map((r) => (
                <tr key={r.userId}>
                  <td className="py-1 pr-3">{r.name}{r.employeeCode ? ` (${r.employeeCode})` : ""}</td>
                  <td className="py-1 pr-3 text-right tabular-nums">{money(r[from].pf)}</td>
                  <td className="py-1 pr-3 text-right tabular-nums">{money(r[to].pf)}</td>
                  <td className="py-1 text-right tabular-nums">{money(r[to].employerPf)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {preview.problems.length > 0 && (
        <p>Not worked out, because payroll would refuse their salary: {preview.problems.map((p) => p.name).join(", ")}.</p>
      )}
    </div>
  );
}
