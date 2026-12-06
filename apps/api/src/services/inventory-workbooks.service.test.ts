import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { batchReceiptWorkbook, productMasterWorkbook, PRODUCT_V5_HEADERS } from "./inventory-workbooks.service.js";

describe("Neusaat Avenza inventory import workbooks", () => {
  it("keeps stock out of Product Master and protects it on a reference sheet", async () => {
    const buffer = await productMasterWorkbook([{
      id: "p1", tenantId: "t1", name: "CardioMax", category: "Cardiology", mrp: 300,
      purchaseRate: 200, pts: 224, ptr: 252, hsnCode: "3004", gstPercent: 12,
      packSize: 10, reorderThreshold: 40, stock: 390, principalId: null, imageUrl: null,
      samplePackSize: 4, wholePackSampling: false, unitVersion: 7, maxSamplePacksPerIssue: 3, maxSamplePacksRollingYear: 12,
      sampleUnitValue: 10, sampleValuationBasis: "purchase_rate", sampleRestricted: false,
      createdAt: new Date(), updatedAt: new Date(),
    } as never]);
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer as never);
    const products = workbook.getWorksheet("Products")!;
    expect(products.getRow(1).values).not.toContain("stock");
    expect(products.getRow(1).values).not.toContain("packSize");
    expect(products.getRow(1).values).not.toContain("samplePackSize");
    expect(products.getRow(1).values).toEqual([undefined,...PRODUCT_V5_HEADERS]);
    expect(products.getColumn(PRODUCT_V5_HEADERS.indexOf('unitVersion') + 1).hidden).toBe(true);
    expect(products.getCell('U2').value).toBe(7);
    expect(workbook.getWorksheet('Legacy Sample Reference')!.getCell('C2').value).toBe(4);
    expect(products.getCell('Q2').dataValidation.type).toBe('decimal');
    expect(products.getCell('R2').dataValidation.formulae).toEqual(['PRODUCT_CONTENT_UNITS']);
    expect(products.getCell('S2').dataValidation.formulae).toEqual(['PRODUCT_FORMS']);
    expect(products.getCell("D2").dataValidation.type).toBe("decimal");
    // Sample valuation basis offers the product form's three choices.
    expect(products.getCell("M2").dataValidation.type).toBe("list");
    expect(products.getCell("M2").dataValidation.formulae?.[0]).toBe('"purchase_rate,price_to_stockist,configured_sample_value"');
    expect(workbook.getWorksheet("Current Stock Reference")!.getCell("C2").value).toBe(390);
    expect(workbook.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_PRODUCTS_V5");
    expect(products.getRow(1).values).toEqual(expect.arrayContaining(['quantityUnit','contentQuantity','contentUnit','unitVersion']));
    expect(products.getCell('P2').dataValidation.formulae).toEqual(['PRODUCT_QUANTITY_UNITS']);
    expect(workbook.getWorksheet('Unit Reference')).toBeDefined();
  });

  it("provides product, stock-class, date and quantity validations for batch receipts", async () => {
    const buffer = await batchReceiptWorkbook([
      { id: "product-a", name: "CardioMax" },
      { id: "product-b", name: "CardioMax" },
    ]);
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer as never);
    const sheet = workbook.getWorksheet("Batch Receipts")!;
    expect(sheet.getRow(1).values).toEqual(expect.arrayContaining(["product", "stockClass", "receiptReference"]));
    expect(sheet.getCell("A2").dataValidation.type).toBe("list");
    expect(sheet.getCell("A2").dataValidation.formulae?.[0]).toBe("MGAVENZA_PRODUCT_OPTIONS");
    expect(workbook.definedNames.getRanges("MGAVENZA_PRODUCT_OPTIONS").ranges).toContain("'Product Lookup'!$A$2:$A$3");
    expect(sheet.getCell("A2").dataValidation.showInputMessage).toBe(true);
    expect(sheet.getCell("A2").dataValidation.errorStyle).toBe("stop");
    expect(sheet.getCell("B2").dataValidation.formulae?.[0]).toContain("free_sample");
    expect(sheet.getCell("D2").dataValidation.type).toBe("date");
    expect(sheet.getCell("E2").dataValidation.type).toBe("whole");
    expect(sheet.getCell("D2").numFmt).toBe("yyyy-mm-dd");
    expect(sheet.getCell("G2").numFmt).toBe("yyyy-mm-dd");
    const options = workbook.getWorksheet("Product Lookup")!;
    expect(options.state).toBe("visible");
    expect(options.autoFilter).toBeTruthy();
    expect(options.getCell("A2").value).toBe("CardioMax [ID: product-a]");
    expect(options.getCell("A3").value).toBe("CardioMax [ID: product-b]");
    expect(options.getCell("C2").value).toBe("product-a");
    expect(workbook.getWorksheet("_meta")!.getCell("B1").value).toBe("MGAVENZA_BATCH_RECEIPTS_V3");
    expect(workbook.getWorksheet("_meta")!.getCell("B4").value).toBe("3");
  });
});
