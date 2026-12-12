"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IndianRupee, Pencil, Plus } from "lucide-react";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { looksBuiltIn, money, rupees, salary, type ComponentType, type EmployeeSalary, type SalaryComponent } from "@/lib/payroll";
import { buildInitialAmounts, recalcPercentages, toMonthly, type AnnualAmounts, type StructureComponent } from "@/lib/salaryStructure";

const GROUPS: Array<{ type: ComponentType; title: string; sign: string; hint?: string }> = [
  { type: "earning", title: "Earnings", sign: "" },
  { type: "deduction", title: "Deductions", sign: "− " },
  { type: "employer_contribution", title: "Employer contributions", sign: "+ ", hint: "Part of the cost to the company, not taken from pay" },
];

/** One person's salary, as on the HRMS employee page ("Salary & CTC Structure"). */
export function SalaryPanel({ userId, canEdit }: { userId: string; canEdit: boolean }) {
  const q = useQuery({ queryKey: ["salary", userId], queryFn: () => salary.of(userId) });
  const [editing, setEditing] = useState(false);
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const s = q.data;
  const has = s.components.length > 0;
  const basic = s.components.find((c) => c.code === "BASIC")?.amount ?? 0;
  const since = s.components.map((c) => c.effectiveFrom).sort().at(-1);
  return (
    <section aria-label="Salary" className="pr-panel space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Salary and CTC</h2>
          <p className="text-xs" style={muted}>{has ? `Monthly amounts, from ${fmtDay(since)}` : "No salary saved yet. Payroll cannot be generated without one."}</p>
        </div>
        {canEdit && <Button onClick={() => setEditing(true)}>{has ? <><Pencil size={16} aria-hidden /> Edit salary</> : <><Plus size={16} aria-hidden /> Set salary</>}</Button>}
      </div>
      {has && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Figure label="Monthly CTC" value={money(s.monthlyCtc)} hint="Gross plus employer contributions" />
            <Figure label="Yearly CTC" value={money(s.annualCtc)} hint="Cost to the company a year" />
            <Figure label="Gross earnings" value={money(s.grossSalary)} hint={`${money(s.grossSalary * 12)} a year`} />
            <Figure label="Take-home before tax" value={money(s.netSalary)} hint="Payroll also takes PF, ESI, professional tax and TDS by its rules" />
          </div>
          <p className="text-xs" style={muted}>Basic {money(basic)} · Deductions {money(s.totalDeductions)} · Employer cost {money(s.employerContributions)}</p>
          <div className="grid gap-6 lg:grid-cols-3">
            {GROUPS.map((g) => {
              const lines = s.components.filter((c) => c.type === g.type);
              return (
                <div key={g.type}>
                  <h3 className="mb-2 text-sm font-semibold">{g.title}</h3>
                  {g.hint && <p className="mb-2 text-xs" style={muted}>{g.hint}</p>}
                  {lines.length === 0 ? <p className="text-xs" style={muted}>None</p> : (
                    <ul className="space-y-1.5">
                      {lines.map((c) => (
                        <li key={c.id} className="flex justify-between gap-3 rounded-md px-3 py-2 text-sm" style={{ background: "var(--pr-surface-2)" }}>
                          <span><span className="font-medium">{c.name}</span> <span className="font-mono text-xs" style={muted}>{c.code}</span></span>
                          <span className="tabular-nums">{g.sign}{money(c.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {editing && <SalaryEditor current={s} onClose={() => setEditing(false)} />}
    </section>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg p-3" style={{ border: "1px solid var(--pr-border)" }}>
      <div className="text-xs" style={muted}>{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      <div className="text-xs" style={muted}>{hint}</div>
    </div>
  );
}

const asStructure = (c: SalaryComponent): StructureComponent => ({
  id: c.id, code: c.code, type: c.type, calculation_type: c.calculationType, percentage_of: c.percentageOf, default_value: c.defaultValue, code_wages: c.codeWages,
});
const isAuto = (c: SalaryComponent) => c.calculationType === "percentage" && !!c.percentageOf && c.code !== "BASIC";

/**
 * The HRMS "Define Annual CTC Structure" form: yearly amounts, percentage
 * components filled in, PF and ESI by the company's rules. A month's amount is
 * saved, from today, as in HRMS.
 */
function SalaryEditor({ current, onClose }: { current: EmployeeSalary; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { catalogue, rules } = current;
  const structure = catalogue.map(asStructure);
  const [amounts, setAmounts] = useState<AnnualAmounts>(() =>
    buildInitialAmounts(structure, current.components.map((c) => ({ component_id: c.componentId, amount: c.amount })), 0, rules));
  const [dirty, setDirty] = useState(false);
  const change = (c: SalaryComponent, value: number) => {
    setDirty(true);
    setAmounts((prev) => {
      const next = { ...prev, [c.id]: value };
      return c.type === "earning" ? recalcPercentages(structure, next, rules) : next;
    });
  };
  const sum = (type: ComponentType) => catalogue.filter((c) => c.type === type).reduce((total, c) => total + (amounts[c.id] || 0), 0);
  const earnings = sum("earning"), deductions = sum("deduction"), employer = sum("employer_contribution");
  // Inactive components are not in the form, so saving removes them, as in HRMS. Said here, not found out later.
  const dropped = current.components.filter((c) => !catalogue.some((k) => k.id === c.componentId));
  const save = useMutation({
    mutationFn: () => salary.save(current.employee.id, toMonthly(amounts)),
    onSuccess: (saved) => {
      qc.setQueryData(["salary", current.employee.id], { ...saved, catalogue, rules });
      void qc.invalidateQueries({ queryKey: ["compensation"] });
      toast({ title: "Salary saved", description: "It applies from today. Payslips already generated do not change.", tone: "success" });
      onClose();
    },
  });

  return (
    <Modal open onClose={onClose} title={`Salary of ${current.employee.name}`} description="Yearly amounts. A month's amount is saved, from today." maxWidth={1000} protectUnsaved dirty={dirty}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-5">
        <div className="pr-alert pr-alert-info text-xs">
          <div>
            <strong>PF and ESI rules in use:</strong>{" "}
            PF {rules.pf.enabled ? `${rules.pf.employeeRate}% employee and ${rules.pf.employerRate}% employer, on ${rules.pf.wageBasis === "code" ? "wages under the Code" : "basic"} up to ${rupees(rules.pf.ceilingBasic)} a month` : "off"}.{" "}
            ESI {rules.esi.enabled ? `${rules.esi.employeeRate}% employee and ${rules.esi.employerRate}% employer, only when monthly gross is ${rupees(rules.esi.grossThreshold)} or less` : "off"}.{" "}
            Change them in Payroll, Settings.
          </div>
        </div>
        {catalogue.length === 0 && <div className="pr-alert pr-alert-warning text-sm">There are no active salary components. Add them in Salary Components first.</div>}
        {dropped.length > 0 && (
          <div className="pr-alert pr-alert-warning text-sm">
            {dropped.map((c) => c.name).join(", ")} {dropped.length === 1 ? "is" : "are"} no longer active, so saving removes {dropped.length === 1 ? "it" : "them"} from this salary.
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Figure label="Yearly CTC" value={rupees(earnings + employer)} hint={`${rupees(Math.round((earnings + employer) / 12))} a month`} />
          <Figure label="Gross earnings" value={rupees(earnings)} hint={`${rupees(Math.round(earnings / 12))} a month`} />
          <Figure label="Deductions" value={rupees(deductions)} hint={`${rupees(Math.round(deductions / 12))} a month`} />
          <Figure label="Take-home before tax" value={rupees(earnings - deductions)} hint={`${rupees(Math.round((earnings - deductions) / 12))} a month`} />
        </div>
        <div className="grid gap-6 lg:grid-cols-3">
          {GROUPS.map((g) => (
            <fieldset key={g.type} className="space-y-3">
              <legend className="text-sm font-semibold">{g.title} <span className="font-normal" style={muted}>(a year)</span></legend>
              {g.hint && <p className="text-xs" style={muted}>{g.hint}</p>}
              {catalogue.filter((c) => c.type === g.type).map((c) => {
                const auto = isAuto(c);
                const warn = looksBuiltIn(c.code, c.type);
                const id = `amount-${c.id}`;
                return (
                  <div key={c.id} className="space-y-1 rounded-md p-2" style={{ background: "var(--pr-surface-2)" }}>
                    <label htmlFor={id} className="block text-xs font-medium">
                      {c.name}{auto && <span style={muted}> (worked out)</span>}
                      <span className="block font-mono font-normal" style={muted}>{c.code}{c.calculationType === "percentage" ? ` · ${c.defaultValue}% of ${c.percentageOf}` : ""}</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={id} type="number" min={0} step="1" className="pr-input text-right" readOnly={auto} aria-readonly={auto} tabIndex={auto ? -1 : undefined}
                        style={auto ? { background: "transparent", color: "var(--pr-text-secondary)", borderStyle: "dashed" } : undefined}
                        value={amounts[c.id] || ""} placeholder="0"
                        onChange={(e) => change(c, Math.max(0, parseFloat(e.target.value) || 0))}
                      />
                      <span className="whitespace-nowrap text-xs tabular-nums" style={muted}>{rupees(Math.round((amounts[c.id] || 0) / 12))}/mo</span>
                    </div>
                    {warn && (amounts[c.id] || 0) > 0 && (
                      <p className="text-xs" style={{ color: "var(--pr-warning-600)" }}>
                        Payroll works out {warn === "PTAX" ? "professional tax" : warn} itself. This is taken as well, so it may be taken twice. Use the code {warn} if it is the same thing.
                      </p>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
        </div>
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={catalogue.length === 0}><IndianRupee size={16} aria-hidden /> Save salary</Button>
        </div>
      </form>
    </Modal>
  );
}
