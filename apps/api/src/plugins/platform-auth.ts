import fp from "fastify-plugin";
import jwt from "@fastify/jwt";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";

/**
 * Authentication for platform admins (the owner of the whole product).
 *
 * Deliberately a second, separate JWT namespace with its own secret, rather than
 * a role claim on the tenant token. That makes the two worlds impossible to mix
 * up: a tenant token fails to verify on platform routes, and a platform token
 * fails to verify on every tenant route (their `authenticate` uses the tenant
 * key). A tenant `super_admin` therefore has no path to cross-tenant powers.
 */

export function platformJwtSecret(): string {
  const secret = process.env.PLATFORM_JWT_SECRET;
  if (process.env.NODE_ENV === "production") {
    if (!secret || secret.length < 32) {
      throw new Error("Refusing to start: PLATFORM_JWT_SECRET (at least 32 characters) is required in production.");
    }
    if (secret === process.env.JWT_SECRET) {
      throw new Error("Refusing to start: PLATFORM_JWT_SECRET must differ from JWT_SECRET.");
    }
  }
  return secret ?? "dev-platform-secret-change-me";
}

export const PLATFORM_TOKEN_TTL = "8h";

export interface PlatformAdminContext {
  id: string;
  email: string;
  name: string;
}

declare module "fastify" {
  interface FastifyRequest {
    platformAdmin: PlatformAdminContext | null;
  }
  interface FastifyInstance {
    requirePlatformAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

const plugin: FastifyPluginAsync = async (app) => {
  await app.register(jwt, {
    secret: platformJwtSecret(),
    namespace: "platform",
    jwtVerify: "platformJwtVerify",
    jwtSign: "platformJwtSign",
    sign: { algorithm: "HS256" },
    verify: { algorithms: ["HS256"] },
  });

  app.decorateRequest("platformAdmin", null);

  app.decorate("requirePlatformAdmin", async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return reply.code(401).send({ error: "Unauthorized" });
    let claim: { sub?: string; typ?: string };
    try {
      claim = (app.jwt as unknown as { platform: { verify: (t: string) => { sub?: string; typ?: string } } }).platform.verify(token);
    } catch {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    if (claim.typ !== "platform" || !claim.sub) return reply.code(401).send({ error: "Unauthorized" });
    const admin = await prisma.platformAdmin.findUnique({
      where: { id: claim.sub },
      select: { id: true, email: true, name: true, isActive: true },
    });
    if (!admin || !admin.isActive) return reply.code(401).send({ error: "Unauthorized" });
    req.platformAdmin = { id: admin.id, email: admin.email, name: admin.name };
  });
};

export const platformAuthPlugin = fp(plugin);

export function signPlatformToken(app: { jwt: unknown }, adminId: string): string {
  return (app.jwt as { platform: { sign: (p: object, o: object) => string } }).platform.sign(
    { sub: adminId, typ: "platform" },
    { expiresIn: PLATFORM_TOKEN_TTL },
  );
}
