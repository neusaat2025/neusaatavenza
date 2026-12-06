/**
 * Reactivation approval.   /hr-reactivations   plan module hr_employees
 *
 * The approver may be anybody in the company, so deciding needs only a signed-in
 * user; the service lets the named approver (or the owner) through and nobody
 * else. The setting itself is the owner's, as with the account lock limit.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { appendNotification } from "./notifications.js";
import { queueReactivationEmail, tellReactivationDecided } from "../services/hr/reactivation-notify.service.js";
import {
  DecideReactivation, ReactivationQuery, SaveReactivationSettings,
  cancelReactivation, decideReactivation, getReactivationSettings, listReactivations, reactivationsForMe, saveReactivationSettings,
} from "../services/hr/reactivation.service.js";
import { actsForCompany } from "../services/hr/custom-roles.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

async function requireOwner(req: FastifyRequest, reply: FastifyReply) {
  if (actorOf(req).role !== "super_admin") return reply.code(403).send({ error: "Forbidden", message: "Only the company owner can change this." });
}

export const hrReactivationRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const signedIn = { preHandler: app.authenticate };
  const hrRead = { preHandler: [app.requirePermission("hr_employees", "read"), requireCompanyHr("hr_employees", "read")] };

  app.get("/settings", hrRead, async (req) => getReactivationSettings(actorOf(req).tenantId));
  app.put("/settings", { preHandler: [app.authenticate, requireOwner] }, async (req) => {
    const settings = await saveReactivationSettings(actorOf(req), parse(SaveReactivationSettings, req.body));
    await audit(req, "hr_reactivation_settings_updated", actorOf(req).tenantId, { enabled: settings.enabled, approverId: settings.approver?.id ?? null }, "hr_settings");
    return settings;
  });

  app.get("/", hrRead, async (req) => ({ items: await listReactivations(actorOf(req).tenantId, parse(ReactivationQuery, req.query)) }));
  app.get("/mine", signedIn, async (req) => ({ items: await reactivationsForMe(actorOf(req)) }));

  app.post("/:id/decision", signedIn, async (req) => {
    const input = parse(DecideReactivation, req.body);
    const request = await decideReactivation(actorOf(req), idOf(req), input);
    await audit(req, `employee_reactivation_${input.decision}`, request.user.id, { requestId: request.id });
    void appendNotification({
      tenantId: actorOf(req).tenantId, userId: request.requestedBy.id, category: "approval", type: "hr_reactivation",
      deepLink: `/people/employees/${request.user.id}`,
      title: input.decision === "approved" ? "Reactivation approved" : "Reactivation rejected",
      body: `${request.user.name}${input.decision === "approved" ? " is active again" : " stays as they were"}`,
    }).catch(() => {});
    tellReactivationDecided(actorOf(req).tenantId, request);
    queueReactivationEmail({ tenantId: actorOf(req).tenantId, requestId: request.id, kind: "decided" });
    return { request };
  });
  app.post("/:id/cancel", signedIn, async (req) => {
    const request = await cancelReactivation(actorOf(req), idOf(req), await actsForCompany(actorOf(req), "hr_employees", "write"));
    await audit(req, "employee_reactivation_cancelled", request.user.id, { requestId: request.id });
    return { request };
  });
};
