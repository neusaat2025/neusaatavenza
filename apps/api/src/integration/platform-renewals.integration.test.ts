/**
 * Plan renewals against a real PostgreSQL (2026-12-05): the last paid day,
 * the console's filters, and the daily reminders. Opt-in, disposable database
 * only, like the other integration suites.
 */
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("plan renewals (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";

  const { prisma } = await import("../db.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { getTenantEntitlements, invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
  const { listTenants, setTenantStatus } = await import("../services/platform/tenants.service.js");
  const { sendRenewalReminders } = await import("../services/platform/renewal-reminders.js");

  const stamp = Date.now().toString(36);
  // A fixed "now": 10:00 in India on 1 Dec 2026.
  const now = new Date("2026-12-01T10:00:00+05:30");
  const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
  const ids: Record<string, string> = {};
  const mails: Array<{ to: string; subject: string; text: string }> = [];
  const send = async (m: { to: string; subject: string; text: string }) => { mails.push(m); };
  let platformAdminEmail = "";

  async function company(key: string, validUntil: string | null, status: "active" | "trial" | "suspended" = "active") {
    const t = await prisma.tenant.create({
      data: { name: `Renew ${key} ${stamp}`, slug: `renew-${key}-${stamp}`, status, validUntil: validUntil ? day(validUntil) : null, planId: ids.plan },
    });
    ids[key] = t.id;
    await prisma.user.createMany({
      data: [
        { tenantId: t.id, email: `${key}-owner-${stamp}@renew.test`, name: "Owner", role: "super_admin", passwordHash: "x" },
        { tenantId: t.id, email: `${key}-rep-${stamp}@renew.test`, name: "Rep", role: "mr", passwordHash: "x" },
        { tenantId: t.id, email: `${key}-gone-${stamp}@renew.test`, name: "Gone", role: "admin", passwordHash: "x", accountStatus: "LOCKED" },
      ],
    });
    return t.id;
  }
  const mine = (key: string) => mails.filter((m) => m.to.startsWith(`${key}-`));
  const inbox = (key: string, role: "owner" | "rep") =>
    prisma.notification.findMany({ where: { tenantId: ids[key]!, user: { email: `${key}-${role}-${stamp}@renew.test` }, type: "plan_renewal" } });

  it("sets up companies at different points of their paid period", async () => {
    await seedCatalogue(prisma as never);
    ids.plan = (await prisma.plan.findUniqueOrThrow({ where: { key: "pro" } })).id;
    platformAdminEmail = `owner-${stamp}@platform.test`;
    ids.admin = (await prisma.platformAdmin.create({ data: { email: platformAdminEmail, name: "Platform", passwordHash: "x" } })).id;
    await company("month", "2026-12-31"); // 30 days left
    await company("week", "2026-12-08"); // 7 days left
    await company("soon", "2026-12-04"); // 3 days left
    await company("today", "2026-12-01"); // last paid day
    await company("lapsed", "2026-11-28"); // ended 3 days ago
    await company("far", "2027-06-30");
    await company("open", null);
    await company("held", "2026-12-04", "suspended");
  });

  it("keeps a company working through its whole last paid day", async () => {
    invalidateEntitlements();
    expect((await getTenantEntitlements(ids.today!, now))?.status).toBe("active");
    invalidateEntitlements();
    expect((await getTenantEntitlements(ids.today!, new Date("2026-12-01T23:59:00+05:30")))?.status).toBe("active");
    invalidateEntitlements();
    expect((await getTenantEntitlements(ids.today!, new Date("2026-12-02T00:01:00+05:30")))?.status).toBe("expired");
    invalidateEntitlements();
  });

  it("filters the console by effective status and lists renewals soonest first", async () => {
    const names = async (status: "active" | "expired" | "renewal_due") =>
      (await listTenants({ status, q: stamp, page: 1, pageSize: 50 }, now)).items.map((t) => t.slug.replace(`-${stamp}`, ""));
    // "lapsed" still has stored status active; it belongs under expired.
    expect(await names("expired")).toEqual(["renew-lapsed"]);
    expect(await names("active")).not.toContain("renew-lapsed");
    expect(await names("renewal_due")).toEqual(["renew-today", "renew-soon", "renew-week", "renew-month"]);
    const items = (await listTenants({ q: `renew-soon-${stamp}`, page: 1, pageSize: 5 }, now)).items;
    expect(items[0]).toMatchObject({ daysLeft: 3, status: "active" });
  });

  it("lets the platform owner extend to today, but not to a day already past", async () => {
    await expect(setTenantStatus(ids.admin!, ids.lapsed!, "extend", { validUntil: day("2026-11-30") }, now)).rejects.toMatchObject({ code: "BAD_DATE" });
    await expect(setTenantStatus(ids.admin!, ids.far!, "extend", { validUntil: day("2026-12-01") }, now)).resolves.toBeUndefined();
    await prisma.tenant.update({ where: { id: ids.far }, data: { validUntil: day("2027-06-30") } });
  });

  it("sends each company the reminder for its stage, to the right people", async () => {
    const sent = await sendRenewalReminders(now, send);
    const byKey = Object.fromEntries(sent.filter((r) => r.slug.endsWith(stamp)).map((r) => [r.slug.replace(/^renew-/, "").replace(`-${stamp}`, ""), r]));
    expect(Object.keys(byKey).sort()).toEqual(["lapsed", "month", "soon", "today", "week"]);
    expect(byKey.month).toMatchObject({ stage: "30", daysLeft: 30, emailed: 1 });
    expect(byKey.soon).toMatchObject({ stage: "3" });
    expect(byKey.lapsed).toMatchObject({ stage: "expired", daysLeft: -3 });

    // Admins: email and in-app. A locked admin gets nothing.
    expect(mine("month").map((m) => m.to)).toEqual([`month-owner-${stamp}@renew.test`]);
    expect(mine("month")[0]!.subject).toContain("ends in 30 days");
    expect(await inbox("month", "owner")).toHaveLength(1);
    // Everybody else hears only near the end.
    expect(await inbox("month", "rep")).toHaveLength(0);
    expect(await inbox("soon", "rep")).toHaveLength(1);
    expect(await inbox("today", "rep")).toHaveLength(1);
    // After it lapsed nobody can sign in: email only.
    expect(mine("lapsed")[0]!.subject).toContain("ended on 28 Nov 2026");
    expect(await inbox("lapsed", "owner")).toHaveLength(0);
    // Suspended on purpose, or nothing due: nothing.
    expect(mine("held")).toHaveLength(0);
    expect(mine("far")).toHaveLength(0);

    // The platform owner gets one summary.
    const digest = mails.filter((m) => m.to === platformAdminEmail);
    expect(digest).toHaveLength(1);
    expect(digest[0]!.text).toContain(`Renew lapsed ${stamp}`);
  });

  it("never sends the same stage twice, and starts again after a renewal", async () => {
    const before = mails.length;
    expect((await sendRenewalReminders(now, send)).filter((r) => r.slug.endsWith(stamp))).toHaveLength(0);
    expect(mails.length).toBe(before);

    // Two days later "week" has 5 days left: still stage "7", which was already sent.
    expect((await sendRenewalReminders(new Date("2026-12-03T10:00:00+05:30"), send)).map((r) => r.slug)).not.toContain(`renew-week-${stamp}`);

    // Renewed for a year: the old reminders do not block the new period's.
    await prisma.tenant.update({ where: { id: ids.month }, data: { validUntil: day("2026-12-31") } });
    await prisma.tenant.update({ where: { id: ids.soon }, data: { validUntil: day("2026-12-31") } });
    const again = (await sendRenewalReminders(new Date("2026-12-03T10:00:00+05:30"), send)).map((r) => r.slug);
    expect(again).toContain(`renew-soon-${stamp}`); // a new last paid day, stage 30
    expect(again).not.toContain(`renew-month-${stamp}`); // same last paid day, stage 30 already sent
  });
});
