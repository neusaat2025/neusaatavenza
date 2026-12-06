import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { prisma } from "../db.js";
import { SelfieService } from "../services/selfie.service.js";
import { assertRepVisible } from "../lib/access-control.js";
import { assertDeviceIntegrity, DeviceIntegrityDenied } from "../services/device-integrity.service.js";
import { createHash, randomBytes } from "node:crypto";

/**
 * Phase 6 — Selfie verification routes.
 *
 * Endpoints:
 *  GET  /enabled          — public to authed users; tells the mobile app whether to capture
 *  POST /submit           — MR submits a selfie for a visit
 *  GET  /:id/status       — MR or manager checks status (no image returned)
 *  POST /admin/toggle     — Admin enables/disables for the tenant
 *  POST /admin/purge      — Admin manually triggers retention cleanup
 *
 * Hard rules:
 *  - Submission is only accepted when the tenant flag is on.
 *  - Images are stored encrypted via SelfieService (AES-256-GCM).
 *  - Records expire after 90 days; expired rows are purged by `purgeExpired`.
 */

const SubmitBody = z.object({
  visitId: z.string().optional(),
  imageBase64: z.string().min(64),
  livenessOk: z.boolean().default(true),
  embedding: z.array(z.number()).optional(),
  purpose: z.enum(["visit", "field_day_start", "field_day_stop", "field_day_checkout"]).default("visit"),
  clientId: z.string().uuid().optional(),
  // Where the selfie was taken. Optional so an older client keeps working, but
  // without it the capture cannot be tied to a place — see the schema comment
  // on `SelfieVerification.lat`.
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  accuracy: z.number().min(0).max(10_000).optional(),
  isMocked: z.boolean().optional(),
  vpnActive: z.boolean().optional(),
  vpnDetectionSupported: z.boolean().optional(),
  livenessAttemptId: z.string().min(1),
  livenessNonce: z.string().min(32).max(200),
});

const ToggleBody = z.object({ enabled: z.boolean() });

export const selfieRoutes: FastifyPluginAsync = async (app) => {
  app.post("/liveness-attempt", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ purpose: z.enum(["visit", "field_day_start", "field_day_stop", "field_day_checkout"]) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error" });
    const nonce = randomBytes(32).toString("base64url");
    const challenge = ["turn_left", "turn_right", "blink"][randomBytes(1)[0]! % 3]!;
    const attempt = await prisma.livenessAttempt.create({ data: {
      tenantId: req.user.tenantId, mrId: req.user.sub, purpose: parsed.data.purpose,
      nonceHash: createHash("sha256").update(nonce).digest("hex"), challenge,
      expiresAt: new Date(Date.now() + 5 * 60_000),
    } });
    return reply.code(201).send({ id: attempt.id, nonce, challenge, expiresAt: attempt.expiresAt });
  });

  app.get("/enabled", { preHandler: app.authenticate }, async (req) => {
    const { tenantId } = req.user;
    return { enabled: await SelfieService.isEnabled(tenantId) };
  });

  app.post("/submit", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId, sub } = req.user;
    const body = req.body as Record<string, unknown> | null;
    const fieldDayPurpose = typeof body?.purpose === "string" && body.purpose.startsWith("field_day_");
    const tenant = fieldDayPurpose
      ? await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
      : null;
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    if (!(await SelfieService.isEnabled(tenantId)) && !(fieldDayPurpose && settings.fieldDayTrackingEnabled !== false)) {
      return reply.code(403).send({ error: "selfie_verification_disabled" });
    }
    const parsed = SubmitBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    // A response can be lost after the first request commits. Return that
    // committed record before trying to consume the one-time nonce again so a
    // transport retry remains idempotent without weakening liveness checks.
    if (parsed.data.clientId) {
      const existing = await prisma.selfieVerification.findFirst({
        where: { id: parsed.data.clientId, tenantId, mrId: sub },
        select: { id: true, verified: true },
      });
      if (existing) return existing;
    }
    try {
      await assertDeviceIntegrity({
        tenantId,
        userId: sub,
        action: parsed.data.purpose.replaceAll("_", " "),
        evidence: parsed.data,
      });
    } catch (caught) {
      if (caught instanceof DeviceIntegrityDenied) {
        return reply.code(caught.statusCode).send({ error: caught.code, message: caught.message });
      }
      throw caught;
    }
    const nonceHash = createHash("sha256").update(parsed.data.livenessNonce).digest("hex");
    const consumed = await prisma.livenessAttempt.updateMany({
      where: { id: parsed.data.livenessAttemptId, tenantId, mrId: sub, purpose: parsed.data.purpose,
        nonceHash, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date(), result: parsed.data.livenessOk ? "PASSED" : "FAILED" },
    });
    if (!consumed.count) return reply.code(422).send({ error: "LIVENESS_FAILED", message: "The liveness attempt is missing, expired, or already used. Start a new capture." });
    if (!parsed.data.livenessOk) return reply.code(422).send({ error: "LIVENESS_FAILED", message: "Liveness verification failed. Retry the guided capture." });
    const result = await SelfieService.submit({
      tenantId,
      mrId: sub,
      visitId: parsed.data.visitId ?? null,
      imageBase64: parsed.data.imageBase64,
      livenessOk: parsed.data.livenessOk,
      embedding: parsed.data.embedding,
      clientId: parsed.data.clientId,
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      accuracy: parsed.data.accuracy,
      isMocked: parsed.data.isMocked,
      livenessAttemptId: parsed.data.livenessAttemptId,
    });
    return result;
  });

  app.get("/:id/status", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId, sub, role } = req.user;
    const { id } = req.params as { id: string };
    const row = await prisma.selfieVerification.findFirst({
      where: { id, tenantId },
      select: {
        id: true,
        mrId: true,
        visitId: true,
        verified: true,
        livenessOk: true,
        // Lets a reviewer check the face against the place, which is the
        // point of storing it.
        lat: true,
        lng: true,
        accuracy: true,
        isMocked: true,
        capturedAt: true,
        expiresAt: true,
      },
    });
    if (!row) return reply.code(404).send({ error: "not_found" });
    const isOwner = row.mrId === sub;
    // A manager may only inspect their own reports' captures — this used to
    // grant any privileged role in the tenant, unlike `/:id/image` below.
    const isPrivileged =
      ["manager", "admin", "super_admin"].includes(role)
      && (await assertRepVisible(req.user, row.mrId));
    if (!isOwner && !isPrivileged) {
      return reply.code(403).send({ error: "out_of_scope" });
    }
    return row;
  });

  app.get("/:id/image", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId, sub } = req.user;
    const { id } = req.params as { id: string };
    const row = await prisma.selfieVerification.findFirst({ where: { id, tenantId }, select: { mrId: true, expiresAt: true } });
    if (!row) return reply.code(404).send({ error: "not_found" });
    if (row.mrId !== sub && !(await assertRepVisible(req.user, row.mrId))) return reply.code(403).send({ error: "out_of_scope" });
    if (row.expiresAt <= new Date()) return reply.code(410).send({ error: "expired" });
    const image = await SelfieService.read(id, tenantId);
    if (!image) return reply.code(404).send({ error: "image_unavailable" });
    reply.header("Cache-Control", "private, max-age=60");
    return { mimeType: "image/jpeg", imageBase64: image.toString("base64") };
  });

  app.post(
    "/admin/toggle",
    { preHandler: [app.authenticate, app.requireRole(["admin", "super_admin"])] },
    async (req, reply) => {
      const parsed = ToggleBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      await SelfieService.setEnabled(req.user.tenantId, parsed.data.enabled);
      return { ok: true, enabled: parsed.data.enabled };
    },
  );

  app.post(
    "/admin/purge",
    { preHandler: [app.authenticate, app.requireRole(["admin", "super_admin"])] },
    async () => {
      const purged = await SelfieService.purgeExpired();
      return { ok: true, purged };
    },
  );
};
