// A browser can load a detailing asset without the route becoming public.
//
// Reported from the web app: after uploading, the preview requested
//
//   GET /api/v1/detailing/assets/<id>/file   →   401 Unauthorized
//
// `<img>`, `<video>` and `<iframe>` cannot send an `Authorization` header, and
// `@fastify/jwt` is registered to read only that header. The asset is
// tenant-private and must stay gated, so the answer is a ticket in the URL
// rather than opening the route.
//
// The ticket is the security boundary, so these tests are mostly about what it
// refuses.
import Fastify, { type LightMyRequestResponse } from "fastify";
import jwt from "@fastify/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, storageMock } = vi.hoisted(() => ({
  prismaMock: { detailingAsset: { findFirst: vi.fn() }, detailingSession: { groupBy: vi.fn() } },
  storageMock: { getObjectStream: vi.fn(), uploadFile: vi.fn(), storageKeys: { detailingAsset: () => "detailing/t1/a1.mp4" } },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../lib/storage.js", () => storageMock);

const { detailingRoutes } = await import("./detailing.js");

const SECRET = "test-secret-value-for-signing-only";
const caller = { sub: "user-1", tenantId: "t1", role: "mr" as const };

async function build() {
  const app = Fastify();
  await app.register(jwt, { secret: SECRET });
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(detailingRoutes, { prefix: "/detailing" });
  return app;
}

async function get(app: Awaited<ReturnType<typeof build>>, url: string): Promise<LightMyRequestResponse> {
  const res = await app.inject({ method: "GET", url });
  return res as unknown as LightMyRequestResponse;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.detailingAsset.findFirst.mockResolvedValue({
    id: "a1", tenantId: "t1", title: "Deck", s3Key: "detailing/t1/a1.mp4", isActive: true,
  });
  storageMock.getObjectStream.mockResolvedValue({
    body: "BINARY", contentType: "video/mp4", contentLength: 12,
  });
});

describe("minting a ticket", () => {
  it("requires a real session", async () => {
    // The access check happens here, not at the file route.
    const app = await build();
    const body = (await get(app, "/detailing/assets/a1/file-token")).json();
    expect(body.token).toBeTypeOf("string");
    expect(body.expiresInSeconds).toBe(300);
  });

  it("refuses an asset outside the caller's tenant", async () => {
    prismaMock.detailingAsset.findFirst.mockResolvedValue(null);
    const app = await build();
    expect((await get(app, "/detailing/assets/a1/file-token")).statusCode).toBe(404);
  });

  it("scopes the ticket to one asset and marks its kind", async () => {
    const app = await build();
    const { token } = (await get(app, "/detailing/assets/a1/file-token")).json();
    const claims = app.jwt.verify(token) as Record<string, unknown>;
    expect(claims.sub).toBe("a1");
    expect(claims.typ).toBe("detailing_file");
    expect(claims.tenantId).toBe("t1");
  });

  it("expires quickly", async () => {
    const app = await build();
    const { token } = (await get(app, "/detailing/assets/a1/file-token")).json();
    const claims = app.jwt.verify(token) as { exp: number; iat: number };
    expect(claims.exp - claims.iat).toBe(300);
  });
});

describe("what the file route accepts", () => {
  it("serves the asset with a valid ticket", async () => {
    // The case that was 401ing.
    const app = await build();
    const { token } = (await get(app, "/detailing/assets/a1/file-token")).json();
    const res = await get(app, `/detailing/assets/a1/file?token=${token}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("video/mp4");
  });

  it("streams rather than buffering, so a video can seek", async () => {
    const app = await build();
    const { token } = (await get(app, "/detailing/assets/a1/file-token")).json();
    await get(app, `/detailing/assets/a1/file?token=${token}`);
    expect(storageMock.getObjectStream).toHaveBeenCalledWith("detailing/t1/a1.mp4");
  });
});

describe("what the ticket refuses", () => {
  it("a ticket minted for a different asset", async () => {
    // Otherwise one ticket would open the whole library.
    prismaMock.detailingAsset.findFirst.mockResolvedValue({
      id: "a2", tenantId: "t1", title: "Other", s3Key: "k", isActive: true,
    });
    const app = await build();
    const { token } = (await get(app, "/detailing/assets/a2/file-token")).json();
    const res = await get(app, `/detailing/assets/a1/file?token=${token}`);
    expect(res.statusCode).toBe(401);
  });

  it("an ordinary session token replayed as a ticket", async () => {
    // A login token has no `typ: detailing_file`, so it cannot stand in.
    const app = await build();
    const session = app.jwt.sign({ sub: "a1", tenantId: "t1", role: "mr" });
    const res = await get(app, `/detailing/assets/a1/file?token=${session}`);
    expect(res.statusCode).toBe(401);
  });

  it("a token this server did not sign", async () => {
    // Signed with a different secret, so the signature check is what rejects it
    // rather than the claim check.
    const other = Fastify();
    await other.register(jwt, { secret: "a-completely-different-secret-value" });
    const forged = other.jwt.sign({ sub: "a1", tenantId: "t1", role: "mr", typ: "detailing_file" });
    const app = await build();
    expect((await get(app, `/detailing/assets/a1/file?token=${forged}`)).statusCode).toBe(401);
  });

  it("a malformed token", async () => {
    const app = await build();
    expect((await get(app, "/detailing/assets/a1/file?token=not.a.jwt")).statusCode).toBe(401);
  });

  it("no credential at all", async () => {
    // The route must not have become public.
    const app = await build();
    expect((await get(app, "/detailing/assets/a1/file")).statusCode).toBe(401);
  });
});
