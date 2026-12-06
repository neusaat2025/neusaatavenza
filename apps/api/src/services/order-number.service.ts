import type { Prisma } from "@prisma/client";

// Only a company with no prefix of its own uses this; the console gives every
// new company one (derivePrefix), and older companies had "MG" pinned by the
// migration 20261205140000_pin_old_code_prefix.
const DEFAULT_PREFIX = "AV";
const DEFAULT_TIMEZONE = "Asia/Kolkata";

function prefixFrom(settings: unknown) {
  const raw = settings && typeof settings === "object"
    ? (settings as Record<string, unknown>).codePrefix
    : undefined;
  if (typeof raw !== "string") return DEFAULT_PREFIX;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  return cleaned.length >= 1 && cleaned.length <= 6 ? cleaned : DEFAULT_PREFIX;
}

function timezoneFrom(settings: unknown) {
  const raw = settings && typeof settings === "object"
    ? (settings as Record<string, unknown>).timezone
    : undefined;
  const candidate = typeof raw === "string" ? raw : DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** Allocate an immutable tenant-local primary-order number inside the caller's transaction. */
export async function allocatePrimaryOrderNumber(
  db: Prisma.TransactionClient,
  tenantId: string,
  at = new Date(),
) {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  const settings = tenant?.settings;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezoneFrom(settings),
    year: "2-digit",
    month: "2-digit",
  }).formatToParts(at);
  const year = parts.find((part) => part.type === "year")?.value ?? "00";
  const month = parts.find((part) => part.type === "month")?.value ?? "00";
  const period = `${year}${month}`;
  const sequence = await db.codeSequence.upsert({
    where: { tenantId_entity: { tenantId, entity: `primary_order:${period}` } },
    create: { tenantId, entity: `primary_order:${period}`, counter: 1 },
    update: { counter: { increment: 1 } },
  });
  return `${prefixFrom(settings)}${period}${String(sequence.counter).padStart(4, "0")}`;
}

/** Allocate an immutable tenant-local secondary-order number inside the caller's transaction. */
export async function allocateSecondaryOrderNumber(
  db: Prisma.TransactionClient,
  tenantId: string,
  at = new Date(),
) {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  const settings = tenant?.settings;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezoneFrom(settings),
    year: "2-digit",
    month: "2-digit",
  }).formatToParts(at);
  const year = parts.find((part) => part.type === "year")?.value ?? "00";
  const month = parts.find((part) => part.type === "month")?.value ?? "00";
  const period = `${year}${month}`;
  const sequence = await db.codeSequence.upsert({
    where: { tenantId_entity: { tenantId, entity: `secondary_order:${period}` } },
    create: { tenantId, entity: `secondary_order:${period}`, counter: 1 },
    update: { counter: { increment: 1 } },
  });
  return `${prefixFrom(settings)}SO${period}${String(sequence.counter).padStart(4, "0")}`;
}

export function legacyOrderReference(id: string) {
  return `ORD-${id.slice(-8).toUpperCase()}`;
}

export function legacySecondaryOrderReference(id: string) {
  return `SO-${id.slice(-8).toUpperCase()}`;
}
