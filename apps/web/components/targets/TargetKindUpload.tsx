"use client";

import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import type { TargetKind } from "@/lib/api";
import {
  TARGET_KIND_LABELS, commitTargetImport, downloadTargetImportTemplate, previewTargetImport, targetImportSignature,
} from "@/lib/targetImport";

const FILL_HINT: Record<TargetKind, string> = {
  rep_total: "One row per rep and period, with the target in ₹.",
  rep_products: "One row per rep, product and period. Units, value or both — units alone are priced at PTR.",
  territory_total: "One row per territory and period, with the target in ₹.",
  territory_products: "One row per territory, product and period. Units, value or both — units alone are priced at PTR.",
};

/**
 * Upload targets of one kind for any number of periods. Good rows are saved
 * even when others have errors; those come back as an Excel to fix.
 */
export function TargetKindUpload({ kind, open, onClose }: { kind: TargetKind; open: boolean; onClose: () => void }) {
  return (
    <BulkImportDialog
      key={kind}
      open={open}
      onClose={onClose}
      config={{
        title: `Bulk upload targets — ${TARGET_KIND_LABELS[kind]}`,
        description: "Months, quarters and years from last year up to three years ahead can be uploaded in one file. A row for an existing target replaces it.",
        signature: targetImportSignature(kind),
        plural: "targets",
        singular: "target",
        reportName: `sales-targets-${kind.replace("_", "-")}-rows-to-fix`,
        fillHint: FILL_HINT[kind],
        importVerb: "saved",
        downloadTemplate: () => downloadTargetImportTemplate(kind),
        preview: (rows) => previewTargetImport(kind, rows),
        commit: (rows, token) => commitTargetImport(kind, rows, token),
      }}
    />
  );
}
