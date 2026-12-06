"use client";

import { ProductBulkUpload } from "@/components/inventory/ProductBulkUpload";
import { ProductUnitFields } from '@/components/inventory/ProductUnitFields';
import { quantityText, quantitySummary, unitLabel, packContents, type ProductUnits, emptyUnitForm, unitsToForm, unitFormPayload } from '@/lib/product-units';
import { BatchReceiptUpload } from "@/components/inventory/BatchReceiptUpload";
import { SampleTransferUpload } from "@/components/samples/SampleTransferUpload";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  MapPin,
  Download,
  FileText,
  ImageIcon,
  Layers,
  Loader2,
  Package,
  Syringe,
  Pencil,
  Pill,
  Plus,
  Settings,
  PackagePlus,
  SlidersHorizontal,
  Trash2,
  Upload,
  Warehouse,
  X,
  XCircle,
} from "lucide-react";
import { motion } from "motion/react";
import { Badge } from "@/components/ui/Badge";
import { MyAllocationPanel } from "@/components/samples/MyAllocationPanel";
import { Button } from "@/components/ui/Button";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { SearchInput } from "@/components/ui/SearchInput";
import { staggerContainer, staggerItem } from "@/lib/animations";
import {
  adjustStock,
  fetchInventory,
  fetchSampleHistory,
  updateProduct,
  deleteProduct,
  uploadProductImage,
  bulkAdjustSampleStock,
  fetchAllProductsForExport,
  fetchSampleStock,
  transferSampleStock,
  returnSampleStock,
  fetchBatches,
  fetchTerritories,
  fetchSampleComplianceSettings,
  updateSampleComplianceSettings,
  type InventoryItem,
  type SampleHistoryItem,
} from "@/lib/api";
import { downloadExcelTemplate, readExcelTemplate } from "@/lib/excel";
import { useAuthStore } from "@/stores/authStore";
import { api } from "@/lib/apiClient";
import { usePermStore } from "@/stores/permStore";

const SIG_SAMPLE_ADJUST = "MGAVENZA_SAMPLE_ADJUST_V3";
const LEGACY_SIG_SAMPLE_ADJUST = "NEUSAAT_SAMPLE_ADJUST_V2_BATCH";
const SIG_PRODUCTS_BULK = "MGAVENZA_PRODUCTS_V2";
const LEGACY_SIG_PRODUCTS_BULK = "NEUSAAT_PRODUCTS_BULK_V1";

type Tab = "inventory" | "territory" | "allocation" | "history";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const GST_RATES = [0, 5, 12, 18, 28];
const PAGE_SIZE = 24;

function statusTone(s: InventoryItem["status"]): "success" | "warning" | "danger" {
  if (s === "ok") return "success";
  if (s === "low") return "warning";
  return "danger";
}

function csvDownload(filename: string, rows: string[][]) {
  const csv = rows
    .map((r) =>
      r
        .map((c) => {
          const s = String(c ?? "");
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(","),
    )
    .join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Image Upload Field ---------- */
function ImageUploadField({
  productId,
  currentUrl,
  onUploaded,
  disabled,
}: {
  productId?: string;
  currentUrl?: string | null;
  onUploaded?: (url: string) => void;
  disabled?: boolean;
}) {
  const [preview, setPreview] = useState<string | null>(currentUrl ?? null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) { setError("Only image files allowed"); return; }
      if (file.size > 2 * 1024 * 1024) { setError("Image must be under 2 MB"); return; }
      setError("");

      if (productId) {
        const localPreview = URL.createObjectURL(file);
        setPreview(localPreview);
        setUploading(true);
        try {
          const { imageUrl } = await uploadProductImage(productId, file);
          onUploaded?.(imageUrl);
          setPreview(imageUrl);
        } catch (err) {
          const msg = (err as { message?: string })?.message ?? "";
          const isStorage = msg.includes("storage") || msg.includes("ECONNREFUSED") || msg.includes("503");
          setError(isStorage ? "Image storage is not configured on this server." : "Upload failed — please try again.");
          setPreview(currentUrl ?? null);
        } finally {
          setUploading(false);
        }
      } else {
        // New product: notify parent with the File object URL so it can upload after creation
        const localPreview = URL.createObjectURL(file);
        setPreview(localPreview);
        onUploaded?.(localPreview);
      }
    },
    [productId, currentUrl, onUploaded],
  );

  return (
    <div className="space-y-2">
      <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>
        Product image
      </label>
      <div className="flex items-center gap-3">
        <div
          className="w-16 h-16 rounded-lg border flex items-center justify-center overflow-hidden shrink-0"
          style={{ background: "var(--pr-bg)", borderColor: "var(--pr-border)" }}
        >
          {uploading ? (
            <Loader2 size={20} className="animate-spin" style={{ color: "var(--pr-brand)" }} />
          ) : preview ? (
            <img src={preview} alt="" className="w-full h-full object-cover" />
          ) : (
            <ImageIcon size={20} style={{ color: "var(--pr-text-muted)" }} />
          )}
        </div>
        <div className="flex-1 space-y-1">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            disabled={disabled || uploading}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
          />
          <Button
            variant="secondary"
            disabled={disabled || uploading}
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={13} />{uploading ? "Uploading…" : preview ? "Change image" : "Upload image"}
          </Button>
          {preview && !uploading && (
            <button
              className="text-xs ml-1"
              style={{ color: "var(--pr-text-muted)" }}
              onClick={() => { setPreview(null); onUploaded?.(""); }}
            >
              Remove
            </button>
          )}
          <p className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>JPG, PNG, WebP · max 2 MB</p>
        </div>
      </div>
      {error && <p className="text-xs" style={{ color: "var(--pr-danger)" }}>{error}</p>}
    </div>
  );
}

/* ---------- Product Form Fields (shared between Add + Edit) ---------- */
type ProductForm = import('@/lib/product-units').UnitForm & {
  name: string; category: string; mrp: string; purchaseRate: string; pts: string; ptr: string;
  hsnCode: string; gstPercent: string; packSize: string; reorderThreshold: string; stock: string;
};

function emptyForm(): ProductForm {
  return { ...emptyUnitForm, name: "", category: "", mrp: "", purchaseRate: "", pts: "", ptr: "", hsnCode: "", gstPercent: "", packSize: "1", reorderThreshold: "50", stock: "0" };
}

function productFromItem(p: InventoryItem): ProductForm {
  return {
    ...unitsToForm(p),
    name: p.name,
    category: p.category,
    mrp: String(p.mrp),
    purchaseRate: p.purchaseRate != null ? String(p.purchaseRate) : "",
    pts: p.pts != null ? String(p.pts) : "",
    ptr: p.ptr != null ? String(p.ptr) : "",
    hsnCode: p.hsnCode ?? "",
    gstPercent: p.gstPercent != null ? String(p.gstPercent) : "",
    packSize: String(p.packSize),
    reorderThreshold: String(p.reorderThreshold),
    stock: String(p.stock),
  };
}

function ProductFormFields({ form, set }: { form: ProductForm; set: (k: keyof ProductForm, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <ProductUnitFields form={form} set={set} />
      <div className="col-span-2 space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Product name *</label>
        <input className="pr-input" placeholder="e.g. Amoxicillin 500mg" value={form.name} onChange={e => set("name", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Category *</label>
        <input className="pr-input" placeholder="e.g. Antibiotic" value={form.category} onChange={e => set("category", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>MRP (₹) *</label>
        <input type="number" min={0.01} step={0.01} className="pr-input" placeholder="0.00" value={form.mrp} onChange={e => set("mrp", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Purchase rate (₹)</label>
        <input type="number" min={0} step={0.01} className="pr-input" placeholder="Cost price" value={form.purchaseRate} onChange={e => set("purchaseRate", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>PTS (₹)</label>
        <input type="number" min={0.01} step={0.01} className="pr-input" placeholder="≈ MRP × 0.55" value={form.pts} onChange={e => set("pts", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>PTR (₹)</label>
        <input type="number" min={0.01} step={0.01} className="pr-input" placeholder="≈ MRP × 0.62" value={form.ptr} onChange={e => set("ptr", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>HSN Code</label>
        <input className="pr-input font-mono" placeholder="30049099" value={form.hsnCode} onChange={e => set("hsnCode", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>GST %</label>
        <select className="pr-input" value={form.gstPercent} onChange={e => set("gstPercent", e.target.value)}>
          <option value="">Select</option>
          {GST_RATES.map(r => <option key={r} value={r}>{r}%</option>)}
        </select>
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Reorder threshold</label>
        <input type="number" min={0} className="pr-input" placeholder="50" value={form.reorderThreshold} onChange={e => set("reorderThreshold", e.target.value)} />
      </div>
    </div>
  );
}

/* ---------- Add Product Modal ---------- */
function EditProductModal({
  item,
  onClose,
  onSuccess,
}: {
  item: InventoryItem | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [form, setForm] = useState<ProductForm>(emptyForm());
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const lastItemId = useRef<string | null>(null);

  if (item && item.id !== lastItemId.current) {
    lastItemId.current = item.id;
    const f = productFromItem(item);
    // Sync synchronously via ref trick — only during render when item changes
    Object.assign(form, f);
    setForm({ ...f });
    setImgUrl(item.imageUrl ?? null);
  }

  function set(k: keyof ProductForm, v: string) { setForm(prev => ({ ...prev, [k]: v })); }

  const mut = useMutation({
    mutationFn: () =>
      updateProduct(item!.id, {
        ...unitFormPayload(form), unitVersion:item?.unitVersion ?? 0,
        name: form.name.trim(),
        category: form.category.trim(),
        mrp: Number(form.mrp),
        purchaseRate: form.purchaseRate ? Number(form.purchaseRate) : null,
        pts: form.pts ? Number(form.pts) : null,
        ptr: form.ptr ? Number(form.ptr) : null,
        hsnCode: form.hsnCode || null,
        gstPercent: form.gstPercent ? Number(form.gstPercent) : null,
        packSize: Number(form.packSize) || 1,
        reorderThreshold: Number(form.reorderThreshold) || 50,
      }),
    onSuccess: () => onSuccess(),
  });

  const canSubmit = form.name.trim() && form.category.trim() && Number(form.mrp) > 0;

  if (!item) return null;

  return (
    <Modal open={!!item} onClose={onClose} title={`Edit: ${item.name}`} maxWidth={520}>
      <div className="space-y-4">
        <ProductFormFields form={form} set={set} />
        <ImageUploadField
          productId={item.id}
          currentUrl={imgUrl}
          onUploaded={(url) => setImgUrl(url || null)}
        />
        {mut.isError && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            {mut.error?.message || 'Failed to update product.'}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </Modal>
  );
}

/* ---------- Delete Confirm Modal ---------- */
function DeleteModal({
  item,
  onClose,
  onSuccess,
}: {
  item: InventoryItem | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const mut = useMutation({
    mutationFn: () => deleteProduct(item!.id),
    onSuccess: () => onSuccess(),
  });

  return (
    <Modal open={!!item} onClose={onClose} title="Delete product?" maxWidth={420}>
      {item && (
        <div className="space-y-4">
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            <strong style={{ color: "var(--pr-text-primary)" }}>{item.name}</strong> will be removed from
            the sample inventory. This action cannot be undone.
          </p>
          <div className="rounded-lg px-3 py-2 text-xs" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            Products linked to orders, samples, or batches cannot be deleted — you will see an error if that applies.
          </div>
          {mut.isError && (
            <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              {(mut.error as Error).message}
            </div>
          )}
          <div className="flex gap-3 justify-end pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="destructive" disabled={mut.isPending} onClick={() => mut.mutate()}>
              {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              Delete product
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ---------- Bulk Products Modal (add + edit) ---------- */
type BulkProductRow = {
  id?: string;
  name: string;
  category: string;
  mrp: number;
  purchaseRate?: number;
  pts?: number;
  ptr?: number;
  hsnCode?: string;
  gstPercent?: number;
  packSize?: number;
  reorderThreshold?: number;
  stock?: number;
  _isNew: boolean;
};

type BulkProductResult = {
  total: number;
  created: number;
  updated: number;
  errors: Array<{ name: string; error: string }>;
};

const VALID_GST = [0, 5, 12, 18, 28];

function validateProductRows(rows: Record<string, string>[]): { valid: BulkProductRow[]; errors: string[] } {
  const valid: BulkProductRow[] = [];
  const errors: string[] = [];

  rows.forEach((r, idx) => {
    const rowNum = idx + 2;
    // Skip rows that are completely blank (id may be pre-filled but everything else blank)
    const hasData = ["name", "category", "mrp", "purchaseRate", "pts", "ptr", "hsnCode", "gstPercent", "packSize", "reorderThreshold"]
      .some(k => r[k]?.trim());
    if (!hasData) return;

    const errs: string[] = [];

    if (!r.name?.trim()) errs.push("name is required");
    if (!r.category?.trim()) errs.push("category is required");

    const mrp = Number(r.mrp);
    if (!r.mrp?.trim() || isNaN(mrp) || mrp <= 0) errs.push("mrp must be a positive number");

    let pts: number | undefined, ptr: number | undefined, gstPercent: number | undefined;
    let packSize: number | undefined, reorderThreshold: number | undefined;
    let purchaseRate: number | undefined;

    if (r.purchaseRate?.trim()) {
      purchaseRate = Number(r.purchaseRate);
      if (isNaN(purchaseRate) || purchaseRate < 0) errs.push("purchaseRate must be a non-negative number");
    }

    if (r.pts?.trim()) {
      pts = Number(r.pts);
      if (isNaN(pts) || pts <= 0) errs.push("pts must be a positive number");
    }
    if (r.ptr?.trim()) {
      ptr = Number(r.ptr);
      if (isNaN(ptr) || ptr <= 0) errs.push("ptr must be a positive number");
    }
    if (r.gstPercent?.trim()) {
      gstPercent = Number(r.gstPercent);
      if (!VALID_GST.includes(gstPercent)) errs.push(`gstPercent must be one of: ${VALID_GST.join(", ")}`);
    }
    if (r.packSize?.trim()) {
      packSize = Number(r.packSize);
      if (!Number.isInteger(packSize) || packSize < 1) errs.push("packSize must be a positive integer");
    }
    if (r.reorderThreshold?.trim()) {
      reorderThreshold = Number(r.reorderThreshold);
      if (!Number.isInteger(reorderThreshold) || reorderThreshold < 0) errs.push("reorderThreshold must be a non-negative integer");
    }

    if (errs.length > 0) {
      errors.push(`Row ${rowNum} (${r.name?.trim() || "?"}): ${errs.join("; ")}`);
    } else {
      valid.push({
        ...(r.id?.trim() ? { id: r.id.trim() } : {}),
        name: r.name!.trim(),
        category: r.category!.trim(),
        mrp,
        ...(purchaseRate !== undefined ? { purchaseRate } : {}),
        ...(pts !== undefined ? { pts } : {}),
        ...(ptr !== undefined ? { ptr } : {}),
        ...(r.hsnCode?.trim() ? { hsnCode: r.hsnCode.trim() } : {}),
        ...(gstPercent !== undefined ? { gstPercent } : {}),
        ...(packSize !== undefined ? { packSize } : {}),
        ...(reorderThreshold !== undefined ? { reorderThreshold } : {}),
        _isNew: !r.id?.trim(),
      });
    }
  });

  return { valid, errors };
}

/* ---------- Bulk Adjust Modal ---------- */
type BulkAdjustRow = { productName: string; batchNo: string; delta: number; reason: string };
type BulkAdjustResult = { total: number; ok: number; errors: Array<{ productName: string; error: string }> };

function validateAdjustRows(rows: Record<string, string>[]): { valid: BulkAdjustRow[]; errors: string[] } {
  const valid: BulkAdjustRow[] = [];
  const errors: string[] = [];
  rows.forEach((r, idx) => {
    const rowNum = idx + 2;
    if (!r.delta?.trim() && !r.reason?.trim()) return;
    const errs: string[] = [];
    if (!r.productName?.trim()) errs.push("productName is required");
    if (!r.batchNo?.trim()) errs.push("batchNo is required");
    const delta = Number(r.delta);
    if (!r.delta || isNaN(delta) || delta === 0) errs.push("delta must be a non-zero number (+add, -deduct)");
    if (!Number.isInteger(delta)) errs.push("delta must be a whole number");
    if (!r.reason?.trim() || r.reason.trim().length < 2) errs.push("reason is required (min 2 characters)");
    if (errs.length > 0) { errors.push(`Row ${rowNum} (${r.productName || "?"}): ${errs.join("; ")}`); }
    else { valid.push({ productName: (r.productName ?? "").trim(), batchNo: (r.batchNo ?? "").trim(), delta, reason: (r.reason ?? "").trim() }); }
  });
  return { valid, errors };
}

function BulkAdjustModal({ open, onClose, onSuccess }: { open: boolean; onClose: () => void; onSuccess: () => void }) {
  const [stage, setStage] = useState<"idle" | "preview" | "done">("idle");
  const [downloading, setDownloading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [validRows, setValidRows] = useState<BulkAdjustRow[]>([]);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const [result, setResult] = useState<BulkAdjustResult | null>(null);

  async function handleDownload() {
    setDownloading(true);
    try {
      const batches = await fetchBatches({ page: 1, limit: 200, stockClass: "free_sample", status: "active", inStockOnly: "true" });
      const productRows = batches.items.map(batch => [batch.productName ?? batch.productId, batch.batchNo, "", ""] as (string | number | null)[]);
      downloadExcelTemplate({
        signature: SIG_SAMPLE_ADJUST,
        filename: "avenza-sample-adjustments-template-v2.xlsx",
        dataSheet: {
          name: "SampleAdjustments",
          headers: ["productName", "batchNo", "delta", "reason"],
          rows: productRows,
          columnWidths: [30, 20, 14, 40],
        },
        instructions: {
          title: "Neusaat Avenza — Sample Stock Bulk Adjustment Guide",
          rules: [
            "Product and batch values are pre-filled — do NOT rename them.",
            "Fill 'delta' with a positive number to ADD stock, or a negative number to DEDUCT.",
            "Leave 'delta' and 'reason' blank for any product you do NOT want to adjust — those rows are skipped.",
            "delta must be a whole number (no decimals).",
            "reason is required for every adjusted row and must be at least 2 characters.",
            "Save as .xlsx before uploading — CSV or other formats will be rejected.",
          ],
          columns: [
            { column: "productName", required: true, type: "Text", description: "Pre-filled product name. Do not edit.", example: "Amoxicillin 500mg" },
            { column: "batchNo", required: true, type: "Text", description: "The exact batch being corrected. Do not edit.", example: "AMX-2407" },
            { column: "delta", required: true, type: "Integer", description: "Units to add (positive) or deduct (negative). Leave blank to skip.", example: "100 or -20" },
            { column: "reason", required: true, type: "Text", description: "Reason for adjustment. Min 2 characters.", example: "Monthly HO allocation" },
          ],
        },
      });
    } finally {
      setDownloading(false);
    }
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setFileError(""); setRowErrors([]); setValidRows([]); setStage("idle");
    const res = await readExcelTemplate(file, [SIG_SAMPLE_ADJUST, LEGACY_SIG_SAMPLE_ADJUST], ["productName", "batchNo", "delta", "reason"]);
    if (!res.ok) { setFileError(res.error); return; }
    const { valid, errors } = validateAdjustRows(res.rows);
    if (valid.length === 0 && errors.length === 0) {
      setFileError("No adjustments found. Fill in 'delta' and 'reason' for the products you want to adjust, then upload.");
      return;
    }
    setValidRows(valid); setRowErrors(errors); setStage("preview");
  }

  const mut = useMutation({
    mutationFn: () => bulkAdjustSampleStock(validRows),
    onSuccess: (data) => { setResult(data); setStage("done"); if (data.errors.length === 0) onSuccess(); },
  });

  function handleClose() { setStage("idle"); setFileError(""); setValidRows([]); setRowErrors([]); setResult(null); onClose(); }

  return (
    <Modal open={open} onClose={handleClose} title="Bulk Adjust Sample Stock (.xlsx)" maxWidth={560}>
      <div className="space-y-4">
        <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold text-white" style={{ background: "var(--pr-brand)" }}>1</span>
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Download the official template</span>
          </div>
          <p className="text-xs pl-7" style={{ color: "var(--pr-text-muted)" }}>
            The file is pre-filled with all your product names. Fill in <strong>delta</strong> (positive = add, negative = deduct) and <strong>reason</strong> only for products you want to adjust.
          </p>
          <div className="pl-7">
            <Button variant="secondary" disabled={downloading} onClick={handleDownload}>
              <Download size={14} />{downloading ? "Fetching products…" : "Download Adjustment Sheet (.xlsx)"}
            </Button>
          </div>
        </div>

        <div className="rounded-xl p-4 space-y-3" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold text-white" style={{ background: "var(--pr-brand)" }}>2</span>
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Fill in the adjustments, then upload the .xlsx file</span>
          </div>
          <div className="pl-7">
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="pr-input text-xs" onChange={handleFile} />
          </div>
          {fileError && (
            <div className="ml-7 flex items-start gap-2 text-xs px-3 py-2 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              <XCircle size={13} className="shrink-0 mt-0.5" />{fileError}
            </div>
          )}
        </div>

        {stage === "preview" && (
          <div className="space-y-2">
            <div className="flex items-center gap-3 text-sm">
              {validRows.length > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-success-500)" }}><CheckCircle2 size={14} />{validRows.length} valid row{validRows.length !== 1 ? "s" : ""}</span>}
              {rowErrors.length > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-danger-500)" }}><XCircle size={14} />{rowErrors.length} row error{rowErrors.length !== 1 ? "s" : ""}</span>}
            </div>
            {rowErrors.length > 0 && (
              <div className="rounded-lg p-3 space-y-1 max-h-32 overflow-y-auto" style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
                {rowErrors.map((e, i) => <div key={i} className="text-xs" style={{ color: "var(--pr-danger)" }}>{e}</div>)}
              </div>
            )}
            {validRows.length > 0 && (
              <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--pr-border)" }}>
                <div className="overflow-auto max-h-44">
                  <table className="w-full text-xs">
                    <thead style={{ background: "var(--pr-surface-raised)", position: "sticky", top: 0 }}>
                      <tr>{["Product", "Batch", "Delta", "Reason"].map(h => <th key={h} className="text-left px-3 py-2 font-medium" style={{ color: "var(--pr-text-muted)" }}>{h}</th>)}</tr>
                    </thead>
                    <tbody>
                      {validRows.slice(0, 10).map((r, i) => (
                        <tr key={i} style={{ borderTop: "1px solid var(--pr-border)" }}>
                          <td className="px-3 py-1.5 font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.productName}</td>
                          <td className="px-3 py-1.5" style={{ color: "var(--pr-text-muted)" }}>{r.batchNo}</td>
                          <td className="px-3 py-1.5 tabular-nums font-semibold" style={{ color: r.delta >= 0 ? "var(--pr-success-500)" : "var(--pr-danger-500)" }}>{r.delta >= 0 ? "+" : ""}{r.delta}</td>
                          <td className="px-3 py-1.5" style={{ color: "var(--pr-text-muted)" }}>{r.reason}</td>
                        </tr>
                      ))}
                      {validRows.length > 10 && <tr><td colSpan={4} className="px-3 py-1.5 text-center" style={{ color: "var(--pr-text-muted)" }}>…and {validRows.length - 10} more</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {stage === "done" && result && (
          <div className="space-y-2">
            <div className="flex items-center gap-3 text-sm">
              <span className="flex items-center gap-1" style={{ color: "var(--pr-success-500)" }}><CheckCircle2 size={14} />{result.ok} applied</span>
              {result.errors.length > 0 && <span className="flex items-center gap-1" style={{ color: "var(--pr-danger-500)" }}><XCircle size={14} />{result.errors.length} errors</span>}
            </div>
            {result.errors.map((e, i) => (
              <div key={i} className="text-xs px-3 py-1.5 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
                <strong>{e.productName}</strong>: {e.error}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button variant="ghost" onClick={handleClose}>{stage === "done" ? "Close" : "Cancel"}</Button>
        {stage === "preview" && validRows.length > 0 && (
          <Button magnetic shine disabled={mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? "Applying…" : <><Upload size={14} />Apply {validRows.length} Adjustment{validRows.length !== 1 ? "s" : ""}</>}
          </Button>
        )}
      </div>
    </Modal>
  );
}

export default function SamplesPage() {
  const warehouse = usePermStore(s => s.workspace === "warehouse");
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canOperateSamples = can("sample_operations", "read");
  const canAdjust = can("sample_operations", "write");
  const canRunBulkOperations = can("sample_operations", "full");
  const canManageCatalogue = can("products", "full");
  const canReceiveSampleStock = can("batches", "full");
  const [complianceOpen, setComplianceOpen] = useState(false);
  const [tab, setTab] = useState<Tab>(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "territory" ? "territory" : "inventory");

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Samples</h1>
          <p className="text-sm mt-1" style={{ color: "var(--pr-text-secondary)" }}>
            {canOperateSamples || warehouse
              ? "Track sample inventory and distribution history."
              : "Review your approved sample plan, actual usage and usable territory balance."}
          </p>
        </div>
        {(role === "admin" || role === "super_admin") && <Button variant="secondary" onClick={() => setComplianceOpen(true)}><Settings size={14} />Sample compliance</Button>}
      </div>

      {!warehouse && !canOperateSamples ? (
        <MyAllocationPanel embedded />
      ) : <>
      <div className="pr-segmented">
        {([
          { id: "inventory" as const, label: "Inventory", Icon: Package },
          // Master, then where it physically is. The middle layer that did not
          // exist until now.
          { id: "territory" as const, label: "Headquarter Stock", Icon: Warehouse },
          // Between Inventory and History, matching mobile — the placement the
          // tester looked for it in (TC10).
          { id: "allocation" as const, label: "Headquarter Allocations", Icon: Syringe },
          { id: "history" as const, label: "Distribution History", Icon: FileText },
        ]).filter(t => !warehouse || ["inventory", "territory"].includes(t.id)).map((t) => {
          const active = t.id === tab;
          const Icon = t.Icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-pressed={active}
              className={`pr-segment gap-2 ${active ? "pr-segment-active" : ""}`}
            >
              <Icon size={13} />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === "inventory" && <InventoryTab
        canAdjust={canAdjust}
        canRunBulkOperations={canRunBulkOperations}
        canManageCatalogue={canManageCatalogue}
        canReceiveSampleStock={canReceiveSampleStock}
      />}
      {tab === "territory" && <TerritoryStockTab />}
      {tab === "allocation" && <MyAllocationPanel embedded />}
      {tab === "history" && <HistoryTab />}
      </>}
      {complianceOpen && <SampleComplianceModal onClose={() => setComplianceOpen(false)} />}
    </div>
  );
}

function SampleComplianceModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["sample-compliance-settings"], queryFn: fetchSampleComplianceSettings });
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [threshold, setThreshold] = useState(2);
  const [annualSales, setAnnualSales] = useState("");
  const [reason, setReason] = useState("");
  const currentEnabled = enabled ?? query.data?.enforced ?? false;
  const currentThreshold = enabled == null && query.data ? query.data.domesticSalesThresholdPercent : threshold;
  const mutation = useMutation({
    mutationFn: () => updateSampleComplianceSettings({ enforced: currentEnabled, domesticSalesThresholdPercent: currentThreshold,
      domesticSalesAnnualValue: annualSales ? Number(annualSales) : (query.data?.domesticSalesAnnualValue ?? null), reason }),
    onSuccess: data => { qc.setQueryData(["sample-compliance-settings"], data); onClose(); },
  });
  return <Modal open onClose={onClose} title="Sample compliance controls" maxWidth={520}>
    <div className="space-y-4">
      <div className="rounded-lg p-3 text-sm" style={{ background: "var(--pr-info-subtle)", color: "var(--pr-text-secondary)" }}>
        Enable only after prescriber qualifications, product sample limits and valuation fields are verified. Headquarter and free-sample stock controls remain enforced independently.
      </div>
      <label className="flex items-start gap-3 rounded-lg border p-3" style={{ borderColor: "var(--pr-border)" }}><input type="checkbox" checked={currentEnabled} onChange={event => { setEnabled(event.target.checked); setThreshold(query.data?.domesticSalesThresholdPercent ?? 2); }} /><span><strong>Enforce recipient and rolling limits</strong><span className="block text-xs" style={{ color: "var(--pr-text-muted)" }}>Blocks restricted products, ineligible prescribers and issues above the configured product limits.</span></span></label>
      <Field label="Domestic-sales sample threshold (%)"><input className="pr-input" type="number" min="0" max="100" step="0.1" value={currentThreshold} onChange={event => { setEnabled(currentEnabled); setThreshold(Number(event.target.value)); }} /></Field>
      <Field label="Annual domestic sales value (₹)" hint="Optional denominator for the UCPMP sample-value progress report."><input className="pr-input" type="number" min="0" step="0.01" value={annualSales || query.data?.domesticSalesAnnualValue || ""} onChange={event => setAnnualSales(event.target.value)} /></Field>
      <Field label="Audit reason *"><textarea className="pr-input min-h-20" value={reason} onChange={event => setReason(event.target.value)} placeholder="Why is this policy changing?" /></Field>
      {mutation.isError && <p className="pr-alert">{(mutation.error as Error).message}</p>}
    </div>
    <div className="flex justify-end gap-2 mt-5"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={reason.trim().length < 3 || mutation.isPending || query.isLoading} onClick={() => mutation.mutate()}>{mutation.isPending ? "Saving…" : "Save compliance settings"}</Button></div>
  </Modal>;
}

/* ── Territory stock ──────────────────────────────────────────────────────── */

/**
 * Where sample stock physically is: the master warehouse on the left, each
 * territory's shelf beside it.
 *
 * The gap this fills — until now `Product.stock` was one tenant-wide number and
 * a `Sample` row hung off a visit, with nothing in between saying which
 * territory held what.
 */
function TerritoryStockTab() {
  const can = usePermStore((s) => s.can);
  const canMoveStock = can("sample_operations", "full");
  const [transferOpen, setTransferOpen] = useState(false);
  const [bulkTransferOpen, setBulkTransferOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const stockQ = useQuery({ queryKey: ["sample-stock"], queryFn: () => fetchSampleStock() });
  const shelves = stockQ.data?.items ?? [];

  const masterQ = useQuery({
    queryKey: ["sample-inventory-master"],
    queryFn: () => fetchInventory({ limit: 200 }),
  });
  const masterUnits = quantitySummary((masterQ.data?.items ?? []).map(p=>({quantity:p.stock,product:p})));
  const shelfSummary = (field: "onHand" | "available" | "reserved") => quantitySummary(shelves.flatMap(s=>s.lines.map(p=>({quantity:p[field],product:p}))));
  const fieldUnits = shelfSummary("onHand");

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StockStat label="In master" value={masterUnits} sub="Warehouse, unallocated" tone="brand" />
        <StockStat label="In territories" value={fieldUnits} sub={`${shelves.length} shelves`} tone="info" />
        <StockStat
          label="Available now"
          value={shelfSummary("available")}
          sub="After planned samples"
          tone="success"
        />
        <StockStat
          label="Spoken for"
          value={shelfSummary("reserved")}
          sub="Planned, not yet given"
          tone="warning"
        />
      </div>

      <div className="pr-toolbar justify-between flex-wrap gap-2">
        <SectionEyebrow label="Headquarter shelves" />
        {canMoveStock && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setBulkTransferOpen(true)}>
              <Upload size={14} /> Bulk transfer
            </Button>
            <Button onClick={() => setTransferOpen(true)}>
              <ArrowRightLeft size={14} /> Move stock to territory
            </Button>
          </div>
        )}
      </div>

      {stockQ.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : shelves.length === 0 ? (
        <EmptyState
          Icon={Warehouse}
          title="No territory holds sample stock yet"
          description={
            canMoveStock
              ? "Shelves start empty on purpose — move stock from the warehouse so the opening balance is a real count rather than a guess."
              : "An admin has not moved any sample stock into your territory yet."
          }
        />
      ) : (
        <div className="space-y-3">
          {shelves.map((shelf) => {
            const open = expanded === shelf.territoryId;
            const products = shelf.products ?? Object.values(shelf.lines.reduce<Record<string, ProductUnits & {
              productId: string; productName: string; onHand: number; reserved: number; available: number; batches: typeof shelf.lines;
            }>>((groups, line) => {
              const product = groups[line.productId] ?? { ...line, productId: line.productId, productName: line.productName, onHand: 0, reserved: 0, available: 0, batches: [] };
              product.onHand += line.onHand;
              product.reserved += line.reserved;
              product.available += line.available;
              product.batches.push(line);
              groups[line.productId] = product;
              return groups;
            }, {}));
            return (
              <div key={shelf.territoryId} className="pr-card overflow-hidden">
                <button
                  onClick={() => setExpanded(open ? null : shelf.territoryId)}
                  className="flex w-full items-center gap-3 p-4 text-left"
                >
                  <span
                    className="shrink-0 rounded-lg p-2"
                    style={{ background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)", color: "var(--pr-brand-600)" }}
                  >
                    <MapPin size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{shelf.territoryName ?? "Unnamed territory"}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {shelf.territoryCity ?? "—"} · {products.length} product{products.length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-lg font-bold tabular-nums">{quantitySummary(shelf.lines.map(p=>({quantity:p.available,product:p})))}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      available of {quantitySummary(shelf.lines.map(p=>({quantity:p.onHand,product:p})))}
                    </div>
                  </div>
                  <ChevronDown
                    size={16}
                    className="shrink-0 transition-transform"
                    style={{ transform: open ? "rotate(180deg)" : undefined, color: "var(--pr-text-muted)" }}
                  />
                </button>

                {open && (
                  <div className="border-t px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
                    {products.length === 0 ? (
                      <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                        This shelf is empty.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {products.map((product, productIndex) => (
                          <details key={product.productId} className="rounded-lg border" style={{ borderColor: "var(--pr-border)" }}>
                            <summary className="flex cursor-pointer list-none items-center gap-3 p-3">
                              <Package size={15} style={{ color: "var(--pr-brand-600)" }} />
                              <span className="min-w-0 flex-1 font-medium">{product.productName}</span>
                              {productIndex === 0 && <Badge tone="success">Use first</Badge>}
                              <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                                {quantityText(product.available,product)} available / {quantityText(product.onHand,product)} on hand
                              </span>
                              <ChevronDown size={15} style={{ color: "var(--pr-text-muted)" }} />
                            </summary>
                            <div className="overflow-x-auto border-t px-3 pb-2" style={{ borderColor: "var(--pr-border)" }}>
                              <table className="w-full text-sm">
                                <thead>
                                  <tr className="text-left text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
                                    <th className="py-2 pr-4">FEFO</th>
                                    <th className="py-2 pr-4">Batch</th>
                                    <th className="py-2 pr-4">Expires</th>
                                    <th className="py-2 pr-4 text-right">On hand</th>
                                    <th className="py-2 pr-4 text-right">Planned</th>
                                    <th className="py-2 text-right">Available</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {product.batches.map((line, batchIndex) => {
                                    const days = Math.round((new Date(line.expiryDate).getTime() - Date.now()) / 86_400_000);
                                    const tone = days <= 0 ? "var(--pr-danger-500)" : days <= 90 ? "var(--pr-warning-500)" : undefined;
                                    return (
                                      <tr key={line.batchId} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                                        <td className="py-2 pr-4"><Badge tone={batchIndex === 0 ? "success" : "neutral"}>{batchIndex === 0 ? "Use first" : `#${batchIndex + 1}`}</Badge></td>
                                        <td className="py-2 pr-4 font-mono text-xs">{line.batchNo}</td>
                                        <td className="py-2 pr-4 tabular-nums" style={{ color: tone }}>
                                          {new Date(line.expiryDate).toLocaleDateString("en-IN")}
                                          {days <= 90 && <span className="ml-1 text-xs">{days <= 0 ? "(expired)" : `(${days}d)`}</span>}
                                        </td>
                                        <td className="py-2 pr-4 text-right tabular-nums">{quantityText(line.onHand,line)}</td>
                                        <td className="py-2 pr-4 text-right tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{quantityText(line.reserved,line)}</td>
                                        <td className="py-2 text-right tabular-nums font-semibold">{quantityText(line.available,line)}</td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </details>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {transferOpen && <TransferStockModal onClose={() => setTransferOpen(false)} />}
      <SampleTransferUpload open={bulkTransferOpen} onClose={() => setBulkTransferOpen(false)} />
    </div>
  );
}

function StockStat({ label, value, sub, tone }: {
  label: string;
  value: string;
  sub: string;
  tone: "brand" | "info" | "success" | "warning";
}) {
  const color = {
    brand: "var(--pr-brand-500)",
    info: "var(--pr-info-500)",
    success: "var(--pr-success-500)",
    warning: "var(--pr-warning-500)",
  }[tone];
  return (
    <div className="pr-card p-4">
      <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>{label}</p>
      <p className="mt-0.5 text-lg font-bold tabular-nums" style={{ color }}>{value}</p>
      <p className="truncate text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sub}</p>
    </div>
  );
}

/**
 * Move stock from the warehouse to a territory shelf.
 *
 * Batch-aware because sample stock is: the form makes you pick the lot, and
 * defaults to the one expiring soonest so the shelf drains in the order it
 * should.
 */
/**
 * Move stock between the master warehouse and a territory shelf.
 *
 * Both directions, because until now only one existed: stock could be pushed
 * onto a shelf and never brought back. A transfer entered wrong — the wrong
 * territory, the wrong batch, ten times the units — had no correction at all,
 * and the `POST /samples/return` the API already exposed was unreachable from
 * any screen.
 *
 * Which way it goes decides where the batches come from, and that is the whole
 * reason this is one component rather than two: sending *out* draws on the
 * warehouse's batches, sending *back* draws on what is actually on that shelf.
 * Two separate modals would have let those two lists drift.
 */
type MoveDirection = "out" | "back" | "writeoff";

function TransferStockModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [direction, setDirection] = useState<MoveDirection>("out");
  const [territoryId, setTerritoryId] = useState("");
  const [productId, setProductId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const sendingOut = direction === "out";

  const territoriesQ = useQuery({ queryKey: ["sample-destinations"], queryFn: () => api<{ territories: { id: string; name: string; city: string }[] }>("/territories/assignable").then(r => r.territories) });
  // What is on that shelf right now — the source when sending anything back.
  const shelfQ = useQuery({
    queryKey: ["sample-stock", territoryId],
    queryFn: () => fetchSampleStock({ territoryId }),
    enabled: !sendingOut && territoryId.length > 0,
  });
  const shelfLines = useMemo(
    () => shelfQ.data?.items.flatMap((shelf) => shelf.lines) ?? [],
    [shelfQ.data],
  );
  const productsQ = useQuery({ queryKey: ["sample-inventory-master"], queryFn: () => fetchInventory({ limit: 200 }) });
  const batchesQ = useQuery({
    queryKey: ["batches", productId, "free_sample", "active"],
    queryFn: () => fetchBatches({ productId, stockClass: "free_sample", status: "active", inStockOnly: "true", limit: 100 }),
    enabled: productId.length > 0,
  });

  // Earliest expiry first, and only lots that still have units and time on
  // them — the same FEFO order the server issues in.
  const batches = useMemo(() => {
    const rows = (batchesQ.data?.items ?? []).filter(
      (b) => b.availableQty > 0 && new Date(b.expiryDate).getTime() > Date.now(),
    );
    return [...rows].sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime());
  }, [batchesQ.data]);

  // Shelf lines for the chosen product, earliest expiry first — same order, so
  // returning stock also clears the oldest lot rather than a convenient one.
  const shelfBatches = useMemo(
    () =>
      shelfLines
        .filter((l) => l.productId === productId && l.onHand > 0)
        .sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime()),
    [shelfLines, productId],
  );

  const selectedBatch = batches.find((b) => b.id === batchId);
  const selectedShelfLine = shelfLines.find((l) => l.batchId === batchId);
  const selectedUnits = sendingOut
    ? productsQ.data?.items.find(p => p.id === productId)
    : shelfLines.find(l => l.productId === productId);

  // The ceiling is whichever side the units are leaving.
  //
  // `onHand`, not `available`: `available` subtracts what is planned for
  // upcoming visits, and a correction has to be able to take back stock that
  // somebody has already planned against — otherwise a mistyped transfer stays
  // stuck until every plan referencing it expires.
  const totalFefoAvailable = batches.reduce((sum, batch) => sum + batch.availableQty, 0);
  const ceiling = sendingOut
    ? (selectedBatch?.availableQty ?? totalFefoAvailable)
    : (selectedShelfLine?.onHand ?? 0);
  const qty = Number(quantity) || 0;
  const recommendedBatchIds = useMemo(() => {
    let remaining = qty;
    const ids: string[] = [];
    for (const batch of batches) {
      if (remaining <= 0) break;
      ids.push(batch.id);
      remaining -= Math.min(remaining, batch.availableQty);
    }
    return ids;
  }, [batches, qty]);
  const isFefoOverride = sendingOut && qty > 0 && Boolean(batchId) &&
    !(recommendedBatchIds.length === 1 && recommendedBatchIds[0] === batchId);

  const mut = useMutation({
    mutationFn: () =>
      sendingOut
        ? transferSampleStock({
            unitVersion: productsQ.data?.items.find(p=>p.id===productId)?.unitVersion,
            territoryId,
            productId,
            ...(batchId ? { batchId } : {}),
            quantity: qty,
            note: note || undefined,
            ...(isFefoOverride ? { overrideFefo: true, overrideReason: overrideReason.trim() } : {}),
          })
        : returnSampleStock({
            unitVersion: shelfLines.find(p=>p.productId===productId)?.unitVersion,
            territoryId,
            productId,
            batchId,
            quantity: qty,
            note: note || undefined,
            discard: direction === "writeoff",
          }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sample-stock"] }),
        qc.invalidateQueries({ queryKey: ["sample-inventory-master"] }),
        qc.invalidateQueries({ queryKey: ["inventory"] }),
        qc.invalidateQueries({ queryKey: ["batches"] }),
      ]);
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not move the stock."),
  });

  const ready = Boolean(
    territoryId && productId && qty > 0 && qty <= ceiling &&
    (sendingOut || batchId) && (!isFefoOverride || overrideReason.trim().length >= 3),
  );

  const blurb: Record<MoveDirection, string> = {
    out: "Stock leaves the master warehouse and lands on that territory's shelf. Reps in the territory draw from it when they hand samples to a doctor.",
    back: "Units come off the shelf and are credited back to the master warehouse — for a transfer entered wrongly, or stock physically returned.",
    writeoff: "Units come off the shelf and are not credited anywhere. For stock that is expired, damaged or lost.",
  };

  return (
    <Modal open onClose={onClose} title="Move sample stock" maxWidth={560}>
      <div className="space-y-4">
        <div className="pr-segmented" role="tablist" aria-label="Direction">
          {(
            [
              ["out", "To territory"],
              ["back", "Back to warehouse"],
              ["writeoff", "Write off"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={direction === value}
              className={direction === value ? "pr-segment pr-segment-active" : "pr-segment"}
              onClick={() => {
                setDirection(value);
                // The batch lists come from different places, so a batch chosen
                // for one direction is meaningless in the other.
                setProductId("");
                setBatchId("");
                setQuantity("");
                setOverrideReason("");
                setError(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          {blurb[direction]}
        </p>

        <Field label="Headquarter" htmlFor="t-terr" required>
          <Select
            id="t-terr"
            options={[
              { value: "", label: "Select a territory" },
              ...(territoriesQ.data ?? []).map((t) => ({ value: t.id, label: `${t.name} · ${t.city}` })),
            ]}
            value={territoryId}
            onChange={setTerritoryId}
            placeholder="Select a territory"
            searchable
          />
        </Field>

        <Field label="Product" htmlFor="t-prod" required>
          <Select
            id="t-prod"
            options={[
              { value: "", label: "Select a product" },
              // Sending out lists what the warehouse holds; sending back lists
              // what is actually on that shelf, because those are the only
              // units there are to return.
              ...(sendingOut
                ? (productsQ.data?.items ?? []).filter((p) => p.stock > 0).map((p) => ({
                    value: p.id,
                    label: `${p.name} · ${quantityText(p.stock,p)} free samples in warehouse`,
                  }))
                : [...new Map(shelfLines.map((l) => [l.productId, l])).values()].map((l) => ({
                    value: l.productId,
                    label: `${l.productName} · ${l.onHand} on this shelf`,
                  }))),
            ]}
            value={productId}
            onChange={(v) => {
              setProductId(v);
              // The old batch belongs to the old product.
              setBatchId("");
              setQuantity("");
              setOverrideReason("");
            }}
            placeholder="Select a product"
            searchable
          />
        </Field>

        {productId && (
          <Field
            label="Batch"
            htmlFor="t-batch"
            required
            hint={
              sendingOut
                ? "Earliest expiry first — using these before later ones is what stops stock ageing out on a shelf."
                : "Batches currently on this shelf."
            }
          >
            {(sendingOut ? batchesQ.isLoading : shelfQ.isLoading) ? (
              <Skeleton className="h-9 w-full" />
            ) : (sendingOut ? batches.length : shelfBatches.length) === 0 ? (
              <p className="text-xs" style={{ color: "var(--pr-warning-500)" }}>
                {sendingOut
                  ? "No active, unexpired free-sample batch is available. Receive it through GRN with stock class Free sample."
                  : "This shelf holds no units of that product."}
              </p>
            ) : (
              <Select
                id="t-batch"
                options={[
                  { value: "", label: sendingOut ? "Automatic FEFO (recommended)" : "Select a batch" },
                  ...(sendingOut
                    ? batches.map((b) => ({
                        value: b.id,
                        label: `${b.batchNo} · expires ${new Date(b.expiryDate).toLocaleDateString("en-IN")} · ${quantityText(b.availableQty, selectedUnits)} left`,
                      }))
                    : shelfBatches.map((l) => ({
                        value: l.batchId,
                        label: `${l.batchNo} · expires ${new Date(l.expiryDate).toLocaleDateString("en-IN")} · ${quantityText(l.onHand, l)} on shelf`,
                      }))),
                ]}
                value={batchId}
                onChange={(value) => {
                  setBatchId(value);
                  setOverrideReason("");
                  setError(null);
                }}
                placeholder={sendingOut ? "Automatic FEFO (recommended)" : "Select a batch"}
                searchable
              />
            )}
          </Field>
        )}

        {isFefoOverride && (
          <Field
            label="FEFO override reason"
            htmlFor="t-override-reason"
            required
            hint="A later batch was selected instead of the recommended earliest-expiry allocation. This reason is recorded in the movement ledger."
          >
            <input
              id="t-override-reason"
              className="pr-input"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Why must this batch be used?"
            />
          </Field>
        )}

        <Field
          label={`Quantity (${unitLabel(selectedUnits, true)})`}
          htmlFor="t-qty"
          required
          hint={ceiling > 0 ? `${quantityText(ceiling, selectedUnits)} available ${sendingOut && !batchId ? 'across FEFO batches' : 'in this batch'}` : undefined}
          error={
            qty > 0 && ceiling > 0 && qty > ceiling
              ? sendingOut
                ? "More than the batch holds."
                : "More than this shelf holds."
              : undefined
          }
        >
          <input
            id="t-qty"
            type="number"
            min={1}
            className="pr-input"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </Field>

        <Field label="Note" htmlFor="t-note" hint="Optional — shows on the stock ledger.">
          <input id="t-note" className="pr-input" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>

        {error && <div className="text-xs" style={{ color: "var(--pr-danger)" }}>{error}</div>}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={mut.isPending}>Cancel</Button>
          <Button
            onClick={() => mut.mutate()}
            disabled={!ready || mut.isPending}
            variant={direction === "writeoff" ? "destructive" : "primary"}
          >
            <ArrowRightLeft size={14} />
            {mut.isPending
              ? "Moving…"
              : direction === "out"
                ? "Move to territory"
                : direction === "back"
                  ? "Return to warehouse"
                  : "Write off"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function InventoryTab({
  canAdjust,
  canRunBulkOperations,
  canManageCatalogue,
  canReceiveSampleStock,
}: {
  canAdjust: boolean;
  canRunBulkOperations: boolean;
  canManageCatalogue: boolean;
  canReceiveSampleStock: boolean;
}) {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [adjusting, setAdjusting] = useState<InventoryItem | null>(null);
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState<InventoryItem | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkProductsOpen, setBulkProductsOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);

  const q = useQuery({
    queryKey: ["inventory", page, search],
    queryFn: () => fetchInventory({ page, limit: PAGE_SIZE, search: search || undefined }),
  });
  const items = q.data?.items ?? [];
  const totalPages = q.data?.totalPages ?? 1;
  const total = q.data?.total ?? 0;

  function invalidate() { qc.invalidateQueries({ queryKey: ["inventory"] }); }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  }

  function clearSearch() {
    setSearchInput("");
    setSearch("");
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <SectionEyebrow label="Stock Levels" />
        <div className="flex items-center gap-2 flex-wrap">
          <form onSubmit={handleSearch} className="flex items-center gap-1">
            <SearchInput
              containerClassName="w-48"
              size="dense"
              placeholder="Search products…"
              aria-label="Search sample products"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              onClear={clearSearch}
              onKeyDown={e => e.key === "Enter" && handleSearch(e as unknown as React.FormEvent)}
            />
          </form>
          {(canRunBulkOperations || canManageCatalogue || canReceiveSampleStock) && (
            <>
              {/* Bulk dropdown */}
              <div className="relative">
                <Button
                  variant="secondary"
                  onClick={() => setBulkMenuOpen(v => !v)}
                  aria-haspopup="true"
                  aria-expanded={bulkMenuOpen}
                >
                  <Layers size={14} />Bulk<ChevronDown size={12} />
                </Button>
                {bulkMenuOpen && (
                  <>
                    {/* backdrop */}
                    <div className="fixed inset-0 z-30" onClick={() => setBulkMenuOpen(false)} />
                    <div
                      className="absolute right-0 mt-1 z-40 rounded-xl shadow-xl min-w-[200px] py-1 text-sm"
                      style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}
                    >
                      {canManageCatalogue && <button
                        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-[var(--pr-surface)]"
                        style={{ color: "var(--pr-text-primary)" }}
                        onClick={() => { setBulkProductsOpen(true); setBulkMenuOpen(false); }}
                      >
                        <Package size={14} style={{ color: "var(--pr-brand)" }} />
                        <div>
                          <div className="font-medium text-xs">Manage Products</div>
                          <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>Add or edit products; mark which are samples</div>
                        </div>
                      </button>}
                      {canReceiveSampleStock && <button
                        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-[var(--pr-surface)]"
                        style={{ color: "var(--pr-text-primary)" }}
                        onClick={() => { setReceiveOpen(true); setBulkMenuOpen(false); }}
                      >
                        <PackagePlus size={14} style={{ color: "var(--pr-success-600)" }} />
                        <div>
                          <div className="font-medium text-xs">Receive sample stock</div>
                          <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>Sample batches received at the warehouse</div>
                        </div>
                      </button>}
                      {canRunBulkOperations && <>
                      <div style={{ height: "1px", background: "var(--pr-border)", margin: "2px 0" }} />
                      <button
                        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-[var(--pr-surface)]"
                        style={{ color: "var(--pr-text-primary)" }}
                        onClick={() => { setBulkOpen(true); setBulkMenuOpen(false); }}
                      >
                        <SlidersHorizontal size={14} style={{ color: "var(--pr-text-muted)" }} />
                        <div>
                          <div className="font-medium text-xs">Adjust Stock</div>
                          <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>Bulk stock corrections</div>
                        </div>
                      </button>
                      </>}
                    </div>
                  </>
                )}
              </div>
              {canManageCatalogue && <Button variant="secondary" onClick={() => { window.location.href = "/inventory?add=product"; }}>
                <Plus size={14} />Add Product
              </Button>}
            </>
          )}
        </div>
      </div>

      {search && (
        <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {total} result{total !== 1 ? "s" : ""} for <strong>"{search}"</strong>
          <button onClick={clearSearch} className="ml-2 underline">clear</button>
        </p>
      )}

      {q.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-28 rounded-(--pr-radius-lg) border animate-pulse" style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="space-y-3">
          <EmptyState
            Icon={Pill}
            title={search ? "No products found" : "No products"}
            description={search ? `No products match "${search}".` : "Click Add Product to start tracking sample inventory."}
          />
          {canManageCatalogue && !search && (
            <div className="text-center">
              <Button onClick={() => { window.location.href = "/inventory?add=product"; }}><Plus size={14} />Add First Product</Button>
            </div>
          )}
        </div>
      ) : (
        <motion.div
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          {items.map((p) => {
            const pct = Math.min(100, Math.round((p.stock / Math.max(1, p.reorderThreshold * 4)) * 100));
            const ring = p.status === "critical" || p.status === "low";
            return (
              <motion.div
                key={p.id}
                variants={staggerItem}
                className={`rounded-(--pr-radius-lg) border p-4 relative ${ring ? "pr-pulse-ring" : ""}`}
                style={{
                  background: "var(--pr-surface)",
                  borderColor: p.status === "critical" ? "var(--pr-danger)" : "var(--pr-border)",
                  boxShadow: "var(--pr-shadow-sm)",
                }}
              >
                {/*
                  One image slot on every card, whether or not there is an image.
                  Rendering it only when set made a row as tall as its one card
                  with a picture and left the rest half empty — and `object-cover`
                  cropped the packshot to fill a box it did not match. `contain`
                  on a neutral ground shows the whole product; the placeholder
                  keeps every card the same height.
                */}
                <div
                  className="relative -mx-4 -mt-4 mb-3 rounded-t-(--pr-radius-lg) overflow-hidden flex items-center justify-center"
                  style={{ height: "104px", background: "var(--pr-bg)" }}
                >
                  {p.imageUrl ? (
                    <img
                      src={p.imageUrl}
                      alt={p.name}
                      loading="lazy"
                      className="w-full h-full object-contain"
                      // A dead URL must not leave a broken-image glyph sitting
                      // where the product should be.
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                    />
                  ) : (
                    <Pill size={22} style={{ color: "var(--pr-text-muted)", opacity: 0.45 }} aria-hidden />
                  )}
                </div>

                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="min-w-0 flex items-center gap-2">
                    {!p.imageUrl && (
                      <div
                        className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center border"
                        style={{ background: "var(--pr-bg)", borderColor: "var(--pr-border)" }}
                      >
                        <Pill size={14} style={{ color: "var(--pr-text-muted)" }} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold text-sm truncate">{p.name}</div>
                      <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                        {p.category} · {inr.format(p.mrp)}
                      </div>
                    </div>
                  </div>
                  <Badge tone={statusTone(p.status)}>
                    {p.status === "critical" && <AlertTriangle size={10} />}
                    {p.status}
                  </Badge>
                </div>

                <div className="text-xs flex items-baseline gap-2">
                  <span className="text-xl font-bold">{p.stock}</span>
                  <span style={{ color: "var(--pr-text-muted)" }}>/ threshold {p.reorderThreshold}</span>
                </div>
                <div className="h-1.5 rounded-full overflow-hidden mt-2" style={{ background: "var(--pr-bg)" }} aria-hidden>
                  <div
                    style={{
                      width: `${pct}%`, height: "100%",
                      background: p.status === "critical" ? "var(--pr-danger)" : p.status === "low" ? "var(--pr-warning)" : "var(--pr-success)",
                    }}
                  />
                </div>

                {(canAdjust || canManageCatalogue) && (
                  <div className="mt-3 flex items-center justify-between gap-1">
                    <span className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>Reorder at {p.reorderThreshold}</span>
                    <div className="flex items-center gap-1">
                      {canManageCatalogue && <Button
                        variant="secondary"
                        onClick={() => setEditing(p)}
                        aria-label={`Edit ${p.name}`}
                        style={{ padding: "2px 8px", fontSize: "11px" }}
                      >
                        <Pencil size={11} />Edit
                      </Button>}
                      {canAdjust && <Button
                        variant="secondary"
                        onClick={() => setAdjusting(p)}
                        aria-label={`Adjust stock for ${p.name}`}
                        style={{ padding: "2px 8px", fontSize: "11px" }}
                      >
                        Adjust
                      </Button>}
                      {canManageCatalogue && <button
                        onClick={() => setDeleting(p)}
                        aria-label={`Delete ${p.name}`}
                        className="flex items-center justify-center w-7 h-7 rounded-lg border transition-colors"
                        style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger)", background: "transparent" }}
                      >
                        <Trash2 size={12} />
                      </button>}
                    </div>
                  </div>
                )}
              </motion.div>
            );
          })}
        </motion.div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            {total} product{total !== 1 ? "s" : ""} · page {page} of {totalPages}
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              disabled={page <= 1}
              onClick={() => setPage(p => p - 1)}
              style={{ padding: "4px 10px", fontSize: "12px" }}
            >← Prev</Button>
            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
              const pg = Math.max(1, Math.min(page - 2, totalPages - 4)) + i;
              if (pg < 1 || pg > totalPages) return null;
              return (
                <button
                  key={pg}
                  onClick={() => setPage(pg)}
                  className="w-8 h-8 rounded-lg text-xs font-medium transition-colors"
                  style={{
                    background: pg === page ? "var(--pr-brand)" : "transparent",
                    color: pg === page ? "#fff" : "var(--pr-text-secondary)",
                    border: pg === page ? "none" : "1px solid var(--pr-border)",
                  }}
                >{pg}</button>
              );
            })}
            <Button
              variant="secondary"
              disabled={page >= totalPages}
              onClick={() => setPage(p => p + 1)}
              style={{ padding: "4px 10px", fontSize: "12px" }}
            >Next →</Button>
          </div>
        </div>
      )}

      <AdjustModal
        item={adjusting}
        onClose={() => setAdjusting(null)}
        onSuccess={() => { setAdjusting(null); invalidate(); }}
      />
      <EditProductModal
        item={editing}
        onClose={() => setEditing(null)}
        onSuccess={() => { setEditing(null); invalidate(); }}
      />
      <DeleteModal
        item={deleting}
        onClose={() => setDeleting(null)}
        onSuccess={() => { setDeleting(null); invalidate(); }}
      />
      <BulkAdjustModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSuccess={() => { setBulkOpen(false); invalidate(); }}
      />
      <ProductBulkUpload
        open={bulkProductsOpen}
        onClose={() => setBulkProductsOpen(false)}
        onSuccess={() => { setBulkProductsOpen(false); invalidate(); }}
      />
      <BatchReceiptUpload
        sampleOnly
        open={receiveOpen}
        onClose={() => setReceiveOpen(false)}
        onSuccess={() => { setReceiveOpen(false); invalidate(); }}
      />
    </div>
  );
}

function AdjustModal({
  item,
  onClose,
  onSuccess,
}: {
  item: InventoryItem | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [delta, setDelta] = useState(0);
  const [reason, setReason] = useState("");
  const [batchId, setBatchId] = useState("");
  const qc = useQueryClient();
  const batches = useQuery({
    queryKey: ["sample-adjust-batches", item?.id, "free_sample", "active"],
    queryFn: () => fetchBatches({ productId: item!.id, stockClass: "free_sample", status: "active", inStockOnly: "true", page: 1, limit: 200 }),
    enabled: !!item,
  });

  const eligibleBatches = useMemo(
    () => [...(batches.data?.items ?? [])].sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime()),
    [batches.data],
  );

  useEffect(() => {
    setDelta(0);
    setReason("");
    setBatchId(eligibleBatches[0]?.id ?? "");
  }, [item?.id, eligibleBatches]);

  const selectedAdjustmentBatch = eligibleBatches.find((batch) => batch.id === batchId);
  const exceedsSelectedBatch = delta < 0 && Math.abs(delta) > (selectedAdjustmentBatch?.availableQty ?? 0);

  const mut = useMutation({
    mutationFn: () => adjustStock({ productId: item!.id, batchId, delta, reason }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sample-adjust-batches"] }),
        qc.invalidateQueries({ queryKey: ["sample-inventory-master"] }),
        qc.invalidateQueries({ queryKey: ["inventory"] }),
        qc.invalidateQueries({ queryKey: ["batches"] }),
      ]);
      onSuccess();
      setDelta(0);
      setReason("");
      setBatchId("");
    },
  });

  return (
    <Modal open={!!item} onClose={onClose} title={item ? `Adjust Stock: ${item.name}` : ""}>
      {item && (
        <div className="space-y-3">
          <div className="rounded-lg px-3 py-2 text-xs" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
            Master free-sample stock: <strong style={{ color: "var(--pr-text-primary)" }}>{item.stock}</strong>
            {" · "}Reorder threshold: {item.reorderThreshold}
          </div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }} htmlFor="adj-batch">Batch *</label>
            <select id="adj-batch" className="pr-input w-full" value={batchId} onChange={e => setBatchId(e.target.value)}>
              <option value="">Select the physical batch</option>
              {eligibleBatches.map((batch, index) => <option key={batch.id} value={batch.id}>{index === 0 ? "Use first · " : ""}{batch.batchNo} · {quantityText(batch.availableQty,item)} free samples · expires {new Date(batch.expiryDate).toLocaleDateString("en-IN")}</option>)}
            </select>
            {!batches.isLoading && !eligibleBatches.length && <p className="text-xs" style={{ color: "var(--pr-danger)" }}>No active free-sample batch is available. Receive it through GRN with stock class Free sample.</p>}
          </div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }} htmlFor="adj-delta">
              Delta — positive to add, negative to deduct
            </label>
            <input
              id="adj-delta"
              type="number"
              value={delta}
              onChange={(e) => setDelta(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-(--pr-radius-md) border text-sm"
              style={{ background: "var(--pr-bg)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
            />
            {delta !== 0 && (
              <p className="text-xs" style={{ color: item.stock + delta < 0 || exceedsSelectedBatch ? "var(--pr-danger)" : "var(--pr-success)" }}>
                New master free-sample stock: <strong>{Math.max(0, item.stock + delta)}</strong>
                {exceedsSelectedBatch ? ` · selected batch has only ${selectedAdjustmentBatch?.availableQty ?? 0}` : ""}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }} htmlFor="adj-reason">
              Reason *
            </label>
            <input
              id="adj-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Restock from warehouse / damaged / monthly allocation…"
              className="w-full px-3 py-2 rounded-(--pr-radius-md) border text-sm"
              style={{ background: "var(--pr-bg)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button
              magnetic
              shine
              disabled={!batchId || delta === 0 || exceedsSelectedBatch || reason.trim().length < 3 || mut.isPending}
              onClick={() => mut.mutate()}
            >
              {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
              Apply adjustment
            </Button>
          </div>
          {mut.isError && <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>{mut.error instanceof Error ? mut.error.message : "The adjustment could not be saved."}</div>}
        </div>
      )}
    </Modal>
  );
}

function HistoryTab() {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  const q = useQuery({
    queryKey: ["sample-history", page, search],
    queryFn: () => fetchSampleHistory({ page, limit: 20, search: search || undefined }),
  });
  const items = q.data?.items ?? [];
  const totalPages = q.data?.totalPages ?? 1;
  const total = q.data?.total ?? 0;

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  }

  const columns: Column<SampleHistoryItem>[] = [
    {
      id: "date",
      header: "Date",
      sortValue: (r) => r.createdAt,
      accessor: (r) => new Date(r.createdAt).toLocaleDateString("en-IN"),
    },
    { id: "rep", header: "Rep", sortValue: (r) => r.repName, accessor: (r) => r.repName },
    { id: "territory", header: "Headquarter", sortValue: (r) => r.territory ?? "", accessor: (r) => r.territory ?? "—" },
    { id: "doctor", header: "Doctor", sortValue: (r) => r.doctorName, accessor: (r) => r.doctorName },
    { id: "product", header: "Product", sortValue: (r) => r.productName, accessor: (r) => r.productName },
    {
      id: "qty",
      header: "Qty",
      sortValue: (r) => r.quantity,
      accessor: (r) => <span className="font-mono text-xs">{quantityText(r.quantity,r.unitSnapshot)}</span>,
    },
  ];

  return (
    <div className="space-y-4">
      <SectionEyebrow
        label="Distribution"
        action={
          <div className="flex items-center gap-2">
            <form onSubmit={handleSearch}>
              <SearchInput
                containerClassName="w-52"
                size="dense"
                placeholder="Search rep, doctor, product…"
                aria-label="Search sample distribution"
                value={searchInput}
                onChange={e => { setSearchInput(e.target.value); if (!e.target.value) { setSearch(""); setPage(1); } }}
                onClear={() => { setSearchInput(""); setSearch(""); setPage(1); }}
                onKeyDown={e => e.key === "Enter" && handleSearch(e as unknown as React.FormEvent)}
              />
            </form>
            <Button
              variant="secondary"
              disabled={items.length === 0}
              onClick={() =>
                csvDownload("sample-history.csv", [
                  ["Date", "Rep", "Headquarter", "Doctor", "Product", "Quantity", "Unit", "Pack Contents"],
                  ...items.map((i) => [
                    new Date(i.createdAt).toISOString(),
                    i.repName,
                    i.territory ?? "",
                    i.doctorName,
                    i.productName,
                    String(i.quantity), unitLabel(i.unitSnapshot), packContents(i.unitSnapshot),
                  ]),
                ])
              }
            >
              <Download size={14} />
              Export CSV
            </Button>
          </div>
        }
      />
      <div className="rounded-xl px-4 py-3 text-xs" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)", color: "var(--pr-text-muted)" }}>
        Sample distributions are recorded automatically when MRs hand out samples during doctor visits via the mobile app.
        Each distribution <strong>decrements the inventory stock</strong> in real time — the Inventory tab always reflects
        remaining company stock after all distributions. Export to CSV for reporting or compliance documentation.
      </div>
      <DataTable
        columns={columns}
        data={items}
        isLoading={q.isLoading}
        rowKey={(r) => r.id}
        emptyIcon={Package}
        emptyTitle={search ? "No distributions found" : "No distributions yet"}
        emptyDescription={search ? `No distributions match "${search}".` : "Samples handed out during visits will appear here."}
      />
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-1">
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            {total} record{total !== 1 ? "s" : ""} · page {page} of {totalPages}
          </p>
          <div className="flex items-center gap-1">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)} style={{ padding: "4px 10px", fontSize: "12px" }}>← Prev</Button>
            <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} style={{ padding: "4px 10px", fontSize: "12px" }}>Next →</Button>
          </div>
        </div>
      )}
    </div>
  );
}
