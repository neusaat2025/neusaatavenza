"use client";

import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import {
  commitSampleTransfers, downloadSampleTransferTemplate, previewSampleTransfers, SAMPLE_TRANSFER_SIGNATURE,
} from "@/lib/sampleImport";

/**
 * Send free-sample stock to many territories at once: Territory × Product ×
 * Quantity, earliest expiry first, exactly like a single transfer. Rows the
 * warehouse cannot fill are reported; the rest still go.
 */
export function SampleTransferUpload({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <BulkImportDialog
      open={open}
      onClose={onClose}
      config={{
        title: "Bulk transfer to territories",
        description: "Send sample stock from the warehouse to many territories at once. Stock is taken earliest expiry first.",
        signature: SAMPLE_TRANSFER_SIGNATURE,
        plural: "transfers",
        singular: "transfer",
        reportName: "sample-transfers-rows-to-fix",
        fillHint: "One row per territory and product. Quantity in units.",
        importVerb: "completed",
        downloadTemplate: downloadSampleTransferTemplate,
        preview: previewSampleTransfers,
        commit: commitSampleTransfers,
      }}
    />
  );
}
