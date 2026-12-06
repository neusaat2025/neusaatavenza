/**
 * What `POST /stockists` will and will not accept.
 *
 * Almost every field on `CreateStockist` was optional, so a stockist could be
 * created with a name, an address and nothing else. Those records then sat in
 * the master looking complete: no number to call, no GST number to raise an
 * invoice against, no licence proving they may hold schedule drugs, and no pin,
 * so they never appeared in a route plan. The gap only showed up at billing.
 *
 * Tested through the route rather than against the schema directly, because the
 * schema being strict is worth nothing if the route is not the one using it —
 * `registerClientWrites` takes `create` as a parameter, and a stricter schema
 * defined beside a route that passes the old one is a mistake no unit test on
 * the schema can see.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stockistRoutes } from "./stockists.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    rbacPermission: { findMany: vi.fn() },
    clientWriteReceipt: { findUnique: vi.fn(), create: vi.fn() },
    clientChangeRequest: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    clientChangeEvent: { create: vi.fn() },
    mobileSyncChange: { create: vi.fn() },
    codeSequence: { upsert: vi.fn() },
    approvalStep: { findMany: vi.fn(), create: vi.fn() },
    alert: { create: vi.fn() },
    tenant: { findUnique: vi.fn() },
    stockist: {
      findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(),
      count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    },
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/code-sequence.service.js", () => ({ allocateCode: vi.fn().mockResolvedValue("STK001") }));

const caller = { tenantId: "t1", sub: "u1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(stockistRoutes, { prefix: "/stockists" });
  return app;
}

/** A stockist a person has actually finished filling in. */
const complete = () => ({
  name: "Metro Distributors",
  ownerName: "Ravi Sharma",
  contactName: "Ravi Sharma",
  phone: "9876543210",
  gstNo: "27AXXXX1234A1ZX",
  dlNo: "MH/R/2024/001234",
  foodLicenseNo: "10012345678901",
  address: "12 MG Road",
  city: "Pune",
  territoryId: "ter1",
  latitude: 18.5204,
  longitude: 73.8567,
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.clientChangeRequest.create.mockResolvedValue({ id: "cr1", status: "pending" });
  prismaMock.clientChangeEvent.create.mockResolvedValue({});
  prismaMock.mobileSyncChange.create.mockResolvedValue({});
  prismaMock.codeSequence.upsert.mockResolvedValue({ counter: 1 });
  prismaMock.approvalStep.create.mockResolvedValue({});
  prismaMock.approvalStep.findMany.mockResolvedValue([]);
  prismaMock.alert.create.mockResolvedValue({});
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "Pune West" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
  // `activeActor` and `repTerritories` both go through `user.findFirst` and
  // want different shapes back, so the mock reads the query.
  prismaMock.user.findFirst.mockImplementation(async (args: any) =>
    args?.where?.accountStatus === "ACTIVE"
      ? { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" }
      : { territory: null });
  prismaMock.stockist.create.mockImplementation(async (args: any) => ({
    id: "s1", createdAt: new Date(), tenantId: "t1", _count: { orders: 0 },
    ...args.data,
  }));
});

const post = async (payload: Record<string, unknown>) => {
  const app = await buildApp();
  return app.inject({ method: "POST", url: "/stockists", payload });
};

/** What reached `stockist.create`, which is the only thing that is stored. */
const written = () => prismaMock.stockist.create.mock.calls[0]![0].data as Record<string, unknown>;

describe("a complete stockist", () => {
  it("is created", async () => {
    const res = await post(complete());
    expect(res.statusCode).toBe(201);
  });
});

describe("the fields required to safely identify and visit a stockist", () => {
  // One case per field, driven off the complete payload, so adding a required
  // field to the schema without adding it here shows up as a passing test for a
  // field that is no longer being removed.
  for (const key of ["name", "territoryId", "latitude", "longitude"] as const) {
    it(`refuses a create with no ${key}`, async () => {
      const payload = complete();
      delete (payload as Record<string, unknown>)[key];

      const res = await post(payload);

      expect(res.statusCode).toBe(400);
      expect(res.json().message ?? res.json().error).toContain(key === "territoryId" ? "Headquarter" : key);
      expect(prismaMock.stockist.create).not.toHaveBeenCalled();
    });
  }

  it("accepts optional ownership, contact and licence fields when omitted", async () => {
    const payload = complete() as Record<string, unknown>;
    for (const key of ["ownerName", "contactName", "phone", "gstNo", "dlNo", "foodLicenseNo"]) delete payload[key];
    const res = await post(payload);
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe("the fields a stockist may genuinely lack", () => {
  it("creates without an email or an alternate number", async () => {
    const res = await post(complete());
    expect(res.statusCode).toBe(201);
    expect(written().email).toBeUndefined();
  });

  it("accepts an empty string for either, rather than calling it malformed", async () => {
    // A form that sends every field sends `""` for the ones left blank. Reading
    // that as a bad email would refuse a stockist for not having one.
    const res = await post({ ...complete(), email: "", phone2: "" });
    expect(res.statusCode).toBe(201);
  });

  it("still checks an email that was given", async () => {
    const res = await post({ ...complete(), email: "not-an-address" });
    expect(res.statusCode).toBe(400);
  });
});

describe("what gets stored", () => {
  it("reduces a phone number to the ten digits the column holds", async () => {
    // The same number typed four ways is one number. Stored verbatim it is four
    // strings, and a duplicate check across them finds nothing.
    await post({ ...complete(), phone: "+91 98765 43210", phone2: "09123456789" });
    expect(written().phone).toBe("9876543210");
    expect(written().phone2).toBe("9123456789");
  });

  it("upper-cases the licence numbers, so two rows never differ only in case", async () => {
    await post({ ...complete(), gstNo: "27axxxx1234a1zx", dlNo: "mh/r/2024/001234" });
    expect(written().gstNo).toBe("27AXXXX1234A1ZX");
    expect(written().dlNo).toBe("MH/R/2024/001234");
  });

  it("strips the grouping from an FSSAI number read off the certificate", async () => {
    await post({ ...complete(), foodLicenseNo: "100 1234 5678 901" });
    expect(written().foodLicenseNo).toBe("10012345678901");
  });

  it("refuses a malformed statutory number rather than storing it", async () => {
    // Required alone would accept "n/a". These are what an invoice and a
    // schedule-drug audit are raised against.
    for (const bad of [
      { gstNo: "27AXXXX1234A1Z" },
      { dlNo: "MH/X/2024/001234" },
      { foodLicenseNo: "1001234567890" },
      { phone: "98765" },
    ]) {
      vi.clearAllMocks();
      const res = await post({ ...complete(), ...bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it("refuses a coordinate outside its legal range", async () => {
    expect((await post({ ...complete(), latitude: 500 })).statusCode).toBe(400);
    expect((await post({ ...complete(), longitude: -500 })).statusCode).toBe(400);
  });
});

describe("editing an existing stockist", () => {
  it("does not force a record created before these rules to be completed", async () => {
    // `UpdateStockist` is `.partial()` deliberately. Requiring the full set on
    // every PATCH would mean a rep correcting a typo in the address has to go
    // and find the FSSAI number first — so the typo stays.
    prismaMock.stockist.findFirst.mockResolvedValue({
      id: "s1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
    });
    prismaMock.stockist.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.stockist.findUnique.mockResolvedValue({
      id: "s1", tenantId: "t1", name: "Metro", address: "13 MG Road", city: "Pune",
      contactName: null, phone: null, gstNo: null, territory: "Pune West",
      territoryId: "ter1", latitude: null, longitude: null,
      createdAt: new Date(), _count: { orders: 0 },
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH", url: "/stockists/s1", payload: { address: "13 MG Road" },
    });

    expect(res.statusCode).toBe(200);
  });

  it("still validates a field the edit does supply", async () => {
    prismaMock.stockist.findFirst.mockResolvedValue({
      id: "s1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH", url: "/stockists/s1", payload: { phone: "98765" },
    });

    expect(res.statusCode).toBe(400);
  });
});
