import { z } from "zod";
import { prisma } from "../../db.js";

/**
 * What the offer, onboarding and exit forms choose from. Somebody with only one
 * of those HR roles may not see Employees or HR Setup, so the company's active
 * departments and a search of its active people (staff who sign in, not wage
 * workers) come with the module itself. Names and codes only.
 */
/** `employed`: everybody still employed, whatever their sign-in (the exit form). Otherwise those who can sign in now (buddies, interviewers). */
export const OptionsQuery = z.object({ q: z.string().trim().max(100).optional(), employed: z.enum(["true", "false"]).optional() });

export async function lifecycleOptions(tenantId: string, q?: string, employed = false) {
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const [departments, people] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { tenantId, isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.user.findMany({
      where: {
        tenantId, ...(employed ? {} : { accountStatus: "ACTIVE" }), employeeProfile: { is: { status: { in: ["active", "on_leave"] }, employmentType: { not: "wage" } } },
        ...(contains ? { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } : {}),
      },
      select: { id: true, name: true, designation: true, employeeProfile: { select: { employeeCode: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }], take: 20,
    }),
  ]);
  return {
    departments,
    people: people.map((p) => ({ id: p.id, name: p.name, designation: p.designation, employeeCode: p.employeeProfile?.employeeCode ?? null })),
  };
}
