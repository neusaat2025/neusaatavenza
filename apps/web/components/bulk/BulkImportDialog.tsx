"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Copy, Download, FileSpreadsheet, Upload } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { readExcelTemplate } from "@/lib/excel";
import {
  downloadRowsToFix, errorReportRows, reasonFor, type ImportPreview, type ImportResult, type ImportRow,
} from "@/lib/clientImport";

export interface BulkImportConfig {
  /** Dialog title, e.g. "Bulk upload chemists". */
  title: string;
  description: string;
  /** The `_meta` signature the file must carry. */
  signature: string;
  /** Plural noun for counts, e.g. "chemists", "transfers". */
  plural: string;
  /** Singular noun for the import button when there is one row. */
  singular: string;
  /** Stem of the "rows to fix" file name. */
  reportName: string;
  /** Text under step 2. */
  fillHint: string;
  downloadTemplate: () => Promise<void>;
  preview: (rows: ImportRow[]) => Promise<ImportPreview>;
  commit: (rows: ImportRow[], token: string) => Promise<ImportResult>;
  /** Shown after import for created rows, e.g. "(MGCT000431 – MGCT000612)". */
  describeCreated?: (result: ImportResult) => string;
  importVerb?: string;
}

/**
 * Download template → upload → preview → import, for any row-by-row Excel
 * import (client masters, sample transfers). Rows with errors never block the
 * good ones; they come back as an Excel to fix and re-upload.
 */
export function BulkImportDialog({ config, open, onClose }: { config: BulkImportConfig; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const meta = config;
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"template" | "reading" | "importing" | null>(null);

  const reset = () => { setRows(null); setPreview(null); setResult(null); setError(null); };
  const close = () => { reset(); onClose(); };

  async function onTemplate() {
    setBusy("template"); setError(null);
    try { await config.downloadTemplate(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not download the template."); }
    finally { setBusy(null); }
  }

  async function onFile(file: File) {
    reset(); setBusy("reading");
    try {
      const read = await readExcelTemplate(file, meta.signature);
      if (!read.ok) { setError(read.error); return; }
      const parsed = read.rows
        .map((values, index) => ({ row: read.rowNumbers[index] ?? index + 2, values }))
        // Rows left entirely blank are not entries.
        .filter((r) => Object.values(r.values).some((v) => v !== ""));
      if (!parsed.length) { setError("The file has no filled rows. Add your data from row 2."); return; }
      setRows(parsed);
      setPreview(await config.preview(parsed));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check the file.");
    } finally { setBusy(null); }
  }

  async function onImport() {
    if (!rows || !preview?.token) return;
    setBusy("importing"); setError(null);
    try {
      setResult(await config.commit(rows, preview.token));
      await qc.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The import did not complete. Upload the file again.");
    } finally { setBusy(null); }
  }

  const problems = result
    ? [...result.skipped.map((v) => ({ row: v.row, reason: reasonFor(v) })), ...result.failed.map((f) => ({ row: f.row, reason: f.message }))]
    : (preview?.rows ?? []).filter((v) => v.status !== "ready").map((v) => ({ row: v.row, reason: reasonFor(v) }));

  return (
    <Modal open={open} onClose={close} title={config.title} maxWidth={760} description={config.description}>
      <div className="space-y-4 text-sm">
        <ol className="grid gap-2 sm:grid-cols-3">
          <Step n={1} title="Download the template" done={false}>
            <Button variant="secondary" size="sm" onClick={onTemplate} loading={busy === "template"}>
              <Download size={14} /> Template
            </Button>
          </Step>
          <Step n={2} title="Fill it in Excel" done={false}>
            <span style={{ color: "var(--pr-text-muted)" }}>{config.fillHint}</span>
          </Step>
          <Step n={3} title="Upload the file" done={!!preview}>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-(--pr-radius-sm) border px-3 py-1.5 text-sm font-medium"
              style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}>
              <Upload size={14} /> {busy === "reading" ? "Checking…" : "Choose .xlsx"}
              <input type="file" accept=".xlsx" className="sr-only"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void onFile(f); }} />
            </label>
          </Step>
        </ol>

        {error && (
          <p role="alert" className="rounded-(--pr-radius-sm) border px-3 py-2"
            style={{ borderColor: "var(--pr-danger-300)", background: "var(--pr-danger-subtle)", color: "var(--pr-danger-600)" }}>
            {error}
          </p>
        )}

        {preview && !result && (
          <>
            <div className="grid grid-cols-3 gap-2">
              <Tile icon={<CheckCircle2 size={14} />} label="Ready to import" value={preview.summary.ready} tone="success" />
              <Tile icon={<AlertTriangle size={14} />} label="With errors" value={preview.summary.errors} tone="danger" />
              <Tile icon={<Copy size={14} />} label="Already exist" value={preview.summary.duplicates} tone="warning" />
            </div>
            <ProblemTable verdicts={preview.rows.filter((v) => v.status !== "ready")} />
          </>
        )}

        {result && (
          <div className="space-y-2">
            <p className="flex items-center gap-2 font-medium" style={{ color: "var(--pr-success-600)" }}>
              <CheckCircle2 size={16} />
              {result.summary.created} {meta.plural} {config.importVerb ?? "created"}
              {config.describeCreated ? ` ${config.describeCreated(result)}` : ""}
            </p>
            {(result.summary.skipped > 0 || result.summary.failed > 0) && (
              <p style={{ color: "var(--pr-text-secondary)" }}>
                {result.summary.skipped + result.summary.failed} row{result.summary.skipped + result.summary.failed === 1 ? " was" : "s were"} not imported. Download them, fix and upload again.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3" style={{ borderColor: "var(--pr-border)" }}>
          {problems.length > 0 && rows && (
            <Button variant="secondary" onClick={() => downloadRowsToFix(config.reportName, errorReportRows(rows, problems))}>
              <FileSpreadsheet size={14} /> Download rows to fix ({problems.length})
            </Button>
          )}
          <Button variant="ghost" onClick={close}>{result ? "Done" : "Cancel"}</Button>
          {preview && !result && (
            <Button onClick={onImport} disabled={!preview.token || preview.summary.ready === 0} loading={busy === "importing"}>
              Import {preview.summary.ready} {preview.summary.ready === 1 ? config.singular : meta.plural}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <li className="space-y-2 rounded-(--pr-radius-sm) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
      <p className="flex items-center gap-2 text-xs font-semibold uppercase" style={{ color: done ? "var(--pr-success-600)" : "var(--pr-text-muted)" }}>
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border text-[11px]" style={{ borderColor: "currentColor" }}>{n}</span>
        {title}
      </p>
      <div>{children}</div>
    </li>
  );
}

function Tile({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: number; tone: "success" | "danger" | "warning" }) {
  return (
    <div className="rounded-(--pr-radius-sm) border px-3 py-2" style={{ borderColor: "var(--pr-border)" }}>
      <div className="flex items-center gap-1.5 text-xs" style={{ color: `var(--pr-${tone}-600)` }}>{icon}{label}</div>
      <div className="text-lg font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}

function ProblemTable({ verdicts }: { verdicts: ImportPreview["rows"] }) {
  if (!verdicts.length) return null;
  return (
    <div className="max-h-64 overflow-auto rounded-(--pr-radius-sm) border" style={{ borderColor: "var(--pr-border)" }}>
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0" style={{ background: "var(--pr-surface-raised)" }}>
          <tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">What to fix</th></tr>
        </thead>
        <tbody>
          {verdicts.map((v) => (
            <tr key={v.row} className="border-t align-top" style={{ borderColor: "var(--pr-border)" }}>
              <td className="px-3 py-2 tabular-nums">{v.row}</td>
              <td className="px-3 py-2">{v.name || "—"}</td>
              <td className="px-3 py-2" style={{ color: v.status === "duplicate" ? "var(--pr-warning-600)" : "var(--pr-danger-600)" }}>
                {v.status === "duplicate" ? "Already exists — " : ""}{reasonFor(v)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
