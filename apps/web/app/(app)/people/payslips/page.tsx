"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { PayslipModal, useDownload } from "@/components/people/payslip";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { fmtDay } from "@/lib/hr";
import { MONTHS, money, myPayslips } from "@/lib/payroll";

/** HRMS "Salary & Payslips" for the signed-in person. Only paid payslips are shown, once they are paid. */
export default function MyPayslipsPage() {
  return <ModuleGuard module="hr_my_payslips"><Body /></ModuleGuard>;
}

function Body() {
  const [year, setYear] = useState<number | undefined>(undefined);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["my-payslips", year ?? "all"], queryFn: () => myPayslips.list(year) });
  const download = useDownload();
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, years } = q.data;
  const latest = year === undefined ? items[0] : undefined;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Personal" title="My payslips" description="Your payslips appear here once your salary for the month is paid." />
      {latest && (
        <section aria-label="Latest payslip" className="pr-panel flex flex-wrap items-center justify-between gap-4 p-5">
          <div>
            <div className="text-xs" style={muted}>Latest salary paid, {MONTHS[latest.month - 1]} {latest.year}</div>
            <div className="text-3xl font-semibold tabular-nums">{money(latest.netSalary)}</div>
            <div className="text-xs" style={muted}>Paid on {fmtDay(latest.paymentDate)} · {latest.daysWorked} of {latest.totalWorkingDays} days paid</div>
          </div>
          <Button variant="secondary" onClick={() => setOpen(latest.id)}>View payslip</Button>
        </section>
      )}
      {years.length > 1 && (
        <select aria-label="Year" className="pr-select max-w-40" value={year ?? ""} onChange={(e) => setYear(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">All years</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      )}
      <FormError message={download.error} />
      {items.length === 0 ? (
        <EmptyState Icon={Wallet} title="No payslips yet" description="A payslip appears after HR marks that month's salary as paid. Ask HR if one is missing." />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((p) => {
            const name = `${MONTHS[p.month - 1]} ${p.year}`;
            return (
              <li key={p.id} className="pr-panel space-y-3 p-4">
                <div>
                  <div className="font-semibold">{name}</div>
                  <div className="text-xs" style={muted}>Paid on {fmtDay(p.paymentDate)}</div>
                </div>
                <div className="flex justify-between text-sm"><span style={muted}>Days paid</span><span className="tabular-nums">{p.daysWorked} of {p.totalWorkingDays}</span></div>
                <div className="flex justify-between font-semibold"><span>Net salary</span><span className="tabular-nums">{money(p.netSalary)}</span></div>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" className="flex-1" aria-label={`View payslip for ${name}`} onClick={() => setOpen(p.id)}>View</Button>
                  <Button size="sm" className="flex-1" aria-label={`Download payslip for ${name}`} loading={download.busy === p.id}
                    onClick={() => void download.run(p.id, () => myPayslips.pdf(p.id), `Payslip_${MONTHS[p.month - 1]}_${p.year}.pdf`)}>Download PDF</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {open && <PayslipModal id={open} forHr={false} load={() => myPayslips.get(open)} pdf={() => myPayslips.pdf(open)} onClose={() => setOpen(null)} />}
    </div>
  );
}
