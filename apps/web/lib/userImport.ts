/**
 * Excel import of users — the web half of `apps/api/src/services/user-import.service.ts`.
 * Same flow as the client masters (template, preview, import), so it plugs into
 * the shared `BulkImportDialog`.
 */
import { api, apiBlob } from "./apiClient";
import type { ImportPreview, ImportResult, ImportRow } from "./clientImport";

export const USER_IMPORT_SIGNATURE = "NEUSAAT_AVENZA_USERS_V1";

export async function downloadUserTemplate() {
  const blob = await apiBlob("/admin/users/bulk/template");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "users-upload-template.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const previewUserImport = (rows: ImportRow[]) =>
  api<ImportPreview>("/admin/users/bulk/validate", { method: "POST", body: { rows } });

export const commitUserImport = (rows: ImportRow[], token: string) =>
  api<ImportResult>("/admin/users/bulk/commit", { method: "POST", body: { rows, token } });
