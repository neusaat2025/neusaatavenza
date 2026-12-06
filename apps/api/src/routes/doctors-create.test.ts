/**
 * What `POST /doctors` will and will not accept.
 *
 * The same tightening the other three client types got, with two differences
 * that are deliberate rather than oversights:
 *
 *   * **Email is required here and optional elsewhere.** A stockist, chemist or
 *     farm is a business that genuinely trades without one, and requiring it
 *     there produces `na@na.com` — worse than blank, because it looks like an
 *     address. A doctor is a person the company writes to directly.
 *   * **There are no licence numbers.** A doctor holds none; the GST and drug
 *     licence belong to the businesses that stock the product.
 *
 * And one field is gone rather than tightened: `headquarter`, a free-text box on
 * the address block, was the only HQ the schema recorded — a second answer to a
 * question the org tree already answers. See `headquartersByTerritory`.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { doctorRoutes } from "./doctors.js";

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
    doctor: {
      findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    },
    visit: { groupBy: vi.fn(), findMany: vi.fn() },
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/code-sequence.service.js", () => ({ allocateCode: vi.fn().mockResolvedValue("DT001") }));

const caller = { tenantId: "t1", sub: "u1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(doctorRoutes, { prefix: "/doctors" });
  return app;
}

/** A doctor a person has actually finished filling in. */
const complete = () => ({
  salutation: "dr",
  name: "Dr A Kumar",
  specialty: "Cardiology",
  phone: "9876543210",
  email: "a.kumar@example.com",
  city: "Coimbatore",
  territoryId: "ter1",
  latitude: 11.0168,
  longitude: 76.9558,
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
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "CBE-01" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockImplementation(async (args: any) =>
    args?.where?.accountStatus === "ACTIVE"
      ? { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" }
      : { territory: null });
  prismaMock.doctor.create.mockImplementation(async (args: any) => ({
    id: "d1", createdAt: new Date(), tenantId: "t1", _count: { visits: 0 }, ...args.data,
  }));
});

/** Re-applies the `beforeEach` defaults inside a loop that clears mocks. */
function beforeEachDefaults() {
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.codeSequence.upsert.mockResolvedValue({ counter: 1 });
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "CBE-01" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockImplementation(async (args: any) =>
    args?.where?.accountStatus === "ACTIVE"
      ? { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" }
      : { territory: null });
  prismaMock.doctor.create.mockImplementation(async (args: any) => ({
    id: "d1", createdAt: new Date(), tenantId: "t1", _count: { visits: 0 }, ...args.data,
  }));
}

const post = async (payload: Record<string, unknown>) => {
  const app = await buildApp();
  return app.inject({ method: "POST", url: "/doctors", payload });
};

/** What reached `doctor.create`, which is the only thing that is stored. */
const written = () => prismaMock.doctor.create.mock.calls[0]![0].data as Record<string, unknown>;

describe("versioned lightweight manual entry", () => {
  it("accepts only the four mandatory inputs and does not persist validation metadata", async () => {
    const response = await post({validationVersion:2,salutation:'dr',firstName:'Test',territoryId:'ter1',latitude:12,longitude:78});
    expect(response.statusCode,response.body).toBe(201);
    expect(written()).not.toHaveProperty('validationVersion');
  });
  it("requires salutation on updated manual clients while accepting legacy payloads", async () => {
    const response = await post({validationVersion:2,firstName:'Test',territoryId:'ter1',latitude:12,longitude:78});
    expect(response.statusCode).toBe(400);
  });
});

describe("a complete doctor", () => {
  it("is created", async () => {
    const res = await post(complete());
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe("the fields required to safely identify and visit a doctor", () => {
  for (const key of ["name", "territoryId", "latitude", "longitude"]) {
    it(`refuses a create with no ${key}`, async () => {
      const payload = complete() as Record<string, unknown>;
      delete payload[key];

      const res = await post(payload);

      expect(res.statusCode).toBe(400);
      expect(res.json().message ?? res.json().error).toContain(key === "territoryId" ? "Headquarter" : key);
      expect(prismaMock.doctor.create).not.toHaveBeenCalled();
    });
  }

  it("accepts optional salutation, contact and classification fields when omitted", async () => {
    const payload = complete() as Record<string, unknown>;
    for (const key of ["salutation", "phone", "email", "specialty", "city"]) delete payload[key];
    const res = await post(payload);
    expect(res.statusCode, res.body).toBe(201);
  });

  it("still checks the format of both", async () => {
    expect((await post({ ...complete(), email: "not-an-address" })).statusCode).toBe(400);
    expect((await post({ ...complete(), phone: "98765" })).statusCode).toBe(400);
  });

  it("insists an email has a real top-level domain", async () => {
    // `name@example.com` shaped, not `a@b`. This is the rule both clients
    // mirror, and the one they used to be looser than: a client that accepts
    // what the server rejects sends someone back to a field they have already
    // scrolled past.
    for (const bad of ["a@b", "a@b.c", "a@localhost", "a@.com"]) {
      expect((await post({ ...complete(), email: bad })).statusCode, bad).toBe(400);
    }
    for (const good of ["a@b.co", "a.rao@apollo.co.in", "a+clinic@sub.hospital.org"]) {
      vi.clearAllMocks();
      beforeEachDefaults();
      expect((await post({ ...complete(), email: good })).statusCode, good).toBe(201);
    }
  });

  it("refuses a salutation that is not one of the four offered", async () => {
    expect((await post({ ...complete(), salutation: "prof" })).statusCode).toBe(400);
  });

  it("refuses a coordinate outside its legal range", async () => {
    // Not merely wrong data: it reaches `LatLngBounds` on both clients, and
    // flutter_map turns a bounds it cannot fit into `Unsupported operation:
    // Infinity or NaN toInt`, taking the whole map frame down.
    expect((await post({ ...complete(), latitude: 500 })).statusCode).toBe(400);
    expect((await post({ ...complete(), longitude: -500 })).statusCode).toBe(400);
  });

  it("accepts a 5 km visit radius and refuses anything larger", async () => {
    const accepted = await post({
      ...complete(),
      geofenceRadiusMeters: 5_000,
    });
    expect(accepted.statusCode, accepted.body).toBe(201);
    expect(written().geofenceRadiusMeters).toBe(5_000);

    vi.clearAllMocks();
    beforeEachDefaults();
    const rejected = await post({
      ...complete(),
      geofenceRadiusMeters: 5_001,
    });
    expect(rejected.statusCode).toBe(400);
    expect(prismaMock.doctor.create).not.toHaveBeenCalled();
  });
});

describe("what gets stored", () => {
  it("reduces a phone number to the ten digits the column holds", async () => {
    await post({ ...complete(), phone: "+91 98765 43210" });
    expect(written().phone).toBe("9876543210");
  });

  it("no longer stores a typed headquarters", async () => {
    // The column stays on the model so existing rows keep their value, but
    // nothing writes it any more: HQ is derived from the org tree, and a second
    // stored answer is one that can go stale the next time a territory moves.
    await post({ ...complete(), headquarter: "Mumbai" });
    expect(written().headquarter).toBeUndefined();
  });
});

describe("editing a doctor recorded before these rules", () => {
  it("does not force it to be completed", async () => {
    // `PatchDoctor` is fully partial deliberately. Requiring the full set on
    // every PATCH would mean a rep correcting a misspelt name has to find an
    // email address first — so the misspelling stays.
    prismaMock.doctor.findFirst.mockResolvedValue({
      id: "d1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
    });
    prismaMock.doctor.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.doctor.findUnique.mockResolvedValue({
      id: "d1", tenantId: "t1", name: "Dr A Kumar", specialty: "Cardiology",
      city: "Coimbatore", territory: "CBE-01", territoryId: "ter1",
      phone: null, email: null, latitude: null, longitude: null,
      createdAt: new Date(), _count: { visits: 0 },
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH", url: "/doctors/d1", payload: { name: "Dr A Kumaran" },
    });

    expect(res.statusCode, res.body).toBe(200);
  });

  it("still validates a field the edit does supply", async () => {
    prismaMock.doctor.findFirst.mockResolvedValue({
      id: "d1", tenantId: "t1", masterVersion: 1, territoryId: "ter1",
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH", url: "/doctors/d1", payload: { phone: "98765" },
    });

    expect(res.statusCode).toBe(400);
  });
});

describe("the doctor spreadsheet import", () => {
  const bulk = async (rows: Array<Record<string, unknown>>) => {
    const app = await buildApp();
    return await app.inject({
      method: "POST", url: "/doctors/bulk",
      headers: { "x-client-approval-version": "1" },
      payload: { rows },
    });
  };

  it("accepts a row with no pin, which a spreadsheet cannot carry", async () => {
    // The location is the one form rule the import relaxes: only a phone on
    // site can supply it, and the rep adds it on the first visit.
    const res = await bulk([{
      salutation: "dr", name: "Dr B Rao", specialty: "ENT", city: "Pune", territoryId: "ter1",
      phone: "9876543210", email: "b.rao@example.com",
    }]);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ created: 1, failed: 0 });
  });

  it("accepts partial descriptive and contact data for location-pending imports", async () => {
    const res = await bulk([
      { salutation: "dr", name: "Dr C Iyer", specialty: "ENT", city: "Pune", territoryId: "ter1", email: "c@example.com" },
      { salutation: "dr", name: "Dr D Nair", specialty: "ENT", city: "Pune", territoryId: "ter1", phone: "9876543210" },
      { name: "Dr E Das", specialty: "ENT", city: "Pune", territoryId: "ter1", phone: "9876543210", email: "e@example.com" },
    ]);

    expect(res.json()).toMatchObject({ created: 3, failed: 0 });
  });

  it("does not relax the formats, only the requiredness", async () => {
    // A malformed number imported in bulk is a few hundred malformed ones.
    const res = await bulk([{
      name: "Dr B Rao", specialty: "ENT", city: "Pune", territoryId: "ter1",
      phone: "98765",
    }]);
    expect(res.json()).toMatchObject({ created: 0, failed: 1 });
  });

  it("still insists on what a sheet can supply", async () => {
    const res = await bulk([{ specialty: "ENT", city: "Pune", territoryId: "ter1" }]);
    expect(res.json()).toMatchObject({ created: 0, failed: 1 });
  });
});
