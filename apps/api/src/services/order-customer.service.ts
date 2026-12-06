import { prisma } from "../db.js";
import { writableTerritoryIds, type AuthContext } from "../lib/access-control.js";
import { orderFail } from "./order-workflow.service.js";
export type CustomerType = "doctor" | "chemist" | "farm";
export type CustomerSnapshot = { id: string; type: CustomerType; name: string; city: string; address: string; phone: string | null; phone2: string | null; territoryId: string | null; stockistId: string | null; tier: string | null };

export async function loadOrderCustomer(user: AuthContext, type: CustomerType, id: string): Promise<CustomerSnapshot> {
  const territoryIds = await writableTerritoryIds(user);
  const where = { id, tenantId: user.tenantId, territoryId: territoryIds === null ? { not: null } : { in: territoryIds } };
  const value = type === "doctor" ? await prisma.doctor.findFirst({ where }) : type === "farm" ? await prisma.farm.findFirst({ where }) : await prisma.chemist.findFirst({ where });
  if (!value || ("isActive" in value && !value.isActive)) orderFail(403, "Select an active published customer in your assigned Headquarters.");
  if (!value.territoryId || !await prisma.territory.findFirst({ where: { id: value.territoryId, tenantId: user.tenantId }, select: { id: true } })) orderFail(403, "The customer needs a valid territory mapping.");
  const fields = value as unknown as Record<string, unknown>;
  const addressKeys = fields.address ? ["address", "city", "district", "state", "pincode"] : ["street1", "street2", "landmark", "taluk", "city", "district", "state", "pincode"];
  const address = [...new Set(addressKeys.map(key => fields[key]).filter((v): v is string => typeof v === "string" && !!v.trim()))].join(", ");
  return { id: value.id, type, name: value.name, city: value.city ?? "", address, phone: value.phone ?? null,
    phone2: "phone2" in value ? value.phone2 : null, territoryId: value.territoryId, stockistId: "stockistId" in value ? value.stockistId : null, tier: type === "chemist" && "tier" in value ? value.tier : null };
}

export async function orderOptions(user: AuthContext, kind: string, q: string, page: number, limit: number, territoryId?: string) {
  const ids = await writableTerritoryIds(user);
  const where = { tenantId: user.tenantId, territoryId: ids === null ? { not: null } : { in: ids }, ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}) };
  const args = { where, orderBy: { name: "asc" as const }, skip: (page - 1) * limit, take: limit };
  let items;
  if (kind === "stockist" && territoryId && (ids === null || ids.includes(territoryId))) {
    // Prefer the customer's territory across pagination, not just within one page.
    const preferredWhere = { ...where, isActive: true, territoryId };
    const preferredCount = await prisma.stockist.count({ where: preferredWhere });
    const preferred = args.skip < preferredCount ? await prisma.stockist.findMany({ ...args, where: preferredWhere, take: Math.min(limit, preferredCount - args.skip) }) : [];
    const others = preferred.length < limit ? await prisma.stockist.findMany({ ...args, where: { ...where, isActive: true, AND: [{ territoryId: { not: territoryId } }] }, skip: Math.max(0, args.skip - preferredCount), take: limit - preferred.length }) : [];
    items = [...preferred, ...others];
  } else items = kind === "doctor" ? await prisma.doctor.findMany(args) : kind === "farm" ? await prisma.farm.findMany(args) : kind === "chemist" ? await prisma.chemist.findMany({ ...args, where: { ...where, isActive: true } }) : await prisma.stockist.findMany({ ...args, where: { ...where, isActive: true } });
  const mapped = items.filter(v => !("isActive" in v) || v.isActive).map(v => {
    const fields = v as unknown as Record<string, unknown>;
    const addressKeys = fields.address ? ["address", "city", "district", "state", "pincode"] : ["street1", "street2", "landmark", "taluk", "city", "district", "state", "pincode"];
    const address = [...new Set(addressKeys.map(key => fields[key]).filter((value): value is string => typeof value === "string" && !!value.trim()))].join(", ");
    return { id: v.id, name: v.name, city: v.city, address, territoryId: v.territoryId, stockistId: "stockistId" in v ? v.stockistId : null, phone: v.phone,
      stockistName: null as string | null, stockistCity: null as string | null, stockistPhone: null as string | null, territoryName: null as string | null };
  });
  const [eligibleLinks, territories] = await Promise.all([
    prisma.stockist.findMany({ where: { tenantId: user.tenantId, id: { in: mapped.flatMap(p => p.stockistId ? [p.stockistId] : []) }, isActive: true, territoryId: ids === null ? { not: null } : { in: ids } }, select: { id: true, name: true, city: true, phone: true } }),
    prisma.territory.findMany({ where: { tenantId: user.tenantId, id: { in: mapped.flatMap(p => p.territoryId ? [p.territoryId] : []) } }, select: { id: true, name: true } }),
  ]);
  const links = new Map(eligibleLinks.map(stockist => [stockist.id, stockist]));
  const territoryNames = new Map(territories.map(territory => [territory.id, territory.name]));
  for (const party of mapped) {
    const linked = party.stockistId ? links.get(party.stockistId) : null;
    if (party.stockistId && !linked) party.stockistId = null;
    party.stockistName = linked?.name ?? null;
    party.stockistCity = linked?.city ?? null;
    party.stockistPhone = linked?.phone ?? null;
    party.territoryName = party.territoryId ? territoryNames.get(party.territoryId) ?? null : null;
  }
  if (territoryId) mapped.sort((a, b) => Number(b.territoryId === territoryId) - Number(a.territoryId === territoryId));
  return { items: mapped, page, hasMore: items.length === limit, reason: ids?.length === 0 ? "no_territory_assigned" : null };
}
