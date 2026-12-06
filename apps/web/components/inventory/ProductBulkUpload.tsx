"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Download, Upload, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { commitBulkProducts, downloadProductMasterTemplate, validateBulkProducts } from "@/lib/api";
import { readExcelTemplate } from "@/lib/excel";

/**
 * Product master upload — create and update products from Excel.
 *
 * Shared by Inventory and Samples (it used to live inside the Inventory page,
 * so Samples could only redirect there). All-or-nothing on purpose: it updates
 * existing products, and a half-applied price list is worse than none.
 *
 * V3 adds "availableAsSample" (Yes/No). A product marked Yes is listed on the
 * Samples page and may receive sample stock; the stock itself still comes only
 * from a receipt with a real batch and expiry.
 */
export const SIG_PRODUCTS = "MGAVENZA_PRODUCTS_V5";
const SIG_PRODUCTS_V4 = "MGAVENZA_PRODUCTS_V4";
const SIG_PRODUCTS_V3 = "MGAVENZA_PRODUCTS_V3";
const SIG_PRODUCTS_V2 = "MGAVENZA_PRODUCTS_V2";
const LEGACY_SIG_PRODUCTS = "NEUSAAT_PRODUCTS_V1";
export const PRODUCT_HEADERS = ["id", "name", "category", "mrp", "pts", "ptr", "hsnCode", "gstPercent", "packSize", "reorderThreshold", "samplePackSize", "maxSamplePacksPerIssue", "maxSamplePacksRollingYear", "sampleUnitValue", "sampleValuationBasis", "sampleRestricted", "availableAsSample"];
export const PRODUCT_UNIT_HEADERS = ['quantityUnit','contentQuantity','contentUnit','productForm','packagingNote','unitVersion'];
export const PRODUCT_V5_HEADERS = [...PRODUCT_HEADERS.filter(header => !['packSize','samplePackSize'].includes(header)), ...PRODUCT_UNIT_HEADERS];

/** Same three choices as the product form and the template dropdown. */
export const SAMPLE_VALUATION_BASES = ["purchase_rate", "price_to_stockist", "configured_sample_value"];

/** Yes/No cell → boolean; blank → undefined; anything else → "invalid". */
export function yesNo(value: string | undefined): boolean | undefined | "invalid" {
  const text = (value ?? "").trim().toLowerCase();
  if (!text) return undefined;
  if (["yes", "y", "true", "1"].includes(text)) return true;
  if (["no", "n", "false", "0"].includes(text)) return false;
  return "invalid";
}

type BulkUploadResult = { total: number; created: number; updated: number; errors: Array<{ name: string; error: string }> };

type ProductBulkRows = Parameters<typeof validateBulkProducts>[0];
export function validateProductRows(rows: Record<string, string>[], requireNewUnits = false): { valid: ProductBulkRows; errors: string[] } {
  const valid: ProductBulkRows = [];
  const errors: string[] = [];
  const GST_ALLOWED = [0, 5, 12, 18, 28];

  rows.forEach((r, idx) => {
    const rowNum = idx + 3;
    const errs: string[] = [];

    if (!r.name?.trim()) errs.push("name is required");
    if (requireNewUnits && !r.id?.trim() && !r.quantityUnit?.trim()) errs.push("Quantity unit is required for a new product");
    if (!r.category?.trim()) errs.push("category is required");
    const mrp = Number(r.mrp);
    if (!r.mrp || isNaN(mrp) || mrp <= 0) errs.push("mrp must be a positive number");

    const pts = r.pts ? Number(r.pts) : undefined;
    if (r.pts && (isNaN(pts!) || pts! <= 0)) errs.push("pts must be a positive number if provided");

    const ptr = r.ptr ? Number(r.ptr) : undefined;
    if (r.ptr && (isNaN(ptr!) || ptr! <= 0)) errs.push("ptr must be a positive number if provided");

    const gst = r.gstPercent ? Number(r.gstPercent) : undefined;
    if (r.gstPercent && (isNaN(gst!) || !GST_ALLOWED.includes(gst!))) errs.push(`gstPercent must be one of: ${GST_ALLOWED.join(", ")}`);

    const packSize = r.packSize ? Number(r.packSize) : undefined;
    if (r.packSize && (!Number.isInteger(packSize!) || packSize! < 1)) errs.push("packSize must be a positive integer");

    const threshold = r.reorderThreshold ? Number(r.reorderThreshold) : undefined;
    if (r.reorderThreshold && (!Number.isInteger(threshold!) || threshold! < 0)) errs.push("reorderThreshold must be a non-negative integer");

    const samplePackSize = r.samplePackSize ? Number(r.samplePackSize) : undefined;
    if (r.samplePackSize && (!Number.isInteger(samplePackSize!) || samplePackSize! < 1)) errs.push("samplePackSize must be a positive integer");
    const maxPerIssue = r.maxSamplePacksPerIssue ? Number(r.maxSamplePacksPerIssue) : undefined;
    if (r.maxSamplePacksPerIssue && (!Number.isInteger(maxPerIssue!) || maxPerIssue! < 1)) errs.push("maxSamplePacksPerIssue must be a positive integer");
    const maxYear = r.maxSamplePacksRollingYear ? Number(r.maxSamplePacksRollingYear) : undefined;
    if (r.maxSamplePacksRollingYear && (!Number.isInteger(maxYear!) || maxYear! < 1)) errs.push("maxSamplePacksRollingYear must be a positive integer");
    const sampleValue = r.sampleUnitValue ? Number(r.sampleUnitValue) : undefined;
    if (r.sampleUnitValue && (isNaN(sampleValue!) || sampleValue! < 0)) errs.push("sampleUnitValue must be zero or a positive number");
    const restricted = yesNo(r.sampleRestricted);
    if (restricted === "invalid") errs.push("sampleRestricted must be Yes or No");
    const basis = r.sampleValuationBasis?.trim();
    if (basis && !SAMPLE_VALUATION_BASES.includes(basis)) errs.push("sampleValuationBasis must be purchase_rate, price_to_stockist or configured_sample_value");
    const availableAsSample = yesNo(r.availableAsSample);
    if (availableAsSample === "invalid") errs.push("availableAsSample must be Yes or No");
    if (Boolean(r.contentQuantity?.trim()) !== Boolean(r.contentUnit?.trim())) errs.push('Content quantity and content unit must be provided together');
    if (r.contentQuantity?.trim() && (!Number.isFinite(Number(r.contentQuantity)) || Number(r.contentQuantity) <= 0)) errs.push('Content quantity must be a positive decimal');
    if (r.unitVersion?.trim() && (!Number.isInteger(Number(r.unitVersion)) || Number(r.unitVersion)<0)) errs.push('Unit version must be a non-negative integer');

    if (errs.length > 0) {
      errors.push(`Row ${rowNum} (${r.name || "?"}): ${errs.join("; ")}`);
    } else {
      valid.push({
        ...(r.quantityUnit?.trim() ? {quantityUnit:r.quantityUnit.trim()} : {}),
        ...(r.contentQuantity?.trim() ? {contentQuantity:Number(r.contentQuantity),contentUnit:r.contentUnit?.trim()} : {}),
        ...(r.productForm?.trim() ? {productForm:r.productForm.trim()} : {}),
        ...(r.packagingNote?.trim() ? {packagingNote:r.packagingNote.trim()} : {}),
        ...(r.unitVersion?.trim() ? {unitVersion:Number(r.unitVersion)} : {}),
        ...(r.id?.trim() ? { id: r.id.trim() } : {}),
        name: (r.name ?? "").trim(), category: (r.category ?? "").trim(), mrp,
        ...(pts != null ? { pts } : {}),
        ...(ptr != null ? { ptr } : {}),
        ...(r.hsnCode?.trim() ? { hsnCode: r.hsnCode.trim() } : {}),
        ...(gst != null ? { gstPercent: gst } : {}),
        ...(packSize != null ? { packSize } : {}),
        ...(threshold != null ? { reorderThreshold: threshold } : {}),
        ...(samplePackSize != null ? { samplePackSize } : {}),
        ...(maxPerIssue != null ? { maxSamplePacksPerIssue: maxPerIssue } : {}),
        ...(maxYear != null ? { maxSamplePacksRollingYear: maxYear } : {}),
        ...(sampleValue != null ? { sampleUnitValue: sampleValue } : {}),
        ...(r.sampleValuationBasis?.trim() ? { sampleValuationBasis: r.sampleValuationBasis.trim() } : {}),
        ...(typeof restricted === "boolean" ? { sampleRestricted: restricted } : {}),
        ...(typeof availableAsSample === "boolean" ? { availableAsSample } : {}),
      });
    }
  });

  return { valid, errors };
}

export function ProductBulkUpload({ open, onClose, onSuccess }: { open: boolean; onClose: () => void; onSuccess: () => void }) {
  const [stage, setStage]         = useState<"idle" | "preview" | "done">("idle");
  const [downloading, setDownloading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [validRows, setValidRows] = useState<ProductBulkRows>([]);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const [result, setResult]       = useState<BulkUploadResult | null>(null);
  const [commitToken, setCommitToken] = useState<string | null>(null);

  async function handleDownload() {
    setDownloading(true);
    try {
      await downloadProductMasterTemplate();
    } finally {
      setDownloading(false);
    }
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setFileError(""); setRowErrors([]); setValidRows([]); setCommitToken(null); setStage("idle");
    const res = await readExcelTemplate(file, [SIG_PRODUCTS, SIG_PRODUCTS_V4, SIG_PRODUCTS_V3, SIG_PRODUCTS_V2, LEGACY_SIG_PRODUCTS], {
      [SIG_PRODUCTS]: PRODUCT_V5_HEADERS,
      [SIG_PRODUCTS_V4]: [...PRODUCT_HEADERS,...PRODUCT_UNIT_HEADERS],
      [SIG_PRODUCTS_V3]: PRODUCT_HEADERS,
      [SIG_PRODUCTS_V2]: PRODUCT_HEADERS.slice(0, -1),
      [LEGACY_SIG_PRODUCTS]: ["id", "name", "category", "mrp", "pts", "ptr", "hsnCode", "gstPercent", "packSize", "reorderThreshold", "stock"],
    });
    if (!res.ok) { setFileError(res.error); return; }
    const meaningful = res.rows.filter(r => r.name?.trim() || r.id?.trim());
    const { valid, errors } = validateProductRows(meaningful, res.signature === SIG_PRODUCTS);
    setValidRows(valid);
    if (errors.length) { setRowErrors(errors); setStage("preview"); return; }
    try {
      const checked = await validateBulkProducts(valid);
      setRowErrors(checked.errors.map(row => `Row ${row.row} (${row.name}): ${row.error}`));
      setCommitToken(checked.token);
    } catch (error) {
      setRowErrors([(error as Error).message || "Server validation failed."]);
    }
    setStage("preview");
  }

  const mut = useMutation({
    mutationFn: () => commitBulkProducts(validRows, commitToken!),
    onSuccess: (data) => { setResult(data); setStage("done"); if (data.errors.length === 0) onSuccess(); },
  });

  function handleClose() { setStage("idle"); setFileError(""); setValidRows([]); setRowErrors([]); setCommitToken(null); setResult(null); onClose(); }

  const newCount    = validRows.filter(r => !r.id).length;
  const updateCount = validRows.filter(r => r.id).length;

  return (
    <Modal open={open} onClose={handleClose} title="Bulk Manage Products (.xlsx)" maxWidth={620} protectUnsaved={stage !== "done"}>
      <div className="space-y-4">
        <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold text-white" style={{ background: "var(--pr-brand)" }}>1</span>
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Download — includes all your existing products</span>
          </div>
          <p className="text-xs pl-7" style={{ color: "var(--pr-text-muted)" }}>
            Edit existing rows to update pricing/specs. Add new rows at the bottom (leave <code className="px-1 rounded" style={{ background: "var(--pr-surface)" }}>id</code> blank) to create products.
          </p>
          <div className="pl-7">
            <Button variant="secondary" disabled={downloading} onClick={handleDownload}>
              <Download size={14} />{downloading ? "Fetching data…" : "Download Products (.xlsx)"}
            </Button>
          </div>
        </div>

        <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold text-white" style={{ background: "var(--pr-brand)" }}>2</span>
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Edit in Excel or Google Sheets, then upload the .xlsx file</span>
          </div>
          <div className="pl-7">
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="pr-input text-xs" onChange={handleFile} />
          </div>
          {fileError && (
            <div className="ml-7 flex items-start gap-2 text-xs px-3 py-2 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              <XCircle size={13} className="shrink-0 mt-0.5" />{fileError}
            </div>
          )}
        </div>

        {stage === "preview" && (
          <div className="space-y-2">
            <div className="flex items-center gap-3 text-sm flex-wrap">
              {updateCount > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-brand)" }}><CheckCircle2 size={14} />{updateCount} to update</span>}
              {newCount > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-success-500)" }}><CheckCircle2 size={14} />{newCount} to create</span>}
              {rowErrors.length > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-danger-500)" }}><XCircle size={14} />{rowErrors.length} row error{rowErrors.length !== 1 ? "s" : ""}</span>}
            </div>
            {rowErrors.length > 0 && (
              <div className="rounded-lg p-3 space-y-1 max-h-36 overflow-y-auto" style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
                {rowErrors.map((e, i) => <div key={i} className="text-xs" style={{ color: "var(--pr-danger)" }}>{e}</div>)}
              </div>
            )}
            {validRows.length > 0 && (
              <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--pr-border)" }}>
                <div className="overflow-auto max-h-52">
                  <table className="w-full text-xs">
                    <thead style={{ background: "var(--pr-surface-raised)", position: "sticky", top: 0 }}>
                      <tr>
                        {["Action", "Name", "Category", "Unit", "Pack Contents", "MRP", "PTS", "PTR", "GST%"].map(h => (
                          <th key={h} className="text-left px-3 py-2 font-medium" style={{ color: "var(--pr-text-muted)" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {validRows.slice(0, 12).map((r, i) => (
                        <tr key={i} style={{ borderTop: "1px solid var(--pr-border)" }}>
                          <td className="px-3 py-1.5"><Badge tone={r.id ? "info" : "success"}>{r.id ? "Update" : "New"}</Badge></td>
                          <td className="px-3 py-1.5 font-medium" style={{ color: "var(--pr-text-primary)" }}>{String(r.name)}</td>
                          <td className="px-3 py-1.5" style={{ color: "var(--pr-text-muted)" }}>{String(r.category)}</td>
                          <td className="px-3 py-1.5">{r.quantityUnit || 'Unchanged / setup needed'}</td>
                          <td className="px-3 py-1.5">{r.contentQuantity != null ? `${r.contentQuantity} ${r.contentUnit ?? ''}` : '—'}</td>
                          <td className="px-3 py-1.5 tabular-nums">₹{String(r.mrp)}</td>
                          <td className="px-3 py-1.5 tabular-nums">{r.pts ? `₹${r.pts}` : "—"}</td>
                          <td className="px-3 py-1.5 tabular-nums">{r.ptr ? `₹${r.ptr}` : "—"}</td>
                          <td className="px-3 py-1.5 tabular-nums">{r.gstPercent != null ? `${r.gstPercent}%` : "—"}</td>
                        </tr>
                      ))}
                      {validRows.length > 12 && (
                        <tr><td colSpan={9} className="px-3 py-1.5 text-center" style={{ color: "var(--pr-text-muted)" }}>…and {validRows.length - 12} more rows</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {stage === "done" && result && (
          <div className="space-y-2">
            <div className="flex items-center gap-3 text-sm flex-wrap">
              <span className="flex items-center gap-1" style={{ color: "var(--pr-success-500)" }}><CheckCircle2 size={14} />{result.created} created</span>
              <span className="flex items-center gap-1" style={{ color: "var(--pr-brand)" }}><CheckCircle2 size={14} />{result.updated} updated</span>
              {result.errors.length > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-danger-500)" }}><XCircle size={14} />{result.errors.length} failed</span>}
            </div>
            {result.errors.map((e, i) => (
              <div key={i} className="text-xs px-3 py-1.5 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
                <strong>{e.name}</strong>: {e.error}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>{stage === "done" ? "Close" : "Cancel"}</Button>
        {stage === "preview" && validRows.length > 0 && (
          <Button magnetic shine disabled={mut.isPending || rowErrors.length > 0 || !commitToken} onClick={() => mut.mutate()}>
            {mut.isPending ? "Uploading…" : <><Upload size={14} />Apply {validRows.length} Change{validRows.length !== 1 ? "s" : ""}</>}
          </Button>
        )}
      </div>
    </Modal>
  );
}

