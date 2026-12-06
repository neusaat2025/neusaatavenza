"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, FileDown, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import {
  commitBulkBatches, downloadBatchReceiptTemplate, downloadSampleReceiptTemplate, validateBulkBatches,
  type InventoryStockClass,
} from "@/lib/api";
import { readExcelTemplate } from "@/lib/excel";

/**
 * Batch receipt upload — every row a physical receipt with batch and expiry.
 *
 * Shared by Batches (all stock classes) and Samples (`sampleOnly`: the sample
 * receipt template, every row a free sample, sample products only). Kept
 * all-or-nothing: a goods receipt should match its delivery note in full.
 */
const BATCH_SIG        = "MGAVENZA_BATCH_RECEIPTS_V3";
const PREVIOUS_BATCH_SIG = "MGAVENZA_BATCH_RECEIPTS_V2";
const LEGACY_BATCH_SIG = "NEUSAAT_BATCH_UPLOAD_V1";
export const SAMPLE_SIG = "MGAVENZA_SAMPLE_RECEIPTS_V1";
const BATCH_HEADERS    = ["product", "stockClass", "batchNo", "expiryDate", "quantity", "receiptReference", "manufacturedDate", "supplier", "notes"];
const PREVIOUS_BATCH_HEADERS = ["productName", "stockClass", "batchNo", "expiryDate", "quantity", "receiptReference", "manufacturedDate", "supplier", "notes"];

export function parseProductReference(value: string): { productId: string; productName: string } | null {
  const marker = " [ID: ";
  const start = value.lastIndexOf(marker);
  if (start <= 0 || !value.endsWith("]")) return null;
  const productName = value.slice(0, start).trim();
  const productId = value.slice(start + marker.length, -1).trim();
  return productId && productName ? { productId, productName } : null;
}

export function normalizeWorkbookDate(value: string): string | null {
  const raw = value.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else {
    const parts = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(raw);
    if (!parts) return null;
    const first = Number(parts[1]);
    const second = Number(parts[2]);
    // India-style day/month is the default. A value whose second part cannot
    // be a month is the US-style month/day produced by some Excel locales.
    if (second > 12 && first <= 12) { month = first; day = second; }
    else { day = first; month = second; }
    year = Number(parts[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type BulkStage = "idle" | "preview" | "done";

interface BulkBatchResult {
  created: number;
  errors: Array<{ batchNo: string; productName: string; error: string }>;
}

export function BatchReceiptUpload({ open, onClose, onSuccess, sampleOnly = false }: {
  open: boolean; onClose: () => void; onSuccess: () => void;
  /** Samples page: sample template, every row a free sample, sample products only. */
  sampleOnly?: boolean;
}) {
  const [stage, setStage]         = useState<BulkStage>("idle");
  const [validRows, setValidRows] = useState<Record<string, string>[]>([]);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const [result, setResult]       = useState<BulkBatchResult | null>(null);
  const [commitToken, setCommitToken] = useState<string | null>(null);

  function handleClose() {
    setStage("idle"); setValidRows([]); setRowErrors([]); setResult(null); setCommitToken(null);
    onClose();
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    const res = sampleOnly
      ? await readExcelTemplate(file, [SAMPLE_SIG], { [SAMPLE_SIG]: BATCH_HEADERS })
      : await readExcelTemplate(file, [BATCH_SIG, PREVIOUS_BATCH_SIG, LEGACY_BATCH_SIG], {
        [BATCH_SIG]: BATCH_HEADERS,
        [PREVIOUS_BATCH_SIG]: PREVIOUS_BATCH_HEADERS,
        [LEGACY_BATCH_SIG]: ["productName", "batchNo", "expiryDate", "quantity", "manufacturedDate", "availableQty", "status"],
      });
    if (!res.ok) { setRowErrors([res.error]); setValidRows([]); setStage("preview"); return; }

    const errors: string[] = [];
    const valid: Record<string, string>[] = [];

    const uploadRows: Record<string, string>[] = res.rows.map((row): Record<string, string> => {
      const normalizedDates = {
        expiryDate: normalizeWorkbookDate(row.expiryDate ?? "") ?? row.expiryDate ?? "",
        manufacturedDate: row.manufacturedDate ? (normalizeWorkbookDate(row.manufacturedDate) ?? row.manufacturedDate) : "",
      };
      if (res.signature === BATCH_SIG || res.signature === SAMPLE_SIG) {
        const selected = parseProductReference(row.product ?? "");
        // The sample template hides the class column; every row is a free sample.
        const forced: Record<string, string> = res.signature === SAMPLE_SIG ? { stockClass: "free_sample" } : {};
        return selected ? { ...row, ...normalizedDates, ...selected, ...forced } : { ...row, ...normalizedDates, ...forced };
      }
      return res.signature === LEGACY_BATCH_SIG
        ? { ...row, ...normalizedDates, stockClass: "saleable", receiptReference: `LEGACY-BULK-${file.name}` }
        : { ...row, ...normalizedDates };
    });
    uploadRows.forEach((row, i) => {
      const n = i + 2;
      if ((res.signature === BATCH_SIG || res.signature === SAMPLE_SIG) && !row.productId) { errors.push(`Row ${n}: choose Product from the template dropdown; its [ID: ...] value is required.`); return; }
      if (!row.productName)  { errors.push(`Row ${n}: product is required.`); return; }
      if (!row.batchNo)      { errors.push(`Row ${n}: batchNo is required.`); return; }
      if (!row.expiryDate)   { errors.push(`Row ${n}: expiryDate is required (YYYY-MM-DD).`); return; }
      if (!row.quantity || isNaN(Number(row.quantity)) || Number(row.quantity) < 1) {
        errors.push(`Row ${n}: quantity must be a positive integer.`); return;
      }
      if (!(["saleable", "free_sample", "promotional_input"].includes(row.stockClass ?? ""))) {
        errors.push(`Row ${n}: stockClass must be saleable, free_sample or promotional_input.`); return;
      }
      if (!row.receiptReference?.trim()) { errors.push(`Row ${n}: receiptReference is required.`); return; }
      if (isNaN(new Date(row.expiryDate).getTime())) {
        errors.push(`Row ${n}: expiryDate "${row.expiryDate}" is not a valid date (use YYYY-MM-DD).`); return;
      }
      if (row.manufacturedDate && isNaN(new Date(row.manufacturedDate).getTime())) {
        errors.push(`Row ${n}: manufacturedDate "${row.manufacturedDate}" is not a valid date.`); return;
      }
      valid.push(row);
    });

    setValidRows(valid);
    if (!errors.length) {
      try {
        const rows = valid.map(r => ({ productId: r.productId || undefined, productName: r.productName!, stockClass: r.stockClass as InventoryStockClass,
          batchNo: r.batchNo!.toUpperCase(), expiryDate: r.expiryDate!, quantity: Number(r.quantity),
          receiptReference: r.receiptReference!, manufacturedDate: r.manufacturedDate || undefined,
          supplier: r.supplier || undefined, receiptNotes: r.notes || undefined }));
        const checked = await validateBulkBatches(rows, { sampleOnly });
        errors.push(...checked.errors.map(row => `Row ${row.row} (${row.productName} / ${row.batchNo}): ${row.error}`));
        setCommitToken(checked.token);
      } catch (error) { errors.push((error as Error).message || "Server validation failed."); }
    }
    setRowErrors(errors);
    setStage("preview");
  }

  const mut = useMutation({
    mutationFn: () => commitBulkBatches(validRows.map(r => ({
      productId:        r.productId || undefined,
      productName:      r.productName ?? "",
      stockClass:       (r.stockClass ?? "saleable") as InventoryStockClass,
      batchNo:          (r.batchNo ?? "").toUpperCase(),
      expiryDate:       r.expiryDate ?? "",
      quantity:         Number(r.quantity),
      receiptReference: r.receiptReference ?? "",
      manufacturedDate: r.manufacturedDate || undefined,
      supplier: r.supplier || undefined,
      receiptNotes: r.notes || undefined,
    })), commitToken!, { sampleOnly }),
    onSuccess: data => { setResult(data); setStage("done"); onSuccess(); },
  });

  return (
    <Modal open={open} onClose={handleClose} title={sampleOnly ? "Receive sample stock (.xlsx)" : "Bulk Upload Batches"} maxWidth={560} protectUnsaved={stage !== "done"}>
      <div className="space-y-4">
        {stage === "idle" && (
          <>
            <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              {sampleOnly
                ? "Record free-sample stock received at the warehouse — one row per batch, with its real batch number and expiry. Only products marked \"Available as sample\" are listed."
                : "Download the Excel template, fill in batch data, and upload to import multiple batches at once. Useful for opening stock entry."}
            </p>
            <div className="flex gap-2 flex-wrap">
              <Button variant="secondary" onClick={() => (sampleOnly ? downloadSampleReceiptTemplate() : downloadBatchReceiptTemplate())}>
                <FileDown size={14} /> Download Template
              </Button>
              <label className="cursor-pointer">
                <input type="file" accept=".xlsx" className="hidden" onChange={handleFile} />
                <span className="inline-flex items-center gap-2 min-h-11 px-4.5 text-sm font-semibold rounded-[calc(var(--pr-radius-md)+2px)] border transition-[transform] hover:-translate-y-0.5 cursor-pointer"
                  style={{ background: "color-mix(in srgb, var(--pr-surface) 92%, transparent)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.45)" }}>
                  <Upload size={14} /> Upload .xlsx
                </span>
              </label>
            </div>
            <div className="rounded-lg px-4 py-3 text-xs space-y-1" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)", color: "var(--pr-text-muted)" }}>
              <p><strong>Required columns:</strong> product · {sampleOnly ? "" : "stockClass · "}batchNo · expiryDate · quantity · receiptReference</p>
              <p><strong>Optional:</strong> manufacturedDate · supplier · notes</p>
              <p>Every row is an active receipt. Use audited lifecycle actions and adjustments after import.</p>
              <p>Dates must be in <strong>YYYY-MM-DD</strong> format. Choose Product from the dropdown; its embedded Product Master ID is used for matching.</p>
            </div>
          </>
        )}

        {stage === "preview" && (
          <div className="space-y-3">
            {rowErrors.length > 0 && (
              <div className="rounded-lg p-3 space-y-1 max-h-40 overflow-y-auto"
                style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
                {rowErrors.map((e, i) => <div key={i} className="text-xs" style={{ color: "var(--pr-danger)" }}>{e}</div>)}
              </div>
            )}
            {validRows.length > 0 && (
              <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--pr-border)" }}>
                <div className="px-3 py-2 text-xs font-medium flex items-center justify-between"
                  style={{ background: "var(--pr-surface-raised)", borderBottom: "1px solid var(--pr-border)", color: "var(--pr-text-muted)" }}>
                  <span>{validRows.length} batch{validRows.length !== 1 ? "es" : ""} ready to import</span>
                  {rowErrors.length > 0 && <span style={{ color: "var(--pr-danger)" }}>{rowErrors.length} row{rowErrors.length !== 1 ? "s" : ""} skipped (errors above)</span>}
                </div>
                <div className="overflow-auto max-h-52">
                  <table className="w-full text-xs">
                    <thead style={{ background: "var(--pr-surface-raised)", position: "sticky", top: 0 }}>
                      <tr>
                        {["Product", "Batch No", "Expiry Date", "Qty", "Status"].map(h => (
                          <th key={h} className="text-left px-3 py-2 font-medium" style={{ color: "var(--pr-text-muted)" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {validRows.slice(0, 15).map((r, i) => (
                        <tr key={i} style={{ borderTop: "1px solid var(--pr-border)" }}>
                          <td className="px-3 py-1.5 font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.productName}</td>
                          <td className="px-3 py-1.5 font-mono">{(r.batchNo ?? "").toUpperCase()}</td>
                          <td className="px-3 py-1.5">{r.expiryDate}</td>
                          <td className="px-3 py-1.5 tabular-nums">{r.quantity}</td>
                          <td className="px-3 py-1.5">{r.status || "active"}</td>
                        </tr>
                      ))}
                      {validRows.length > 15 && (
                        <tr><td colSpan={5} className="px-3 py-1.5 text-center" style={{ color: "var(--pr-text-muted)" }}>…and {validRows.length - 15} more rows</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {validRows.length === 0 && (
              <p className="text-sm text-center py-4" style={{ color: "var(--pr-text-muted)" }}>No valid rows to import. Fix the errors and re-upload.</p>
            )}
            {mut.isError && (
              <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
                Upload failed — please try again.
              </div>
            )}
          </div>
        )}

        {stage === "done" && result && (
          <div className="space-y-2">
            <div className="flex items-center gap-4 text-sm flex-wrap">
              <span className="flex items-center gap-1.5" style={{ color: "var(--pr-success-500)" }}><CheckCircle2 size={14} />{result.created} batch{result.created !== 1 ? "es" : ""} created</span>
              {result.errors.length > 0 && <span className="flex items-center gap-1.5" style={{ color: "var(--pr-danger-500)" }}><XCircle size={14} />{result.errors.length} failed</span>}
            </div>
            {result.errors.map((e, i) => (
              <div key={i} className="text-xs px-3 py-1.5 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
                <strong>{e.productName} / {e.batchNo}</strong>: {e.error}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>{stage === "done" ? "Close" : "Cancel"}</Button>
        {stage === "preview" && validRows.length > 0 && (
          <Button magnetic shine disabled={mut.isPending || rowErrors.length > 0 || !commitToken} onClick={() => mut.mutate()}>
            {mut.isPending ? "Uploading…" : <><Upload size={14} />Import {validRows.length} Batch{validRows.length !== 1 ? "es" : ""}</>}
          </Button>
        )}
      </div>
    </Modal>
  );
}

