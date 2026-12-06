import { promises as fsp } from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { deletePrefix } from "../../lib/storage.js";
import { effectiveStatus } from "../entitlements/compute.js";
import { recordPlatformAudit } from "./audit.js";
import { PlatformError } from "./tenants.service.js";
import { zoneOf } from "./renewal.js";

/**
 * Deleting a company for good, from the platform console, after it has left.
 *
 * Only a suspended or expired company can be deleted, and the operator must
 * type its code. Everything the company owns goes:
 *  - every database row (all company tables cascade from Tenant). A few keys
 *    between company tables are DEFERRABLE (migration
 *    20261205120000_company_delete_no_restrict); they are checked at commit
 *    here, so one delete removes the whole company while deleting a single
 *    product or person with records is still refused day to day;
 *  - its files in storage (`<kind>/<companyId>/…`, and each person's avatar);
 *  - its files on the API's own disk (selfie data, review PDFs).
 *
 * The platform audit log keeps a row saying who deleted which company and how
 * much went. Backups still hold the data until they age out (DEPLOY.md,
 * section 7); the privacy policy says so.
 */

/** Storage folders that hold one company's files, as `<kind>/<companyId>/`. */
export const COMPANY_FILE_KINDS = [
  "branding", "receipts", "reports", "detailing", "learning", "products", "hr-documents", "announcements",
] as const;

/** Folders on the API host, one sub-folder per company. */
export function companyDiskFolders(tenantId: string): string[] {
  return [
    path.join(process.env.SELFIE_STORAGE_DIR ?? "var/selfies", tenantId),
    path.join(process.env.HR_REPORT_DIR ?? path.resolve(process.cwd(), "var", "hr-reports"), tenantId),
  ];
}

/**
 * The database part: removes every row of the company. Run inside a
 * transaction; the caller commits or rolls back.
 */
export async function deleteCompanyRows(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
  await tx.$executeRawUnsafe("SET CONSTRAINTS ALL DEFERRED");
  await tx.tenant.delete({ where: { id: tenantId } });
}

export interface CompanyDeleteResult {
  tenantId: string;
  name: string;
  people: number;
  files: number;
  /** Storage folders or disk folders that could not be cleared; retry with `npx tsx scripts/purge-company-files.ts <id>`. */
  leftovers: string[];
}

export async function deleteCompany(adminId: string, tenantId: string, input: { confirm: string; reason: string }): Promise<CompanyDeleteResult> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true, status: true, validUntil: true, settings: true } });
  if (!tenant) throw new PlatformError(404, "NOT_FOUND", "Organisation not found.");
  if (input.confirm.trim() !== tenant.slug) {
    throw new PlatformError(400, "CONFIRM_MISMATCH", `Type the organisation code (${tenant.slug}) to confirm.`);
  }
  const status = effectiveStatus(tenant.status, tenant.validUntil, new Date(), zoneOf(tenant.settings));
  if (status !== "suspended" && status !== "expired") {
    throw new PlatformError(409, "COMPANY_IN_USE", "Suspend the organisation before deleting it, so nobody is working in it.");
  }
  if (!input.reason.trim()) throw new PlatformError(400, "REASON_REQUIRED", "Add a reason for deleting.");

  const people = await prisma.user.findMany({ where: { tenantId }, select: { id: true } });

  await prisma.$transaction(async (tx) => {
    await deleteCompanyRows(tx, tenantId);
    await recordPlatformAudit(tx, {
      adminId, tenantId, action: "tenant.delete", entity: "tenant", entityId: tenantId,
      before: { name: tenant.name, slug: tenant.slug, status, people: people.length, userIds: people.map((p) => p.id) }, reason: input.reason.trim(),
    });
  }, { timeout: 10 * 60_000, maxWait: 30_000 });

  const { files, leftovers } = await purgeCompanyFiles(tenantId, people.map((p) => p.id));
  if (files > 0 || leftovers.length > 0) {
    await recordPlatformAudit(prisma, {
      adminId, tenantId, action: "tenant.delete.files", entity: "tenant", entityId: tenantId, after: { files, leftovers },
    }).catch(() => {});
  }
  return { tenantId, name: tenant.name, people: people.length, files, leftovers };
}

/**
 * Removes a deleted company's files. Safe to run again: anything already gone
 * is skipped. Returns what could not be cleared.
 */
export async function purgeCompanyFiles(tenantId: string, userIds: string[]): Promise<{ files: number; leftovers: string[] }> {
  let files = 0;
  const leftovers: string[] = [];
  const prefixes = [
    ...COMPANY_FILE_KINDS.map((kind) => `${kind}/${tenantId}/`),
    ...userIds.map((id) => `avatars/${id}.`),
  ];
  for (const prefix of prefixes) {
    try {
      files += await deletePrefix(prefix);
    } catch {
      leftovers.push(`storage:${prefix}`);
    }
  }
  for (const dir of companyDiskFolders(tenantId)) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
    } catch {
      leftovers.push(`disk:${dir}`);
    }
  }
  return { files, leftovers };
}
