import { prisma } from "../../db.js";
import { notificationsQueue } from "../../queues.js";
import { appendNotification } from "../../routes/notifications.js";
import { EmailService } from "../email.service.js";
import { approverLookup, dayText } from "./leave.service.js";
import { getLeaveSettings } from "./leave-setup.service.js";

/**
 * Who is told about leave, comp-off and overtime, in the app and by email.
 *
 * The kind of leave and the reason can be medical. The in-app message never
 * holds them. The email job holds only ids, so they are not kept in Redis; the
 * worker adds them, and only for the decision maker and the employee
 * ("details"). Everybody else gets the name and dates.
 */

export interface LeaveSubject { kind: "leave" | "comp_off" | "overtime"; id: string; tenantId: string; ownerId: string; ownerName: string; when: string }
export interface LeaveEmailJob { tenantId: string; kind: LeaveSubject["kind"]; id: string; userId: string; title: string; details: boolean }
interface Message { title: string; link: string; details: boolean; email: boolean }

/** Never awaited by a request: a slow or missing Redis must not hold up, or undo, a saved change. */
function tell(subject: LeaveSubject, userIds: Iterable<string>, { title, link, details, email }: Message) {
  for (const userId of new Set(userIds)) {
    void appendNotification({
      tenantId: subject.tenantId, userId, title, deepLink: link,
      body: userId === subject.ownerId ? subject.when : `${subject.ownerName}, ${subject.when}`,
      category: "approval", type: "leave", sourceType: subject.kind === "leave" ? "leave_request" : subject.kind,
      sourceEntityId: subject.id, subjectUserId: subject.ownerId,
    }).catch(() => {});
    if (!email) continue;
    const job: LeaveEmailJob = { tenantId: subject.tenantId, kind: subject.kind, id: subject.id, userId, title, details };
    void notificationsQueue.add("leave_email", job, { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 }).catch(() => {});
  }
}

const activeAdmins = async (tenantId: string) =>
  (await prisma.user.findMany({ where: { tenantId, role: { in: ["admin", "super_admin"] }, accountStatus: "ACTIVE" }, select: { id: true } })).map((u) => u.id);

const background = (work: () => Promise<void>) => void work().catch(() => {});

/** Tell whoever must decide. With no working manager, that is the other admins. */
export function tellApprover(subject: LeaveSubject, title: string, options: { newRequest?: boolean } = {}) {
  background(async () => {
    const approver = (await approverLookup(prisma, subject.tenantId))(subject.ownerId);
    const admins = (await activeAdmins(subject.tenantId)).filter((id) => id !== subject.ownerId);
    tell(subject, approver ? [approver] : admins, { title, link: approver ? "/people/leave" : "/people/leave-admin", details: true, email: true });
    if (approver && options.newRequest && (await getLeaveSettings(subject.tenantId)).notifyAdminsOnApply) {
      tell(subject, admins.filter((id) => id !== approver), { title: "New leave request", link: "/people/leave-admin", details: false, email: false });
    }
  });
}

export const tellOwner = (subject: LeaveSubject, title: string) =>
  tell(subject, [subject.ownerId], { title, link: "/people/leave", details: true, email: true });

/** Overtime: tell whoever decides the current level, or the other admins when that is HR. */
export function tellOvertimeApprover(subject: LeaveSubject, approverId: string | null) {
  background(async () => {
    const ids = approverId ? [approverId] : (await activeAdmins(subject.tenantId)).filter((id) => id !== subject.ownerId);
    tell(subject, ids, { title: "Overtime claim to decide", link: approverId ? "/people/overtime" : "/people/shifts", details: true, email: true });
  });
}
export const tellOvertimeOwner = (subject: LeaveSubject, title: string) =>
  tell(subject, [subject.ownerId], { title, link: "/people/overtime", details: true, email: true });

/**
 * Leave was approved. As in HRMS: admins hear when a manager approved it, then
 * the chosen people who are above the employee, then (if switched on) the
 * approving manager's own manager, in the app only.
 */
export function tellOthersApproved(subject: LeaveSubject, decidedById: string, byManager: boolean) {
  background(async () => {
    const { tenantId, ownerId } = subject;
    const told = new Set([ownerId, decidedById]);
    const send = (ids: string[], link: string, email: boolean) => {
      const fresh = ids.filter((id) => !told.has(id));
      fresh.forEach((id) => told.add(id));
      tell(subject, fresh, { title: "Leave approved", link, details: false, email });
    };
    const [settings, users] = await Promise.all([
      getLeaveSettings(tenantId),
      prisma.user.findMany({ where: { tenantId }, select: { id: true, managerId: true, accountStatus: true } }),
    ]);
    const byId = new Map(users.map((u) => [u.id, u]));
    const active = (id: string | null | undefined): id is string => !!id && byId.get(id)?.accountStatus === "ACTIVE";
    if (byManager) send(await activeAdmins(tenantId), "/people/leave-admin", true);

    const above = new Set<string>();
    for (let next = byId.get(ownerId)?.managerId; next && next !== ownerId && !above.has(next); next = byId.get(next)?.managerId) above.add(next);
    send(settings.approvalRecipientIds.filter((id) => above.has(id) && active(id)), "/people/leave", true);

    const skipLevel = byManager ? byId.get(decidedById)?.managerId : null;
    if (settings.notifySkipLevel && active(skipLevel)) send([skipLevel], "/people/leave", false);
  });
}

/* ------------------------------------------------------------------ email */

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const range = (start: Date, end: Date) => (dayText(start) === dayText(end) ? dayText(start) : `${dayText(start)} to ${dayText(end)}`);

async function loadRows(job: LeaveEmailJob): Promise<Array<[string, string | null]> | null> {
  const where = { id: job.id, tenantId: job.tenantId };
  const user = { select: { name: true } };
  if (job.kind === "comp_off") {
    const c = await prisma.hrCompOff.findFirst({ where, include: { user } });
    if (!c) return null;
    const rows: Array<[string, string | null]> = [["Employee", c.user.name], ["Date worked", dayText(c.workedDate)]];
    return job.details
      ? [...rows, ["Hours", String(c.hoursWorked)], ["Comp-off days", String(c.days)], ["Use by", dayText(c.expiresAt)], ["Notes", c.notes], ["Decision note", c.decisionNote]]
      : rows;
  }
  if (job.kind === "overtime") {
    const o = await prisma.hrOvertime.findFirst({ where, include: { user, steps: { where: { decisionNote: { not: null } }, orderBy: { level: "desc" }, take: 1 } } });
    if (!o) return null;
    return [
      ["Employee", o.user.name], ["Date worked", dayText(o.workedDate)], ["Hours worked", String(o.totalHours)],
      ["Overtime hours", String(o.overtimeHours)], ["Hours from", o.hoursVerified ? "Attendance" : "The employee (not in attendance)"],
      ["Notes", o.notes], ["Decision note", o.steps[0]?.decisionNote ?? null],
    ];
  }
  const r = await prisma.hrLeaveRequest.findFirst({ where, include: { user, revocations: { orderBy: { createdAt: "desc" }, take: 1 } } });
  if (!r) return null;
  const rows: Array<[string, string | null]> = [["Employee", r.user.name], ["Dates", range(r.startDate, r.endDate)], ["Days", String(r.days)]];
  return job.details
    ? [...rows, ["Type", r.leaveType], ["Reason", r.reason], ["Decision note", r.decisionNote],
      ["Reason for taking back", r.revocations[0]?.reason ?? null], ["Take-back note", r.revocations[0]?.decisionNote ?? null]]
    : rows;
}

/** Runs in the notifications worker. */
export async function sendLeaveEmail(job: LeaveEmailJob): Promise<"sent" | "skipped"> {
  const [to, rows] = await Promise.all([
    prisma.user.findFirst({ where: { id: job.userId, tenantId: job.tenantId, accountStatus: "ACTIVE" }, select: { email: true, name: true } }),
    loadRows(job),
  ]);
  if (!to || !rows) return "skipped";
  const shown = rows.filter((row): row is [string, string] => !!row[1]);
  const footer = "Sign in to Neusaat Avenza to see more.";
  await EmailService.send({
    to: to.email,
    subject: job.title,
    text: `Hello ${to.name},\n\n${job.title}\n\n${shown.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${footer}`,
    html:
      `<p>Hello ${escapeHtml(to.name)},</p><p><b>${escapeHtml(job.title)}</b></p>` +
      `<table cellpadding="6">${shown.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${escapeHtml(v)}</td></tr>`).join("")}</table><p>${footer}</p>`,
  });
  return "sent";
}
