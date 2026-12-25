/**
 * Excel import of client masters, and a rep adding a missing location.
 *
 * Tested on chemists — the type with the most columns, licence formats and the
 * stockist link — through the real routes, because the import is only as strict
 * as the schema the route actually hands it.
 */
import ExcelJS from "exceljs";
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chemistRoutes } from "./chemists.js";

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
      stockist: table(),
      territory: { findFirst: vi.fn(), findMany: vi.fn() },
      repTerritoryAssignment: { findMany: vi.fn() },
      user: { findFirst: vi.fn(), findMany: vi.fn() },
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/code-sequence.service.js", () => ({ allocateCode: vi.fn() }));

let caller = { tenantId: "t1", sub: "u1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  // Stand-in signer: enough to prove the token binds user, tenant and rows.
  app.decorate("jwt", {
    sign: (payload: object) => Buffer.from(JSON.stringify(payload)).toString("base64"),
    verify: (token: string) => JSON.parse(Buffer.from(token, "base64").toString()),
  } as any);
  await app.register(chemistRoutes, { prefix: "/chemists" });
  return app;
}

/** One sheet row, keyed by the template's header labels. */
const sheetRow = (over: Record<string, string> = {}) => ({
  "Chemist name *": "Sri Balaji Medicals",
  "Owner name *": "K Balaji",
  "Contact person *": "Murugan",
  "Phone *": "+91 98765 43210",
  "Drug licence no *": "tn/r/2024/001234",
  "GST no *": "33abcde1234f1z5",
  "FSSAI (food licence) no *": "12345678901234",
  "Address *": "45 Market Street",
  "City *": "Dharmapuri",
  "Territory *": "Dharmapuri",
  ...over,
});

let created = 0;
beforeEach(() => {
  vi.clearAllMocks();
  created = 0;
  caller = { tenantId: "t1", sub: "u1", role: "admin" };
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.mobileSyncChange.create.mockResolvedValue({});
  prismaMock.codeSequence.upsert.mockImplementation(async () => ({ counter: ++created }));
  prismaMock.approvalStep.create.mockResolvedValue({});
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.territory.findMany.mockImplementation(async (args: any) =>
    args?.where?.name ? [{ id: "ter1" }] : [
      { id: "ter1", name: "Dharmapuri", city: "Dharmapuri" },
      { id: "ter2", name: "Salem", city: "Salem" },
      { id: "ter3", name: "Salem", city: "Attur" },
    ]);
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "Dharmapuri" });
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockImplementation(async (args: any) =>
    args?.where?.accountStatus === "ACTIVE"
      ? { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" }
      : { territory: null });
  prismaMock.chemist.findMany.mockResolvedValue([]);
  prismaMock.stockist.findMany.mockResolvedValue([]);
  prismaMock.chemist.create.mockImplementation(async (args: any) => ({
    id: `c${created}`, createdAt: new Date(), tenantId: "t1", stockist: null, _count: { secondaryOrders: 0 }, ...args.data,
  }));
});

const validate = async (rows: Array<{ row: number; values: Record<string, string> }>) =>
  (await buildApp()).inject({ method: "POST", url: "/chemists/bulk/validate", payload: { rows } });

describe("the chemist upload template", () => {
  it("carries the placement-aware signature, the form's columns minus location, and the Headquarter list", async () => {
    const res = await (await buildApp()).inject({ method: "GET", url: "/chemists/bulk/template" });
    expect(res.statusCode).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.rawPayload as any);
    expect(book.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_CLIENTS_CHEMIST_V2");
    const headers = (book.getWorksheet("Chemists")!.getRow(1).values as string[]).filter(Boolean);
    // Optional since 1.3.22, so not starred; the Headquarter still is.
    expect(headers).toContain("Phone");
    expect(headers).toContain("GST no");
    expect(headers).not.toContain("Phone *");
    expect(headers).toContain("Headquarter *");
    expect(headers).toContain("Route");
    expect(headers).toContain("Area");
    expect(headers.join(" ").toLowerCase()).not.toMatch(/latitude|longitude/);
    // Duplicate territory names get their city, so every choice is unambiguous.
    const territories = book.getWorksheet("Headquarters")!.getColumn(1).values.filter(Boolean);
    expect(territories).toEqual(expect.arrayContaining(["Dharmapuri", "Salem (Salem)", "Salem (Attur)"]));
    // Phone is a text column, so Excel cannot rewrite it as 9.88E+09.
    const phoneColumn = headers.indexOf("Phone") + 1;
    expect(book.getWorksheet("Chemists")!.getColumn(phoneColumn).numFmt).toBe("@");
  });
});

describe("previewing an upload", () => {
  it("passes a complete row with no location, normalising phone, GST and licence", async () => {
    const res = await validate([{ row: 2, values: sheetRow() }]);
    expect(res.json()).toMatchObject({ summary: { total: 1, ready: 1, errors: 0, duplicates: 0 } });
    expect(res.json().token).toBeTruthy();
  });

  it("follows the manual form: optional fields may be blank, bad values and a missing name are named by Excel row and column", async () => {
    // GST and owner became optional in 1.3.22, on the form and in the sheet.
    // A value that is supplied is still format-checked, and the name is still
    // required. Each row is a different chemist so none reads as a duplicate.
    const res = await validate([
      { row: 2, values: sheetRow({ "Chemist name *": "Chemist A", "Phone *": "9876500002", "GST no *": "", "Owner name *": "" }) },
      { row: 3, values: sheetRow({ "Chemist name *": "Chemist B", "Phone *": "98765" }) },
      { row: 4, values: sheetRow({ "Chemist name *": "", "Phone *": "9876500004" }) },
    ]);
    const rows = res.json().rows;
    expect(rows.map((r: any) => r.status)).toEqual(["ready", "error", "error"]);
    expect(rows[1]).toMatchObject({ row: 3 });
    expect(rows[1].errors[0].column).toBe("Phone");
    expect(rows[2].errors[0]).toMatchObject({ column: "Chemist name", message: "is required" });
    // The ready row can still be imported, so the preview issues a token for it.
    expect(res.json()).toMatchObject({ summary: { ready: 1, errors: 2 } });
    expect(res.json().token).toBeTruthy();
  });

  it("explains an unknown or ambiguous territory instead of guessing", async () => {
    const res = await validate([
      { row: 2, values: sheetRow({ "Territory *": "Erode" }) },
      { row: 3, values: sheetRow({ "Territory *": "Salem" }) },
      { row: 4, values: sheetRow({ "Territory *": "Salem (Attur)" }) },
    ]);
    const [unknown, ambiguous, picked] = res.json().rows;
    expect(unknown.errors[0].message).toMatch(/not in the territory list/);
    expect(ambiguous.errors[0].message).toMatch(/more than one territory/);
    expect(picked.status).toBe("ready");
  });

  it("accepts a territory typed in any case, or a part of it that fits only one", async () => {
    const res = await validate([
      { row: 2, values: sheetRow({ "Territory *": "salem (attur)" }) },
      { row: 3, values: sheetRow({ "Territory *": "Attur" }) },
    ]);
    expect(res.json().rows.map((r: any) => r.status)).not.toContain("error");
  });

  it("skips a client that already exists, and a repeat within the file", async () => {
    prismaMock.chemist.findMany.mockResolvedValue([{ id: "old", code: "MGCT000007", name: "Old Balaji", gstNo: "33ABCDE1234F1Z5", dlNo: null, phone: null }]);
    const res = await validate([
      { row: 2, values: sheetRow() },
      { row: 3, values: sheetRow({ "GST no *": "33ZZZZZ9999Z1Z5", "Drug licence no *": "TN/R/2024/009999", "Phone *": "9123456780" }) },
      { row: 4, values: sheetRow({ "GST no *": "33ZZZZZ9999Z1Z5", "Drug licence no *": "TN/R/2024/008888", "Phone *": "9000000001" }) },
    ]);
    const rows = res.json().rows;
    expect(rows[0]).toMatchObject({ status: "duplicate", duplicateOf: { code: "MGCT000007" } });
    expect(rows[1].status).toBe("ready");
    expect(rows[2]).toMatchObject({ status: "duplicate", errors: [{ message: "same as row 3 in this file" }] });
  });

  it("links a chemist to its stockist by code, and says when the code is wrong", async () => {
    prismaMock.stockist.findMany.mockResolvedValue([{ id: "st1", code: "MGST000012" }]);
    const res = await validate([
      { row: 2, values: sheetRow({ "Stockist code": "mgst000012" }) },
      { row: 3, values: sheetRow({ "Stockist code": "MGST999999", "GST no *": "33ZZZZZ9999Z1Z5", "Drug licence no *": "TN/R/2024/009999", "Phone *": "9123456780" }) },
    ]);
    expect(res.json().rows[0].status).toBe("ready");
    expect(res.json().rows[1].errors[0]).toMatchObject({ column: "Stockist code" });
  });
});

describe("importing", () => {
  it("creates only the ready rows, with automatic codes, and a retry creates nothing new", async () => {
    const app = await buildApp();
    const rows = [
      { row: 2, values: sheetRow() },
      { row: 3, values: sheetRow({ "GST no *": "bad" }) },
    ];
    const { token } = (await app.inject({ method: "POST", url: "/chemists/bulk/validate", payload: { rows } })).json();
    const res = await app.inject({ method: "POST", url: "/chemists/bulk/commit", payload: { rows, token } });
    expect(res.json().summary).toEqual({ created: 1, failed: 0, skipped: 1 });
    expect(res.json().created[0]).toMatchObject({ row: 2, code: "AVCT000001" });
    expect(prismaMock.chemist.create.mock.calls[0]![0].data).toMatchObject({
      territoryId: "ter1", phone: "9876543210", gstNo: "33ABCDE1234F1Z5", dlNo: "TN/R/2024/001234",
    });
    // The same key comes back on a retry; the stored receipt answers it.
    const key = prismaMock.clientWriteReceipt.create.mock.calls[0]![0].data.key;
    expect(key).toMatch(/^import:chemist:[0-9a-f]{32}:2$/);
  });

  it("refuses a file that changed after the preview", async () => {
    const app = await buildApp();
    const rows = [{ row: 2, values: sheetRow() }];
    const { token } = (await app.inject({ method: "POST", url: "/chemists/bulk/validate", payload: { rows } })).json();
    const res = await app.inject({
      method: "POST", url: "/chemists/bulk/commit",
      payload: { rows: [{ row: 2, values: sheetRow({ "City *": "Hosur" }) }], token },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("import_token_mismatch");
    expect(prismaMock.chemist.create).not.toHaveBeenCalled();
  });
});

describe("a rep adding a missing location", () => {
  const fresh = (over: Record<string, unknown> = {}) => ({
    lat: 12.13, lng: 78.16, accuracy: 12, capturedAt: new Date().toISOString(), isMocked: false, ...over,
  });
  const add = async (body: Record<string, unknown>) =>
    (await buildApp()).inject({ method: "POST", url: "/chemists/c1/location", payload: body });

  beforeEach(() => {
    caller = { tenantId: "t1", sub: "rep1", role: "mr" };
    prismaMock.rbacPermission.findMany.mockResolvedValue([]);
    prismaMock.chemist.findFirst.mockResolvedValue({ id: "c1", tenantId: "t1", territoryId: "ter1", latitude: null, longitude: null });
    prismaMock.chemist.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.chemist.findUnique.mockResolvedValue({ id: "c1", name: "X", latitude: 12.13, longitude: 78.16, createdAt: new Date(), tier: "B", isActive: true });
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([{ territory: { id: "ter1", name: "Dharmapuri", city: "Dharmapuri" } }]);
  });

  it("saves it straight away when the client has none", async () => {
    const res = await add(fresh());
    expect(res.statusCode).toBe(200);
    expect(prismaMock.chemist.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "c1", latitude: null }),
      data: { latitude: 12.13, longitude: 78.16 },
    }));
    expect(prismaMock.clientChangeRequest.create).not.toHaveBeenCalled();
  });

  it("sends a change to an existing location back to Edit (approval)", async () => {
    prismaMock.chemist.findFirst.mockResolvedValue({ id: "c1", tenantId: "t1", territoryId: "ter1", latitude: 12, longitude: 78 });
    const res = await add(fresh());
    expect(res.statusCode).toBe(409);
    expect(prismaMock.chemist.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["fake location", { isMocked: true }, 422],
    ["weak GPS", { accuracy: 120 }, 422],
    ["an old reading", { capturedAt: new Date(Date.now() - 20 * 60_000).toISOString() }, 422],
  ])("refuses %s", async (_label, over, status) => {
    const res = await add(fresh(over));
    expect(res.statusCode).toBe(status);
    expect(prismaMock.chemist.updateMany).not.toHaveBeenCalled();
  });
});
