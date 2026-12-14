"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Play, Wallet } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { PayDays } from "@/components/people/pay-days";
import { PayslipModal, payslipFile, useDownload } from "@/components/people/payslip";
import { PayrollSettingsTab } from "@/components/people/payroll-settings";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/apiClient";
import { errorText, fmtDay, hr } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import {
  MONTHS, STATUS_LABEL, STATUS_TONE, lastMonth, money, payroll, saveFile,
  type BankInclude, type GenerateAllResult, type PayDayNote, type PayrollRow, type PayrollStatus,
} from "@/lib/payroll";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const TABS = [{ id: "runs", label: "Pay runs" }, { id: "settings", label: "Settings" }];

export default function PayrollPage() {
  return <ModuleGuard module="hr_payroll"><Suspense fallback={<Loading />}><Body /></Suspense></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_payroll");
  const [tab, setTab] = useState("runs");
  if (!companyHr) return <EmptyState Icon={Wallet} title="Company admins and HR only" description="Your own payslips are in My Payslips." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Payroll" description="Generate, review, approve and pay, then download the bank transfer sheet." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Payroll sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "runs" ? <PayRuns /> : <PayrollSettingsTab />}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- pay runs */

type Pending = { title: string; body: string; status: PayrollStatus; confirm: string } & ({ ids: string[] } | { fromStatus: PayrollStatus; count: number });

function PayRuns() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useAuthStore((s) => s.user);
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_payroll", "write"), canFull = can("hr_payroll", "full");
  const isOwner = me?.role === "super_admin";
  const fallback = lastMonth();
  const [month, setMonth] = useState(() => Number(params.get("month")) || fallback.month);
  const [year, setYear] = useState(() => Number(params.get("year")) || fallback.year);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [generating, setGenerating] = useState(false);
  const [banking, setBanking] = useState(false);
  const [viewing, setViewing] = useState<PayrollRow | null>(null);
  const download = useDownload();

  const settings = useQuery({ queryKey: ["payroll", "settings"], queryFn: payroll.settings });
  const summary = useQuery({ queryKey: ["payroll", "summary", year, month], queryFn: () => payroll.summary(month, year) });
  const list = useQuery({
    queryKey: ["payroll", "list", year, month, status, search, page],
    queryFn: () => payroll.list({ month, year, status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => { setSelected([]); void qc.invalidateQueries({ queryKey: ["payroll"] }); };
  const pick = (m: number, y: number) => { setMonth(m); setYear(y); setPage(1); setSelected([]); };

  const canApprove = !!settings.data?.canApprove;
  const approver = settings.data?.approver?.name;
  const counts = summary.data?.counts;
  const totals = summary.data?.totals;
  const rows = list.data?.items ?? [];
  const chosen = rows.filter((r) => selected.includes(r.id));
  const chosenIn = (s: PayrollStatus) => chosen.filter((r) => r.status === s);
  const own = (r: PayrollRow) => r.user.id === me?.id && !isOwner;
  const label = `${MONTHS[month - 1]} ${year}`;

  /** Up to 200 a time, as the API takes them, until none are left. */
  const move = useMutation({
    mutationFn: async (p: Pending) => {
      if ("ids" in p) {
        if (p.ids.length === 1) { await payroll.setStatus(p.ids[0]!, p.status); return { updated: 1, skippedOwn: 0 }; }
        const r = await payroll.setStatuses({ status: p.status, ids: p.ids });
        return { updated: r.updated, skippedOwn: 0 };
      }
      let updated = 0, skippedOwn = 0;
      for (let round = 0; round < 100; round++) {
        const r = await payroll.setStatuses({ status: p.status, fromStatus: p.fromStatus, month, year });
        updated += r.updated;
        skippedOwn = r.skippedOwn;
        if (!r.remaining || !r.updated) break;
      }
      return { updated, skippedOwn };
    },
    onSuccess: ({ updated, skippedOwn }, p) => {
      toast({
        title: `${updated} payslip${updated === 1 ? "" : "s"} ${STATUS_LABEL[p.status].toLowerCase()}`,
        description: skippedOwn ? "Your own payslip was left for the company owner to approve." : undefined, tone: "success",
      });
      setPending(null);
      refresh();
    },
    onError: () => refresh(),
  });
  const regenerate = useMutation({
    mutationFn: (r: PayrollRow) => payroll.generate({ userId: r.user.id, month, year }),
    onSuccess: (_d, r) => { toast({ title: `${r.user.name}'s payslip generated again`, tone: "success" }); refresh(); },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });

  const ask = (p: Pending) => { move.reset(); setPending(p); };
  const forRows = (list: PayrollRow[], s: PayrollStatus, verb: string, extra = "") => ({
    ids: list.map((r) => r.id), status: s,
    title: `${verb} ${list.length === 1 ? `${list[0]!.user.name}'s payslip` : `${list.length} payslips`}?`,
    body: `${list.length === 1 ? "It" : "They"} will be ${STATUS_LABEL[s].toLowerCase()}. Your name is kept with the change.${extra}`, confirm: verb,
  });
  const forAll = (from: PayrollStatus, s: PayrollStatus, verb: string, count: number, extra = "") => ({
    fromStatus: from, count, status: s, title: `${verb} all ${count} ${STATUS_LABEL[from].toLowerCase()} payslips for ${label}?`,
    body: `They will be ${STATUS_LABEL[s].toLowerCase()}. Your name is kept with the change.${extra}`, confirm: verb,
  });
  const PAID_NOTE = " Each person is told, and emailed their payslip. Do this after the bank transfer.";
  const APPROVE_NOTE = " The people who reviewed them are told.";

  const STEPS: Array<[PayrollStatus, string]> = [["generated", "Generated"], ["reviewed", "Reviewed"], ["processed", "Approved"], ["paid", "Paid"]];
  const anything = !!counts && Object.values(counts).some((n) => n > 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month" htmlFor="pay-month">
          <select id="pay-month" className="pr-select" value={month} onChange={(e) => pick(Number(e.target.value), year)}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </Field>
        <Field label="Year" htmlFor="pay-year">
          <select id="pay-year" className="pr-select" value={year} onChange={(e) => pick(month, Number(e.target.value))}>
            {Array.from({ length: 8 }, (_, i) => fallback.year + 1 - i).map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </Field>
        {canWrite && <Button onClick={() => setGenerating(true)}><Play size={16} aria-hidden /> Generate payroll</Button>}
        {canFull && <Button variant="secondary" disabled={!counts || counts.processed + counts.paid === 0} onClick={() => setBanking(true)}><Download size={16} aria-hidden /> Bank transfer sheet</Button>}
      </div>

      {settings.data && !settings.data.approver && <p className="text-xs" style={muted}>No payroll approver is chosen, so only the company owner can approve. Choose one in Settings.</p>}
      {settings.data && settings.data.taxSetUp === false && (
        <div className="pr-alert pr-alert-warning text-sm">
          <div>Income tax (TDS) uses the 2025-26 new-regime slabs until the tax settings are added under Tax. Check TDS before paying real salaries.</div>
        </div>
      )}

      {canWrite && <CheckPanel key={`${year}-${month}`} month={month} year={year} started={anything} />}

      {summary.isError ? <LoadError error={summary.error} /> : counts && totals && (
        <>
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label={`Progress for ${label}`}>
            {STEPS.map(([s, name]) => (
              <li key={s} className="pr-panel p-3">
                <div className="text-xs" style={muted}>{name}</div>
                <div className="text-xl font-semibold tabular-nums">{counts[s]}</div>
              </li>
            ))}
          </ol>
          {anything && (
            <p className="text-sm">
              Net pay <strong className="tabular-nums">{money(totals.netSalary)}</strong> · Gross <span className="tabular-nums">{money(totals.grossSalary)}</span>
              {totals.otAmount > 0 && <> · Overtime <span className="tabular-nums">{money(totals.otAmount)}</span></>}
              {" "}· Deductions <span className="tabular-nums">{money(totals.totalDeductions)}</span>
              <span className="block text-xs" style={muted}>
                Paid by the company as well: PF {money(totals.employerPf)}, ESI {money(totals.employerEsi)}. Cancelled payslips are not counted.
                {counts.cancelled > 0 && ` ${counts.cancelled} cancelled.`}
              </span>
            </p>
          )}
          {summary.data!.repeatedTopUps.length > 0 && (
            <div className="pr-alert pr-alert-warning text-sm" role="status">
              <div>
                <p className="font-medium">
                  {summary.data!.repeatedTopUps.length === 1 ? "1 person has" : `${summary.data!.repeatedTopUps.length} people have`} needed a minimum wage top-up for 3 months or more in a row
                </p>
                <p className="text-xs">Their commission does not reach the minimum wage, so the company is making up the difference each month. Review their pay arrangement: a fixed salary may suit them better.</p>
                <ul className="mt-1 list-disc pl-5">
                  {summary.data!.repeatedTopUps.map((t) => (
                    <li key={t.userId}>
                      {t.name}{t.employeeCode && ` (${t.employeeCode})`}: {t.months} months, <span className="tabular-nums">{money(t.total)}</span> in top-ups
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </>
      )}

      {canWrite && counts && anything && (
        <div className="pr-panel flex flex-wrap items-center gap-2 p-3" role="toolbar" aria-label="Change many payslips">
          <span className="mr-2 text-sm" style={muted}>{selected.length ? `${selected.length} selected` : "Select payslips below, or change all of one step"}</span>
          {counts.generated > 0 && (
            <>
              <Button size="sm" variant="secondary" disabled={!chosenIn("generated").length} onClick={() => ask(forRows(chosenIn("generated"), "reviewed", "Review"))}>Review selected</Button>
              <Button size="sm" variant="secondary" onClick={() => ask(forAll("generated", "reviewed", "Review", counts.generated, " The approver is told."))}>Review all ({counts.generated})</Button>
            </>
          )}
          {counts.reviewed > 0 && (canApprove ? (
            <>
              <Button size="sm" variant="secondary" disabled={!chosenIn("reviewed").filter((r) => !own(r)).length} onClick={() => ask(forRows(chosenIn("reviewed").filter((r) => !own(r)), "processed", "Approve", APPROVE_NOTE))}>Approve selected</Button>
              <Button size="sm" variant="secondary" onClick={() => ask(forAll("reviewed", "processed", "Approve", counts.reviewed, `${APPROVE_NOTE}${isOwner ? "" : " Your own payslip, if any, is left for the company owner."}`))}>Approve all ({counts.reviewed})</Button>
            </>
          ) : <Badge tone="info">{counts.reviewed} waiting for {approver ?? "the company owner"} to approve</Badge>)}
          {counts.processed > 0 && (
            <>
              <Button size="sm" variant="secondary" disabled={!chosenIn("processed").length} onClick={() => ask(forRows(chosenIn("processed"), "paid", "Mark paid", PAID_NOTE))}>Mark selected paid</Button>
              <Button size="sm" variant="secondary" onClick={() => ask(forAll("processed", "paid", "Mark paid", counts.processed, PAID_NOTE))}>Mark all paid ({counts.processed})</Button>
            </>
          )}
          {chosenIn("reviewed").length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => ask(forRows(chosenIn("reviewed"), "generated", "Send back", " Their review is cleared."))}>Send selected back</Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input type="search" aria-label="Search by name or employee ID" placeholder="Search by name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setSelected([]); }} />
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setSelected([]); }}>
          <option value="">All statuses</option>
          {(Object.keys(STATUS_LABEL) as PayrollStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
      </div>

      <FormError message={download.error} />
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : rows.length === 0 ? (
        <EmptyState Icon={Wallet} title={`No payslips for ${label}`} description={status || search ? "Nothing matches these filters." : canWrite ? "Choose Generate payroll to work them out from salaries and attendance." : "HR has not generated this month yet."} />
      ) : (
        <>
          <Table head={["", "Employee", "Days paid", "Gross", "Overtime", "Deductions", "Net pay", "Status", "Who", ""]}>
            {rows.map((r) => (
              <Row key={r.id}>
                <td className="px-3 py-3">
                  {canWrite && <input type="checkbox" aria-label={`Select ${r.user.name}`} checked={selected.includes(r.id)} onChange={() => setSelected((s) => (s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id]))} />}
                </td>
                <td className="px-4 py-3"><div className="font-medium">{r.user.name}</div><div className="text-xs" style={muted}>{[r.user.employeeCode, r.user.department].filter(Boolean).join(" · ")}</div></td>
                <td className="px-4 py-3 tabular-nums">{r.daysWorked} of {r.totalWorkingDays}{r.lossOfPayDays > 0 && <div className="text-xs" style={muted}>{r.lossOfPayDays} unpaid</div>}</td>
                <td className="px-4 py-3 tabular-nums">{money(r.grossSalary)}</td>
                <td className="px-4 py-3 tabular-nums">{r.otAmount > 0 ? money(r.otAmount) : "—"}</td>
                <td className="px-4 py-3 tabular-nums">{money(r.totalDeductions)}</td>
                <td className="px-4 py-3 font-semibold tabular-nums">{money(r.netSalary)}</td>
                <td className="px-4 py-3"><Badge tone={STATUS_TONE[r.status]} withIcon>{STATUS_LABEL[r.status]}</Badge></td>
                <td className="px-4 py-3 text-xs" style={muted}>
                  {r.reviewed && <div>Reviewed by {r.reviewed.name}</div>}
                  {r.approved && <div>Approved by {r.approved.name}</div>}
                  {r.paidAt && <div>Paid {fmtDay(r.paidAt)}</div>}
                  {!r.reviewed && !r.approved && !r.paidAt && "—"}
                </td>
                <td className="space-x-1 whitespace-nowrap px-4 py-3 text-right">
                  {canWrite && <RowActions r={r} own={own(r)} canApprove={canApprove} isOwner={isOwner} busy={regenerate.isPending && regenerate.variables?.id === r.id}
                    ask={ask} forRows={forRows} regenerate={() => regenerate.mutate(r)} paidNote={PAID_NOTE} approveNote={APPROVE_NOTE} />}
                  <Button size="sm" variant="ghost" aria-label={`View ${r.user.name}'s payslip`} onClick={() => setViewing(r)}>View</Button>
                  <Button size="sm" variant="ghost" aria-label={`Download ${r.user.name}'s payslip`} loading={download.busy === r.id}
                    onClick={() => void download.run(r.id, () => payroll.payslipPdf(r.id), payslipFile(r.user.employeeCode, MONTHS[r.month - 1]!, r.year))}>PDF</Button>
                </td>
              </Row>
            ))}
          </Table>
          {canWrite && (
            <label className="flex items-center gap-2 text-xs" style={muted}>
              <input type="checkbox" checked={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} /> Select everybody on this page
            </label>
          )}
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={(p) => { setPage(p); setSelected([]); }} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}

      <details className="pr-panel p-4 text-sm">
        <summary className="cursor-pointer font-medium">How payroll works</summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5" style={muted}>
          <li><strong>Generate:</strong> pay is worked out from each salary, attendance, approved leave, holidays and approved overtime.</li>
          <li><strong>Review:</strong> HR checks the amounts. The approver is told.</li>
          <li><strong>Approve:</strong> only the payroll approver or the company owner. Nobody approves their own payslip, except the owner. After approval, attendance and leave in the period are locked for that person.</li>
          <li><strong>Pay:</strong> download the bank transfer sheet, make the transfer, then mark paid. Each person is told and emailed their payslip.</li>
          <li><strong>Changes:</strong> until approval, generate a payslip again to recalculate it. To change an approved one, the approver reopens it first.</li>
        </ol>
      </details>

      {pending && (
        <Modal open onClose={() => setPending(null)} title={pending.title} description={pending.body}>
          <div className="space-y-4">
            <MoveError error={move.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" data-modal-close>Cancel</Button>
              <Button loading={move.isPending} onClick={() => move.mutate(pending)}>{pending.confirm}</Button>
            </div>
          </div>
        </Modal>
      )}
      {generating && <GenerateModal month={month} year={year} onClose={() => { setGenerating(false); refresh(); }} />}
      {banking && <BankSheetModal month={month} year={year} selected={chosen} onClose={() => setBanking(false)} />}
      {viewing && <PayslipModal id={viewing.id} forHr load={() => payroll.payslip(viewing.id)} pdf={() => payroll.payslipPdf(viewing.id)} onClose={() => setViewing(null)} />}
    </div>
  );
}

function RowActions({ r, own, canApprove, isOwner, busy, ask, forRows, regenerate, paidNote, approveNote }: {
  r: PayrollRow; own: boolean; canApprove: boolean; isOwner: boolean; busy: boolean;
  ask: (p: Pending) => void; forRows: (list: PayrollRow[], s: PayrollStatus, verb: string, extra?: string) => Pending;
  regenerate: () => void; paidNote: string; approveNote: string;
}) {
  const name = r.user.name;
  // Nobody generates or approves their own payslip, except the company owner.
  const again = !own;
  return (
    <>
      {r.status === "generated" && <Button size="sm" variant="secondary" aria-label={`Review ${name}`} onClick={() => ask(forRows([r], "reviewed", "Review", " The approver is told."))}>Review</Button>}
      {r.status === "reviewed" && canApprove && !own && <Button size="sm" variant="secondary" aria-label={`Approve ${name}`} onClick={() => ask(forRows([r], "processed", "Approve", approveNote))}>Approve</Button>}
      {r.status === "reviewed" && <Button size="sm" variant="ghost" aria-label={`Send ${name} back`} onClick={() => ask(forRows([r], "generated", "Send back", " The review is cleared."))}>Send back</Button>}
      {(r.status === "generated" || r.status === "reviewed") && again && <Button size="sm" variant="ghost" aria-label={`Generate ${name} again`} loading={busy} onClick={regenerate}>Generate again</Button>}
      {r.status === "processed" && <Button size="sm" variant="secondary" aria-label={`Mark ${name} paid`} onClick={() => ask(forRows([r], "paid", "Mark paid", paidNote))}>Mark paid</Button>}
      {r.status === "processed" && canApprove && !own && (
        <Button size="sm" variant="ghost" aria-label={`Reopen ${name}`} onClick={() => ask(forRows([r], "generated", "Reopen", " Approval is undone, and attendance and leave in the period can change again."))}>Reopen</Button>
      )}
      {r.status === "paid" && canApprove && !own && (
        <Button size="sm" variant="ghost" aria-label={`Undo payment of ${name}`} onClick={() => ask(forRows([r], "processed", "Undo payment", " Use this only if the money was not sent. The payslip goes back to approved."))}>Undo payment</Button>
      )}
      {r.status === "cancelled" && <Button size="sm" variant="ghost" aria-label={`Restore ${name}`} onClick={() => ask(forRows([r], "generated", "Restore"))}>Restore</Button>}
    </>
  );
}

function MoveError({ error }: { error: unknown }) {
  if (!error) return null;
  const changed = error instanceof ApiError ? (error.details as { payslips?: Array<{ name: string }> } | undefined)?.payslips : undefined;
  return (
    <div role="alert" className="pr-alert pr-alert-danger text-sm">
      <div>
        {errorText(error)}
        {changed?.length ? <div className="mt-1">{changed.slice(0, 10).map((p) => p.name).join(", ")}{changed.length > 10 ? ` and ${changed.length - 10} more` : ""}.</div> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ check */

function CheckPanel({ month, year, started }: { month: number; year: number; started: boolean }) {
  const [after, setAfter] = useState<string | undefined>(undefined);
  const q = useQuery({ queryKey: ["payroll", "check", year, month, after], queryFn: () => payroll.check(month, year, after), staleTime: 30_000 });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data || q.data.checked === 0) return null;
  const d = q.data;
  const clear = d.items.length === 0;
  return (
    <section aria-label="Before generating" className={`space-y-3 rounded-lg p-4 text-sm ${d.blocked ? "pr-alert-warning" : ""}`} style={{ border: "1px solid var(--pr-border)" }}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            {clear ? `All ${d.checked} active employees are ready for ${MONTHS[month - 1]} ${year}.`
              : d.blocked ? `${d.blocked} of ${d.checked} employees cannot be generated until some days are settled.`
              : `Nothing stops payroll for ${MONTHS[month - 1]} ${year}, but some days will not be paid.`}
          </p>
          <p className="text-xs tabular-nums" style={muted}>Pay period {fmtDay(d.from)} to {fmtDay(d.to)}</p>
        </div>
        <Button size="sm" variant="ghost" loading={q.isFetching} onClick={() => void q.refetch()}>Check again</Button>
      </div>
      {/* Folded once the month has started, so it does not push the payslips down. */}
      {d.items.length > 0 && (
      <details open={!started}>
      <summary className="cursor-pointer text-xs font-medium">{started ? `Show the ${d.items.length} ${d.items.length === 1 ? "person" : "people"}` : "People"}</summary>
      <div className="mt-2 space-y-2">
      {d.items.map((i) => (
        <details key={i.user.id} open={d.items.length === 1} className="rounded-md p-3" style={{ background: "var(--pr-surface-2)" }}>
          <summary className="cursor-pointer font-medium">
            {i.user.name} ({i.user.employeeCode})
            {i.blocking.length > 0 && ` · ${i.blocking.length} ${i.blocking.length === 1 ? "day" : "days"} to settle`}
            {i.advisory.length > 0 && ` · ${i.advisory.length} ${i.advisory.length === 1 ? "day" : "days"} not paid`}
          </summary>
          <div className="mt-2 space-y-3">
            <PayDays days={i.blocking} today={d.today} heading="Settle these first" />
            <PayDays days={i.advisory} today={d.today} heading="Not paid unless something is recorded" tone="neutral" />
          </div>
        </details>
      ))}
      </div>
      </details>
      )}
      {d.next && <Button size="sm" variant="secondary" onClick={() => setAfter(d.next!)}>Check the next 200 people</Button>}
    </section>
  );
}

/* --------------------------------------------------------------- generate */

function GenerateModal({ month, year, onClose }: { month: number; year: number; onClose: () => void }) {
  const me = useAuthStore((s) => s.user);
  const [mode, setMode] = useState<"all" | "one">("all");
  const [search, setSearch] = useState("");
  const [userId, setUserId] = useState("");
  const [progress, setProgress] = useState<{ generated: number; errors: GenerateAllResult["errors"]; running: boolean } | null>(null);
  const [error, setError] = useState<{ message: string; days: PayDayNote[] } | null>(null);
  const people = useQuery({ queryKey: ["payroll", "people", search], queryFn: () => hr.list({ q: search || undefined, status: "active", pageSize: 20 }), enabled: mode === "one" });
  const label = `${MONTHS[month - 1]} ${year}`;
  const today = new Date().toISOString().slice(0, 10);

  const one = useMutation({
    mutationFn: () => payroll.generate({ userId, month, year }),
    onSuccess: () => { setProgress({ generated: 1, errors: [], running: false }); },
    onError: (e) => setError({ message: errorText(e), days: (e instanceof ApiError ? (e.details as { days?: PayDayNote[] })?.days : undefined) ?? [] }),
  });
  // Everybody, in parts of about 20 seconds, as the API returns them.
  const all = async () => {
    setError(null);
    let state = { generated: 0, errors: [] as GenerateAllResult["errors"], running: true };
    setProgress(state);
    let after: string | undefined;
    try {
      for (;;) {
        const r = await payroll.generateAll({ month, year, after });
        state = { generated: state.generated + r.generated, errors: [...state.errors, ...r.errors], running: !!r.next };
        setProgress(state);
        if (!r.next) break;
        after = r.next;
      }
    } catch (e) {
      setProgress({ ...state, running: false });
      setError({ message: `${errorText(e)} ${state.generated} payslips were generated before this. Generate again to continue.`, days: [] });
    }
  };
  const running = !!progress?.running || one.isPending;
  const done = progress && !progress.running;

  return (
    <Modal open onClose={() => { if (!running) onClose(); }} title={`Generate payroll for ${label}`} maxWidth={720}
      description="Pay is worked out from each salary, attendance, approved leave, holidays and approved overtime. Approved and paid payslips are not changed.">
      <div className="space-y-4 text-sm">
        {!done && (
          <>
            <fieldset className="flex flex-wrap gap-5" disabled={running}>
              <legend className="sr-only">Who</legend>
              <label className="flex items-center gap-2"><input type="radio" checked={mode === "all"} onChange={() => setMode("all")} /> Everybody active</label>
              <label className="flex items-center gap-2"><input type="radio" checked={mode === "one"} onChange={() => setMode("one")} /> One person</label>
            </fieldset>
            {mode === "one" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Find" htmlFor="gen-search"><input id="gen-search" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
                <Field label="Employee" htmlFor="gen-user" required>
                  <select id="gen-user" className="pr-select" value={userId} onChange={(e) => setUserId(e.target.value)}>
                    <option value="">Choose…</option>
                    {(people.data?.items ?? []).filter((p) => p.id !== me?.id || me?.role === "super_admin").map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeCode})</option>)}
                  </select>
                </Field>
              </div>
            )}
          </>
        )}
        {progress && (
          <p role="status" className="font-medium">
            {progress.running ? `Working… ${progress.generated} generated so far.` : `${progress.generated} payslip${progress.generated === 1 ? "" : "s"} generated.`}
            {progress.errors.length > 0 && ` ${progress.errors.length} could not be generated.`}
          </p>
        )}
        {error && (
          <div role="alert" className="pr-alert pr-alert-danger"><div className="space-y-2"><p>{error.message}</p><PayDays days={error.days} today={today} heading="Days to settle" /></div></div>
        )}
        {progress && progress.errors.length > 0 && (
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {progress.errors.map((e) => (
              <details key={e.userId} open={progress.errors.length === 1} className="rounded-md p-3" style={{ border: "1px solid var(--pr-border)" }}>
                <summary className="cursor-pointer"><span className="font-medium">{e.name}</span> ({e.employeeCode}): {e.message}</summary>
                {e.days && <div className="mt-2"><PayDays days={e.days} today={today} heading="Days to settle" /></div>}
              </details>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          {done ? <Button onClick={onClose}>Done</Button> : (
            <>
              <Button variant="secondary" disabled={running} onClick={onClose}>Cancel</Button>
              <Button loading={running} disabled={mode === "one" && !userId} onClick={() => { setError(null); if (mode === "one") one.mutate(); else void all(); }}>Generate</Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------- bank sheet */

function BankSheetModal({ month, year, selected, onClose }: { month: number; year: number; selected: PayrollRow[]; onClose: () => void }) {
  const [include, setInclude] = useState<BankInclude>("approved");
  const [format, setFormat] = useState<"excel" | "pdf">("excel");
  const [scope, setScope] = useState<"all" | "selected">("all");
  const check = useQuery({ queryKey: ["payroll", "bank-check", year, month, include], queryFn: () => payroll.bankCheck(month, year, include) });
  const fetchSheet = useMutation({
    mutationFn: () => payroll.bankSheet({ month, year, include, format, ...(scope === "selected" ? { userIds: selected.map((r) => r.user.id) } : {}) }),
    onSuccess: (blob) => { saveFile(blob, `Bank_Transfer_${MONTHS[month - 1]}_${year}.${format === "pdf" ? "pdf" : "xlsx"}`); onClose(); },
  });
  const missing = check.data?.missing ?? [];
  const radio = <T extends string>(name: string, value: T, current: T, set: (v: T) => void, text: string, disabled = false) => (
    <label className="flex items-center gap-2"><input type="radio" name={name} disabled={disabled} checked={current === value} onChange={() => set(value)} /> {text}</label>
  );
  return (
    <Modal open onClose={onClose} title={`Bank transfer sheet for ${MONTHS[month - 1]} ${year}`} maxWidth={620}
      description="Columns as in HRMS: S.No, beneficiary, account number, bank, branch, IFSC and amount. Every download is recorded.">
      <div className="space-y-4 text-sm">
        <fieldset className="space-y-1"><legend className="mb-1 font-medium">Who to pay</legend>
          {radio("include", "approved", include, setInclude, "Approved, not paid yet")}
          {radio("include", "paid", include, setInclude, "Already marked paid")}
          {radio("include", "all", include, setInclude, "Both")}
          {include !== "approved" && <p className="text-xs" style={{ color: "var(--pr-warning-600)" }}>People already paid are listed. Do not send their money again.</p>}
        </fieldset>
        <fieldset className="flex flex-wrap gap-5"><legend className="mb-1 w-full font-medium">Employees</legend>
          {radio("scope", "all", scope, setScope, "Everybody in that list")}
          {radio("scope", "selected", scope, setScope, `Only those selected (${selected.length})`, selected.length === 0)}
        </fieldset>
        <fieldset className="flex flex-wrap gap-5"><legend className="mb-1 w-full font-medium">File</legend>
          {radio("format", "excel", format, setFormat, "Excel")}
          {radio("format", "pdf", format, setFormat, "PDF")}
        </fieldset>
        {check.isError ? <LoadError error={check.error} /> : check.data && (
          <div className={`pr-alert ${missing.length ? "pr-alert-warning" : "pr-alert-info"}`}>
            <div>
              {check.data.people} {check.data.people === 1 ? "person" : "people"}, {money(check.data.total)} in all.
              {missing.length > 0 && (
                <> {missing.length} {missing.length === 1 ? "has" : "have"} no account number or IFSC, so the bank cannot pay them: {missing.slice(0, 10).map((m) => m.name).join(", ")}{missing.length > 10 ? ` and ${missing.length - 10} more` : ""}. Add them on the employee record.</>
              )}
            </div>
          </div>
        )}
        <p className="text-xs" style={muted}>The sheet can only be downloaded. It holds everybody&apos;s account numbers, so keep the file safe and delete it after use.</p>
        <FormError message={fetchSheet.isError ? errorText(fetchSheet.error) : null} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          <Button loading={fetchSheet.isPending} disabled={!check.data?.people} onClick={() => fetchSheet.mutate()}><Download size={16} aria-hidden /> Download</Button>
        </div>
      </div>
    </Modal>
  );
}
