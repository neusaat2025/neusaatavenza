import fp from "fastify-plugin";
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { accessAtLeast, permissionForUser, type AccessLevel } from "../routes/rbac.js";
import { isCustodian } from "../services/inventory-custody.service.js";

const plugin: FastifyPluginAsync = async (app) => {
  app.decorate(
    "authenticate",
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        await req.jwtVerify();
      } catch {
        reply.code(401).send({ error: "Unauthorized" });
      }
    },
  );

  app.decorate(
    "requireRole",
    (roles: Array<"super_admin" | "admin" | "manager" | "mr">) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          await req.jwtVerify();
        } catch {
          return reply.code(401).send({ error: "Unauthorized" });
        }
        if (!(roles as string[]).includes(req.user.role)) {
          return reply.code(403).send({ error: "Forbidden" });
        }
      },
  );

  /**
   * Gate a route on the tenant's RBAC matrix rather than on a fixed role list.
   *
   * The matrix is what admins actually edit in `/rbac`, but until now nothing
   * enforced it: `resolveEffectivePermissions` was read by two endpoints and
   * never by a guard, so tightening a module hid a button on mobile and
   * changed nothing else — web still showed the control and the API still
   * accepted the write.
   *
   * `super_admin` is unconditionally full in `resolveMatrix`, so it needs no
   * special case here.
   */
  app.decorate(
    "requirePermission",
    (module: string, level: AccessLevel = "write") =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          await req.jwtVerify();
        } catch {
          return reply.code(401).send({ error: "Unauthorized" });
        }
        const granted = await permissionForUser(req.user, module);
        if (!accessAtLeast(granted, level)) {
          return reply.code(403).send({
            error: "Forbidden",
            message: `This action requires ${module} ${level} access.`,
            module,
            required: level,
            granted,
          });
        }
      },
  );

  /**
   * A fixed role list **or** inventory custody.
   *
   * `inventory.ts`, `samples.ts` and `products.ts` gate their writes on
   * `requireRole(["admin","super_admin"])`, which no matrix grant can satisfy —
   * so a custody department could be configured and its members still not
   * receive company stock or adjust a sample shelf.
   *
   * Swapping those to `requirePermission` was the obvious fix and the wrong one:
   * the default matrix gives *managers* `inventory: full` and `samples: full`,
   * so it would hand every manager in every tenant warehouse writes overnight.
   *
   * This only ever widens. Everyone who could call the route before still can,
   * and a deployment with no custody department is untouched.
   */
  app.decorate(
    "requireRoleOrCustody",
    (roles: Array<"super_admin" | "admin" | "manager" | "mr">) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          await req.jwtVerify();
        } catch {
          return reply.code(401).send({ error: "Unauthorized" });
        }
        if ((roles as string[]).includes(req.user.role)) return;
        if (await isCustodian(req.user)) return;
        return reply.code(403).send({ error: "Forbidden" });
      },
  );
};

export const authPlugin = fp(plugin);
