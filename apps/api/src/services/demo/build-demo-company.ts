import type { Prisma, PrismaClient, User } from "@prisma/client";
import bcrypt from "bcryptjs";
import { deleteCompanyRows, purgeCompanyFiles } from "../platform/company-delete.service.js";
import { seedDemoSfa } from "./demo-sfa.js";
import { istToday, seedDemoHr } from "./demo-hr.js";
import { seedDemoField } from "./demo-field.js";
import { seedDemoPayroll } from "./demo-payroll.js";
import { seedDemoExpensePay } from "./demo-expense-pay.js";
import { addDemoAgent, seedDemoIncentivePay } from "./demo-incentive-pay.js";

/**
 * The demo company prospects are given (owner's decision, 2026-12-07): one
 * shared company on the Enterprise plan with fixed logins, rebuilt from
 * scratch every night (workers/demo-reset.worker.ts) so whatever visitors
 * change is undone. Only a company marked `settings.demo = true` with this
 * slug is ever deleted here.
 */
export const DEMO_SLUG = "demo";
export const DEMO_DOMAIN = "demo.avenza.test";
const mail = (local: string) => `${local}@${DEMO_DOMAIN}`;

/** Who signs in to the demo, and as what. Shown in the platform console. */
export const DEMO_LOGINS = [
  { email: mail("owner"), name: "Lakshmi Iyer", as: "Company owner (all modules)" },
  { email: mail("hr"), name: "Kavya Raman", as: "HR admin" },
  { email: mail("manager"), name: "Suresh Menon", as: "Area manager" },
  { email: mail("rep"), name: "Ravi Kumar", as: "Field rep" },
  { email: mail("priya"), name: "Priya Nair", as: "Field rep" },
  { email: mail("amit"), name: "Amit Singh", as: "Field rep on commission (minimum wage top-up)" },
  { email: mail("farhan"), name: "Farhan Qureshi", as: "Commission agent (paid outside payroll, TDS)" },
  { email: mail("staff"), name: "Anand Pillai", as: "Office staff (self-service)" },
] as const;

/** The nightly rebuild runs only where the server's .env says DEMO_COMPANY=1 (production), never locally by accident. */
export const demoCompanyEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DEMO_COMPANY?.trim() === "1";

export function demoPassword(): string {
  const password = process.env.DEMO_PASSWORD?.trim() ?? "";
  if (password.length < 8) throw new Error("Set DEMO_PASSWORD (at least 8 characters) to build the demo company.");
  return password;
}

export async function findDemoCompany(prisma: PrismaClient) {
  const tenant = await prisma.tenant.findUnique({ where: { slug: DEMO_SLUG }, select: { id: true, name: true, settings: true } });
  if (!tenant) return null;
  if ((tenant.settings as { demo?: boolean } | null)?.demo !== true) {
    throw new Error(`The company with code "${DEMO_SLUG}" is not the demo company; refusing to touch it.`);
  }
  return tenant;
}

export async function buildDemoCompany(prisma: PrismaClient, password: string, log: (m: string) => void = console.log) {
  if (await prisma.tenant.findUnique({ where: { slug: DEMO_SLUG }, select: { id: true } })) {
    throw new Error(`A company with code "${DEMO_SLUG}" already exists; reset it instead.`);
  }
  const plan = await prisma.plan.findUnique({ where: { key: "enterprise" } });
  if (!plan) throw new Error("The Enterprise plan is missing; run the plan catalogue seed first.");
  const today = istToday();
  const validUntil = new Date(`${Number(today.slice(0, 4)) + 10}-12-31T00:00:00Z`);

  const tenant = await prisma.tenant.create({
    data: {
      name: "Demo Pharma", slug: DEMO_SLUG, status: "active", planId: plan.id, planStartsAt: new Date(),
      minBillableUsers: 1, maxUsers: null, freeWarehouseUsers: 0, maxWageWorkers: 5, ratePerUser: null, validUntil,
      settings: { codePrefix: "DEMO", demo: true, timezone: "Asia/Kolkata", features: { managerEffectiveHeadquarterScope: true } } as Prisma.InputJsonValue,
    },
  });
  await prisma.tenantSubscription.create({ data: { tenantId: tenant.id, planId: plan.id, minBillableUsers: 1, maxUsers: null, ratePerUser: null, validFrom: new Date(), validUntil, note: "Demo company" } });

  const hash = await bcrypt.hash(password, 10);
  const person = (email: string, name: string, role: "super_admin" | "admin" | "employee", designation: string) =>
    prisma.user.create({ data: { tenantId: tenant.id, email, name, role, designation, passwordHash: hash } });
  const owner = await person(mail("owner"), "Lakshmi Iyer", "super_admin", "Managing Director");
  const hr = await person(mail("hr"), "Kavya Raman", "admin", "HR Manager");
  const anand = await person(mail("staff"), "Anand Pillai", "employee", "Sales Coordinator");
  const meena = await person(mail("meena"), "Meena Das", "employee", "Accounts Executive");

  log("[demo] field sales…");
  await seedDemoSfa(prisma, tenant.id, {
    password,
    manager: { email: mail("manager"), name: "Suresh Menon" },
    reps: [{ email: mail("rep"), name: "Ravi Kumar" }, { email: mail("priya"), name: "Priya Nair" }, { email: mail("amit"), name: "Amit Singh" }],
  }, () => {});
  const byEmail = (local: string) => prisma.user.findUniqueOrThrow({ where: { email: mail(local) } });
  const manager = await byEmail("manager");
  const reps: User[] = [await byEmail("rep"), await byEmail("priya"), await byEmail("amit")];
  for (const u of [anand, meena]) await prisma.user.update({ where: { id: u.id }, data: { managerId: manager.id } });

  log("[demo] people and attendance…");
  const hrResult = await seedDemoHr(prisma, tenant.id, { owner, hr, manager, reps, staff: [anand, meena] }, today);
  // Amit is paid mostly on commission, with the state minimum wage as his floor.
  await prisma.employeeProfile.update({ where: { userId: reps[2]!.id }, data: { payBasis: "commission", minimumMonthlyWage: 12000 } });
  const farhan = await addDemoAgent(prisma, tenant.id, { manager, amit: reps[2]!, hash, email: mail("farhan") });
  log("[demo] field days…");
  const field = await seedDemoField(prisma, tenant.id, { owner, manager, reps }, today);
  log("[demo] payroll…");
  const payroll = await seedDemoPayroll(prisma, tenant.id, owner, [
    [owner, 150000], [hr, 60000], [manager, 75000], [reps[0]!, 35000], [reps[1]!, 32000], [reps[2]!, 9000], [anand, 28000], [meena, 18000], // Meena is under the ESI limit, so the ESI register has an entry
  ], today);
  for (const p of payroll.problems) log(`[demo] payroll note: ${p}`);
  log("[demo] travel and expenses in payroll…");
  const expensePay = await seedDemoExpensePay(prisma, tenant.id, { owner, manager, reps }, today);
  log("[demo] incentives, commission and agent payouts…");
  const incentivePay = await seedDemoIncentivePay(prisma, tenant.id, { owner, manager, ravi: reps[0]!, priya: reps[1]!, amit: reps[2]!, agent: farhan }, today);
  log(`[demo] ready: ${tenant.name} (${tenant.id}), ${hrResult.employees} people, ${field.fieldDays} field days, ${payroll.paid} payslips paid for ${payroll.month}/${payroll.year}`);
  return { tenantId: tenant.id, payroll, field, hr: hrResult, expensePay, incentivePay };
}

/** Deletes the demo company completely (rows and files) and builds it again. */
export async function resetDemoCompany(prisma: PrismaClient, password: string, log: (m: string) => void = console.log) {
  const existing = await findDemoCompany(prisma);
  if (existing) {
    const people = await prisma.user.findMany({ where: { tenantId: existing.id }, select: { id: true } });
    await prisma.$transaction((tx) => deleteCompanyRows(tx, existing.id), { timeout: 10 * 60_000, maxWait: 30_000 });
    const { leftovers } = await purgeCompanyFiles(existing.id, people.map((p) => p.id));
    if (leftovers.length) log(`[demo] files not removed: ${leftovers.join(", ")}`);
    log(`[demo] removed the old demo company (${existing.id})`);
  }
  return buildDemoCompany(prisma, password, log);
}
