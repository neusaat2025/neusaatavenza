import { prisma } from "../../../db.js";
import { addJob } from "../../../lib/queue-add.js";
import { notificationsQueue } from "../../../queues.js";
import { appendNotification } from "../../../routes/notifications.js";
import { EmailService } from "../../email.service.js";
import { isModuleEnabled } from "../../entitlements/entitlements.service.js";
import { monthName } from "./pay-lock.js";
import { rupees } from "./payslip-document.js";

/**
 * Who is told about the wage register, as in HRMS: the approver when entries
 * are sent for approval, and whoever sent them when they are approved or sent
 * back. In-app messages never hold amounts. The email, as in HRMS, has the
 * number of entries and their total, read when it is sent.
 */

export interface WageEmailJob {
  tenantId: string; kind: "to_approve" | "approved" | "rejected"; userId: string; month: number; year: number; note?: string;
}

const TITLE = { to_approve: "Wages to approve", approved: "Wages approved", rejected: "Wages sent back" } as const;

async function tell(job: WageEmailJob) {
  await appendNotification({
    tenantId: job.tenantId, userId: job.userId, title: TITLE[job.kind],
    body: job.kind === "rejected" && job.note ? `${monthName(job)}: ${job.note}` : monthName(job),
    deepLink: `/people/wage-register?month=${job.month}&year=${job.year}`,
    category: job.kind === "to_approve" ? "approval" : "reminder", type: "wage_register", sourceType: "wage_register", sourceEntityId: `${job.year}-${job.month}`,
  }).catch(() => {});
  // With a time limit: without Redis, a plain add waits for ever and nobody else is told.
  await addJob(notificationsQueue, "wage_email", job, { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 }).catch(() => {});
}

/** Call once the change is saved. Never awaited by a request. Once per month, however many entries moved. */
export function tellWagesMoved(
  actorId: string, tenantId: string, action: string, rows: Array<{ month: number; year: number; submittedById: string | null }>, approverId: string | null, note?: string,
) {
  return (async () => {
    const months = [...new Map(rows.map((r) => [`${r.year}-${r.month}`, { month: r.month, year: r.year }])).values()];
    if (action === "submit" && approverId && approverId !== actorId) {
      for (const m of months) await tell({ tenantId, kind: "to_approve", userId: approverId, ...m });
    }
    if (action === "approve" || action === "reject") {
      for (const m of months) {
        const senders = new Set(rows.filter((r) => r.month === m.month && r.year === m.year && r.submittedById && r.submittedById !== actorId).map((r) => r.submittedById!));
        for (const userId of senders) await tell({ tenantId, kind: action === "approve" ? "approved" : "rejected", userId, ...m, ...(note ? { note } : {}) });
      }
    }
  })().catch(() => {});
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Runs in the notifications worker. */
export async function sendWageEmail(job: WageEmailJob): Promise<"sent" | "skipped"> {
  if (!(await isModuleEnabled(job.tenantId, "hr_wage_register"))) return "skipped";
  const to = await prisma.user.findFirst({ where: { id: job.userId, tenantId: job.tenantId, accountStatus: "ACTIVE" }, select: { email: true, name: true } });
  if (!to) return "skipped";
  const when = monthName(job);
  const status = job.kind === "to_approve" ? "pending_approval" : job.kind === "approved" ? "approved" : "generated";
  if (job.kind === "to_approve") {
    const s = await prisma.hrPayrollSettings.findUnique({ where: { tenantId: job.tenantId }, select: { wageApproval: true, wageApproverId: true } });
    if (!s?.wageApproval || s.wageApproverId !== job.userId) return "skipped"; // somebody else approves now
  }
  const sums = await prisma.hrWageRegister.aggregate({ where: { tenantId: job.tenantId, month: job.month, year: job.year, status }, _count: true, _sum: { grossAmount: true } });
  if (job.kind === "to_approve" && !sums._count) return "skipped"; // already decided
  const message = {
    to_approve: `Wage entries for ${when} are waiting for your approval.`,
    approved: `Wage entries for ${when} have been approved. Mark them as paid once the money is sent.`,
    rejected: `Wage entries for ${when} were sent back.${job.note ? ` Comments: ${job.note}` : ""}`,
  }[job.kind];
  const rows: Array<[string, string]> = [["Period", when], ["Entries", String(sums._count)], ["Total amount", `₹${rupees(Number(sums._sum.grossAmount ?? 0))}`]];
  const footer = "Sign in to Neusaat Avenza to open the wage register.";
  await EmailService.send({
    to: to.email, subject: `${TITLE[job.kind]}: ${when}`,
    text: `Hello ${to.name},\n\n${message}\n\n${rows.map(([k, v]) => `${k}: ${v}\n`).join("")}\n${footer}`,
    html: `<p>Hello ${escapeHtml(to.name)},</p><p>${escapeHtml(message)}</p><table cellpadding="6">${rows.map(([k, v]) => `<tr><td>${k}</td><td align="right"><b>${escapeHtml(v)}</b></td></tr>`).join("")}</table><p>${footer}</p>`,
  });
  return "sent";
}
