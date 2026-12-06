import type { FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { writableTerritoryIds } from "../lib/access-control.js";
import { accessAtLeast, permissionFor } from "../routes/rbac.js";
import { CLIENT_MODULES, clientTable, fail, type ClientType } from "../services/client-changes.service.js";

/** New operational transactions may only reference published, visible clients. */
export async function clientReferenceGuard(req: FastifyRequest) {
  if (!["POST", "PATCH", "PUT"].includes(req.method)) return;
  const path = req.url.split("?")[0] ?? "";
  if (!path.startsWith("/api/v1/") || /^\/api\/v1\/(auth|client-change-requests|doctors|chemists|stockists|farms)(\/|$)/.test(path)) return;
  try { await req.jwtVerify(); } catch { return; }
  if (!req.user?.tenantId) return;
  const refs = new Map<ClientType, Set<string>>();
  function walk(value: unknown) {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    for (const type of Object.keys(CLIENT_MODULES) as ClientType[]) {
      const id = record[`${type}Id`] ?? (record.entityType === type ? record.entityId : undefined);
      if (typeof id === "string" && id) {
        if (!refs.has(type)) refs.set(type, new Set());
        refs.get(type)!.add(id);
      }
    }
    Object.values(record).forEach(walk);
  }
  walk(req.body);
  if (!refs.size) return;
  const scope = await writableTerritoryIds(req.user);
  for (const [type, ids] of refs) {
    if (!accessAtLeast(await permissionFor(req.user.tenantId, req.user.role, CLIENT_MODULES[type]), "read")) fail(403, "Client module access is required.");
    const count = await clientTable(prisma, type).count({ where: { tenantId: req.user.tenantId, id: { in: [...ids] }, ...(scope === null ? {} : { territoryId: { in: scope } }), ...(type === "doctor" ? {} : { isActive: true }) } });
    if (count !== ids.size) fail(403, "A referenced client is unpublished, inactive, or outside your mapped Headquarters.");
  }
}
