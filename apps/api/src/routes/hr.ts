/**
 * Native HRMS, first part: employee records, organisation masters, own profile.
 *
 *   /hr-employees   directory and records     module hr_employees
 *   /hr-setup       organisation masters      module hr_setup
 *   /hr-self        the signed-in person only module hr_self
 *
 * Three prefixes, because the plan gate and the employee boundary both work on
 * the first part of the path.
 *
 * Changing records and seeing personal details need a company admin as well as
 * the module permission. The permission grid is per role, so granting managers
 * "full" there must not let each of them edit every employee in the company.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { z, type ZodTypeAny } from "zod";
import { enqueueAudit, notificationsQueue } from "../queues.js";
import { appendNotification } from "./notifications.js";
import { isTenantAdmin, type AuthContext } from "../lib/access-control.js";
import { actsForCompany, type GrantableModule, type Level } from "../services/hr/custom-roles.js";
import { PiiKeyMissingError } from "../lib/pii.js";
import { SeatLimitError, isModuleEnabled } from "../services/entitlements/entitlements.service.js";
import {
  ChangeEmail, ChangeStatus, CreateEmployee, CreateWageWorker, DeleteEmployee, HrError, ListQuery, RestoreSignIn, UpdateEmployee, UpdateOwnContact,
  changeEmployeeEmail, changeEmployeeStatus, createEmployee, deleteEmployee, createWageWorker, getEmployee, getOwnRecord, listCandidates, listEmployees,
  listManagers, restoreSignIn, revealSecrets, updateEmployee, updateOwnContact,
} from "../services/hr/employees.service.js";
import { lookupIfsc } from "../services/hr/ifsc.js";
import { MASTERS, createMaster, deleteMaster, isMasterKind, listMaster, updateMaster, type MasterKind } from "../services/hr/masters.service.js";
import { queueReactivationEmail } from "../services/hr/reactivation-notify.service.js";

export const actorOf = (req: FastifyRequest) => req.user as AuthContext;
export const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;

export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join(".");
  throw new HrError(400, "INVALID_INPUT", field ? `${field}: ${issue!.message}` : (issue?.message ?? "Invalid input."), { field });
}

export function handleError(err: unknown, _req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof HrError) {
    return reply.code(err.statusCode).send({ error: err.code, code: err.code, message: err.message, ...err.details });
  }
  if (err instanceof PiiKeyMissingError) {
    return reply.code(503).send({ error: err.code, code: err.code, message: err.message });
  }
  if (err instanceof SeatLimitError) {
    return reply.code(409).send({
      error: "SEAT_LIMIT_REACHED", code: "SEAT_LIMIT_REACHED", maxUsers: err.maxUsers, used: err.used,
      message: `Your plan allows ${err.maxUsers} users and ${err.used} are in use. Ask the platform administrator to add seats.`,
    });
  }
  // Two people saved the same email or code at the same moment.
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    return reply.code(409).send({ error: "DUPLICATE", code: "DUPLICATE", message: "That email or employee code was just used. Please try again." });
  }
  throw err;
}

export function audit(req: FastifyRequest, action: string, entityId: string, diff?: Record<string, unknown>, entityType = "employee") {
  const { tenantId, sub } = actorOf(req);
  return enqueueAudit({ tenantId, userId: sub, action, entityType, entityId, diff, ip: req.ip });
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (!isTenantAdmin(actorOf(req))) {
    return reply.code(403).send({ error: "Forbidden", message: "Only a company admin can do this." });
  }
}

/**
 * Company-wide HR work: a company admin, or somebody given this module by a
 * custom HR role. The role grid alone is not enough, because it is per role
 * and would hand every manager the whole company.
 */
export const requireCompanyHr = (module: GrantableModule, level: Level) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!(await actsForCompany(actorOf(req), module, level))) {
    return reply.code(403).send({ error: "Forbidden", message: "Only a company admin, or someone with an HR role for this, can do this." });
  }
};

export const hrEmployeeRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_employees", "read") };
  const adminRead = { preHandler: [app.requirePermission("hr_employees", "read"), requireCompanyHr("hr_employees", "read")] };
  const write = { preHandler: [app.requirePermission("hr_employees", "write"), requireCompanyHr("hr_employees", "write")] };
  const full = { preHandler: [app.requirePermission("hr_employees", "full"), requireCompanyHr("hr_employees", "full")] };

  app.get("/", read, async (req) => listEmployees(actorOf(req), parse(ListQuery, req.query)));
  app.get("/candidates", adminRead, async (req) => ({ items: await listCandidates(actorOf(req).tenantId) }));
  app.get("/managers", adminRead, async (req) => ({ items: await listManagers(actorOf(req).tenantId) }));
  app.get("/:id", read, async (req) => getEmployee(actorOf(req), idOf(req)));
  // Bank and branch from an IFSC, for the bank fields of the record.
  app.get("/ifsc/:code", write, async (req) => lookupIfsc((req.params as { code: string }).code));

  app.post("/", write, async (req, reply) => {
    const actor = actorOf(req);
    const created = await createEmployee(actor, parse(CreateEmployee, req.body));
    if (created.invited) {
      void notificationsQueue
        .add("invite_email", { kind: "invite_email", to: created.email, name: created.name, tenantId: actor.tenantId }, { removeOnComplete: true, removeOnFail: 100 })
        .catch(() => {});
    }
    await audit(req, "employee_created", created.userId, { existingUser: !created.invited });
    return reply.code(201).send(await getEmployee(actor, created.userId));
  });

  // A wage worker: no email, no sign-in, not a paid seat. Counted against the wage-worker limit.
  app.post("/wage-workers", write, async (req, reply) => {
    const actor = actorOf(req);
    // Wage workers are paid only through the wage register, which comes with Enterprise.
    if (!(await isModuleEnabled(actor.tenantId, "hr_wage_register"))) {
      throw new HrError(403, "FEATURE_NOT_ENABLED", "Wage workers come with the wage register, which is not in your plan.");
    }
    const created = await createWageWorker(actor, parse(CreateWageWorker, req.body));
    await audit(req, "wage_worker_created", created.userId, { employeeCode: created.employeeCode });
    return reply.code(201).send(await getEmployee(actor, created.userId));
  });

  app.patch("/:id", write, async (req) => {
    const body = parse(UpdateEmployee, req.body);
    const fields = await updateEmployee(actorOf(req), idOf(req), body);
    // Pay basis decides how payroll treats them, so its new value is kept for the history.
    await audit(req, "employee_updated", idOf(req), { fields, ...(body.payBasis ? { payBasis: body.payBasis } : {}), ...(body.minimumMonthlyWage !== undefined ? { minimumMonthlyWage: body.minimumMonthlyWage } : {}), ...(body.payBasisReason ? { payBasisReason: body.payBasisReason } : {}) });
    return getEmployee(actorOf(req), idOf(req));
  });

  app.post("/:id/status", full, async (req, reply) => {
    const body = parse(ChangeStatus, req.body);
    const result = await changeEmployeeStatus(actorOf(req), idOf(req), body);
    if (result.approvalRequired) {
      const { requestId, approverId, employeeName } = result;
      await audit(req, "employee_reactivation_requested", idOf(req), { requestId, approverId });
      void appendNotification({
        tenantId: actorOf(req).tenantId, userId: approverId, category: "approval", type: "hr_reactivation", deepLink: "/people/me#approvals",
        title: "Reactivation to approve", body: `${employeeName} is waiting to be made active again`,
      }).catch(() => {});
      queueReactivationEmail({ tenantId: actorOf(req).tenantId, requestId, kind: "requested" });
      return reply.code(202).send({ approvalRequired: true, requestId });
    }
    const { waitingLeave, approvalRequired: _approval, ...change } = result;
    // Waiting leave follows the reporting line by itself; this only says so.
    if (waitingLeave > 0 && change.newManagerId) {
      void appendNotification({
        tenantId: actorOf(req).tenantId, userId: change.newManagerId, category: "approval", type: "leave", deepLink: "/people/leave",
        title: "Leave requests moved to you", body: `${waitingLeave} waiting from your new team members`,
      }).catch(() => {});
    }
    await audit(req, "employee_status_changed", idOf(req), { ...change, reason: body.reason });
    return { change, ...(await getEmployee(actorOf(req), idOf(req))) };
  });

  // Correcting a mistyped sign-in email. An invite goes to the new address.
  app.post("/:id/email", full, async (req) => {
    const actor = actorOf(req);
    const body = parse(ChangeEmail, req.body);
    const changed = await changeEmployeeEmail(actor, idOf(req), body);
    void notificationsQueue
      .add("invite_email", { kind: "invite_email", to: changed.email, name: changed.name, tenantId: actor.tenantId }, { removeOnComplete: true, removeOnFail: 100 })
      .catch(() => {});
    await audit(req, "employee_email_changed", idOf(req), { reason: body.reason });
    return getEmployee(actor, idOf(req));
  });

  // A record added by mistake, while nothing is recorded for the person yet.
  app.post("/:id/delete", full, async (req) => {
    const body = parse(DeleteEmployee, req.body);
    const removed = await deleteEmployee(actorOf(req), idOf(req), body);
    await audit(req, "employee_deleted", idOf(req), { name: removed.name, reason: body.reason });
    return { deleted: true };
  });

  // For a record that is active while its sign-in is off (see restoreSignIn).
  app.post("/:id/restore-sign-in", full, async (req) => {
    const body = parse(RestoreSignIn, req.body);
    await restoreSignIn(actorOf(req), idOf(req), body);
    await audit(req, "employee_sign_in_restored", idOf(req), { reason: body.reason });
    return getEmployee(actorOf(req), idOf(req));
  });

  // POST, so the numbers are never cached or kept in browser history.
  app.post("/:id/reveal", full, async (req, reply) => {
    const secrets = await revealSecrets(actorOf(req), idOf(req));
    await audit(req, "employee_identity_viewed", idOf(req));
    return reply.header("Cache-Control", "no-store").send(secrets);
  });
};

export const hrSetupRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_setup", "read") };
  const write = { preHandler: [app.requirePermission("hr_setup", "write"), requireCompanyHr("hr_setup", "write")] };
  const full = { preHandler: [app.requirePermission("hr_setup", "full"), requireCompanyHr("hr_setup", "full")] };
  const kindOf = (req: FastifyRequest): MasterKind => {
    const { kind } = req.params as { kind: string };
    if (!isMasterKind(kind)) throw new HrError(404, "NOT_FOUND", "Unknown list.");
    return kind;
  };

  app.get("/:kind", read, async (req) => {
    const { active } = parse(z.object({ active: z.enum(["true", "false"]).optional() }), req.query);
    return { items: await listMaster(actorOf(req).tenantId, kindOf(req), active === "true") };
  });

  app.post("/:kind", write, async (req, reply) => {
    const kind = kindOf(req);
    const item = await createMaster(actorOf(req).tenantId, kind, parse(MASTERS[kind].schema as ZodTypeAny, req.body));
    await audit(req, "hr_master_created", String((item as { id?: unknown }).id), { kind }, "hr_master");
    return reply.code(201).send({ item });
  });

  app.patch("/:kind/:id", write, async (req) => {
    const kind = kindOf(req);
    const schema = (MASTERS[kind].schema as z.AnyZodObject).partial().extend({ isActive: z.boolean().optional() }).strict();
    const item = await updateMaster(actorOf(req).tenantId, kind, idOf(req), parse(schema, req.body));
    await audit(req, "hr_master_updated", idOf(req), { kind }, "hr_master");
    return { item };
  });

  app.delete("/:kind/:id", full, async (req) => {
    const kind = kindOf(req);
    await deleteMaster(actorOf(req).tenantId, kind, idOf(req));
    await audit(req, "hr_master_deleted", idOf(req), { kind }, "hr_master");
    return { ok: true };
  });
};

export const hrSelfRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);

  // Every route here acts on the signed-in person; none takes a user id.
  app.get("/profile", { preHandler: app.requirePermission("hr_self", "read") }, async (req) => ({
    employee: await getOwnRecord(actorOf(req)),
  }));

  app.patch("/profile", { preHandler: app.requirePermission("hr_self", "write") }, async (req) => {
    const fields = await updateOwnContact(actorOf(req), parse(UpdateOwnContact, req.body));
    await audit(req, "employee_self_updated", actorOf(req).sub, { fields });
    return { employee: await getOwnRecord(actorOf(req)) };
  });
};
