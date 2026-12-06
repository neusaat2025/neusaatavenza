/**
 * The version gate that decides whether an installed build may keep running.
 *
 * Two properties matter more than anything else here, and both are failure
 * modes that would be discovered in the field:
 *
 *  * a misconfiguration must never lock every install out, and
 *  * the endpoint must answer without authentication, because a build old
 *    enough to be force-updated may be old enough that its login no longer
 *    works.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appReleaseRoutes, decideAction } from "./app-release.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    appRelease: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

/** Who the request is from. Null models an unauthenticated caller. */
let caller: { tenantId: string; sub: string; role: string } | null = null;

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    if (!caller) return reply.code(401).send({ error: "Unauthorized" });
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
    req.user = caller;
  });
  await app.register(appReleaseRoutes, { prefix: "/app-release" });
  return app;
}

const release = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "r1",
  platform: "android",
  latestVersion: "1.2.0",
  latestVersionCode: 10,
  minimumVersion: "1.1.0",
  minimumVersionCode: 5,
  updateMessage: null,
  releaseNotes: null,
  maintenanceMode: false,
  maintenanceMessage: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  caller = null;
  prismaMock.appRelease.findUnique.mockResolvedValue(release());
});

describe("decideAction", () => {
  const policy = { minimumVersionCode: 5, latestVersionCode: 10, maintenanceMode: false };

  it("lets a current build carry on", () => {
    expect(decideAction(10, policy)).toBe("none");
    expect(decideAction(11, policy)).toBe("none");
  });

  it("offers an update between the minimum and the latest", () => {
    expect(decideAction(5, policy)).toBe("optional");
    expect(decideAction(9, policy)).toBe("optional");
  });

  it("forces one below the minimum", () => {
    expect(decideAction(4, policy)).toBe("mandatory");
    expect(decideAction(1, policy)).toBe("mandatory");
  });

  it("puts maintenance above everything, because updating would not help", () => {
    expect(decideAction(99, { ...policy, maintenanceMode: true })).toBe("maintenance");
    expect(decideAction(1, { ...policy, maintenanceMode: true })).toBe("maintenance");
  });

  it("does nothing when the caller did not say what it is running", () => {
    expect(decideAction(undefined, policy)).toBe("none");
  });

  it("does nothing when no policy has been configured", () => {
    // An unconfigured row must not be read as "everything is out of date".
    expect(decideAction(3, { minimumVersionCode: null, latestVersionCode: null, maintenanceMode: false }))
      .toBe("none");
  });

  it("treats the boundary as satisfied, not as failing", () => {
    // Exactly the minimum is supported; exactly the latest is current.
    expect(decideAction(5, policy)).toBe("optional");
    expect(decideAction(10, policy)).toBe("none");
  });
});

describe("GET /app-release/config", () => {
  const url = (v?: number) =>
    `/app-release/config?platform=android${v === undefined ? "" : `&versionCode=${v}`}`;

  it("answers without authentication", async () => {
    // The gate has to sit in front of auth: a build too old to log in is
    // exactly the build that most needs to be told to update.
    caller = null;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: url(4) });
    expect(res.statusCode).toBe(200);
    expect(res.json().action).toBe("mandatory");
  });

  it("returns the versions so the client can show current → latest", async () => {
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url(7) })).json();
    expect(body.latestVersion).toBe("1.2.0");
    expect(body.minimumVersion).toBe("1.1.0");
    expect(body.currentVersionCode).toBe(7);
    expect(body.action).toBe("optional");
  });

  it("is permissive when no row exists for the platform", async () => {
    // Nothing configured must not mean everyone is blocked.
    prismaMock.appRelease.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url(1) })).json();
    expect(body.action).toBe("none");
    expect(body.latestVersionCode).toBeNull();
  });

  it("is permissive when the database itself is unreachable", async () => {
    // A database outage must not become an app outage.
    prismaMock.appRelease.findUnique.mockRejectedValue(new Error("connection refused"));
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: url(1) });
    expect(res.statusCode).toBe(200);
    expect(res.json().action).toBe("none");
  });

  it("carries the operator's own message through", async () => {
    prismaMock.appRelease.findUnique.mockResolvedValue(
      release({ updateMessage: "Fixes DCR submission.", releaseNotes: "• Faster sync" }),
    );
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url(7) })).json();
    expect(body.updateMessage).toBe("Fixes DCR submission.");
    expect(body.releaseNotes).toBe("• Faster sync");
  });

  it("rejects a malformed version code rather than guessing", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/app-release/config?platform=android&versionCode=abc",
    });
    expect(res.statusCode).toBe(400);
  });

  it("defaults to android, the only platform with an in-app update flow", async () => {
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/app-release/config?versionCode=7" })).json();
    expect(body.platform).toBe("android");
  });
});

describe("PUT /app-release", () => {
  const body = {
    platform: "android",
    latestVersion: "1.3.0",
    latestVersionCode: 12,
    minimumVersion: "1.1.0",
    minimumVersionCode: 5,
  };

  it("refuses a minimum above the latest", async () => {
    // This is the configuration that bricks the platform: every install is
    // forced to a build that does not exist, and the app itself offers no way
    // back.
    caller = { tenantId: "t1", sub: "u1", role: "super_admin" };
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/app-release",
      payload: { ...body, minimumVersionCode: 99 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_policy");
    expect(prismaMock.appRelease.upsert).not.toHaveBeenCalled();
  });

  it("accepts a minimum equal to the latest — a hard cutover is legitimate", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "super_admin" };
    prismaMock.appRelease.upsert.mockResolvedValue(release());
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/app-release",
      payload: { ...body, minimumVersionCode: 12 },
    });
    expect(res.statusCode).toBe(200);
  });

  it("is closed to anyone below super_admin", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "admin" };
    const app = await buildApp();
    const res = await app.inject({ method: "PUT", url: "/app-release", payload: body });
    expect(res.statusCode).toBe(403);
  });

  it("is closed to unauthenticated callers, unlike the read", async () => {
    caller = null;
    const app = await buildApp();
    const res = await app.inject({ method: "PUT", url: "/app-release", payload: body });
    expect(res.statusCode).toBe(401);
  });
});
