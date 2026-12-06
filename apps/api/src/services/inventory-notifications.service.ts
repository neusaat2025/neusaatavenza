import { isModuleEnabled } from "./entitlements/entitlements.service.js";
import type { AlertSeverity } from "@prisma/client";
import { quantityText, type UnitMetadata } from "./product-units.js";
import { prisma } from "../db.js";
import { appendNotification } from "../routes/notifications.js";
import { custodianIds } from "./inventory-custody.service.js";
import { calendarDateInZone, materializeExpiredBatches, tenantInventoryTimezone, usableExpiryFloor } from "./inventory-batches.service.js";

async function inventoryAdmins(tenantId: string): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { tenantId, accountStatus: "ACTIVE", role: { in: ["admin", "super_admin"] } }, select: { id: true } });
  return rows.map(row => row.id);
}

async function exceptionParticipants(item: { tenantId: string; referenceType: string | null; referenceId: string | null }) {
  if (!item.referenceId) return [];
  if (item.referenceType === "primary_order") {
    const order = await prisma.order.findFirst({ where: { id: item.referenceId, tenantId: item.tenantId }, select: { repId: true } });
    return order ? [order.repId] : [];
  }
  if (item.referenceType === "stock_request") {
    const request = await prisma.stockRequest.findFirst({ where: { id: item.referenceId, tenantId: item.tenantId }, select: { createdById: true, requestedForUserId: true } });
    return request ? [request.createdById, request.requestedForUserId] : [];
  }
  return [];
}

export async function deliverInventoryNotice(input: {
  tenantId: string; userIds: string[]; eventId: string; title: string; body: string;
  severity: AlertSeverity; entityId: string; deepLink?: string;
}) {
  for (const userId of new Set(input.userIds)) {
    const entityId = `${input.entityId}:${userId}`;
    const existing = await prisma.alert.findFirst({ where: { tenantId: input.tenantId, userId, type: "inventory.batch", entityId }, select: { id: true } });
    if (existing) continue;
    await prisma.alert.create({ data: { tenantId: input.tenantId, userId, type: "inventory.batch", severity: input.severity, title: input.title, body: input.body, entityId } });
    await appendNotification({ tenantId: input.tenantId, userId, title: input.title, body: input.body,
      category: "general", type: "inventory.batch", severity: input.severity,
      deepLink: input.deepLink ?? "/batches", sourceType: "product_batch", sourceEntityId: input.entityId,
      dedupeKey: `${input.eventId}:${userId}`, pushRequired: input.severity !== "info" });
  }
}

export async function processInventoryExpiry(now = new Date()) {
  await materializeExpiredBatches(now);
  const tenants = await prisma.tenant.findMany({ select: { id: true, settings: true } });
  for (const tenant of tenants) {
    if (!(await isModuleEnabled(tenant.id, "batches"))) continue;
    const [timezone, warehouseUsers] = await Promise.all([
      prisma.$transaction(db => tenantInventoryTimezone(db, tenant.id)),
      custodianIds(tenant.id),
    ]);
    const recipients = warehouseUsers.length ? warehouseUsers : await inventoryAdmins(tenant.id);
    if (!recipients.length) continue;
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenant.id, now));
    const settings = tenant.settings as Record<string, unknown> | null;
    const configured = Array.isArray(settings?.inventoryExpiryThresholds) ? settings.inventoryExpiryThresholds.filter(value => Number.isInteger(value) && Number(value) > 0).map(Number) : [];
    const thresholds = (configured.length ? [...new Set(configured)] : [90, 60, 30]).sort((a, b) => a - b);
    const horizon = new Date(floor.getTime() + Math.max(...thresholds) * 86_400_000);
    const batches = await prisma.productBatch.findMany({ where: {
      tenantId: tenant.id, availableQty: { gt: 0 }, expiryDate: { lte: horizon },
      status: { in: ["active", "expired"] },
    }, include: { product: { select: { name: true } } }, orderBy: { expiryDate: "asc" } });
    for (const batch of batches) {
      const days = Math.round((batch.expiryDate.getTime() - floor.getTime()) / 86_400_000);
      const threshold = days < 0 || batch.status === "expired" ? 0 : thresholds.find(value => days <= value) ?? Math.max(...thresholds);
      const expired = threshold === 0;
      await deliverInventoryNotice({ tenantId: tenant.id, userIds: recipients,
        eventId: `batch-expiry:${batch.id}:${threshold}`, entityId: `expiry:${batch.id}:${threshold}`,
        title: expired ? `Expired batch: ${batch.product.name}` : `Batch expires within ${threshold} days`,
        body: `${batch.product.name} · ${batch.batchNo} · ${quantityText(batch.availableQty,batch.unitSnapshot as UnitMetadata | undefined)} available · expiry ${batch.expiryDate.toISOString().slice(0, 10)}.`,
        severity: expired ? "critical" : threshold <= 30 ? "warning" : "info", deepLink: `/batches?batch=${batch.id}` });
    }

    const openExceptions = await prisma.inventoryException.findMany({ where: { tenantId: tenant.id, status: "open" }, include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } }, take: 200 });
    for (const item of openExceptions) {
      const participants = await exceptionParticipants(item);
      const admins = item.type.includes("reconciliation") ? await inventoryAdmins(tenant.id) : [];
      await deliverInventoryNotice({ tenantId: tenant.id, userIds: [...recipients, ...participants, ...admins],
        eventId: `inventory-exception-open:${item.id}`, entityId: `exception-open:${item.id}`,
        title: item.type.includes("reservation") ? "Reserved stock needs reallocation" : "Inventory action required",
        body: `${item.product.name} · ${item.batch.batchNo} · ${item.type.replaceAll("_", " ")}.`,
        severity: item.severity === "critical" ? "critical" : "warning", deepLink: `/batches?view=exceptions&exception=${item.id}` });
    }

    const day = calendarDateInZone(now, timezone);
    const unresolved = await prisma.inventoryException.findMany({ where: { tenantId: tenant.id, status: "open", severity: "critical", createdAt: { lte: new Date(now.getTime() - 86_400_000) } }, include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } }, take: 100 });
    const admins = await inventoryAdmins(tenant.id);
    for (const item of unresolved) await deliverInventoryNotice({ tenantId: tenant.id, userIds: [...recipients, ...admins],
      eventId: `inventory-exception:${item.id}:${day}`, entityId: `exception:${item.id}:${day}`,
      title: "Inventory action still required", body: `${item.product.name} · ${item.batch.batchNo} · ${item.type.replaceAll("_", " ")}.`,
      severity: "critical", deepLink: `/batches?view=exceptions&exception=${item.id}` });
  }
}

export async function notifyInventoryResolution(input: { tenantId: string; exceptionId: string; title: string; body: string }) {
  const recipients = [...await custodianIds(input.tenantId), ...await inventoryAdmins(input.tenantId)];
  await deliverInventoryNotice({ tenantId: input.tenantId, userIds: recipients,
    eventId: `inventory-resolution:${input.exceptionId}`, entityId: `resolution:${input.exceptionId}`,
    title: input.title, body: input.body, severity: "info", deepLink: `/batches?view=exceptions&exception=${input.exceptionId}` });
}
