// A platform admin opens a company as the hidden "Neusaat Support" user: a
// one-hour company token with a `support` claim, no refresh token, and a row
// in the platform audit log only.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    tenant: { findUnique: vi.fn() },
    user: { findFirst: vi.fn(), create: vi.fn() },
    platformAuditLog: { create: vi.fn() },
    refreshToken: { create: vi.fn() },
  },
}));
vi.mock("../../db.js", () => ({ prisma: prismaMock }));

const { startSupportSession, SUPPORT_SESSION_SECONDS } = await import("./support-session.service.js");

const sign = vi.fn((payload: object, opts: { expiresIn: number }) => `token(${JSON.stringify(payload)},${opts.expiresIn})`);
const meta = { ip: "1.2.3.4", userAgent: "Chrome" };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.tenant.findUnique.mockResolvedValue({ id: "t1", name: "Acme Pharma", slug: "acme" });
  prismaMock.user.findFirst.mockResolvedValue(null);
  prismaMock.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "sup1", ...data }));
});

describe("startSupportSession", () => {
  it("creates the hidden support user once, as company owner with no usable password", async () => {
    await startSupportSession(sign, "admin1", "t1", meta);
    const data = prismaMock.user.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ tenantId: "t1", name: "Neusaat Support", role: "super_admin", accountStatus: "SUPPORT" });
    expect(data.email).toMatch(/^support-t1@support\.avenza\.invalid$/);
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: "t1", accountStatus: "SUPPORT" } }));
  });

  it("reuses an existing support user", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ id: "sup9", name: "Neusaat Support" });
    const s = await startSupportSession(sign, "admin1", "t1", meta);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(s.user.id).toBe("sup9");
  });

  it("issues a one-hour company token with the support claim and no refresh token", async () => {
    const s = await startSupportSession(sign, "admin1", "t1", meta);
    expect(SUPPORT_SESSION_SECONDS).toBe(3600);
    const [payload, opts] = sign.mock.calls[0]!;
    expect(payload).toMatchObject({ sub: "sup1", tenantId: "t1", role: "super_admin", accessMode: "full", support: { adminId: "admin1", sessionId: s.sessionId } });
    expect(opts).toEqual({ expiresIn: 3600 });
    expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
    expect(s.tenant).toEqual({ id: "t1", name: "Acme Pharma" });
  });

  it("records the session in the platform audit log only", async () => {
    const s = await startSupportSession(sign, "admin1", "t1", meta);
    expect(prismaMock.platformAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      adminId: "admin1", tenantId: "t1", action: "support_session.start", entity: "tenant", entityId: "t1",
      after: expect.objectContaining({ sessionId: s.sessionId, ip: "1.2.3.4", userAgent: "Chrome" }),
    }) });
  });

  it("refuses an unknown company", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(null);
    await expect(startSupportSession(sign, "admin1", "nope", meta)).rejects.toMatchObject({ status: 404 });
  });
});

describe("recordSupportRequest", () => {
  const reply = { statusCode: 200 } as never;
  const req = (method: string, user?: object) => ({ method, url: "/api/v1/hr-leave/requests/r1/decision?x=1", user, log: { warn: vi.fn() } }) as never;
  const support = { sub: "sup1", tenantId: "t1", role: "super_admin", support: { adminId: "admin1", sessionId: "s1" } };

  it("records each change made in a support session, without the query string", async () => {
    const { recordSupportRequest } = await import("./support-session.service.js");
    await recordSupportRequest(req("POST", support), reply);
    expect(prismaMock.platformAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      adminId: "admin1", tenantId: "t1", action: "support_session.request", entity: "request", entityId: "s1",
      after: { method: "POST", path: "/api/v1/hr-leave/requests/r1/decision", status: 200 },
    }) });
  });

  it("ignores reads and ordinary users", async () => {
    const { recordSupportRequest } = await import("./support-session.service.js");
    await recordSupportRequest(req("GET", support), reply);
    await recordSupportRequest(req("POST", { sub: "u1", tenantId: "t1", role: "admin" }), reply);
    await recordSupportRequest(req("POST", undefined), reply);
    expect(prismaMock.platformAuditLog.create).not.toHaveBeenCalled();
  });
});
