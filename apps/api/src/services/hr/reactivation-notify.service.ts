import { prisma } from "../../db.js";
import { notificationsQueue } from "../../queues.js";
import { appendNotification } from "../../routes/notifications.js";
import { EmailService } from "../email.service.js";

/**
 * Who is told about a reactivation request, copied from HRMS
 * (`employees.service.ts` on request, `approvals.service.ts` on decision):
 *
 *   requested  the approver, in the app (already done by the route) and by email
 *   decided    the person who asked, in the app and by email; the employee and
 *              their manager in the app
 *
 * The queued job holds ids only; the worker reads the rest, so names and
 * reasons are not kept in Redis. Nothing here is awaited by a request: a slow
 * or missing Redis must not hold up, or undo, a saved decision.
 */
export interface ReactivationEmailJob { tenantId: string; requestId: string; kind: "requested" | "decided" }

const STATUS: Record<string, string> = { inactive: "Inactive", on_leave: "On leave", terminated: "Terminated", active: "Active" };

export function queueReactivationEmail(job: ReactivationEmailJob) {
  void notificationsQueue
    .add("reactivation_email", job, { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 })
    .catch(() => {});
}

/** In-app notices to the employee and their manager once a request is decided. */
export function tellReactivationDecided(tenantId: string, request: { id: string; status: string; decisionNote: string | null; user: { id: string; name: string }; requestedBy?: { id: string } | null }) {
  void (async () => {
    const approved = request.status === "approved";
    const user = await prisma.user.findFirst({ where: { id: request.user.id, tenantId }, select: { managerId: true } });
    await appendNotification({
      tenantId, userId: request.user.id, category: "approval", type: "hr_reactivation", deepLink: "/people/me",
      title: approved ? "Reactivation approved" : "Reactivation rejected",
      body: approved ? "Your account is active again. Sign in again to carry on." : `Your reactivation was not approved.${request.decisionNote ? ` ${request.decisionNote}` : ""}`,
    }).catch(() => {});
    // The person who asked has already been told by the route.
    if (user?.managerId && user.managerId !== request.user.id && user.managerId !== request.requestedBy?.id) {
      await appendNotification({
        tenantId, userId: user.managerId, category: "approval", type: "hr_reactivation", deepLink: `/people/employees/${request.user.id}`,
        title: `${request.user.name}: reactivation ${approved ? "approved" : "rejected"}`,
        body: request.decisionNote ?? (approved ? `${request.user.name} is active again` : `${request.user.name} stays as they were`),
      }).catch(() => {});
    }
  })().catch(() => {});
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Runs in the notifications worker. */
export async function sendReactivationEmail(job: ReactivationEmailJob): Promise<"sent" | "skipped"> {
  const r = await prisma.hrReactivationRequest.findFirst({
    where: { id: job.requestId, tenantId: job.tenantId },
    include: { user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } } },
  });
  if (!r) return "skipped";
  // A request decided or withdrawn before the email went out is not news to the approver.
  if (job.kind === "requested" && r.status !== "pending") return "skipped";
  if (job.kind === "decided" && r.status !== "approved" && r.status !== "rejected") return "skipped";

  const toId = job.kind === "requested" ? r.approverId : r.requestedById;
  const otherId = job.kind === "requested" ? r.requestedById : (r.decidedById ?? r.approverId);
  const [to, other] = await Promise.all([
    prisma.user.findFirst({ where: { id: toId, tenantId: job.tenantId, accountStatus: "ACTIVE" }, select: { email: true, name: true } }),
    prisma.user.findFirst({ where: { id: otherId, tenantId: job.tenantId }, select: { name: true } }),
  ]);
  if (!to) return "skipped";

  const name = r.user.name;
  const title = job.kind === "requested"
    ? `Employee reactivation to approve: ${name}`
    : `Employee reactivation ${r.status}: ${name}`;
  const rows: Array<[string, string | null | undefined]> = [
    ["Employee", name],
    ["Employee code", r.user.employeeProfile?.employeeCode],
    ["Status now", STATUS[r.fromStatus] ?? r.fromStatus],
    ["Reason", r.reason],
    job.kind === "requested" ? ["Requested by", other?.name] : ["Decided by", other?.name],
    ["Note", job.kind === "decided" ? r.decisionNote : null],
  ];
  const shown = rows.filter((row): row is [string, string] => !!row[1]);
  const lead = job.kind === "requested"
    ? `${other?.name ?? "Somebody"} asked to make ${name} active again. Approve or reject it on My HR profile.`
    : `Your request to make ${name} active again was ${r.status}.`;
  const footer = "Sign in to Neusaat Avenza to see more.";
  await EmailService.send({
    to: to.email,
    subject: title,
    text: `Hello ${to.name},\n\n${lead}\n\n${shown.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${footer}`,
    html:
      `<p>Hello ${escapeHtml(to.name)},</p><p>${escapeHtml(lead)}</p>` +
      `<table cellpadding="6">${shown.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${escapeHtml(v)}</td></tr>`).join("")}</table><p>${footer}</p>`,
  });
  return "sent";
}
