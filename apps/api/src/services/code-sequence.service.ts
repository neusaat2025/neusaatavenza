// Auto-code generator — per-tenant, per-entity running counters.
// Produces <prefix><entityCode><6-digit>, e.g. AVDT000001.
// The prefix (default "AV") is tenant-configurable via tenant.settings.codePrefix.

import { prisma } from "../db.js";

export type CodeEntity = "doctor" | "stockist" | "chemist" | "farm";

const ENTITY_CODE: Record<CodeEntity, string> = {
  doctor: "DT",
  stockist: "ST",
  chemist: "CT",
  farm: "FM",
};

// Only a company with no prefix of its own uses this; the console gives every
// new company one (derivePrefix), and older companies had "MG" pinned by the
// migration 20261205140000_pin_old_code_prefix.
const DEFAULT_PREFIX = "AV";

function sanitizePrefix(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_PREFIX;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  return cleaned.length >= 1 && cleaned.length <= 6 ? cleaned : DEFAULT_PREFIX;
}

/** Read the tenant's configured code prefix (default "AV"). */
export async function getCodePrefix(tenantId: string): Promise<string> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
  return sanitizePrefix(settings.codePrefix);
}

/**
 * Allocate the next code for an entity within a tenant.
 * Atomically increments the counter, so codes are unique and gap-free per entity.
 */
export async function allocateCode(tenantId: string, entity: CodeEntity): Promise<string> {
  const prefix = await getCodePrefix(tenantId);
  const row = await prisma.codeSequence.upsert({
    where: { tenantId_entity: { tenantId, entity } },
    update: { counter: { increment: 1 } },
    create: { tenantId, entity, counter: 1 },
  });
  return `${prefix}${ENTITY_CODE[entity]}${String(row.counter).padStart(6, "0")}`;
}
