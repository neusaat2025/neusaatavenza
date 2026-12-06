import { api, apiBlob } from "./apiClient";
import { type ImportPreview, type ImportResult, type ImportRow } from "./clientImport";

export const ORG_IMPORT_SIGNATURE = "MGAVENZA_ORG_ROUTE_AREA_V1";

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadOrgTemplate() {
  saveBlob(await apiBlob("/org/bulk/template"), "routes-and-areas-upload-template.xlsx");
}

export const previewOrgImport = (rows: ImportRow[]) =>
  api<ImportPreview>("/org/bulk/validate", { method: "POST", body: { rows } });

export async function commitOrgImport(rows: ImportRow[], token: string): Promise<ImportResult> {
  const result = await api<{
    created: Array<{ row: number; routeId: string; areaId: string | null }>;
    failed: Array<{ row: number; message: string }>;
    skipped: ImportPreview["rows"];
    summary: ImportResult["summary"];
  }>("/org/bulk/commit", { method: "POST", body: { rows, token } });
  return {
    ...result,
    created: result.created.map((item) => ({
      row: item.row,
      code: item.areaId ?? item.routeId,
      name: `Excel row ${item.row}`,
    })),
    failed: result.failed.map((item) => ({ row: item.row, name: `Excel row ${item.row}`, message: item.message })),
  };
}
