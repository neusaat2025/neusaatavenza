/**
 * Bulk upload of sales targets, every kind, many periods per file — the web
 * half of `apps/api/src/services/sales-target-bulk.service.ts`.
 */
import { api, apiBlob } from "./apiClient";
import type { TargetKind } from "./api";
import type { ImportPreview, ImportResult, ImportRow } from "./clientImport";

/** Must match `targetBulkSignature` on the server. */
export const targetImportSignature = (kind: TargetKind) => `MGAVENZA_TARGETS_${kind.toUpperCase()}_V1`;

export const TARGET_KIND_LABELS: Record<TargetKind, string> = {
  rep_total: "Rep · Total ₹",
  rep_products: "Rep · Products",
  territory_total: "Territory · Total ₹",
  territory_products: "Territory · Products",
};

export async function downloadTargetImportTemplate(kind: TargetKind) {
  const blob = await apiBlob(`/sales-targets/bulk/template?kind=${kind}`);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `sales-targets-${kind.replace("_", "-")}-template.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const previewTargetImport = (kind: TargetKind, rows: ImportRow[]) =>
  api<ImportPreview>("/sales-targets/bulk/validate", { method: "POST", body: { kind, rows } });

export const commitTargetImport = (kind: TargetKind, rows: ImportRow[], token: string) =>
  api<ImportResult>("/sales-targets/bulk/commit", { method: "POST", body: { kind, rows, token } });
