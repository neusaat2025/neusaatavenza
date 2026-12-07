// HRMS decides who may sign in, and holds the only password.
//
// Login used to compute `ok = result.valid || (await bcrypt.compare(...))`, so a
// surviving local password worked even after HRMS said no. For an account the
// sync created that was harmless — the stored hash is an unmatchable random
// string — but an account adopted by email on the first sync keeps its real old
// password, and that one kept working after the person had been deactivated.
//
// The other half: nothing checked HRMS status at all, so somebody terminated in
// HRMS could still sign in here until a sync happened to run.
//
// Accounts with no HRMS id are untouched by any of this. That is what keeps a
// tenant's own administrators reachable when HRMS is unavailable.
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, jwtMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    hrmsIntegration: { findUnique: vi.fn() },
    refreshToken: { create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    tenant: { findUnique: vi.fn() },
  },
  jwtMock: { sign: vi.fn().mockReturnValue("signed") },
}));

// The URL check and the add-on are tested in services/hrms-bridge.test.ts and
// lib/public-url.test.ts; here the HRMS is a public test double that is switched on.
vi.mock("../services/hrms-bridge.js", () => ({ externalHrmsAllowed: vi.fn(async () => true), hrmsFetch: (url: string, init: RequestInit) => fetch(url, init) }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: vi.fn(async (u: string) => new URL(u)) }));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), emailQueue: { add: vi.fn() } }));

/** Stand in for the HRMS credential check. */
let hrmsReply: { valid?: boolean; error?: string };

beforeEach(() => {
  vi.clearAllMocks();
  hrmsReply = { valid: true };
  global.fetch = vi.fn().mockImplementation(async () => ({
    ok: !hrmsReply.error,
    status: hrmsReply.error ? 500 : 200,
    json: async () => ({ valid: hrmsReply.valid, user: {} }),
    text: async () => "",
  })) as unknown as typeof fetch;

  prismaMock.hrmsIntegration.findUnique.mockResolvedValue({
    isEnabled: true, baseUrl: "https://hrms.example.com", apiKey: "hrms_k",
  });
  prismaMock.refreshToken.create.mockResolvedValue({});
  prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 0 });
});

const { authRoutes } = await import("./auth.js");

async function login(user: Record<string, unknown>, password = "correct-horse") {
  prismaMock.user.findUnique.mockResolvedValue(user);
  const app = Fastify();
  // The success path sets the refresh cookie, which needs the plugin registered.
  await app.register(cookie);
  app.decorate("jwt", jwtMock as never);
  app.decorate("authenticate", async () => {});
  await app.register(authRoutes, { prefix: "/auth" });
  const res = await app.inject({
    method: "POST", url: "/auth/login",
    payload: { email: "a@example.com", password },
  });
  await app.close();
  return res;
}

/** An account mirrored from HRMS, with a real (adopted) local password. */
const hrmsUser = (over: Record<string, unknown> = {}) => ({
  id: "u1", tenantId: "t1", email: "a@example.com", role: "mr",
  // bcrypt hash of "correct-horse" — a genuine, matchable local credential,
  // so a test can prove the local fallback is *not* consulted.
  passwordHash: "$2a$10$/KVUpgyJqOdf3YzbUNfqI.1PjuUNybkiklzQAFa/vjuISufAZKKPi",
  hrmsEmployeeId: "emp-1",
  hrmsStatus: "active",
  accountStatus: "ACTIVE",
  tenant: { id: "t1", name: "Acme" },
  ...over,
});

/** A local-only account: no HRMS id. */
const localUser = (over: Record<string, unknown> = {}) => ({
  ...hrmsUser(),
  id: "u2",
  hrmsEmployeeId: null,
  hrmsStatus: null,
  ...over,
});

describe("an account governed by HRMS", () => {
  it("is refused when HRMS says the credentials are wrong", async () => {
    hrmsReply = { valid: false };

    expect((await login(hrmsUser())).statusCode).toBe(401);
  });

  it("is refused even when the old local password still matches", async () => {
    // The hole. `result.valid || bcrypt.compare(...)` let a surviving local
    // credential through after HRMS had rejected it.
    hrmsReply = { valid: false };

    const res = await login(hrmsUser(), "correct-horse");

    expect(res.statusCode).toBe(401);
  });

  it("is refused when HRMS no longer lists them as active", async () => {
    expect((await login(hrmsUser({ hrmsStatus: "terminated" }))).statusCode).toBe(403);
    expect((await login(hrmsUser({ hrmsStatus: "inactive" }))).statusCode).toBe(403);
    // On leave withdraws access too: only active employees may sign in.
    expect((await login(hrmsUser({ hrmsStatus: "on_leave" }))).statusCode).toBe(403);
  });

  it("does not probe HRMS for somebody who already may not sign in", async () => {
    // `POST /api/auth/validate` performs a real login at the far end, so it
    // increments `failed_login_attempts` and can trip `locked_until` on the
    // person's actual employee record. Probing with the credentials of somebody
    // already inactive achieves nothing and risks locking them out of HRMS.
    await login(hrmsUser({ hrmsStatus: "terminated" }));

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("says the HR system is unreachable rather than blaming the password", async () => {
    // Told "invalid credentials", somebody retries -- and every retry that does
    // reach HRMS counts against the lockout on their real record.
    hrmsReply = { error: "network" };

    const res = await login(hrmsUser());

    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("hrms_unavailable");
  });

  it("signs in when HRMS accepts them", async () => {
    hrmsReply = { valid: true };

    expect((await login(hrmsUser())).statusCode).toBe(200);
  });
});

describe("a local account", () => {
  it("still signs in with its own password", async () => {
    // What keeps a tenant's administrators reachable. None of the HRMS rules
    // apply to an account HRMS has never heard of.
    expect((await login(localUser())).statusCode).toBe(200);
  });

  it("signs in even while HRMS is unreachable", async () => {
    hrmsReply = { error: "network" };

    expect((await login(localUser())).statusCode).toBe(200);
  });

  it("is not gated on an HRMS status it does not have", async () => {
    expect((await login(localUser({ hrmsStatus: null }))).statusCode).toBe(200);
  });
});
