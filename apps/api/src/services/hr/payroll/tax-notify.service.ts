import { prisma } from "../../../db.js";
import { addJob } from "../../../lib/queue-add.js";
import { notificationsQueue } from "../../../queues.js";
import { appendNotification } from "../../../routes/notifications.js";
import { EmailService } from "../../email.service.js";
import { isModuleEnabled } from "../../entitlements/entitlements.service.js";

/**
 * Who is told about tax declarations, as in HRMS: the approver when one is
 * submitted (with nobody chosen, the company's admins, as HRMS fell back to its
 * reviewers), and the employee when it is verified or rejected. In-app messages
 * hold no amounts. The email, as in HRMS, has the year, regime and total, read
 * when it is sent.
 */

export interface TaxEmailJob { tenantId: string; kind: "to_verify" | "decided"; declarationId: string; userId: string }

async function reviewers(tenantId: string, except: string) {
  const s = await prisma.hrPayrollSettings.findUnique({ where: { tenantId }, select: { taxApproverId: true } });
  const users = await prisma.user.findMany({
    where: { tenantId, accountStatus: "ACTIVE", ...(s?.taxApproverId ? { id: s.taxApproverId } : { role: { in: ["admin", "super_admin"] } }) },
    select: { id: true },
  });
  return users.map((u) => u.id).filter((id) => id !== except);
}

export function tellTax(tenantId: string, e: { kind: "to_verify" | "decided"; declarationId: string; by: string }) {
  return (async () => {
    const d = await prisma.hrTaxDeclaration.findFirst({ where: { id: e.declarationId, tenantId }, select: { userId: true, financialYear: true, status: true, user: { select: { name: true } } } });
    if (!d) return;
    const to = e.kind === "to_verify" ? await reviewers(tenantId, d.userId) : [d.userId];
    for (const userId of to) {
      await appendNotification({
        tenantId, userId,
        title: e.kind === "to_verify" ? "Tax declaration to verify" : `Tax declaration ${d.status === "verified" ? "verified" : "rejected"}`,
        body: e.kind === "to_verify" ? `${d.user.name}, FY ${d.financialYear}` : `FY ${d.financialYear}`,
        deepLink: e.kind === "to_verify" ? `/people/tax?review=${e.declarationId}` : "/people/my-tax",
        category: e.kind === "to_verify" ? "approval" : "reminder", type: "tax_declaration", sourceType: "tax_declaration", sourceEntityId: e.declarationId,
      }).catch(() => {});
      await addJob(notificationsQueue, "tax_email", { tenantId, kind: e.kind, declarationId: e.declarationId, userId } satisfies TaxEmailJob,
        { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 }).catch(() => {});
    }
  })().catch(() => {});
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Runs in the notifications worker. */
export async function sendTaxEmail(job: TaxEmailJob): Promise<"sent" | "skipped"> {
  if (!(await isModuleEnabled(job.tenantId, "hr_tax"))) return "skipped";
  const [to, d] = await Promise.all([
    prisma.user.findFirst({ where: { id: job.userId, tenantId: job.tenantId, accountStatus: "ACTIVE" }, select: { email: true, name: true } }),
    prisma.hrTaxDeclaration.findFirst({ where: { id: job.declarationId, tenantId: job.tenantId }, select: { financialYear: true, regime: true, totalDeclared: true, status: true, remarks: true, userId: true, user: { select: { name: true } } } }),
  ]);
  if (!to || !d) return "skipped";
  // Only still waiting, or still decided, and only to the employee themselves for a decision.
  if (job.kind === "to_verify" && d.status !== "submitted") return "skipped";
  if (job.kind === "decided" && (d.userId !== job.userId || !["verified", "rejected"].includes(d.status))) return "skipped";
  const total = `₹${Number(d.totalDeclared).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  const label = d.status === "verified" ? "Verified" : "Rejected";
  const rows: Array<[string, string]> = [
    ...(job.kind === "to_verify" ? [["Employee", d.user.name] as [string, string]] : []),
    ["Financial Year", d.financialYear], ["Regime", d.regime.toUpperCase()], ["Total Declared", total],
    ...(job.kind === "decided" ? [["Status", label] as [string, string], ...(d.remarks ? [["Remarks", d.remarks] as [string, string]] : [])] : []),
  ];
  const subject = job.kind === "to_verify" ? `Tax Declaration Review – ${d.user.name}` : `Tax Declaration ${label} – FY ${d.financialYear}`;
  const message = job.kind === "to_verify"
    ? "A tax declaration has been submitted for your review."
    : d.status === "verified" ? "Your declaration has been verified successfully." : "Please review the remarks and update your declaration if needed.";
  await EmailService.send({
    to: to.email, subject,
    text: `Hello ${to.name},\n\n${message}\n\n${rows.map(([k, v]) => `${k}: ${v}\n`).join("")}\nSign in to Neusaat Avenza to open tax declarations.`,
    html: `<p>Hello ${escapeHtml(to.name)},</p><p>${escapeHtml(message)}</p><table cellpadding="6">${rows.map(([k, v]) => `<tr><td>${k}</td><td><b>${escapeHtml(v)}</b></td></tr>`).join("")}</table><p>Sign in to Neusaat Avenza to open tax declarations.</p>`,
  });
  return "sent";
}
