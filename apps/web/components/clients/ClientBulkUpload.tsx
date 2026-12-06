"use client";

import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import {
  CLIENT_IMPORT, commitClientImport, downloadClientTemplate, previewClientImport, type ClientImportType,
} from "@/lib/clientImport";

/**
 * Bulk upload for the four client masters. Codes are assigned automatically and
 * each row is mapped to its territory. Location is not part of the file — reps
 * add it from the phone on the first visit.
 */
export function ClientBulkUpload({ type, open, onClose }: { type: ClientImportType; open: boolean; onClose: () => void }) {
  const meta = CLIENT_IMPORT[type];
  return (
    <BulkImportDialog
      open={open}
      onClose={onClose}
      config={{
        title: `Bulk upload ${meta.plural}`,
        description: `Create many ${meta.plural} at once from Excel. Codes are assigned automatically and each row is mapped to its territory.`,
        signature: meta.signature,
        plural: meta.plural,
        singular: type,
        reportName: `${meta.plural}-rows-to-fix`,
        fillHint: "Columns with * are required. Leave location out.",
        downloadTemplate: () => downloadClientTemplate(type),
        preview: (rows) => previewClientImport(type, rows),
        commit: (rows, token) => commitClientImport(type, rows, token),
        describeCreated: (result) => result.created.length
          ? `(${result.created[0]!.code ?? ""}${result.created.length > 1 ? ` – ${result.created.at(-1)!.code ?? ""}` : ""})`
          : "",
      }}
    />
  );
}
