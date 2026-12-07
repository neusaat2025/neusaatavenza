import "@fastify/jwt";
import type { FastifyRequest, FastifyReply } from "fastify";

declare module "@fastify/jwt" {
  /** Present only on a platform admin's "Neusaat Support" session (services/platform/support-session.service.ts). */
  type SupportClaim = { adminId: string; sessionId: string };
  interface FastifyJWT {
    payload: { sub: string; tenantId: string; role: "super_admin" | "admin" | "manager" | "mr" | "employee"; typ?: string; accessMode?: "full" | "restricted" | "denied"; support?: SupportClaim };
    user: { sub: string; tenantId: string; role: "super_admin" | "admin" | "manager" | "mr" | "employee"; support?: SupportClaim };
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (
      roles: Array<"super_admin" | "admin" | "manager" | "mr">,
    ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Gate on the tenant's RBAC matrix rather than a fixed role list. */
    requirePermission: (
      module: string,
      level?: "full" | "write" | "read" | "none",
    ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * A fixed role list **or** inventory custody. Only ever widens: for routes
     * whose role list cannot be expressed in the matrix without handing every
     * manager the same power.
     */
    requireRoleOrCustody: (
      roles: Array<"super_admin" | "admin" | "manager" | "mr">,
    ) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export {};
