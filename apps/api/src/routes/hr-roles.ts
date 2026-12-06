/**
 * Custom HR roles.   /hr-roles   module hr_roles
 *
 * Reading and changing both need a company admin as well as the module, and
 * `hr_roles` is never grantable by a custom role, so a role cannot widen itself.
 */
import type { FastifyPluginAsync } from "fastify";
import {
  CreateRole, SetPersonRoles, UpdateRole, createRole, deleteRole, listRoles, roleMembers, rolesOfPerson, setRolesOfPerson, updateRole,
} from "../services/hr/roles.service.js";
import { GRANTABLE_MODULES } from "../services/hr/custom-roles.js";
import { actorOf, audit, handleError, idOf, parse, requireAdmin } from "./hr.js";

export const hrRoleRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: [app.requirePermission("hr_roles", "read"), requireAdmin] };
  const full = { preHandler: [app.requirePermission("hr_roles", "full"), requireAdmin] };
  const tenantOf = (req: Parameters<typeof actorOf>[0]) => actorOf(req).tenantId;

  app.get("/", read, async (req) => ({ items: await listRoles(tenantOf(req)), modules: GRANTABLE_MODULES }));
  app.post("/", full, async (req, reply) => {
    const role = await createRole(tenantOf(req), parse(CreateRole, req.body));
    await audit(req, "hr_role_created", role.id, { name: role.name, permissions: role.permissions }, "hr_role");
    return reply.code(201).send({ role });
  });
  app.patch("/:id", full, async (req) => {
    const input = parse(UpdateRole, req.body);
    const role = await updateRole(tenantOf(req), idOf(req), input);
    await audit(req, "hr_role_updated", role.id, { fields: Object.keys(input), permissions: role.permissions }, "hr_role");
    return { role };
  });
  app.delete("/:id", full, async (req) => {
    await deleteRole(tenantOf(req), idOf(req));
    await audit(req, "hr_role_deleted", idOf(req), undefined, "hr_role");
    return { ok: true };
  });
  app.get("/:id/members", read, async (req) => ({ items: await roleMembers(tenantOf(req), idOf(req)) }));

  app.get("/people/:id", read, async (req) => rolesOfPerson(tenantOf(req), idOf(req)));
  app.put("/people/:id", full, async (req) => {
    const result = await setRolesOfPerson(actorOf(req), idOf(req), parse(SetPersonRoles, req.body));
    if (result.added.length || result.removed.length) {
      await audit(req, "hr_roles_assigned", idOf(req), { added: result.added, removed: result.removed });
    }
    return { roleIds: result.roleIds };
  });
};
