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
    // A repeat is expected every run, so it must not show up in the logs as a database error.
    const { vi } = await import("vitest");
    const logged: string[] = [];
    const spies = [vi.spyOn(console, "error").mockImplementation((...a) => { logged.push(a.join(" ")); }),
      vi.spyOn(console, "log").mockImplementation((...a) => { logged.push(a.join(" ")); }), // where Prisma prints prisma:error
      vi.spyOn(process.stderr, "write").mockImplementation((c: any) => { logged.push(String(c)); return true; }),
      vi.spyOn(process.stdout, "write").mockImplementation((c: any) => { logged.push(String(c)); return true; })];
    try {
      expect((await sendRenewalReminders(now, send)).filter((r) => r.slug.endsWith(stamp))).toHaveLength(0);
    } finally { spies.forEach((s) => s.mockRestore()); }
    expect(logged.join(" ")).not.toMatch(/prisma:error|Unique constraint/);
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

  // The company was never told when its date was extended or changed (2026-12-11).
  describe("telling the company when its paid-until date changes", () => {
    const changed = async (key: string) => {
      const { tellRenewalChanged } = await import("../services/platform/renewal-changed.js");
      return tellRenewalChanged;
    };
    const inboxOf = (key: string, role: string) =>
      prisma.notification.findMany({ where: { tenantId: ids[key]!, user: { email: `${key}-${role}-${stamp}@renew.test` }, type: "plan_renewed" } });

    it("emails and notifies the active admins when it is extended, and nobody else", async () => {
      const tell = await changed("month");
      const out: typeof mails = [];
      const r = await tell(ids.week!, day("2026-12-08"), day("2027-12-08"), (m) => { out.push(m); return Promise.resolve(); });
      expect(r).toEqual({ emailed: 1, notified: 1 });
      expect(out.map((m) => m.to)).toEqual([`week-owner-${stamp}@renew.test`]); // not the rep, not the locked admin
      expect(out[0]!.subject).toBe("Your Neusaat Avenza plan is renewed until 08 Dec 2027");
      expect(out[0]!.text).toContain("paid until 08 Dec 2027");
      expect(out[0]!.text).toContain(`Renew week ${stamp}`);
      expect(await inboxOf("week", "owner")).toHaveLength(1);
      expect(await inboxOf("week", "rep")).toHaveLength(0);
      // Never another company's people.
      expect(out.some((m) => m.to.startsWith("month-"))).toBe(false);
    });

    it("says what changed when the date is moved earlier or removed, and is silent when nothing changed", async () => {
      const tell = await changed("x");
      const out: typeof mails = [];
      const capture = (m: { to: string; subject: string; text: string }) => { out.push(m); return Promise.resolve(); };
      await tell(ids.month!, day("2026-12-31"), day("2026-12-20"), capture);
      expect(out[0]!.subject).toBe("Your Neusaat Avenza plan end date changed to 20 Dec 2026");
      expect(out[0]!.text).toContain("was 31 Dec 2026");
      await tell(ids.month!, day("2026-12-20"), null, capture);
      expect(out[1]!.subject).toBe("Your Neusaat Avenza plan no longer has an end date");
      expect(await tell(ids.month!, day("2026-12-20"), day("2026-12-20"), capture)).toEqual({ emailed: 0, notified: 0 });
      expect(out).toHaveLength(2);
      // A company the platform owner suspended on purpose is not told.
      expect(await tell(ids.held!, day("2026-12-04"), day("2027-01-04"), capture)).toEqual({ emailed: 0, notified: 0 });
    });

    it("is sent by the console's Extend action and by editing the company", async () => {
      const { EmailService } = await import("../services/email.service.js");
      const { vi } = await import("vitest");
      const send = vi.spyOn(EmailService, "send").mockResolvedValue();
      const { updateTenant } = await import("../services/platform/tenants.service.js");
      await setTenantStatus(ids.admin!, ids.lapsed!, "extend", { validUntil: day("2027-11-30") }, now);
      await expect.poll(() => send.mock.calls.filter(([m]) => m.to === `lapsed-owner-${stamp}@renew.test`).length, { timeout: 10_000 }).toBe(1);
      expect(send.mock.calls.find(([m]) => m.to === `lapsed-owner-${stamp}@renew.test`)![0].text).toContain("can sign in again");
      await updateTenant(ids.admin!, ids.today!, { validUntil: day("2027-03-31") });
      await expect.poll(() => send.mock.calls.filter(([m]) => m.to === `today-owner-${stamp}@renew.test`).length, { timeout: 10_000 }).toBe(1);
      // Editing something else does not email.
      await updateTenant(ids.admin!, ids.today!, { billingContact: "accounts@example.com" });
      await new Promise((r) => setTimeout(r, 500));
      expect(send.mock.calls.filter(([m]) => m.to === `today-owner-${stamp}@renew.test`)).toHaveLength(1);
      send.mockRestore();
    });
  });
});
