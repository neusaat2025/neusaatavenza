/**
 * Reporting lines (HRMS org chart).   GET /hr-self/org-chart   module hr_self
 *
 * Open to everybody with an employee self-service login, as in HRMS. Only what
 * a company directory shows: name, designation, department, code and who they
 * report to. Nothing personal, and only people working now (active or on leave).
 */
import type { FastifyPluginAsync } from "fastify";
import { prisma } from "../db.js";
import { actorOf, handleError } from "./hr.js";

export const hrOrgChartRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.get("/org-chart", { preHandler: app.requirePermission("hr_self", "read") }, async (req) => {
    const { tenantId, sub } = actorOf(req);
    const rows = await prisma.user.findMany({
      // Employment status, not login: a person locked out for a review still works here.
      where: { tenantId, employeeProfile: { is: { status: { in: ["active", "on_leave"] } } } },
      select: {
        id: true, name: true, email: true, designation: true, managerId: true,
        employeeProfile: { select: { employeeCode: true, status: true, department: { select: { id: true, name: true } } } },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 5000,
    });
    const present = new Set(rows.map((r) => r.id));
    return {
      me: present.has(sub) ? sub : null,
      people: rows.map(({ employeeProfile: p, managerId, ...u }) => ({
        ...u, employeeCode: p!.employeeCode, onLeave: p!.status === "on_leave", department: p!.department,
        // A manager who is not on the chart (no employee record, or gone) leaves the person at the top.
        managerId: managerId && present.has(managerId) ? managerId : null,
      })),
    };
  });
};
