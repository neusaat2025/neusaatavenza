import { api, apiBlob } from "./apiClient";
import { CLIENT_IMPORT, type ClientImportType, type ImportPreview, type ImportResult, type ImportRow } from "./clientImport";

export const placementSignature = (type: ClientImportType) =>
  `MGAVENZA_CLIENT_PLACEMENT_${type.toUpperCase()}_V1`;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadPlacementTemplate(type: ClientImportType) {
  save(
    await apiBlob(`${CLIENT_IMPORT[type].path}/bulk/placement/template`),
    `${CLIENT_IMPORT[type].plural}-placement-update.xlsx`,
  );
}

export const previewPlacementImport = (type: ClientImportType, rows: ImportRow[]) =>
  api<ImportPreview>(`${CLIENT_IMPORT[type].path}/bulk/placement/validate`, { method: "POST", body: { rows } });

export const commitPlacementImport = (type: ClientImportType, rows: ImportRow[], token: string) =>
  api<ImportResult>(`${CLIENT_IMPORT[type].path}/bulk/placement/commit`, { method: "POST", body: { rows, token } });
