import { prisma } from "../../db.js";
import { EmailService } from "../email.service.js";
import { appendNotification } from "../../routes/notifications.js";
import { STAGE_AUDIENCE, daysLeft, lastPaidDay, reminderStage, showDay, whenText, zoneOf, type ReminderStage } from "./renewal.js";

/**
 * The daily plan-renewal reminders (rules in renewal.ts).
 *
 * For each company with a last paid day, it works out today's stage in the
 * company's own time zone. A stage is sent once per paid period: the notice row
 * is written first, and a second run (or a second worker) that hits the unique
 * key sends nothing. Extending the date starts a new set of reminders.
 *
 * Suspended companies are skipped: the platform owner stopped them on purpose.
 * Finally the platform owner gets one email listing what went out today.
 */

export interface SentReminder {
  tenantId: string; name: string; slug: string; plan: string | null; stage: ReminderStage;
  daysLeft: number; lastPaidDay: string; emailed: number; notified: number; billingContact: string | null;
}

type Send = (opts: { to: string; subject: string; text: string }) => Promise<void>;

/** Who to contact to renew, from the deployment's settings. */
const renewContact = () => process.env.BILLING_CONTACT_EMAIL?.trim() || "your Neusaat Avenza account manager";

export async function sendRenewalReminders(now = new Date(), send: Send = (o) => EmailService.send(o)): Promise<SentReminder[]> {
  const companies = await prisma.tenant.findMany({
    where: { validUntil: { not: null }, status: { in: ["active", "trial", "expired"] } },
    select: { id: true, name: true, slug: true, status: true, validUntil: true, settings: true, billingContact: true, plan: { select: { name: true } } },
    orderBy: { validUntil: "asc" },
  });

  const sent: SentReminder[] = [];
  for (const company of companies) {
    const validUntil = company.validUntil!;
    const left = daysLeft(validUntil, now, zoneOf(company.settings));
    // Marked expired by hand before its date: treat as lapsed.
    const stage = company.status === "expired" && left >= 0 ? "expired" : reminderStage(left);
    // Long-lapsed companies were dealt with already; a first run must not mail them.
    if (!stage || left < -60) continue;
    try {
      const result = await remind(company, validUntil, stage, left, now, send);
      if (result) sent.push(result);
    } catch (err) {
      // One company's failure never stops the others.
      console.warn(`[renewal] reminder for ${company.slug} failed:`, (err as Error).message);
    }
  }

  if (sent.length) await tellPlatformOwner(sent, send).catch((err) => console.warn("[renewal] digest failed:", (err as Error).message));
  return sent;
}

async function remind(
  company: { id: string; name: string; slug: string; billingContact: string | null; plan: { name: string } | null },
  validUntil: Date, stage: ReminderStage, left: number, now: Date, send: Send,
): Promise<SentReminder | null> {
  // A repeat is the normal case on every run after the first, so it is skipped rather than
  // raised: a failed insert would show up in the logs as a database error each time.
  const claimed = await prisma.tenantRenewalNotice.createMany({ data: [{ tenantId: company.id, validUntil, stage }], skipDuplicates: true });
  if (!claimed.count) return null; // already sent
  const noticeId = (await prisma.tenantRenewalNotice.findUniqueOrThrow({
    where: { tenantId_validUntil_stage: { tenantId: company.id, validUntil, stage } }, select: { id: true } })).id;

  const audience = STAGE_AUDIENCE[stage];
  const lapsed = left < 0;
  const day = showDay(validUntil);
  const plan = company.plan?.name ?? "Neusaat Avenza";
  const people = await prisma.user.findMany({
    where: { tenantId: company.id, accountStatus: "ACTIVE" },
    select: { id: true, name: true, email: true, role: true },
  });
  const admins = people.filter((p) => p.role === "admin" || p.role === "super_admin");
  const others = people.filter((p) => p.role !== "admin" && p.role !== "super_admin");
  const key = `renewal:${company.id}:${lastPaidDay(validUntil)}:${stage}`;

  let notified = 0;
  let emailed = 0;
  const notify = async (userId: string, title: string, body: string, severity: string) => {
    await appendNotification({
      tenantId: company.id, userId, title, body, category: "general", type: "plan_renewal", severity,
      deepLink: "/settings/plan", dedupeKey: `${key}:${userId}`, pushRequired: severity !== "info",
    });
    notified += 1;
  };
  const severity = left <= 3 ? "critical" : left <= 7 ? "warning" : "info";

  if (audience.adminInApp) {
    for (const a of admins) {
      await notify(a.id, `Plan ends ${whenText(left)}`, `${plan} for ${company.name} is paid until ${day}. Renew it so nobody loses access.`, severity);
    }
  }
  if (audience.users) {
    for (const u of others) {
      await notify(u.id, `Access ends ${whenText(left)}`, `${company.name}'s Neusaat Avenza plan is paid until ${day}. Your administrator is renewing it; tell them if anything is unclear.`, "warning");
    }
  }
  if (audience.adminEmail) {
    for (const a of admins) {
      const subject = lapsed ? `Your Neusaat Avenza plan ended on ${day}` : `Your Neusaat Avenza plan ends ${whenText(left)} (${day})`;
      const text = lapsed
        ? `Hi ${a.name},\n\n${plan} for ${company.name} was paid until ${day}. Since then nobody in ${company.name} can sign in to the web or mobile app. Your data is kept safely.\n\nTo renew and switch everyone back on, contact ${renewContact()}.\n`
        : `Hi ${a.name},\n\n${plan} for ${company.name} is paid until ${day}, which is ${whenText(left)}. After that, nobody in ${company.name} can sign in to the web or mobile app until it is renewed. Your data is kept.\n\nTo renew, contact ${renewContact()}. You can see your plan under Settings > My plan.\n`;
      try {
        await send({ to: a.email, subject, text });
        emailed += 1;
      } catch (err) {
        console.warn(`[renewal] email to an admin of ${company.slug} failed:`, (err as Error).message);
      }
    }
  }
  await prisma.tenantRenewalNotice.update({ where: { id: noticeId }, data: { emailed, notified } });
  return {
    tenantId: company.id, name: company.name, slug: company.slug, plan: company.plan?.name ?? null, stage,
    daysLeft: left, lastPaidDay: lastPaidDay(validUntil), emailed, notified, billingContact: company.billingContact,
  };
}

async function tellPlatformOwner(sent: SentReminder[], send: Send) {
  const owners = await prisma.platformAdmin.findMany({ where: { isActive: true }, select: { email: true } });
  if (!owners.length) return;
  const line = (r: SentReminder) =>
    `- ${r.name} (${r.slug}), ${r.plan ?? "no plan"}: ${r.daysLeft < 0 ? `ended ${-r.daysLeft} day(s) ago` : `ends ${whenText(r.daysLeft)}`}, last paid day ${r.lastPaidDay}.` +
    ` ${r.emailed} admin email(s).${r.billingContact ? ` Billing contact: ${r.billingContact}.` : ""}`;
  const lapsed = sent.filter((r) => r.daysLeft < 0);
  const due = sent.filter((r) => r.daysLeft >= 0);
  const text = [
    `Plan renewal reminders sent today: ${sent.length}.`,
    ...(due.length ? ["", "Renewal due:", ...due.map(line)] : []),
    ...(lapsed.length ? ["", "Ended, not renewed:", ...lapsed.map(line)] : []),
    "",
    "Extend a company on its page in the platform console (Actions > Extend).",
    "",
  ].join("\n");
  for (const o of owners) await send({ to: o.email, subject: `Renewals: ${due.length} due, ${lapsed.length} ended`, text });
}
