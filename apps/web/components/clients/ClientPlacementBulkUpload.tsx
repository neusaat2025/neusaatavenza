"use client";

import { useState } from "react";
import { MapPinned } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import { CLIENT_IMPORT, type ClientImportType } from "@/lib/clientImport";
import {
  commitPlacementImport,
  downloadPlacementTemplate,
  placementSignature,
  previewPlacementImport,
} from "@/lib/clientPlacementImport";

export function ClientPlacementBulkUpload({ type, size = "lg" }: { type: ClientImportType; size?: "sm" | "md" | "lg" }) {
  const [open, setOpen] = useState(false);
  const plural = CLIENT_IMPORT[type].plural;
  return (
    <>
      <Button variant="secondary" size={size} onClick={() => setOpen(true)}>
        <MapPinned size={15} /> Update placement
      </Button>
      <BulkImportDialog
        open={open}
        onClose={() => setOpen(false)}
        config={{
          title: `Update ${plural} placement`,
          description: "Update Headquarter, Route and Area by immutable client code. No other client details are changed.",
          signature: placementSignature(type),
          plural,
          singular: type,
          reportName: `${plural}-placement-rows-to-fix`,
          fillHint: "Keep Client Code unchanged. Area requires Route.",
          importVerb: "updated",
          downloadTemplate: () => downloadPlacementTemplate(type),
          preview: (rows) => previewPlacementImport(type, rows),
          commit: (rows, token) => commitPlacementImport(type, rows, token),
        }}
      />
    </>
  );
}
