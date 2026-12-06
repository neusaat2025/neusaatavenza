/**
 * Samples: the "Available as sample" switch, the sample-receipt template and
 * the bulk transfer to territories.
 */
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { batchReceiptWorkbook } from "./inventory-workbooks.service.js";
import { receiveBatch } from "./inventory-batches.service.js";
import { checkTransfers, productChoices, transferTemplate } from "./sample-transfer-import.service.js";

vi.mock("../db.js", () => ({ prisma: {} }));

/** A warehouse with two sample products and one product that is not a sample. */
function fakeDb(stock: Record<string, number>) {
  return {
    territory: { findMany: vi.fn().mockResolvedValue([
      { id: "t1", name: "Dharmapuri", city: "Dharmapuri" },
      { id: "t2", name: "Salem", city: "Salem" },
    ]) },
    product: { findMany: vi.fn().mockResolvedValue([
      { id: "p1", name: "Cardiogard 10", sampleEnabled: true },
      { id: "p2", name: "Glucofit 500", sampleEnabled: true },
      { id: "p3", name: "Pain Gel", sampleEnabled: false },
    ]) },
    productBatch: { groupBy: vi.fn().mockResolvedValue(Object.entries(stock).map(([productId, qty]) => ({ productId, _sum: { availableQty: qty } }))) },
    tenant: { findUnique: vi.fn().mockResolvedValue({ settings: {} }) },
  } as never;
}
const row = (n: number, territory: string, product: string, quantity: string) =>
  ({ row: n, values: { "Territory *": territory, "Product *": product, "Quantity *": quantity } });

describe("bulk transfer to territories", () => {
  it("checks warehouse stock cumulatively down the file", async () => {
    const result = await checkTransfers(fakeDb({ p1: 100 }), "tenant", [
      row(2, "Dharmapuri", "Cardiogard 10 [ID: p1]", "60"),
      row(3, "Salem", "Cardiogard 10 [ID: p1]", "50"),
      row(4, "Salem", "Cardiogard 10", "40"),
    ]);
    expect(result.rows.map((r) => r.status)).toEqual(["ready", "error", "ready"]);
    // Row 3 is checked against what row 2 leaves (40), not the full 100.
    expect(result.rows[1]!.errors[0]!.message).toBe("only 40 left in the warehouse after the rows above");
    expect(result.inputs.get(2)).toMatchObject({ territoryId: "t1", productId: "p1", quantity: 60 });
  });

  it("refuses a product not set up as a sample, an unknown territory and a bad quantity", async () => {
    const result = await checkTransfers(fakeDb({ p1: 100, p3: 100 }), "tenant", [
      row(2, "Dharmapuri", "Pain Gel", "5"),
      row(3, "Erode", "Cardiogard 10", "5"),
      row(4, "Salem", "Cardiogard 10", "2.5"),
      row(5, "Salem", "Glucofit 500", "5"),
    ]);
    expect(result.rows[0]!.errors[0]!.message).toMatch(/not set up as a sample/);
    expect(result.rows[1]!.errors[0]!.message).toMatch(/not in the Headquarter list/);
    expect(result.rows[2]!.errors[0]!.message).toMatch(/whole number/);
    expect(result.rows[3]!.errors[0]!.message).toBe("no usable sample stock left in the warehouse");
    expect(result.summary).toMatchObject({ total: 4, ready: 0, errors: 4 });
  });

  it("offers only sample products in the template, with a signature", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await transferTemplate([{ label: "Dharmapuri" }], [{ id: "p1", name: "Cardiogard 10" }]) as never);
    expect(book.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_SAMPLE_TRANSFERS_V1");
    expect(book.getWorksheet("Sample products")!.getCell("A2").value).toBe("Cardiogard 10");
    expect(book.getWorksheet("Headquarters")!.getCell("A2").value).toBe("Dharmapuri");
    expect(book.getWorksheet('Product units')!.getCell('C1').value).toBe('Unit');
  });

  it("narrows each dropdown to the letters typed in its own cell, in any Excel", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await transferTemplate(
      [{ label: "Salem" }, { label: "Dharmapuri" }],
      [{ id: "p2", name: "glucofit 500" }, { id: "p1", name: "Cardiogard 10" }, { id: "p3", name: "Carvidol" }],
    ) as never);
    const sheet = book.getWorksheet("Transfers")!;
    const product = sheet.getCell("B7").dataValidation;
    expect(product).toMatchObject({ type: "list", showInputMessage: true });
    expect(product.showErrorMessage).toBeFalsy();
    expect(product.formulae![0]).toBe(
      `IF(COUNTIF(ProductList,$B7&"*")=0,ProductList,OFFSET('Sample products'!$A$1,MATCH($B7&"*",ProductList,0),0,COUNTIF(ProductList,$B7&"*"),1))`);
    // Excel refuses list formulas over 255 characters.
    expect(product.formulae![0]!.length).toBeLessThan(255);
    expect(sheet.getCell("A1001").dataValidation.formulae![0]).toContain("$A1001&");
    // Sorted A–Z ignoring case, so names sharing a start sit together.
    const products = book.getWorksheet("Sample products")!;
    expect([2, 3, 4].map((r) => products.getCell(r, 1).value)).toEqual(["Cardiogard 10", "Carvidol", "glucofit 500"]);
    expect(book.definedNames.getRanges("ProductList").ranges).toContain("'Sample products'!$A$2:$A$4");
    expect(book.definedNames.getRanges("TerritoryList").ranges).toContain("Headquarters!$A$2:$A$3");
  });

  it("adds the ID to a product label only when two products share the name", () => {
    expect(productChoices([
      { id: "p1", name: "Cardiogard 10" }, { id: "p2", name: "Glucofit" }, { id: "p3", name: "glucofit" },
    ]).map((p) => p.label)).toEqual(["Cardiogard 10", "Glucofit [ID: p2]", "glucofit [ID: p3]"]);
  });

  it("matches typed names, any case, and a part that fits only one", async () => {
    const result = await checkTransfers(fakeDb({ p1: 100, p2: 100 }), "tenant", [
      row(2, "dharmapuri", "cardiogard 10", "1"),
      row(3, "Sal", "Gluco", "1"),
      row(4, "Dharmapuri", "Cardiogard 10 [ID: p1]", "1"),
    ]);
    expect(result.rows.map((r) => r.status)).toEqual(["ready", "ready", "ready"]);
    expect(result.inputs.get(3)).toMatchObject({ territoryId: "t2", productId: "p2" });
  });

  it("lists the candidates when a typed part fits several, and never guesses", async () => {
    const result = await checkTransfers(fakeDb({ p1: 100, p2: 100 }), "tenant", [
      row(2, "Dharmapuri", "0", "1"),
      row(3, "a", "Cardiogard 10", "1"),
    ]);
    expect(result.rows[0]!.errors[0]!.message).toBe('"0" matches more than one product: Cardiogard 10, Glucofit 500 — type more of the name or pick it from the list');
    expect(result.rows[1]!.errors[0]!.message).toMatch(/more than one Headquarter: Dharmapuri, Salem/);
    expect(result.summary.ready).toBe(0);
  });

  it("prefers a sample product when a non-sample one has a similar name", async () => {
    const result = await checkTransfers(fakeDb({ p1: 100 }), "tenant", [row(2, "Salem", "l", "1")]);
    // "l" is in Glucofit 500 (sample) and Pain Gel (not a sample): the sample wins.
    expect(result.rows[0]!.errors[0]!.message).toBe("no usable sample stock left in the warehouse");
  });
});

describe("the sample receipt template", () => {
  it("has its own signature and hides the stock class column", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await batchReceiptWorkbook([{ id: "p1", name: "Cardiogard 10" }], { sampleOnly: true }) as never);
    expect(book.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_SAMPLE_RECEIPTS_V1");
    const sheet = book.getWorksheet("Sample Receipts")!;
    expect(sheet.getColumn(2).hidden).toBe(true);
    // Same columns as the batch template, so the uploader reads it unchanged.
    expect((sheet.getRow(1).values as string[]).filter(Boolean)[1]).toBe("stockClass");
  });

  it("leaves the general batch template unchanged", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await batchReceiptWorkbook([{ id: "p1", name: "Cardiogard 10" }]) as never);
    expect(book.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_BATCH_RECEIPTS_V3");
  });
});

describe("receiving sample stock", () => {
  const db = (sampleEnabled: boolean) => ({
    inventoryBatchMovement: { findUnique: vi.fn().mockResolvedValue(null) },
    product: { findFirst: vi.fn().mockResolvedValue({ id: "p3", sampleEnabled }) },
  }) as never;
  const receipt = { tenantId: "tenant", productId: "p3", batchNo: "B1", expiryDate: "2030-01-01", quantity: 10, stockClass: "free_sample" as const };

  it("is refused for a product not set up as a sample", async () => {
    await expect(receiveBatch(db(false), receipt)).rejects.toMatchObject({ code: "product_not_sample" });
  });

  it("is not affected for saleable stock", async () => {
    // Fails later (no further mocks), but not on the sample rule.
    await expect(receiveBatch(db(false), { ...receipt, stockClass: "saleable" })).rejects.not.toMatchObject({ code: "product_not_sample" });
  });
});
