import type { PrismaClient, User } from "@prisma/client";
import { addStandardComponents, listComponents, setEmployeeCtc } from "../hr/payroll/ctc.service.js";
import { changeStatuses, generateAll } from "../hr/payroll/payroll.service.js";

/**
 * Salaries and last month's payroll for the demo company, made through the
 * real payroll services as an HR admin would, so every number is computed
 * exactly as for a customer. Last month ends paid, so payslips show.
 */
export async function seedDemoPayroll(prisma: PrismaClient, tenantId: string, owner: User, monthlyGross: Array<[User, number]>, today: string) {
  const actor = { sub: owner.id, tenantId, role: "super_admin" as const };
  await addStandardComponents(tenantId);
  const components = await listComponents(tenantId, true) as Array<{ id: string; code: string | null }>;
  const id = (code: string) => components.find((c) => c.code === code)?.id;
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const effectiveFrom = first.toISOString().slice(0, 10);

  for (const [user, gross] of monthlyGross) {
    const basic = Math.round(gross * 0.5);
    const hra = Math.round(basic * 0.4);
    const conveyance = 1600;
    const special = Math.max(0, gross - basic - hra - conveyance);
    const lines: Array<[string, number]> = [["BASIC", basic], ["HRA", hra], ["CONVEYANCE", conveyance], ["SPECIAL", special], ["PTAX", 200]];
    await setEmployeeCtc(actor, user.id, {
      effectiveFrom,
      components: lines.filter(([code]) => id(code)).map(([code, amount]) => ({ componentId: id(code)!, amount })),
    });
  }

  const month = first.getUTCMonth() + 1, year = first.getUTCFullYear();
  let result = await generateAll(actor, { month, year }, 120_000);
  while (result.next) result = await generateAll(actor, { month, year, after: result.next }, 120_000);
  for (const [fromStatus, status] of [["generated", "reviewed"], ["reviewed", "processed"], ["processed", "paid"]] as const) {
    await changeStatuses(actor, { status, fromStatus, month, year });
  }
  const paid = await prisma.hrPayroll.count({ where: { tenantId, month, year, status: "paid" } });
  return { month, year, paid, problems: result.errors.map((e) => `${e.name}: ${e.message}`) };
}
