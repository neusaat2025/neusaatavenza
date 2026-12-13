import type { HrPayrollStatus } from "@prisma/client";
import { prisma } from "../../../db.js";
import { addJob } from "../../../lib/queue-add.js";
import { notificationsQueue } from "../../../queues.js";
import { appendNotification } from "../../../routes/notifications.js";
import { escapeHtml, sendCompanyEmail } from "./company-email.js";
import { isModuleEnabled } from "../../entitlements/entitlements.service.js";
import { monthName } from "./pay-lock.js";
import { rupees } from "./payslip-document.js";
import { loadPaySettings } from "./payroll-settings.service.js";
import { payslipPdfForEmail } from "./payslips.service.js";

/**
 * Who is told about payroll, in the app and by email, as in HRMS: the approver
 * when payslips are reviewed, whoever reviewed them once they are approved, and
 * each employee when theirs is paid.
 *
 * In-app messages never hold an amount, because they can show on a locked
 * phone. The email job holds only ids. The worker reads the payslip when it
 * sends, so one that was taken back from paid in the meantime is not emailed.
 */

interface Moved { id: string; userId: string; month: number; year: number; before: HrPayrollStatus }
export interface PayrollEmailJob { tenantId: string; kind: "to_approve" | "approved" | "payslip"; userId: string; month: number; year: number; payslipId?: string }

const TITLE = { to_approve: "Payroll to approve", approved: "Payroll approved", payslip: "Your payslip is ready" } as const;
const LINK = { to_approve: "/people/payroll", approved: "/people/payroll", payslip: "/people/payslips" } as const;

/** The chosen approver. With none, the owners, because only they can approve. HRMS told nobody. */
async function approvers(tenantId: string): Promise<string[]> {
  const { approverId } = await loadPaySettings(prisma, tenantId);
  const users = await prisma.user.findMany({
    where: { tenantId, accountStatus: "ACTIVE", ...(approverId ? { id: approverId } : { role: "super_admin" }) }, select: { id: true },
  });
  return users.map((u) => u.id);
}

async function tell(job: PayrollEmailJob) {
  await appendNotification({
    tenantId: job.tenantId, userId: job.userId, title: TITLE[job.kind], body: monthName(job),
    deepLink: job.kind === "payslip" ? LINK.payslip : `${LINK[job.kind]}?month=${job.month}&year=${job.year}`,
    category: job.kind === "to_approve" ? "approval" : "reminder", type: "payroll", sourceType: "payroll",
    sourceEntityId: job.payslipId ?? `${job.year}-${job.month}`, subjectUserId: job.payslipId ? job.userId : undefined,
  }).catch(() => {});
  // With a time limit: without Redis, a plain add waits for ever and nobody else is told.
  await addJob(notificationsQueue, "payroll_email", job, { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 }).catch(() => {});
}

/**
 * Call once the change is saved. Never awaited by a request. Messages about a
 * month are sent once, however many payslips changed. `moreToCome` holds them
 * back until the last part of a large month.
 */
export function tellPayrollMoved(actorId: string, tenantId: string, status: HrPayrollStatus, rows: Moved[], moreToCome = false) {
  return (async () => {
    const months = [...new Map(rows.map((r) => [`${r.year}-${r.month}`, { month: r.month, year: r.year }])).values()];
    if (status === "reviewed" && !moreToCome) {
      for (const userId of await approvers(tenantId)) {
        if (userId !== actorId) for (const m of months) await tell({ tenantId, kind: "to_approve", userId, ...m });
      }
    }
    if (status === "processed" && !moreToCome) {
      for (const m of months) {
        // Not for a step back from paid: nothing new was approved.
        if (!rows.some((r) => r.before === "reviewed" && r.month === m.month && r.year === m.year)) continue;
        // Includes the earlier parts of a large month, which may have had other reviewers.
        const reviewed = await prisma.hrPayroll.findMany({
          where: {
            tenantId, ...m, status: "processed", approvedById: actorId, approvedAt: { gte: new Date(Date.now() - 3_600_000) },
            AND: [{ reviewedById: { not: null } }, { reviewedById: { not: actorId } }],
          },
          distinct: ["reviewedById"], select: { reviewedById: true },
        });
        for (const r of reviewed) await tell({ tenantId, kind: "approved", userId: r.reviewedById!, ...m });
      }
    }
    if (status === "paid") {
      for (const r of rows) await tell({ tenantId, kind: "payslip", userId: r.userId, month: r.month, year: r.year, payslipId: r.id });
    }
  })().catch(() => {});
}

/* ------------------------------------------------------------------ email */


async function contentOf(job: PayrollEmailJob): Promise<{ subject: string; message: string; rows: Array<[string, string]> } | null> {
  const when = monthName(job);
  if (job.kind === "to_approve") {
    if (!(await approvers(job.tenantId)).includes(job.userId)) return null; // somebody else approves now
    return { subject: `Payroll to approve for ${when}`, message: `Payroll for ${when} has been reviewed and is waiting for your approval.`, rows: [] };
  }
  if (job.kind === "approved") {
    return { subject: `Payroll approved for ${when}`, message: `Payroll for ${when} has been approved. Mark it as paid once the bank transfers are done.`, rows: [] };
  }
  const p = job.payslipId
    ? await prisma.hrPayroll.findFirst({ where: { id: job.payslipId, tenantId: job.tenantId, userId: job.userId, status: "paid" } })
    : null;
  if (!p) return null;
  const money = (v: unknown) => `₹${rupees(Number(v))}`;
  return {
    subject: `Payslip for ${when}`, message: `Your payslip for ${when} is ready.`,
    rows: [
      ["Gross Salary", money(p.grossSalary)], ...(Number(p.otAmount) > 0 ? ([["Overtime Pay", money(p.otAmount)]] as Array<[string, string]>) : []),
      ["Deductions", money(p.totalDeductions)], ["Net Salary", money(p.netSalary)],
    ],
  };
}

/** Runs in the notifications worker. */
export async function sendPayrollEmail(job: PayrollEmailJob): Promise<"sent" | "skipped"> {
  if (!(await isModuleEnabled(job.tenantId, "hr_payroll"))) return "skipped";
  const [to, content] = await Promise.all([
    prisma.user.findFirst({ where: { id: job.userId, tenantId: job.tenantId, accountStatus: "ACTIVE" }, select: { email: true, name: true } }),
    contentOf(job),
  ]);
  if (!to || !content) return "skipped";
  // The company chose to send the PDF, locked. Without a date of birth there is no password, so none goes.
  const pdf = job.kind === "payslip" && job.payslipId && (await loadPaySettings(prisma, job.tenantId)).emailPayslipPdf
    ? await payslipPdfForEmail(job.tenantId, job.payslipId, job.userId)
    : null;
  const footer = job.kind !== "payslip"
    ? "Sign in to Neusaat Avenza to open payroll."
    : pdf
      ? "Your payslip is attached as a PDF. It is locked: open it with your employee ID followed by your date of birth (DDMMYYYY). You can also sign in to Neusaat Avenza to see it."
      : "Sign in to Neusaat Avenza to see the full payslip and download the PDF.";
  await sendCompanyEmail({
    tenantId: job.tenantId, to: to.email, subject: content.subject,
    text: `Hello ${to.name},\n\n${content.message}\n\n${content.rows.map(([k, v]) => `${k}: ${v}\n`).join("")}\n${footer}`,
    html:
      `<p>Hello ${escapeHtml(to.name)},</p><p>${content.message}</p>` +
      (content.rows.length ? `<table cellpadding="6">${content.rows.map(([k, v]) => `<tr><td>${k}</td><td align="right"><b>${v}</b></td></tr>`).join("")}</table>` : "") +
      `<p>${footer}</p>`,
    ...(pdf ? { attachments: [{ filename: pdf.filename, content: pdf.buffer, contentType: "application/pdf" }] } : {}),
  });
  return "sent";
}

/**
 * Claims and expenses paid outside the payslip. One message a person per
 * source, never with an amount (it can show on a locked phone).
 */
export function tellClaimsPaid(tenantId: string, sources: Array<{ sourceType: string; sourceId: string }>, when: string) {
  return (async () => {
    const unique = [...new Map(sources.map((s) => [`${s.sourceType}:${s.sourceId}`, s])).values()];
    const expenses = await prisma.expense.findMany({ where: { tenantId, id: { in: unique.filter((s) => s.sourceType === "expense").map((s) => s.sourceId) } }, select: { id: true, repId: true } });
    const claims = await prisma.travelClaim.findMany({ where: { tenantId, id: { in: unique.filter((s) => s.sourceType === "travel_claim").map((s) => s.sourceId) } }, select: { id: true, employeeId: true } });
    for (const e of expenses) {
      await appendNotification({
        tenantId, userId: e.repId, title: "Expense paid", body: `Your approved expense was paid ${when}.`, deepLink: `/expenses?expense=${e.id}`,
        category: "reminder", type: "expense_paid", sourceType: "expense", sourceEntityId: e.id, dedupeKey: `expense-paid:${e.id}`,
      }).catch(() => {});
    }
    for (const c of claims) {
      await appendNotification({
        tenantId, userId: c.employeeId, title: "Travel claim paid", body: `Your approved travel claim was paid ${when}.`, deepLink: `/expenses/travel?claim=${c.id}`,
        category: "reminder", type: "travel_claim_paid", sourceType: "travel_claim", sourceEntityId: c.id, dedupeKey: `travel-claim-paid:${c.id}`,
      }).catch(() => {});
    }
  })().catch(() => {});
}
