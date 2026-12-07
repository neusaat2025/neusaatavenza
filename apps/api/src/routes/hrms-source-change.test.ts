import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  linkedUsers: vi.fn(),
  updateUsers: vi.fn(),
  updateTerritories: vi.fn(),
  updateOrgUnits: vi.fn(),
  revokeTokens: vi.fn(),
  invalidate: vi.fn(),
}));

// The URL check and the add-on are tested in services/hrms-bridge.test.ts and
// lib/public-url.test.ts; here the HRMS is a public test double that is switched on.
vi.mock("../services/hrms-bridge.js", () => ({ externalHrmsAllowed: vi.fn(async () => true), hrmsFetch: (url: string, init: RequestInit) => fetch(url, init) }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: vi.fn(async (u: string) => new URL(u)) }));
vi.mock("../db.js", () => ({
  prisma: (() => {
    const tx = {
      user: { findMany: mocks.linkedUsers, updateMany: mocks.updateUsers },
      territory: { updateMany: mocks.updateTerritories },
      orgUnit: { updateMany: mocks.updateOrgUnits },
      refreshToken: { updateMany: mocks.revokeTokens },
      hrmsIntegration: { deleteMany: mocks.deleteMany },
    };
    return {
    hrmsIntegration: {
      findUnique: mocks.findUnique,
      upsert: mocks.upsert,
    },
      $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
    };
  })(),
}));
vi.mock("../services/inventory-custody.service.js", () => ({
  invalidateCustodyCache: mocks.invalidate,
}));

import { integrationsRoutes, normalizeHrmsSource } from "./integrations.js";

const existing = {
  tenantId: "tenant-one",
  providerName: "Old",
  baseUrl: "https://old-hrms.example.com/api",
  apiKey: "secret-key",
  fieldMappings: {},
  onboardDepartmentIds: ["sales"],
  onboardDivisionIds: [],
  custodyDepartmentIds: [],
  roleExceptions: {},
  isEnabled: true,
  syncIntervalHours: 24,
  lastSyncAt: new Date("2026-10-01T00:00:00Z"),
  lastSyncCount: 100,
  lastSyncStatus: "ok",
  lastSyncError: null,
};

async function appFor() {
  const app = Fastify();
  app.decorate("requireRole", () => async (req: any) => {
    req.user = { tenantId: "tenant-one", sub: "admin-one", role: "admin" };
  });
  await app.register(integrationsRoutes, { prefix: "/integrations" });
  return app;
}

function payload(baseUrl: string) {
  return {
    providerName: "New",
    baseUrl,
    apiKey: "new-secret",
    fieldMappings: {},
    onboardDepartmentIds: ["sales"],
    onboardDivisionIds: [],
    custodyDepartmentIds: [],
    roleExceptions: {},
    isEnabled: true,
    syncIntervalHours: 24,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue(existing);
  mocks.upsert.mockImplementation(async (args: any) => ({
    ...existing,
    ...args.update,
  }));
  mocks.linkedUsers.mockResolvedValue([]);
  mocks.updateUsers.mockResolvedValue({ count: 0 });
  mocks.updateTerritories.mockResolvedValue({ count: 0 });
  mocks.updateOrgUnits.mockResolvedValue({ count: 0 });
  mocks.revokeTokens.mockResolvedValue({ count: 0 });
  mocks.deleteMany.mockResolvedValue({ count: 1 });
});

describe("HRMS source replacement", () => {
  it("normalises cosmetic URL differences", () => {
    expect(normalizeHrmsSource("HTTPS://HRMS.EXAMPLE.COM/api/"))
      .toBe(normalizeHrmsSource("https://hrms.example.com/api"));
  });

  it("clears the previous roster baseline when the endpoint changes", async () => {
    const app = await appFor();
    const response = await app.inject({
      method: "PUT",
      url: "/integrations/hrms",
      payload: payload("https://new-hrms.example.com/api"),
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.upsert.mock.calls[0]![0].update).toMatchObject({
      lastSyncAt: null,
      lastSyncCount: null,
      lastSyncStatus: "source_changed",
    });
    expect(response.json().integration.sourceChanged).toBe(true);
    await app.close();
  });

  it("keeps the roster baseline for a cosmetic trailing-slash edit", async () => {
    const app = await appFor();
    const response = await app.inject({
      method: "PUT",
      url: "/integrations/hrms",
      payload: payload("https://old-hrms.example.com/api/"),
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.upsert.mock.calls[0]![0].update).not.toHaveProperty("lastSyncCount");
    expect(response.json().integration.sourceChanged).toBe(false);
    await app.close();
  });

  it("archives linked users even when the connection was already removed", async () => {
    mocks.linkedUsers.mockResolvedValue([{ id: "old-1" }, { id: "old-2" }]);
    const app = await appFor();
    const response = await app.inject({ method: "DELETE", url: "/integrations/hrms" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, archivedUsers: 2 });
    expect(mocks.updateUsers).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { tenantId: "tenant-one", id: { in: ["old-1", "old-2"] } },
      data: expect.objectContaining({
        accountStatus: "LOCKED",
        hrmsStatus: "integration_removed",
      }),
    }));
    expect(mocks.updateTerritories).toHaveBeenCalled();
    expect(mocks.updateOrgUnits).toHaveBeenCalled();
    expect(mocks.revokeTokens).toHaveBeenCalled();
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "tenant-one" } });
    await app.close();
  });
});
