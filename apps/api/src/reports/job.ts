import { prisma } from "../db.js";
import { uploadFile, storageKeys } from "../lib/storage.js";
import type { AuthContext } from "../lib/access-control.js";
import { getReport } from "./registry.js";
import { renderWorkbook } from "./render/excel.js";
import { renderPdf } from "./render/pdf.js";
import { runReport } from "./runner.js";
import type { ReportFilters, ReportFormat } from "./types.js";

/**
 * Running a report on the queue.
 *
 * The `Report` model, `storageKeys.report` and the `reports` queue all existed
 * already and none of them worked end to end:
 *
 * - `POST /admin/export` enqueued `{ reportId, tenantId, entities }` while the
 *   worker switched on `data.type`, so every job fell through to `return []` and
 *   wrote an **empty CSV named `undefined-<id>.csv`** — then marked the row
 *   `ready`.
 * - The worker wrote to `os.tmpdir()`, which is the worker container's disk and
 *   unreachable from the API container that would serve it.
 * - Nothing ever read a `reportId` back. There was no status endpoint and no
 *   download endpoint, so a caller received an id it could never resolve.
 *
 * This is the path that actually completes: enqueue, render, upload to object
 * storage under the key that was already defined for it, and record the key on
 * the `Report` row for the download endpoint to stream.
 */

/**
 * What travels on the queue.
 *
 * Note what is **not** here: the caller's role or their resolved scope. Both are
 * re-derived from `userId` when the job runs. A job can sit in the queue while
 * somebody is demoted or moves team, and a role captured at enqueue time would
 * hand them data they are no longer entitled to — a stale-authorisation bug that
 * is invisible in testing because the gap is usually milliseconds.
 */
export interface ReportJobData {
  /** The `Report` row tracking this job. */
  reportId: string;
  definitionId: string;
  tenantId: string;
  userId: string;
  format: ReportFormat;
  workspace?: "standard" | "warehouse";
  /** Dates as ISO strings: BullMQ payloads are JSON. */
  filters: SerialisedFilters;
}

export interface SerialisedFilters {
  from: string;
  to: string;
  month?: string;
  repIds?: string[];
  territoryIds?: string[];
  productIds?: string[];
  batchIds?: string[];
  movementTypes?: string[];
  locationTypes?: string[];
  exceptionState?: string;
  doctorIds?: string[];
  status?: string;
  doctorClass?: string;
  workType?: string;
}

export function serialiseFilters(filters: ReportFilters): SerialisedFilters {
  return {
    ...filters,
    from: filters.from.toISOString(),
    to: filters.to.toISOString(),
  };
}

export function reviveFilters(filters: SerialisedFilters): ReportFilters {
  return { ...filters, from: new Date(filters.from), to: new Date(filters.to) };
}

/** Create the tracking row. The caller enqueues; this keeps the two in step. */
export async function createReportRow(
  user: AuthContext,
  definitionId: string,
  filters: ReportFilters,
): Promise<string> {
  const row = await prisma.report.create({
    data: {
      tenantId: user.tenantId,
      type: definitionId,
      status: "generating",
      from: filters.from,
      to: filters.to,
      generatedBy: user.sub,
    },
    select: { id: true },
  });
  return row.id;
}

const CONTENT_TYPE: Record<ReportFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  csv: "text/csv",
};

/**
 * Build one queued report and store it.
 *
 * Marks the `Report` row `ready` with the storage key, or `failed` with nothing —
 * never `ready` with an empty file, which is what the previous worker did on
 * every single job.
 */
export async function processReportJob(data: ReportJobData): Promise<void> {
  const definition = getReport(data.definitionId);
  if (!definition) {
    await fail(data.reportId, `Unknown report "${data.definitionId}"`);
    return;
  }

  try {
    // Re-read the user rather than trusting a role from the payload; see the
    // note on ReportJobData.
    const user = await prisma.user.findFirst({
      where: { id: data.userId, tenantId: data.tenantId },
      select: { id: true, name: true, role: true, tenantId: true },
    });
    if (!user) {
      await fail(data.reportId, "The user who requested this report no longer exists");
      return;
    }

    const auth: AuthContext = { sub: user.id, tenantId: user.tenantId, role: user.role };
    const filters = reviveFilters(data.filters);
    const rows = await runReport(auth, definition, filters, data.workspace ?? "standard");

    const tenant = await prisma.tenant.findUnique({
      where: { id: data.tenantId },
      select: { name: true },
    });
    const meta = {
      generatedBy: user.name,
      generatedAt: new Date(),
      filters,
      tenantName: tenant?.name,
    };

    const body =
      data.format === "pdf"
        ? await renderPdf(definition, rows, meta)
        : Buffer.from(await renderWorkbook(definition, rows, meta).xlsx.writeBuffer());

    // The key that was defined for this and never used. Object storage, not the
    // worker's local disk — the API container has to be able to serve it.
    const key = storageKeys.report(data.tenantId, data.reportId, data.format);
    await uploadFile({ key, body, contentType: CONTENT_TYPE[data.format] });

    await prisma.report.update({
      where: { id: data.reportId },
      data: { status: "ready", rowCount: rows.length, filePath: key },
    });
  } catch (err) {
    await fail(data.reportId, err instanceof Error ? err.message : "Report generation failed");
    throw err;
  }
}

/**
 * Record a failure on the row.
 *
 * The reason goes in `filePath` because the `Report` model has no error column,
 * and a job that failed silently is indistinguishable from one still running.
 * Prefixed so the download endpoint can never mistake it for a storage key.
 */
/** Mark a report that could not be queued, so it does not show as generating forever. */
export async function markNotQueued(reportId: string): Promise<void> {
  await fail(reportId, "The report could not be started. Please try again.");
}

async function fail(reportId: string, reason: string): Promise<void> {
  await prisma.report
    .update({
      where: { id: reportId },
      data: { status: "failed", filePath: `${FAILURE_PREFIX}${reason}` },
    })
    // The row may not exist if the job outlived its tenant; losing the marker is
    // not worth failing the worker over.
    .catch(() => undefined);
}

export const FAILURE_PREFIX = "error: ";

/** The stored failure reason, or null if this row is not a failure. */
export function failureReason(row: { status: string; filePath: string | null }): string | null {
  if (row.status !== "failed") return null;
  return row.filePath?.startsWith(FAILURE_PREFIX)
    ? row.filePath.slice(FAILURE_PREFIX.length)
    : "Report generation failed";
}

/** The storage key for a finished report, or null if there is nothing to serve. */
export function storageKeyOf(row: { status: string; filePath: string | null }): string | null {
  if (row.status !== "ready" || !row.filePath) return null;
  if (row.filePath.startsWith(FAILURE_PREFIX)) return null;
  return row.filePath;
}

/** Format implied by the stored key, for the download response headers. */
export function formatOfKey(key: string): ReportFormat {
  const ext = key.split(".").pop()?.toLowerCase();
  return ext === "pdf" ? "pdf" : ext === "csv" ? "csv" : "xlsx";
}

export function contentTypeFor(format: ReportFormat): string {
  return CONTENT_TYPE[format];
}
