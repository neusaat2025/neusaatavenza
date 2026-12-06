import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";

/**
 * What the client should do about its own build.
 *
 * The client never decides this itself — it sends the build it is running and
 * the server answers. Keeping the comparison here means a policy change is a
 * row update rather than an app release, which is the whole point.
 */
export type UpdateAction = "none" | "optional" | "mandatory" | "maintenance";

const Platform = z.enum(["android", "ios"]);

const ConfigQuery = z.object({
  platform: Platform.default("android"),
  /**
   * The running build's Play version code. Optional so the endpoint can also
   * be used as a plain "what is current?" lookup, in which case no decision is
   * returned.
   */
  versionCode: z.coerce.number().int().min(0).optional(),
});

const UpsertBody = z.object({
  platform: Platform,
  latestVersion: z.string().trim().min(1).max(32),
  latestVersionCode: z.number().int().min(1),
  minimumVersion: z.string().trim().min(1).max(32),
  minimumVersionCode: z.number().int().min(1),
  updateMessage: z.string().trim().max(500).nullish(),
  releaseNotes: z.string().trim().max(4000).nullish(),
  maintenanceMode: z.boolean().optional(),
  maintenanceMessage: z.string().trim().max(500).nullish(),
});

/**
 * The policy applied to a build, with nothing configured yet.
 *
 * A missing row must never block anybody: an install that cannot reach its
 * policy is an install that carries on working.
 */
const PERMISSIVE = {
  latestVersion: null,
  latestVersionCode: null,
  minimumVersion: null,
  minimumVersionCode: null,
  updateMessage: null,
  releaseNotes: null,
  maintenanceMode: false,
  maintenanceMessage: null,
} as const;

export function decideAction(
  versionCode: number | undefined,
  release: {
    minimumVersionCode: number | null;
    latestVersionCode: number | null;
    maintenanceMode: boolean;
  },
): UpdateAction {
  // Maintenance outranks everything: updating will not help if the backend is
  // deliberately unavailable.
  if (release.maintenanceMode) return "maintenance";
  if (versionCode == null) return "none";
  if (release.minimumVersionCode != null && versionCode < release.minimumVersionCode) {
    return "mandatory";
  }
  if (release.latestVersionCode != null && versionCode < release.latestVersionCode) {
    return "optional";
  }
  return "none";
}

export const appReleaseRoutes: FastifyPluginAsync = async (app) => {
  /**
   * Deliberately unauthenticated.
   *
   * A build old enough to be force-updated may be old enough that its login
   * request no longer works — if the gate sat behind auth, exactly the users
   * who most need to be told to update are the ones who could not be.
   */
  app.get("/config", async (req, reply) => {
    const parsed = ConfigQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { platform, versionCode } = parsed.data;

    const release = await prisma.appRelease
      .findUnique({ where: { platform } })
      .catch(() => null);

    const policy = release ?? PERMISSIVE;
    return {
      platform,
      currentVersionCode: versionCode ?? null,
      latestVersion: policy.latestVersion,
      latestVersionCode: policy.latestVersionCode,
      minimumVersion: policy.minimumVersion,
      minimumVersionCode: policy.minimumVersionCode,
      updateMessage: policy.updateMessage,
      releaseNotes: policy.releaseNotes,
      maintenanceMode: policy.maintenanceMode,
      maintenanceMessage: policy.maintenanceMessage,
      action: decideAction(versionCode, policy),
      serverTime: new Date().toISOString(),
    };
  });

  /** Every configured platform, for the admin screen. */
  app.get(
    "/",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async () => ({ items: await prisma.appRelease.findMany({ orderBy: { platform: "asc" } }) }),
  );

  app.put("/", { preHandler: app.requireRole(["super_admin"]) }, async (req, reply) => {
    const parsed = UpsertBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const data = parsed.data;

    // A minimum above the latest would force every install to update to a
    // build that does not exist, locking the whole platform out with no way
    // back in from the app itself.
    if (data.minimumVersionCode > data.latestVersionCode) {
      return reply.code(400).send({
        error: "invalid_policy",
        message: "Minimum version code cannot be greater than the latest version code.",
      });
    }

    const release = await prisma.appRelease.upsert({
      where: { platform: data.platform },
      update: { ...data, updatedById: req.user.sub },
      create: { ...data, updatedById: req.user.sub },
    });
    void enqueueAudit({
      tenantId: req.user.tenantId,
      userId: req.user.sub,
      action: "upsert",
      entityType: "app_release",
      entityId: release.id,
      diff: { ...data },
      ip: req.ip,
    });
    return release;
  });
};
