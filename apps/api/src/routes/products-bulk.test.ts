/**
 * Product master upload, V3: the "Available as sample" column, and Yes/No cells
 * read for what they say. `z.coerce.boolean()` used to turn the text "false"
 * into true, so a sheet saying sampleRestricted = false restricted the product.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, cataloguePermission } = vi.hoisted(() => ({
  cataloguePermission: { value: 'full' },
  prismaMock: {
    $transaction: vi.fn(),
    product: { findFirst: vi.fn(), findMany: vi.fn(), count:vi.fn(), create: vi.fn(), update: vi.fn() },
    productUnitEntry:{findMany:vi.fn(),upsert:vi.fn()},
  },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../lib/storage.js", () => ({ uploadFile: vi.fn(), storageKeys: {}, publicAssetUrl: () => null, requestOrigin: () => null }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock('./rbac.js', () => ({ permissionForUser: vi.fn(async () => cataloguePermission.value) }));

const { productRoutes } = await import("./products.js");

async function buildApp() {
  const app = Fastify();
  const caller = { tenantId: "t1", sub: "u1", role: "admin" };
  const pass = () => async (req: any) => { req.user = caller; };
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", pass);
  app.decorate("requireRoleOrCustody", pass);
  app.decorate("requirePermission", pass);
  app.decorate("jwt", {
    sign: (payload: object) => Buffer.from(JSON.stringify(payload)).toString("base64").padEnd(24, "="),
    verify: (token: string) => JSON.parse(Buffer.from(token, "base64").toString()),
  } as any);
  await app.register(productRoutes, { prefix: "/products" });
  return app;
}

const product = (over: Record<string, unknown> = {}) => ({
  name: "Cardiogard 10", category: "Cardiac", mrp: "120", ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  cataloguePermission.value = 'full';
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  prismaMock.product.findFirst.mockResolvedValue(null);
  prismaMock.product.count.mockResolvedValue(0);
  prismaMock.productUnitEntry.findMany.mockResolvedValue([]);
  prismaMock.productUnitEntry.upsert.mockImplementation(async ({create}) => ({id:'custom',...create}));
  prismaMock.product.create.mockImplementation(async (args: any) => ({ id: "p1", ...args.data }));
});

async function importRows(rows: Array<Record<string, unknown>>) {
  const app = await buildApp();
  const preview = await app.inject({ method: "POST", url: "/products/bulk/validate", payload: { rows } });
  const { token, errors } = preview.json();
  if (!token) return { errors };
  await app.inject({ method: "POST", url: "/products/bulk/commit", payload: { rows, token } });
  return { errors, created: prismaMock.product.create.mock.calls.map((c: any) => c[0].data) };
}

describe("product upload — Yes/No columns", () => {
  it('returns a tenant-scoped searchable catalogue without loose transaction units', async () => {
    const app = await buildApp();
    const response = await app.inject({method:'GET',url:'/products/unit-catalogue'});
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.countUnits).toContainEqual(expect.objectContaining({code:'bottle',aliases:expect.arrayContaining(['btl'])}));
    expect(body.countUnits.some((unit:any)=>unit.code==='l')).toBe(false);
    expect(body.contentUnits).toContainEqual(expect.objectContaining({code:'l'}));
    expect(prismaMock.productUnitEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{tenantId:'t1'}}));
    await app.close();
  });
  it('allows only full Product permission to add custom labels', async () => {
    const app = await buildApp();
    cataloguePermission.value = 'write';
    const payload={kind:'count',singular:'dose kit',plural:'dose kits'};
    expect((await app.inject({method:'POST',url:'/products/unit-catalogue',payload})).statusCode).toBe(403);
    expect(prismaMock.productUnitEntry.upsert).not.toHaveBeenCalled();
    cataloguePermission.value = 'full';
    expect((await app.inject({method:'POST',url:'/products/unit-catalogue',payload})).statusCode).toBe(201);
    expect(prismaMock.productUnitEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({create:expect.objectContaining({tenantId:'t1',code:'dose kit',kind:'count'})}));
    await app.close();
  });
  it('refuses a custom count label that is an existing measurement alias', async () => {
    const app=await buildApp();
    const response=await app.inject({method:'POST',url:'/products/unit-catalogue',payload:{kind:'count',singular:'ltr',plural:'litres'}});
    expect(response.statusCode).toBe(409);
    expect(prismaMock.productUnitEntry.upsert).not.toHaveBeenCalled();
    await app.close();
  });
  it('normalises units and keeps decimal contents separate from balances and legacy pack sizes',async()=>{
    const {created}=await importRows([product({quantityUnit:'BTL',contentQuantity:100.5,contentUnit:'millilitres',productForm:'syrup'})]);
    expect(created![0]).toMatchObject({quantityUnit:'bottle',contentQuantity:100.5,contentUnit:'ml',unitVersion:1,wholePackSampling:true});
    expect(created![0].stock ?? 0).toBe(0);
    expect(created![0].samplePackSize ?? 1).toBe(1);
  });
  it.each([
    {quantityUnit:'bottel'},
    {quantityUnit:'bottle',contentQuantity:100},
    {quantityUnit:'kg'},
    {quantityUnit:'bottle',contentQuantity:-1,contentUnit:'ml'},
    {quantityUnit:'bottle',samplePackSize:10},
  ])('rejects invalid or ambiguous physical definitions during preview: %j',async fields=>{
    const {errors}=await importRows([product(fields)]);
    expect(errors).toHaveLength(1);
    expect(prismaMock.product.create).not.toHaveBeenCalled();
  });
  it("reads Yes and No for what they say", async () => {
    const { created } = await importRows([
      product({ name: "A", availableAsSample: "Yes", sampleRestricted: "No" }),
      product({ name: "B", availableAsSample: "no", sampleRestricted: "false" }),
    ]);
    expect(created![0]).toMatchObject({ sampleEnabled: true, sampleRestricted: false });
    expect(created![1]).toMatchObject({ sampleEnabled: false, sampleRestricted: false });
  });

  it("leaves the sample setting alone for an old V2 file without the column", async () => {
    const { created } = await importRows([product()]);
    expect(created![0]).not.toHaveProperty("sampleEnabled");
  });

  it("reports anything else instead of guessing", async () => {
    const { errors } = await importRows([product({ availableAsSample: "maybe" })]);
    expect(errors[0].error).toMatch(/Yes or No/);
  });

  it("accepts only the three valuation bases the form offers", async () => {
    const { created } = await importRows([product({ sampleValuationBasis: "price_to_stockist" })]);
    expect(created![0]).toMatchObject({ sampleValuationBasis: "price_to_stockist" });
    const { errors } = await importRows([product({ name: "Other", sampleValuationBasis: "market_price" })]);
    expect(errors[0].error).toMatch(/purchase_rate, price_to_stockist or configured_sample_value/);
  });
});
