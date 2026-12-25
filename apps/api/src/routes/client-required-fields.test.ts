/**
 * What `POST /chemists` and `POST /farms` will and will not accept.
 *
 * The same tightening `stockists-create.test.ts` covers, applied to the other
 * two client types. Almost every field on all three was optional, so a record
 * could be created with a name and an address and nothing else: no number to
 * call, no GST number to raise an invoice against, no licence, and no pin — so
 * it never appeared in `/tour-plan/nearby`, which needs both coordinates. Those
 * records then sat in the master looking complete.
 *
 * The three types are tested from one table because the rule is meant to be the
 * same on all of them, and the places they legitimately differ are exactly where
 * mistakes have already happened: a chemist stores `contactName` while a farm
 * stores `contactPerson`, and a chemist's drug licence is `dlNo` while a farm's
 * is `drugLicenseNo`. Sending the wrong one is silently dropped server-side.
 *
 * Tested through the route rather than against the schema, because a stricter
 * schema is worth nothing if the route is not the one using it —
 * `registerClientWrites` takes `create` as a parameter.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chemistRoutes } from "./chemists.js";
import { farmRoutes } from "./farms.js";

const { prismaMock } = vi.hoisted(() => {
  const table = () => ({
    findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  });
  return {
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
      chemist: table(),
      farm: table(),
      stockist: table(),
      territory: { findFirst: vi.fn(), findMany: vi.fn() },
      repTerritoryAssignment: { findMany: vi.fn() },
      user: { findFirst: vi.fn(), findMany: vi.fn() },
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/code-sequence.service.js", () => ({ allocateCode: vi.fn().mockResolvedValue("X001") }));

const caller = { tenantId: "t1", sub: "u1", role: "admin" };

/** The two client types, and where each legitimately differs from the other. */
const TYPES = [
  {
    name: "chemist",
    model: "chemist" as const,
    routes: chemistRoutes,
    prefix: "/chemists",
    /** A payload a person has actually finished filling in. */
    complete: () => ({
      name: "Apollo Pharmacy",
      ownerName: "Ravi Sharma",
      // `contactName` — the key the list column and detail drawer read.
      contactName: "Ravi Sharma",
      phone: "9876543210",
      gstNo: "27AXXXX1234A1ZX",
      dlNo: "MH/R/2024/001234",
      foodLicenseNo: "10012345678901",
      address: "Shop 5, Medical Market",
      city: "Mumbai",
      territoryId: "ter1",
      latitude: 19.076,
      longitude: 72.8777,
    }),
    contact: "contactName",
    licence: "dlNo",
  },
  {
    name: "farm",
    model: "farm" as const,
    routes: farmRoutes,
    prefix: "/farms",
    complete: () => ({
      name: "Green Acres",
      ownerName: "Ravi Patil",
      // `contactPerson` — the farm table really does store this one.
      contactPerson: "Ravi Patil",
      phone: "9876543210",
      gstNo: "27AXXXX1234A1ZX",
      drugLicenseNo: "MH/R/2024/001234",
      foodLicenseNo: "10012345678901",
      address: "Village Road",
      city: "Pune",
      territoryId: "ter1",
      latitude: 18.5204,
      longitude: 73.8567,
    }),
    contact: "contactPerson",
    licence: "drugLicenseNo",
  },
];

async function buildApp(t: (typeof TYPES)[number]) {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(t.routes, { prefix: t.prefix });
  return app;
}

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
  for (const model of ["chemist", "farm"] as const) {
    prismaMock[model].create.mockImplementation(async (args: any) => ({
      id: "x1", createdAt: new Date(), tenantId: "t1",
      stockist: null, _count: { secondaryOrders: 0, visits: 0 },
      ...args.data,
    }));
  }
});

for (const t of TYPES) {
  describe(t.name, () => {
    const post = async (payload: Record<string, unknown>) => {
      const app = await buildApp(t);
      return app.inject({ method: "POST", url: t.prefix, payload });
    };
    /** What reached `create`, which is the only thing that is stored. */
    const written = () =>
      prismaMock[t.model].create.mock.calls[0]![0].data as Record<string, unknown>;

    it("creates when everything is filled in", async () => {
      const res = await post(t.complete());
      expect(res.statusCode, res.body).toBe(201);
    });

    // One case per field, driven off the complete payload, so adding a required
    // field to the schema without adding it here shows up as a passing test for
    // a field that is no longer being removed.
    // The map pin is still required: without both coordinates a record never
    // appears in `/tour-plan/nearby`.
    for (const key of ["latitude", "longitude"]) {
      it(`refuses a create with no ${key}`, async () => {
        const payload = t.complete() as Record<string, unknown>;
        delete payload[key];

        const res = await post(payload);

        expect(res.statusCode).toBe(400);
        expect(res.json().message ?? res.json().error).toContain(key);
        expect(prismaMock[t.model].create).not.toHaveBeenCalled();
      });
    }

    // Version 1.3.22 made the contact and statutory fields optional on every
    // client type (API, importer, web and mobile forms together): field teams
    // were blocked from adding a client whose licence numbers they did not have
    // to hand. They are still format-checked when supplied, below. The two
    // types name the contact and licence columns differently, so each type's
    // own key is used.
    for (const key of ["ownerName", "phone", "gstNo", "foodLicenseNo", t.contact, t.licence]) {
      it(`accepts a create with no ${key}`, async () => {
        const payload = t.complete() as Record<string, unknown>;
        delete payload[key];

        const res = await post(payload);

        expect(res.statusCode, res.body).toBe(201);
        expect(written()[key] ?? null).toBeNull();
      });
    }

    it("refuses a blank value as firmly as a missing one", async () => {
      // `"  "` passes a naive presence check and then sits in the column looking
      // like a value that was entered.
      const res = await post({ ...t.complete(), [t.contact]: "   " });
      expect(res.statusCode).toBe(400);
      expect(prismaMock[t.model].create).not.toHaveBeenCalled();
    });

    it("leaves email and the alternate number genuinely optional", async () => {
      // A required email is a field people fill with `na@na.com`, which is
      // worse than blank because it looks like an address. A form that sends
      // every field sends `""` for the ones left blank, and reading that as a
      // bad email would refuse the record for not having one.
      expect((await post(t.complete())).statusCode).toBe(201);
      expect((await post({ ...t.complete(), email: "", phone2: "" })).statusCode).toBe(201);
      expect((await post({ ...t.complete(), email: "not-an-address" })).statusCode).toBe(400);
    });

    it("reduces a phone number to the ten digits the column holds", async () => {
      // The same number typed four ways is one number. Stored verbatim it is
      // four strings, and a duplicate check across them finds nothing.
      await post({ ...t.complete(), phone: "+91 98765 43210", phone2: "09123456789" });
      expect(written().phone).toBe("9876543210");
      expect(written().phone2).toBe("9123456789");
    });

    it("upper-cases the licence numbers, so two rows never differ only in case", async () => {
      await post({ ...t.complete(), gstNo: "27axxxx1234a1zx", [t.licence]: "mh/r/2024/001234" });
      expect(written().gstNo).toBe("27AXXXX1234A1ZX");
      expect(written()[t.licence]).toBe("MH/R/2024/001234");
    });

    it("strips the grouping from an FSSAI number read off the certificate", async () => {
      await post({ ...t.complete(), foodLicenseNo: "100 1234 5678 901" });
      expect(written().foodLicenseNo).toBe("10012345678901");
    });

    it("refuses a malformed statutory number rather than storing it", async () => {
      // Required alone would accept "n/a". These are what an invoice and a
      // schedule-drug audit are raised against.
      for (const bad of [
        { gstNo: "27AXXXX1234A1Z" },
        { [t.licence]: "MH/X/2024/001234" },
        { foodLicenseNo: "1001234567890" },
        { phone: "98765" },
      ]) {
        vi.clearAllMocks();
        beforeEachBody();
        const res = await post({ ...t.complete(), ...bad });
        expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      }
    });

    it("refuses a coordinate outside its legal range", async () => {
      // Not merely wrong data: it reaches `LatLngBounds` on both clients, and
      // flutter_map turns a bounds it cannot fit into `Unsupported operation:
      // Infinity or NaN toInt`, taking the whole map frame down.
      expect((await post({ ...t.complete(), latitude: 500 })).statusCode).toBe(400);
      expect((await post({ ...t.complete(), longitude: -500 })).statusCode).toBe(400);
    });

    it("does not force a record created before these rules to be completed", async () => {
      // The update schemas are `.partial()` deliberately. Requiring the full set
      // on every PATCH would mean a rep correcting a typo in the address has to
      // go and find the FSSAI number first — so the typo stays.
      prismaMock[t.model].findFirst.mockResolvedValue({
        id: "x1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
      });
      prismaMock[t.model].updateMany.mockResolvedValue({ count: 1 });
      prismaMock[t.model].findUnique.mockResolvedValue({
        id: "x1", tenantId: "t1", name: "Old", address: "New Road", city: "Pune",
        territory: "Pune West", territoryId: "ter1", tier: "B",
        latitude: null, longitude: null, createdAt: new Date(),
        stockist: null, _count: { secondaryOrders: 0, visits: 0 },
      });

      const app = await buildApp(t);
      const res = await app.inject({
        method: "PATCH", url: `${t.prefix}/x1`, payload: { address: "New Road" },
      });

      expect(res.statusCode, res.body).toBe(200);
    });

    it("still validates a field the edit does supply", async () => {
      prismaMock[t.model].findFirst.mockResolvedValue({
        id: "x1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
      });

      const app = await buildApp(t);
      const res = await app.inject({
        method: "PATCH", url: `${t.prefix}/x1`, payload: { phone: "98765" },
      });

      expect(res.statusCode).toBe(400);
    });
  });
}

describe("the farm spreadsheet import", () => {
  // Everything the manual form requires, except the map pin.
  const rows = (over: Record<string, unknown> = {}) => [{
    name: "Green Acres",
    ownerName: "S Kumar",
    contactPerson: "Ravi",
    address: "Village Road",
    city: "Pune",
    territoryId: "ter1",
    phone: "9876543210",
    gstNo: "33ABCDE1234F1Z5",
    drugLicenseNo: "TN/R/2024/001234",
    foodLicenseNo: "12345678901234",
    ...over,
  }];

  const bulk = async (body: Record<string, unknown>) => {
    const app = await buildApp(TYPES[1]!);
    return await app.inject({
      method: "POST", url: "/farms/bulk",
      headers: { "x-client-approval-version": "1" },
      payload: body,
    });
  };

  it("accepts a complete row with no map pin, which a spreadsheet cannot carry", async () => {
    const res = await bulk({ rows: rows() });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ created: 1, failed: 0 });
  });

  it("leaves owner, contact and licences optional, exactly as the form does", async () => {
    // Imported farms follow the same rules as typed ones; since 1.3.22 those
    // fields are optional on the form too.
    for (const missing of ["ownerName", "contactPerson", "gstNo", "drugLicenseNo", "foodLicenseNo"]) {
      vi.clearAllMocks();
      beforeEachBody();
      const res = await bulk({ rows: rows({ [missing]: undefined }) });
      expect(res.json(), missing).toMatchObject({ created: 1, failed: 0 });
    }
  });

  it("does not relax the formats, only the requiredness", async () => {
    // A malformed GST number imported in bulk is a hundred malformed ones.
    const res = await bulk({ rows: rows({ gstNo: "27AXXXX1234A1Z" }) });
    expect(res.json()).toMatchObject({ created: 0, failed: 1 });
  });

  it("still insists on a name, which every row can supply", async () => {
    // Address, city and phone became optional in 1.3.22; the name did not.
    const res = await bulk({ rows: rows({ name: "" }) });
    expect(res.json()).toMatchObject({ created: 0, failed: 1 });
  });
});

/** Re-applies the `beforeEach` defaults inside a loop that clears mocks. */
function beforeEachBody() {
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.codeSequence.upsert.mockResolvedValue({ counter: 1 });
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "Pune West" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockImplementation(async (args: any) =>
    args?.where?.accountStatus === "ACTIVE"
      ? { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" }
      : { territory: null });
}
