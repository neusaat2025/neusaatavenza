/**
 * Bulk transfer of free-sample stock to territory shelves — the web half of
 * `apps/api/src/services/sample-transfer-import.service.ts`.
 */
import { api, apiBlob } from "./apiClient";
import type { ImportPreview, ImportResult, ImportRow } from "./clientImport";

export const SAMPLE_TRANSFER_SIGNATURE = "MGAVENZA_SAMPLE_TRANSFERS_V1";

export async function downloadSampleTransferTemplate() {
  const blob = await apiBlob("/samples/transfer/bulk/template");
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "sample-transfers-template.xlsx";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const previewSampleTransfers = (rows: ImportRow[]) =>
  api<ImportPreview>("/samples/transfer/bulk/validate", { method: "POST", body: { rows } });

export const commitSampleTransfers = (rows: ImportRow[], token: string) =>
  api<ImportResult>("/samples/transfer/bulk/commit", { method: "POST", body: { rows, token } });
