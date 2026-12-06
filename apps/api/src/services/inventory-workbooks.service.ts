import ExcelJS from "exceljs";
import type { Product } from "@prisma/client";
import { COUNT_UNITS, CONTENT_UNITS, PRODUCT_FORMS, packContents, type CustomUnit, type UnitMetadata } from './product-units.js';

export const PRODUCT_HEADERS = ["id", "name", "category", "mrp", "pts", "ptr", "hsnCode", "gstPercent", "packSize", "reorderThreshold", "samplePackSize", "maxSamplePacksPerIssue", "maxSamplePacksRollingYear", "sampleUnitValue", "sampleValuationBasis", "sampleRestricted", "availableAsSample"];
const BATCH_HEADERS = ["product", "stockClass", "batchNo", "expiryDate", "quantity", "receiptReference", "manufacturedDate", "supplier", "notes"];

function baseWorkbook() {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Neusaat Avenza";
  workbook.company = "Neusaat Avenza";
  workbook.subject = "Controlled inventory import template";
  workbook.created = new Date();
  return workbook;
}

function styleHeader(sheet: ExcelJS.Worksheet, width = 18) {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  sheet.columns.forEach(column => { column.width = width; });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
}

function addMeta(workbook: ExcelJS.Workbook, signature: string, version = "2") {
  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", signature], ["generated", new Date().toISOString()], ["generator", "Neusaat Avenza"], ["version", version]]);
}

function addInstructions(workbook: ExcelJS.Workbook, title: string, lines: string[]) {
  const sheet = workbook.addWorksheet("How to Use");
  sheet.addRow([title]);
  sheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FF1E3A8A" } };
  sheet.addRow([]);
  lines.forEach(line => sheet.addRow([`• ${line}`]));
  sheet.getColumn(1).width = 110;
  sheet.getColumn(1).alignment = { wrapText: true, vertical: "top" };
}

export const PRODUCT_UNIT_HEADERS = ['quantityUnit','contentQuantity','contentUnit','productForm','packagingNote','unitVersion'];
export const PRODUCT_V5_HEADERS = [...PRODUCT_HEADERS.filter(header => !['packSize','samplePackSize'].includes(header)), ...PRODUCT_UNIT_HEADERS];
export async function productMasterWorkbook(products: Product[], custom: CustomUnit[] = []): Promise<Buffer> {
  const workbook = baseWorkbook();
  const sheet = workbook.addWorksheet("Products");
  sheet.addRow([...PRODUCT_HEADERS,...PRODUCT_UNIT_HEADERS]);
  for (const product of products) sheet.addRow([
    product.id, product.name, product.category, Number(product.mrp), product.pts == null ? null : Number(product.pts),
    product.ptr == null ? null : Number(product.ptr), product.hsnCode, product.gstPercent == null ? null : Number(product.gstPercent),
    product.packSize, product.reorderThreshold, product.samplePackSize, product.maxSamplePacksPerIssue,
    product.maxSamplePacksRollingYear, product.sampleUnitValue == null ? null : Number(product.sampleUnitValue),
    product.sampleValuationBasis, product.sampleRestricted ? "Yes" : "No", product.sampleEnabled ? "Yes" : "No",
    product.quantityUnit, product.contentQuantity == null ? null : Number(product.contentQuantity), product.contentUnit,
    product.productForm, product.packagingNote, product.unitVersion ?? 0,
  ]);
  for (let row = products.length + 2; row <= products.length + 101; row++) sheet.addRow([]);
  styleHeader(sheet);
  // Remove legacy inputs before applying validations to the v5 layout.
  sheet.spliceColumns(11, 1);
  sheet.spliceColumns(9, 1);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: PRODUCT_V5_HEADERS.length } };
  sheet.getColumn(PRODUCT_V5_HEADERS.indexOf('unitVersion') + 1).hidden = true;
  sheet.getColumn(1).width = 28; sheet.getColumn(2).width = 32; sheet.getColumn(3).width = 20;
  const reference = workbook.addWorksheet('Unit Reference');
  reference.addRow(['Quantity Unit','Content Unit','Product Form']);
  const countUnits = [...COUNT_UNITS,...custom.filter(u => u.kind === 'count').map(u => u.code)];
  const contentUnits = [...CONTENT_UNITS,...custom.filter(u => u.kind === 'count').map(u => u.code)];
  const forms = [...PRODUCT_FORMS,...custom.filter(u => u.kind === 'form').map(u => u.code)];
  for (let index = 0; index < Math.max(countUnits.length,contentUnits.length,forms.length); index++) reference.addRow([countUnits[index],contentUnits[index],forms[index]]);
  styleHeader(reference,28);
  workbook.definedNames.add(`'Unit Reference'!$A$2:$A$${countUnits.length+1}`,'PRODUCT_QUANTITY_UNITS');
  workbook.definedNames.add(`'Unit Reference'!$B$2:$B$${contentUnits.length+1}`,'PRODUCT_CONTENT_UNITS');
  workbook.definedNames.add(`'Unit Reference'!$C$2:$C$${forms.length+1}`,'PRODUCT_FORMS');
  for (let row = 2; row <= products.length + 101; row++) {
    for (const [column,range] of [[16,'PRODUCT_QUANTITY_UNITS'],[18,'PRODUCT_CONTENT_UNITS'],[19,'PRODUCT_FORMS']] as const) sheet.getCell(row,column).dataValidation = {type:'list',formulae:[range],allowBlank:true,showErrorMessage:true,error:'Choose a catalogue entry. Create custom count units in Product management first.'};
    sheet.getCell(row,17).dataValidation = {type:'decimal',operator:'greaterThan',formulae:[0],allowBlank:true,showErrorMessage:true,error:'Contents must be a positive decimal.'};
    sheet.getCell(row, 4).dataValidation = { type: "decimal", operator: "greaterThan", formulae: [0], allowBlank: false, showErrorMessage: true, errorTitle: "Invalid MRP", error: "MRP must be a number greater than zero." };
    for (const column of [5, 6, 12]) sheet.getCell(row, column).dataValidation = { type: "decimal", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, showErrorMessage: true, error: "Enter a number equal to or above zero." };
    sheet.getCell(row, 8).dataValidation = { type: "list", formulae: ['"0,5,12,18,28"'], allowBlank: true, showErrorMessage: true, error: "Choose 0, 5, 12, 18 or 28." };
    for (const column of [10, 11]) sheet.getCell(row, column).dataValidation = { type: "whole", operator: "greaterThan", formulae: [0], allowBlank: true, showErrorMessage: true, error: "Enter a positive whole number." };
    sheet.getCell(row, 9).dataValidation = { type: "whole", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, showErrorMessage: true, error: "Enter zero or a positive whole number." };
    // Same three choices as the product form; anything typed is refused.
    sheet.getCell(row, 13).dataValidation = { type: "list", formulae: ['"purchase_rate,price_to_stockist,configured_sample_value"'], allowBlank: true, showErrorMessage: true,
      errorTitle: "Sample valuation basis", error: "Choose purchase_rate, price_to_stockist or configured_sample_value." };
    for (const column of [14, 15]) sheet.getCell(row, column).dataValidation = { type: "list", formulae: ['"Yes,No"'], allowBlank: true, showErrorMessage: true, error: "Choose Yes or No." };
  }
  const legacy = workbook.addWorksheet('Legacy Sample Reference');
  legacy.addRow(['id','Product','Units per sample pack']);
  products.filter(product => !product.wholePackSampling && product.samplePackSize !== 1)
    .forEach(product => legacy.addRow([product.id,product.name,product.samplePackSize]));
  styleHeader(legacy,28);
  await legacy.protect('avenza-reference', {selectLockedCells:true,selectUnlockedCells:true});
  const stock = workbook.addWorksheet("Current Stock Reference");
  stock.addRow(["id", "product", "currentUsableStock",'Unit','Pack Contents','Unit setup']);
  products.forEach(product => stock.addRow([product.id, product.name, product.stock,product.quantityUnit ?? 'unit',packContents(product),product.quantityUnit ? 'Confirmed' : 'Setup needed']));
  styleHeader(stock, 24);
  await stock.protect("avenza-reference", { selectLockedCells: true, selectUnlockedCells: true });
  addInstructions(workbook, "Neusaat Avenza — Product Master Bulk Upload", [
    "This workbook creates or updates Product Master records only; it never changes stock.",
    "Do not rename, delete or reorder columns. Paste values only.",
    "Keep an existing ID unchanged to update that product; leave ID blank for a new product.",
    'Quantity Unit defines one stock/pricing unit. Example: bottle, 100, ml; strip, 10, tablet; sachet, 25, g. Contents never multiply stock or prices.',
    'Quantity Unit is required for new products. Blank unit fields on existing rows preserve their definitions. The hidden version column is managed by the application; do not change it. Changing a confirmed presentation with stock or history requires a separate product.',
    'One sample pack for a new product equals one transaction unit. Legacy sample settings are preserved and shown separately in Legacy Sample Reference.',
    "Use Receive Batch Stock after product creation to add physical quantity with batch and expiry evidence.",
    "sampleValuationBasis: purchase_rate (default), price_to_stockist, or configured_sample_value (uses sampleUnitValue).",
    "availableAsSample = Yes lists the product on the Samples page. Sample stock still comes only from a receipt (Samples → Receive sample stock) with a real batch and expiry.",
  ]);
  addMeta(workbook, "MGAVENZA_PRODUCTS_V5",'5');
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * `sampleOnly`: the Samples page's "Receive sample stock" template. Same columns
 * (so the uploader reads it unchanged), the stock-class column hidden because
 * the server forces every row to `free_sample`, and only products marked
 * "Available as sample" in the product list.
 */
export async function batchReceiptWorkbook(products: Array<{ id: string; name: string } & UnitMetadata>, mode: { sampleOnly?: boolean } = {}): Promise<Buffer> {
  const workbook = baseWorkbook();
  const sheet = workbook.addWorksheet(mode.sampleOnly ? "Sample Receipts" : "Batch Receipts");
  sheet.addRow(BATCH_HEADERS);
  for (let row = 2; row <= 501; row++) sheet.addRow([]);
  styleHeader(sheet, 20);
  sheet.getColumn(1).width = 58; sheet.getColumn(3).width = 18; sheet.getColumn(6).width = 24;
  // Excel's standard validation dropdown is not a dependable type-ahead
  // control across desktop versions. Keep the ID-backed validation list, and
  // expose its source as a filterable lookup so users can search by any word
  // without ever matching duplicate names to the wrong Product Master row.
  const options = workbook.addWorksheet("Product Lookup");
  options.addRow(["Product selection (copy this exact value)", "Product name", "Product ID",'Unit','Pack Contents']);
  [...products]
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    .forEach(product => options.addRow([`${product.name} [ID: ${product.id}]`, product.name, product.id,product.quantityUnitSingular ?? product.quantityUnit ?? 'unit',packContents(product)]));
  styleHeader(options, 28);
  options.getColumn(1).width = 58;
  options.getColumn(2).width = 36;
  options.getColumn(3).width = 32;
  options.getCell("G1").value = "Search help";
  options.getCell("G1").font = { bold: true, color: { argb: "FF1E3A8A" } };
  options.getCell("G2").value = "Filter Product name and copy the exact Product selection from column A. Receipt quantities use the Unit in column D; pack contents never multiply stock.";
  options.getCell("G2").alignment = { wrapText: true, vertical: "top" };
  options.getColumn(7).width = 55;
  if (products.length) workbook.definedNames.add(`'Product Lookup'!$A$2:$A$${products.length + 1}`, "MGAVENZA_PRODUCT_OPTIONS");
  const productFormula = products.length ? "MGAVENZA_PRODUCT_OPTIONS" : '""';
  for (let row = 2; row <= 501; row++) {
    sheet.getCell(row, 1).dataValidation = {
      type: "list",
      formulae: [productFormula],
      allowBlank: false,
      showInputMessage: true,
      promptTitle: "Select a Product Master item",
      prompt: "Use the dropdown. To search by typed words, filter the Product Lookup sheet and copy its exact Product selection value.",
      showErrorMessage: true,
      errorStyle: "stop",
      errorTitle: "Unknown Product Master item",
      error: "Choose a current product from the dropdown or copy the exact value from Product Lookup. The embedded Product ID is required.",
    };
    if (!mode.sampleOnly) sheet.getCell(row, 2).dataValidation = { type: "list", formulae: ['"saleable,free_sample,promotional_input"'], allowBlank: false, showErrorMessage: true, error: "Choose a valid stock class." };
    sheet.getCell(row, 4).dataValidation = { type: "date", operator: "greaterThan", formulae: [new Date(2000, 0, 1)], allowBlank: false, showErrorMessage: true, error: "Enter a valid future expiry date." };
    sheet.getCell(row, 5).dataValidation = { type: "whole", operator: "greaterThan", formulae: [0], allowBlank: false, showErrorMessage: true, error: "Received quantity must be a positive whole number." };
    sheet.getCell(row, 7).dataValidation = { type: "date", operator: "greaterThan", formulae: [new Date(1990, 0, 1)], allowBlank: true, showErrorMessage: true, error: "Enter a valid manufacturing date." };
    // Force an unambiguous calendar representation irrespective of the user's
    // Excel locale. The uploader and API both treat these as date-only values.
    sheet.getCell(row, 4).numFmt = "yyyy-mm-dd";
    sheet.getCell(row, 7).numFmt = "yyyy-mm-dd";
  }
  if (mode.sampleOnly) {
    sheet.getColumn(2).hidden = true;
    addInstructions(workbook, "Neusaat Avenza — Sample Stock Receipt", [
      "Every row is a physical receipt of free medical samples, with its real batch number and expiry date.",
      "Do not rename, delete or reorder columns. Paste values only.",
      "Only products marked \"Available as sample\" are in the Product dropdown. Mark a product first if it is missing.",
      "Receipt/GRN reference is mandatory. An existing sample batch must keep the same manufacturing and expiry dates.",
      "After receipt, send stock to territories from Samples → Territory Stock (single or bulk transfer).",
    ]);
    addMeta(workbook, "MGAVENZA_SAMPLE_RECEIPTS_V1", "1");
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
  addInstructions(workbook, "Neusaat Avenza — Batch Stock Receipt", [
    "Every row is a physical receipt and creates an append-only inventory movement.",
    "Do not rename, delete or reorder columns. Paste values only.",
    "Choose Product from the dropdown. Each option includes its Product Master ID, so products with the same name remain distinct.",
    "For word search, open Product Lookup, use the Product name filter Search box, then copy the exact Product selection from column A.",
    "Do not type or remove the [ID: ...] portion of a Product value. Download a fresh template when the Product Master changes.",
    "saleable is for commercial orders; free_sample is transferred to territory sample pools; promotional_input is for non-drug materials.",
    "Receipt/GRN reference is mandatory. Existing product/batch/class combinations must keep the same manufacturing and expiry dates.",
  ]);
  addMeta(workbook, "MGAVENZA_BATCH_RECEIPTS_V3", "3");
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
