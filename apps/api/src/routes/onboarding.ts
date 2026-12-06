import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "../db.js";
import { newEmail } from "../lib/email.js";
import { notificationsQueue } from "../queues.js";

const SignupBody = z.object({
  company: z.object({
    name: z.string().min(2).max(120),
    industry: z.enum(["pharma", "medical_devices", "other"]).optional(),
    size: z.enum(["1-10", "11-50", "51-200", "200+"]).optional(),
    country: z.string().min(2).max(64).default("India"),
  }),
  admin: z.object({
    name: z.string().min(2).max(120),
    email: newEmail,
    phone: z.string().min(7).max(20).optional(),
    password: z.string().min(8).max(128),
  }),
  plan: z.enum(["free", "starter", "growth"]).default("free"),
  acceptTerms: z.boolean().refine((v) => v === true, { message: "Terms must be accepted" }),
});

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 48);
}

async function uniqueSlug(base: string): Promise<string> {
  const cleaned = base || `tenant-${Date.now()}`;
  let candidate = cleaned;
  for (let i = 0; i < 8; i++) {
    const exists = await prisma.tenant.findUnique({ where: { slug: candidate } });
    if (!exists) return candidate;
    candidate = `${cleaned}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${cleaned}-${Date.now().toString(36)}`;
}

export const onboardingRoutes: FastifyPluginAsync = async (app) => {
  // Public — no auth. Rate-limited via the `/onboarding/signup` override.
  app.post("/signup", async (req, reply) => {
    // Organisations are created by the platform owner (see /platform). Public
    // sign-up stays available only when explicitly switched on, for demos.
    if (process.env.ALLOW_PUBLIC_SIGNUP !== "true") {
      return reply.code(403).send({
        error: "SIGNUP_DISABLED",
        code: "SIGNUP_DISABLED",
        message: "Accounts are created by invitation. Please contact Neusaat to get started.",
      });
    }
    const parsed = SignupBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const { company, admin, plan } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { email: admin.email } });
    if (existing) {
      return reply.code(409).send({ error: "Email already in use" });
    }

    const slug = await uniqueSlug(toSlug(company.name));
    const passwordHash = await bcrypt.hash(admin.password, 10);

    const { tenant, user } = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: company.name,
          slug,
        },
      });
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email: admin.email,
          name: admin.name,
          passwordHash,
          role: "admin",
        },
      });
      return { tenant, user };
    });

    // Fire-and-forget welcome email via the existing notifications worker.
    void notificationsQueue
      .add(
        "welcome_email",
        {
          kind: "welcome_email",
          to: admin.email,
          tenantName: tenant.name,
          tenantSlug: tenant.slug,
          adminName: admin.name,
          plan,
        },
        { removeOnComplete: true, removeOnFail: 100 },
      )
      .catch(() => {});

    const accessToken = app.jwt.sign(
      { sub: user.id, tenantId: tenant.id, role: user.role },
      { expiresIn: "15m" },
    );
    const refreshToken = app.jwt.sign(
      { sub: user.id, tenantId: tenant.id, role: user.role, typ: "refresh" },
      { expiresIn: "7d" },
    );
    reply.setCookie("pr_rt", refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/v1/auth",
      maxAge: 60 * 60 * 24 * 7,
    });

    return reply.code(201).send({
      accessToken,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, plan },
      user: { id: user.id, name: user.name, email: user.email, role: user.role, tenantId: tenant.id },
    });
  });

  // Slug availability check used by the signup UI to show inline feedback.
  app.get("/slug-available", async (req) => {
    const q = (req.query as { name?: string }).name ?? "";
    const slug = await uniqueSlug(toSlug(q));
    return { suggested: slug };
  });
};
