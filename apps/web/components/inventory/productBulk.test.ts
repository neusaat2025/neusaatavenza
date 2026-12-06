import { describe, expect, it } from "vitest";
import { PRODUCT_HEADERS, PRODUCT_V5_HEADERS, SIG_PRODUCTS, validateProductRows, yesNo } from "./ProductBulkUpload";
import { SAMPLE_SIG } from "./BatchReceiptUpload";
import { SAMPLE_TRANSFER_SIGNATURE } from "@/lib/sampleImport";

describe("product upload on the web", () => {
  it("reads Yes/No cells for what they say", () => {
    expect(yesNo("Yes")).toBe(true);
    expect(yesNo("no")).toBe(false);
    // "false" used to become true on the server; it must stay false end to end.
    expect(yesNo("false")).toBe(false);
    expect(yesNo("")).toBeUndefined();
    expect(yesNo("maybe")).toBe("invalid");
  });

  it("carries the Available-as-sample column through to the upload", () => {
    const { valid, errors } = validateProductRows([
      { name: "Cardiogard 10", category: "Cardiac", mrp: "120", availableAsSample: "Yes", sampleRestricted: "No" },
    ]);
    expect(errors).toEqual([]);
    expect(valid[0]).toMatchObject({ availableAsSample: true, sampleRestricted: false });
  });

  it("requires units for new v5 rows while accepting legacy workbooks and preserving omitted legacy settings", () => {
    const row = { name: "Syrup", category: "Liquid", mrp: "100" };
    expect(validateProductRows([row], true).errors[0]).toContain("Quantity unit is required");
    expect(validateProductRows([row]).errors).toEqual([]);
    expect(validateProductRows([{ ...row, id: "existing" }], true).errors).toEqual([]);
    const result = validateProductRows([{ ...row, quantityUnit: "bottle", contentQuantity: "100", contentUnit: "ml" }], true);
    expect(result.errors).toEqual([]);
    expect(result.valid[0]).not.toHaveProperty("packSize");
    expect(result.valid[0]).not.toHaveProperty("samplePackSize");
  });

  it("names a bad Yes/No cell instead of guessing", () => {
    const { errors } = validateProductRows([{ name: "X", category: "Y", mrp: "10", availableAsSample: "perhaps" }]);
    expect(errors[0]).toMatch(/availableAsSample must be Yes or No/);
  });

  it("matches the signatures the server stamps on each template", () => {
    expect(SIG_PRODUCTS).toBe("MGAVENZA_PRODUCTS_V5");
    expect(PRODUCT_V5_HEADERS).not.toContain("packSize");
    expect(PRODUCT_V5_HEADERS).not.toContain("samplePackSize");
    expect(PRODUCT_HEADERS.at(-1)).toBe("availableAsSample");
    expect(SAMPLE_SIG).toBe("MGAVENZA_SAMPLE_RECEIPTS_V1");
    expect(SAMPLE_TRANSFER_SIGNATURE).toBe("MGAVENZA_SAMPLE_TRANSFERS_V1");
  });

  it("refuses a valuation basis the form does not offer", () => {
    expect(validateProductRows([{ name: "X", category: "Y", mrp: "10", sampleValuationBasis: "purchase_rate" }]).errors).toEqual([]);
    expect(validateProductRows([{ name: "X", category: "Y", mrp: "10", sampleValuationBasis: "mrp" }]).errors[0]).toMatch(/sampleValuationBasis must be/);
  });
});
