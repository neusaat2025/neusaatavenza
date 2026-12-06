"use client";

import { useState } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError, apiBlob, apiForm } from "@/lib/apiClient";
import type { TargetBoard } from "@/lib/api";

interface UploadSummary {
  totalRows: number;
  imported: number;
  failed: number;
  notImported: number;
  errors: Array<{ row: number | null; column: string; repName?: string; reason: string }>;
}

export function TargetBulkUpload({ board, disabled, onImported, onBusy }: {
  board: TargetBoard;
  disabled: boolean;
  onImported: () => Promise<void>;
  onBusy: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [summary, setSummary] = useState<UploadSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = new URLSearchParams({ periodType: board.period.type, periodKey: board.period.key }).toString();

  async function download() {
    setDownloading(true);
    setError(null);
    try {
      const blob = await apiBlob(`/sales-targets/template?${query}`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sales-targets-${board.period.key}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not download the template. Please try again."); }
    finally { setDownloading(false); }
  }

  async function upload() {
    if (!file || uploading) return;
    setError(null);
    setSummary(null);
    if (!/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024 || !file.size) {
      setError("Choose the downloaded Sales Targets .xlsx template, no larger than 5 MB. No targets were imported.");
      return;
    }
    setUploading(true);
    onBusy(true);
    const form = new FormData();
    form.append("file", file);
    try {
      const result = await apiForm<{ summary: UploadSummary }>(`/sales-targets/bulk-upload?${query}`, form);
      setSummary(result.summary);
      setFile(null);
      await onImported();
    } catch (err) {
      const details = err instanceof ApiError ? err.details as { summary?: UploadSummary } | undefined : undefined;
      if (details?.summary) setSummary(details.summary);
      setError(err instanceof Error ? err.message : "Could not confirm the upload. Refresh Sales Targets before retrying.");
    } finally { setUploading(false); onBusy(false); }
  }

  return <>
    <Button variant="secondary" disabled={disabled || !board.total.reps} title={disabled ? "Save your grid changes before bulk upload" : undefined}
      onClick={() => { setOpen(true); setFile(null); setSummary(null); setError(null); }}>
      <Upload size={15} /> Edit this period in Excel
    </Button>
    <Modal open={open} onClose={() => { if (!uploading && !downloading) setOpen(false); }} title="Bulk upload Sales Targets"
      description={`${board.period.label} · ${board.total.reps} reps in your current planning scope`} maxWidth={780}>
      <div className="space-y-5">
        <div className="space-y-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <p>Download your template, edit only the blue <strong>Target (INR)</strong> cells, then upload it here. Reps, territories and reporting managers are filled in automatically.</p>
          <p>Enter numbers from 0 to 1,000,000,000 with up to 2 decimal places. No blanks or formulas. Keep every row, column and sheet unchanged; paste values only.</p>
          <p>Only this menu’s signed template is accepted, for the same account and period, within 7 days. If targets or team mappings change, download a fresh copy.</p>
          <p className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>All rows must pass validation. One error means nothing is imported.</p>
        </div>
        <Button variant="secondary" loading={downloading} disabled={uploading} onClick={download}><Download size={15} /> Download Excel template</Button>
        <div className="space-y-2">
          <label htmlFor="sales-target-template-file" className="block text-sm font-semibold">Completed template (.xlsx, maximum 5 MB)</label>
          <input id="sales-target-template-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="block w-full min-w-0 rounded-lg border p-3 text-sm" style={{ borderColor: "var(--pr-border)" }}
            disabled={uploading || downloading} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setSummary(null); setError(null); }} />
        </div>
        {error && <p role="alert" className="text-sm" style={{ color: "var(--pr-danger)" }}>{error}</p>}
        {summary && <section aria-label="Upload summary" className="space-y-3" aria-live="polite">
          <h3 className="font-semibold">{summary.imported > 0 ? "Import completed" : "Nothing imported"}</h3>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {[["Total rows", summary.totalRows], ["Successful rows", summary.imported], ["Failed rows", summary.failed], ["Not imported", summary.notImported]].map(([label, count]) => (
              <div key={label} className="rounded-lg border p-3" style={{ borderColor: "var(--pr-border)" }}><dt>{label}</dt><dd className="text-xl font-semibold">{count}</dd></div>
            ))}
          </dl>
          {summary.notImported > 0 && <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Rows without individual errors were also withheld because the complete file must pass validation.</p>}
          {summary.errors.length > 0 && <div className="max-h-72 overflow-auto rounded-lg border" style={{ borderColor: "var(--pr-border)" }}>
            <table className="w-full text-left text-sm" aria-label="Upload validation errors">
              <thead><tr><th className="pr-th">Excel row</th><th className="pr-th">Field / rep</th><th className="pr-th">Reason</th></tr></thead>
              <tbody>{summary.errors.map((issue, index) => <tr key={index}>
                <td className="pr-td">{issue.row ?? "File"}</td>
                <td className="pr-td">{issue.column}{issue.repName && <div className="text-xs">{issue.repName}</div>}</td>
                <td className="pr-td">{issue.reason}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        </section>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={uploading || downloading} onClick={() => setOpen(false)}>Close</Button>
          <Button loading={uploading} disabled={!file || downloading} onClick={upload}><Upload size={15} /> Validate &amp; import all rows</Button>
        </div>
      </div>
    </Modal>
  </>;
}
