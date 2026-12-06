"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { errorText, fmtDay } from "@/lib/hr";
import { money, saveFile, type Payslip, type PayslipLine } from "@/lib/payroll";

/** Downloads a PDF, and says why when it cannot. */
export function useDownload() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, file: () => Promise<Blob>, filename: string) => {
    setBusy(key);
    setError(null);
    try {
      saveFile(await file(), filename);
    } catch (e) {
      setError(errorText(e, "The file could not be downloaded. Please try again."));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

/** The name the API gives the file. */
export const payslipFile = (employeeCode: string | null, monthName: string, year: number) =>
  `Payslip_${(employeeCode ?? "employee").replace(/[^A-Za-z0-9_-]/g, "_")}_${monthName}_${year}.pdf`;

/**
 * The payslip on screen, with the same lines, totals and order as the PDF
 * (the API's `payslipView`). Employer contributions are for HR only, as in HRMS.
 */
export function PayslipModal({ id, load, pdf, forHr, onClose }: {
  id: string; load: () => Promise<Payslip>; pdf: () => Promise<Blob>; forHr: boolean; onClose: () => void;
}) {
  const q = useQuery({ queryKey: ["payslip", forHr ? "hr" : "mine", id], queryFn: load, gcTime: 0 });
  const download = useDownload();
  const p = q.data;
  return (
    <Modal open onClose={onClose} title={p ? `Payslip for ${p.monthName} ${p.year}` : "Payslip"} maxWidth={760}>
      {q.isError ? <LoadError error={q.error} /> : !p ? <Loading /> : (
        <div className="space-y-5 text-sm">
          <dl className="grid gap-x-6 gap-y-2 rounded-lg p-4 sm:grid-cols-2" style={{ background: "var(--pr-surface-2)" }}>
            {([
              ["Name", p.employee.name], ["Employee ID", p.employee.employeeCode], ["Designation", p.employee.designation], ["Department", p.employee.department],
              ["Date of joining", p.employee.joiningDate ? fmtDay(p.employee.joiningDate) : null], ["Pay period", `${fmtDay(p.periodStart)} to ${fmtDay(p.periodEnd)}`],
              ["Payment date", fmtDay(p.paymentDate)], ["PF number", p.employee.pfNumber], ["ESI number", p.employee.esiNumber],
            ] as Array<[string, string | null]>).map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3 sm:block">
                <dt className="text-xs" style={muted}>{label}</dt>
                <dd className="font-medium">{value || "—"}</dd>
              </div>
            ))}
          </dl>

          <div className="grid gap-6 sm:grid-cols-2">
            <Lines title="Earnings" lines={p.earnings} total={["Total earnings", p.totalEarnings]} />
            <Lines title="Deductions" lines={p.deductions} total={["Total deductions", p.totalDeductions]} empty="No deductions" />
          </div>

          <div className="pr-alert pr-alert-success flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-semibold">Net salary</span>
            <span className="text-xl font-bold tabular-nums">{money(p.netSalary)}</span>
            <span className="w-full text-xs">{p.netInWords}</span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
            {([["Days in period", p.days.total], ["Days paid", p.days.paid], ["Unpaid days", p.days.unpaid], ["Comp-off days", p.days.compOff]] as const).map(([label, value]) => (
              <div key={label} className="rounded-lg p-3" style={{ border: "1px solid var(--pr-border)" }}>
                <div className="text-xs" style={muted}>{label}</div>
                <div className="text-base font-semibold tabular-nums">{value}</div>
              </div>
            ))}
          </div>

          {forHr && (
            <p className="text-xs" style={muted}>
              Paid by the company, not deducted: PF {money(p.employer.pf)}, ESI {money(p.employer.esi)}.
              {p.fullMonthGross > 0 && <> Full-month gross salary {money(p.fullMonthGross)}.</>}
            </p>
          )}

          <FormError message={download.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" data-modal-close>Close</Button>
            <Button loading={download.busy === id} onClick={() => void download.run(id, pdf, payslipFile(p.employee.employeeCode, p.monthName, p.year))}><Download size={16} aria-hidden /> Download PDF</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Lines({ title, lines, total, empty }: { title: string; lines: PayslipLine[]; total: [string, number]; empty?: string }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-2 font-semibold">{title}</h3>
      <dl className="space-y-1.5">
        {lines.length === 0 && <p className="text-xs" style={muted}>{empty}</p>}
        {lines.map((l) => (
          <div key={l.label} className="flex justify-between gap-3"><dt style={muted}>{l.label}</dt><dd className="tabular-nums">{money(l.amount)}</dd></div>
        ))}
        <div className="flex justify-between gap-3 pt-2 font-semibold" style={{ borderTop: "1px solid var(--pr-border)" }}>
          <dt>{total[0]}</dt><dd className="tabular-nums">{money(total[1])}</dd>
        </div>
      </dl>
    </section>
  );
}
