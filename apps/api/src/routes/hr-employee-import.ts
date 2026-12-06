/**
 * Bulk employee import.   POST /hr-employees/import   module hr_employees (write) plus company-wide HR
 *
 * `preview: true` checks every row and saves nothing. Without it, every row is
 * checked again and either all are saved or none. New people get the same
 * invitation email as one added by hand.
 */
import type { FastifyPluginAsync } from "fastify";
import { notificationsQueue } from "../queues.js";
import { ImportEmployees, importEmployees } from "../services/hr/employee-import.service.js";
import { actorOf, audit, handleError, parse, requireCompanyHr } from "./hr.js";

export const hrEmployeeImportRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const write = { preHandler: [app.requirePermission("hr_employees", "write"), requireCompanyHr("hr_employees", "write")] };

  app.post("/import", { ...write, bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const input = parse(ImportEmployees, req.body);
    const actor = actorOf(req);
    const result = await importEmployees(actor, input);
    if (!input.preview) {
      for (const c of result.created.filter((c) => c.invited)) {
        void notificationsQueue
          .add("invite_email", { kind: "invite_email", to: c.email, name: c.name, tenantId: actor.tenantId }, { removeOnComplete: true, removeOnFail: 100 })
          .catch(() => {});
      }
      await audit(req, "employees_imported", actor.tenantId, { created: result.created.length, newUsers: result.newUsers });
    }
    return { ...result, created: result.created.map(({ userId, name, invited }) => ({ userId, name, invited })) };
  });
};
