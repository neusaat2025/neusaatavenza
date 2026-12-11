import { prisma } from "../../db.js";
import { appendNotification } from "../../routes/notifications.js";
import { EmailService } from "../email.service.js";
import { hasLapsed, lastPaidDay, showDay, zoneOf } from "./renewal.js";

/**
 * Tells a company's active admins when the platform owner changes its last paid
 * day (2026-12-11): renewed (later), moved earlier, or no end date any more.
 * By email and in the app. Called after the change is saved, from the console's
 * Extend action and from editing the company; never awaited by the request.
 *
 * Nobody else in the company is told, and nothing is sent when the date did not
 * change, or when the company is suspended (stopped on purpose, as the daily
 * reminders also skip it).
 */

type Send = (opts: { to: string; subject: string; text: string }) => Promise<void>;

export async function tellRenewalChanged(
  tenantId: string, before: Date | null, after: Date | null,
  send: Send = (o) => EmailService.send(o), now = new Date(),
): Promise<{ emailed: number; notified: number }> {
  const none = { emailed: 0, notified: 0 };
  if ((before?.getTime() ?? null) === (after?.getTime() ?? null)) return none;
  const company = await prisma.tenant.findUnique({
    where: { id: tenantId }, select: { name: true, status: true, settings: true, plan: { select: { name: true } } },
  });
  if (!company || company.status === "suspended") return none;

  const plan = company.plan?.name ?? "Neusaat Avenza";
  const wasLapsed = hasLapsed(before, now, zoneOf(company.settings));
  let subject: string, title: string, body: string;
  if (!after) {
    subject = "Your Neusaat Avenza plan no longer has an end date";
    title = "Plan has no end date";
    body = `${plan} for ${company.name} no longer has an end date.`;
  } else if (!before || after > before) {
    subject = `Your Neusaat Avenza plan is renewed until ${showDay(after)}`;
    title = "Plan renewed";
    body = `${plan} for ${company.name} is now paid until ${showDay(after)}.` +
      (wasLapsed ? " Everyone in the company can sign in again on the web and mobile app." : " Everyone can keep using the web and mobile app.");
  } else {
    subject = `Your Neusaat Avenza plan end date changed to ${showDay(after)}`;
    title = "Plan end date changed";
    body = `${plan} for ${company.name} is now paid until ${showDay(after)} (was ${showDay(before)}). After that day nobody in the company can sign in until it is renewed.`;
  }

  const admins = await prisma.user.findMany({
    where: { tenantId, accountStatus: "ACTIVE", role: { in: ["admin", "super_admin"] } },
    select: { id: true, name: true, email: true }, orderBy: { createdAt: "asc" },
  });
  const key = `renewal-changed:${tenantId}:${after ? lastPaidDay(after) : "none"}`;
  let emailed = 0, notified = 0;
  for (const a of admins) {
    try {
      await appendNotification({
        tenantId, userId: a.id, title, body, category: "general", type: "plan_renewed", severity: "info",
        deepLink: "/settings/plan", dedupeKey: `${key}:${a.id}`,
      });
      notified += 1;
    } catch (err) {
      console.warn("[renewal] in-app message about a changed date failed:", (err as Error).message);
    }
    try {
      await send({ to: a.email, subject, text: `Hi ${a.name},\n\n${body}\n\nYou can see your plan under Settings > My plan.\n` });
      emailed += 1;
    } catch (err) {
      console.warn("[renewal] email about a changed date failed:", (err as Error).message);
    }
  }
  return { emailed, notified };
}
