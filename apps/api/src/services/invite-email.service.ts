import { prisma } from "../db.js";
import { EmailService } from "./email.service.js";
import { inviteLink } from "../lib/reset-token.js";

export interface InviteEmailJob {
  to: string;
  name?: string;
  tenantId?: string;
}

/**
 * Email an invited person a link to choose their first password.
 *
 * The job payload may still carry a `tempPassword` from older producers; it is
 * ignored on purpose, so a plaintext password is never emailed. The link is a
 * 7-day signed token handled by `/auth/reset-password`.
 */
export async function sendInviteEmail(job: InviteEmailJob): Promise<"sent" | "skipped"> {
  const user = await prisma.user.findUnique({
    where: { email: job.to },
    select: { id: true, name: true, tenant: { select: { name: true } } },
  });
  if (!user) return "skipped";
  const org = user.tenant?.name ?? "your organisation";
  const link = inviteLink(user.id);
  const name = job.name || user.name;
  await EmailService.send({
    to: job.to,
    subject: `Your Neusaat Avenza account for ${org}`,
    text:
      `Hello ${name},\n\n` +
      `An account has been created for you on Neusaat Avenza for ${org}.\n` +
      `Choose your password using this link (valid for 7 days):\n\n${link}\n\n` +
      `If you were not expecting this, you can ignore this email.`,
    html:
      `<p>Hello ${escapeHtml(name)},</p>` +
      `<p>An account has been created for you on <b>Neusaat Avenza</b> for ${escapeHtml(org)}.</p>` +
      `<p><a href="${link}">Choose your password</a> (link valid for 7 days).</p>` +
      `<p>If you were not expecting this, you can ignore this email.</p>`,
  });
  return "sent";
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
