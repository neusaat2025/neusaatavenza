/**
 * Product-wise and territory targets: totals made of products, territory
 * achievement by the customer's territory, and the bulk upload for every kind.
 */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

/** Equality, `{ in }` and `{ notIn }` — all the where-clauses these services use. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ("in" in cond) return (cond.in as unknown[]).includes(row[key]);
      if ("notIn" in cond) return !(cond.notIn as unknown[]).includes(row[key]);
      return true;
    }
    return row[key] === cond;
  });
}

function table(uniqueOf: (data: Row) => string) {
  const rows: Row[] = [];
  const find = (where: Row) => rows.find((r) => matches(r, where));
  return {
    rows,
    findMany: vi.fn(async (args: Row = {}) => rows.filter((r) => matches(r, args.where))),
    upsert: vi.fn(async (args: Row) => {
      const [, key] = Object.entries(args.where)[0] as [string, Row];
      const existing = rows.find((r) => uniqueOf(r) === uniqueOf(key));
      if (existing) return Object.assign(existing, args.update);
      const created = { id: `id${rows.length + 1}`, ...args.create };
      rows.push(created);
      return created;
    }),
    updateMany: vi.fn(async (args: Row) => {
      const hit = rows.filter((r) => matches(r, args.where));
      hit.forEach((r) => Object.assign(r, args.data));
      return { count: hit.length };
    }),
    deleteMany: vi.fn(async (args: Row) => {
      const keep = rows.filter((r) => !matches(r, args.where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    }),
    groupBy: vi.fn(async (args: Row) => {
      const by = args.by[0] as string;
      const groups = new Map<string, number>();
      rows.filter((r) => matches(r, args.where)).forEach((r) => groups.set(r[by], (groups.get(r[by]) ?? 0) + 1));
      return [...groups].map(([k, n]) => ({ [by]: k, _count: { _all: n } }));
    }),
    aggregate: vi.fn(async (args: Row) => {
      const hit = rows.filter((r) => matches(r, args.where));
      return { _count: { _all: hit.length }, _sum: { amount: hit.reduce((s, r) => s + Number(String(r.amount)), 0) } };
    }),
    find,
  };
}

const { db, access } = vi.hoisted(() => ({ db: {} as Record<string, any>, access: { scoped: null as string[] | null } }));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../lib/access-control.js", () => ({ visibleRepIds: vi.fn(async () => access.scoped) }));

const { resolveLine, saveProductTargets, saveTerritoryTotals, buildDetailBoard } = await import("./sales-target-detail.service.js");
const { saveTargets } = await import("./sales-target.service.js");
const { checkTargetRows, commitTargetRows, targetTemplate, targetBulkSignature } = await import("./sales-target-bulk.service.js");
const { periodFor } = await import("./target-period.js");

const admin = { sub: "admin1", role: "admin", tenantId: "t" };
const reps = [
  { id: "r1", name: "Arun", territoryId: "ter1", territory: { id: "ter1", name: "Salem" }, territoryAssignments: [], managerId: null },
  { id: "r2", name: "Bala", territoryId: "ter2", territory: { id: "ter2", name: "Erode" }, territoryAssignments: [], managerId: null },
];
const products = [
  { id: "p1", name: "Cardiogard 10", ptr: "50.00" },
  { id: "p2", name: "Glucofit 500", ptr: null },
];
const thisMonth = periodFor("monthly", new Date());

beforeEach(() => {
  access.scoped = null;
  const keyOf = (fields: string[]) => (r: Row) => fields.map((f) => r[f]).join("|");
  Object.assign(db, {
    tenant: { findUnique: vi.fn(async () => ({ settings: {} })) },
    user: { findMany: vi.fn(async (args: Row) => reps.filter((r) => !args?.where?.id?.in || args.where.id.in.includes(r.id))) },
    territory: { findMany: vi.fn(async () => [{ id: "ter1", name: "Salem", city: "Salem" }, { id: "ter2", name: "Erode", city: "Erode" }]) },
    product: { findMany: vi.fn(async (args: Row) => products.filter((p) => matches(p, { id: args?.where?.id }))) },
    salesTarget: table(keyOf(["tenantId", "repId", "periodType", "periodKey"])),
    territorySalesTarget: table(keyOf(["tenantId", "territoryId", "periodType", "periodKey"])),
    productSalesTarget: table(keyOf(["tenantId", "ownerType", "ownerId", "productId", "periodType", "periodKey"])),
    secondaryOrder: { groupBy: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (arg: any) => (typeof arg === "function" ? arg(db) : Promise.all(arg))),
  });
});

describe("a product line", () => {
  it("takes units, a value, or both — units alone are priced at PTR", () => {
    expect(resolveLine({ productId: "p1", quantity: 10 }, 50)).toEqual({ productId: "p1", quantity: 10, amount: 500, fromPtr: true });
    expect(resolveLine({ productId: "p1", quantity: 10, amount: 450 }, 50)).toMatchObject({ amount: 450, fromPtr: false });
    expect(resolveLine({ productId: "p1", amount: 1200.555 }, null)).toMatchObject({ quantity: null, amount: 1200.56 });
    expect(resolveLine({ productId: "p2", quantity: 10 }, null)).toEqual({ error: expect.stringMatching(/no PTR/) });
    expect(resolveLine({ productId: "p1" }, 50)).toEqual({ error: "Enter units, a value, or both" });
  });
});

describe("a total made of products", () => {
  const save = (lines: Array<{ productId: string; quantity?: number; amount?: number }>) =>
    saveProductTargets({ actor: admin, ownerType: "rep", ownerId: "r1", periodType: "monthly", periodKey: thisMonth.key, lines });

  it("becomes the sum of the rep's product values, and is locked", async () => {
    const result = await save([{ productId: "p1", quantity: 100 }, { productId: "p2", amount: 2500 }]);
    expect(result).toMatchObject({ saved: 2, total: 7500 });
    expect(db.salesTarget.rows[0]).toMatchObject({ repId: "r1", fromProducts: true });
    expect(Number(String(db.salesTarget.rows[0].amount))).toBe(7500);

    // Typing a total for that rep is refused, and said so.
    const typed = await saveTargets({ tenantId: "t", setById: "admin1", user: admin, periodType: "monthly", periodKey: thisMonth.key,
      entries: [{ repId: "r1", amount: 1 }, { repId: "r2", amount: 900 }] });
    expect(typed).toMatchObject({ saved: 1, skipped: 1, lockedByProducts: 1 });
    expect(Number(String(db.salesTarget.find({ repId: "r1" })!.amount))).toBe(7500);
  });

  it("drops products left out of the grid, and unlocks the total when none remain", async () => {
    await save([{ productId: "p1", quantity: 100 }, { productId: "p2", amount: 2500 }]);
    await save([{ productId: "p1", quantity: 10 }]);
    expect(db.productSalesTarget.rows.map((r: Row) => r.productId)).toEqual(["p1"]);
    expect(Number(String(db.salesTarget.rows[0].amount))).toBe(500);
    await save([]);
    expect(db.salesTarget.rows[0].fromProducts).toBe(false);
  });

  it("refuses a rep outside the caller's team", async () => {
    access.scoped = ["r2"];
    await expect(save([{ productId: "p1", quantity: 1 }])).rejects.toThrow(/not in your scope/);
  });
});

describe("territory totals", () => {
  it("skip a territory made of products and one outside scope", async () => {
    db.territorySalesTarget.rows.push({ tenantId: "t", territoryId: "ter1", periodType: "monthly", periodKey: thisMonth.key, amount: 900, fromProducts: true });
    access.scoped = ["r1", "r2"];
    const result = await saveTerritoryTotals({ actor: { ...admin, role: "manager" }, periodType: "monthly", periodKey: thisMonth.key,
      entries: [{ territoryId: "ter1", amount: 5 }, { territoryId: "ter2", amount: 800 }, { territoryId: "elsewhere", amount: 1 }] });
    expect(result).toMatchObject({ saved: 1, skipped: 2, lockedByProducts: 1 });
  });
});

describe("territory achievement", () => {
  it("follows the customer's territory, and keeps unassigned customers visible", async () => {
    db.$queryRaw.mockResolvedValueOnce([
      { territoryId: "ter1", amount: "1500.50", orders: 3n },
      { territoryId: null, amount: "200", orders: 1n },
    ]);
    const board = await buildDetailBoard({ actor: admin, kind: "territory_total", periodKey: thisMonth.key, editable: true });
    expect(board.owners.find((o) => o.ownerId === "ter1")).toMatchObject({ achieved: 1500.5, orders: 3 });
    expect(board.unassigned).toEqual({ achieved: 200, orders: 1 });

    const sql = (db.$queryRaw.mock.calls[0] as any[])[0];
    const text = sql.strings.join("?");
    expect(text).toContain(`WHEN 'doctor' THEN d."territoryId"`);
    expect(text).toContain(`COALESCE(o."customerId", o."chemistId")`);
    expect(sql.values).toContain("t");
  });

  it("shows products sold for one owner beside their targets", async () => {
    db.$queryRaw.mockImplementation(async (sql: any) =>
      sql.strings.join("?").includes(`"productId"`) ? [{ ownerId: "r1", productId: "p1", units: 40n, amount: "1900.00" }] : []);
    await saveProductTargets({ actor: admin, ownerType: "rep", ownerId: "r1", periodType: "monthly", periodKey: thisMonth.key, lines: [{ productId: "p1", quantity: 100 }] });
    const board = await buildDetailBoard({ actor: admin, kind: "rep_products", periodKey: thisMonth.key, ownerId: "r1", editable: true });
    expect(board.owner!.lines.find((l) => l.productId === "p1")).toMatchObject({
      target: { units: 100, amount: 5000, fromPtr: true },
      achieved: { units: 40, amount: 1900 },
    });
    expect(board.owners.find((o) => o.ownerId === "r1")).toMatchObject({ target: 5000, fromProducts: true, productCount: 1 });
  });
});

describe("bulk upload", () => {
  const row = (n: number, values: Record<string, string>) => ({ row: n, values });

  it("checks every row of a product upload and names what to fix", async () => {
    const checked = await checkTargetRows(admin, "rep_products", [
      row(2, { "Period *": thisMonth.label, "Rep *": "arun", "Product *": "Cardio", "Units": "120", "Value (₹)": "" }),
      row(3, { "Period *": thisMonth.key, "Rep *": "Bala", "Product *": "Glucofit 500", "Units": "10", "Value (₹)": "" }),
      row(4, { "Period *": thisMonth.label, "Rep *": "Arun", "Product *": "Cardiogard 10", "Units": "5", "Value (₹)": "" }),
      row(5, { "Period *": "Feb 1999", "Rep *": "Arun", "Product *": "Glucofit 500", "Units": "", "Value (₹)": "100" }),
      row(6, { "Period *": thisMonth.label, "Rep *": "Arun", "Product *": "Glucofit 500", "Units": "", "Value (₹)": "1,250" }),
    ]);
    expect(checked.rows.map((r) => r.status)).toEqual(["ready", "error", "error", "error", "ready"]);
    expect(checked.rows[1]!.errors[0]!.message).toMatch(/no PTR/);
    expect(checked.rows[2]!.errors[0]!.message).toBe("repeats row 2 — keep one row per product, rep and period");
    expect(checked.rows[3]!.errors[0]!.message).toMatch(/not an available period/);
    expect(checked.inputs.get(2)!.line).toMatchObject({ quantity: 120, amount: 6000, fromPtr: true });
    expect(checked.inputs.get(6)!.line).toMatchObject({ amount: 1250 });
  });

  it("saves good rows, keeps other products, re-totals, and a retry doubles nothing", async () => {
    await saveProductTargets({ actor: admin, ownerType: "rep", ownerId: "r1", periodType: "monthly", periodKey: thisMonth.key, lines: [{ productId: "p2", amount: 1000 }] });
    const rows = [row(2, { "Period *": thisMonth.label, "Rep *": "Arun", "Product *": "Cardiogard 10", "Units": "10", "Value (₹)": "" })];
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await commitTargetRows(admin, "rep_products", await checkTargetRows(admin, "rep_products", rows));
      expect(result.summary).toEqual({ created: 1, failed: 0, skipped: 0 });
    }
    expect(db.productSalesTarget.rows).toHaveLength(2);
    expect(Number(String(db.salesTarget.find({ repId: "r1" })!.amount))).toBe(1500);
  });

  it("refuses a typed total where the products make it", async () => {
    db.territorySalesTarget.rows.push({ tenantId: "t", territoryId: "ter1", periodType: "monthly", periodKey: thisMonth.key, amount: 900, fromProducts: true });
    const checked = await checkTargetRows(admin, "territory_total", [
      row(2, { "Period *": thisMonth.label, "Territory *": "Salem", "Target (₹) *": "1000" }),
      row(3, { "Period *": thisMonth.label, "Territory *": "Erode", "Target (₹) *": "2000" }),
    ]);
    expect(checked.rows[0]!.errors[0]!.message).toMatch(/sum of this headquarter's product targets/);
    const result = await commitTargetRows(admin, "territory_total", checked);
    expect(result.summary.created).toBe(1);
    expect(Number(String(db.territorySalesTarget.find({ territoryId: "ter2" })!.amount))).toBe(2000);
  });

  it("builds a template with its signature, period list and narrowing dropdowns", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await targetTemplate(admin, "territory_products", db as never) as never);
    expect(book.getWorksheet("_meta")!.getCell("B1").value).toBe(targetBulkSignature("territory_products"));
    expect(book.getWorksheet("Targets")!.getRow(1).values).toEqual([undefined, "Period *", "Headquarter *", "Product *", "Units", "Value (₹)"]);
    expect(book.getWorksheet("Periods")!.getColumn(1).values).toContain(thisMonth.label);
    expect(book.getWorksheet("Targets")!.getCell("C9").dataValidation.formulae![0]).toContain("$C9&");
    expect(book.definedNames.getRanges("OwnerList").ranges[0]).toMatch(/^'?Headquarters'?!\$A\$2/);
    // Builds and re-reads a whole workbook: about 2 s alone, but past the 5 s
    // default when the full suite runs alongside it.
  }, 20_000);
});
