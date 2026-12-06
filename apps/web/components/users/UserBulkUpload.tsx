"use client";

import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import { USER_IMPORT_SIGNATURE, commitUserImport, downloadUserTemplate, previewUserImport } from "@/lib/userImport";

/**
 * Bulk upload of users. Each new person gets an email with a link to choose
 * their password; no password is ever sent. Rows beyond the plan's seat limit
 * are rejected in the preview.
 */
export function UserBulkUpload({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <BulkImportDialog
      open={open}
      onClose={onClose}
      config={{
        title: "Bulk upload users",
        description: "Create many users at once from Excel. Each person receives an email to choose their password.",
        signature: USER_IMPORT_SIGNATURE,
        plural: "users",
        singular: "user",
        reportName: "users-rows-to-fix",
        fillHint: "Columns with * are required. Role is admin, manager or mr. Manager email is optional.",
        downloadTemplate: downloadUserTemplate,
        preview: previewUserImport,
        commit: commitUserImport,
      }}
    />
  );
}
