import type { Prisma } from "@prisma/client";
import { z } from "zod";

type Tx = Prisma.TransactionClient;
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

const ExistingUnit = z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(120).optional() }).strict();
const NewUnit = z.object({ name: z.string().trim().min(2).max(120) }).strict();
export const OrgPlacementInput = z.object({
  route: z.union([ExistingUnit, NewUnit]),
  area: z.union([ExistingUnit, NewUnit]).nullish(),
}).strict().nullable();

export type UnitIntent = { id: string; name?: string } | { name: string };
export type PlacementIntent = { route: UnitIntent; area?: UnitIntent | null } | null;

const cleanName = (name: string) => name.trim().replace(/\s+/g, " ");
const nameKey = (name: string) => cleanName(name).toLocaleLowerCase();

async function rootFor(tx: Tx, tenantId: string, territoryId: string) {
  const territory = await tx.territory.findFirst({
    where: { id: territoryId, tenantId },
    select: { id: true, name: true, headquarterOrgUnitId: true },
  });
  if (!territory) return fail(400, "Unknown Headquarter.");
  if (!territory.headquarterOrgUnitId) {
    fail(409, "This Headquarter has no Org Chart root yet. Refresh the HRMS sync or repair the Headquarter mapping first.");
  }
  return territory;
}

async function exactUnit(
  tx: Tx,
  tenantId: string,
  parentId: string,
  type: "zone" | "area",
  name: string,
) {
  const matches = await tx.orgUnit.findMany({
    where: { tenantId, parentId, type, isActive: true },
    select: { id: true, name: true, parentId: true, type: true },
  });
  const exact = matches.filter((unit) => nameKey(unit.name) === nameKey(name));
  if (exact.length > 1) {
    fail(409, `More than one ${type === "zone" ? "Route" : "Area"} has that name. Select the intended existing value from the list.`);
  }
  return exact[0] ?? null;
}

async function canonicalUnit(
  tx: Tx,
  tenantId: string,
  parentId: string,
  type: "zone" | "area",
  intent: UnitIntent,
): Promise<UnitIntent> {
  if ("id" in intent) {
    const unit = await tx.orgUnit.findFirst({
      where: { id: intent.id, tenantId, parentId, type, isActive: true },
      select: { id: true, name: true },
    });
    if (!unit) return fail(400, `The selected ${type === "zone" ? "Route" : "Area"} is not active under this ${type === "zone" ? "Headquarter" : "Route"}.`);
    return { id: unit.id, name: unit.name };
  }
  const name = cleanName(intent.name);
  const existing = await exactUnit(tx, tenantId, parentId, type, name);
  return existing ? { id: existing.id, name: existing.name } : { name };
}

/** Validate and canonicalise a proposal without creating Org units. */
export async function preparePlacement(
  tx: Tx,
  tenantId: string,
  territoryId: string,
  raw: unknown,
): Promise<PlacementIntent | undefined> {
  if (raw === undefined) return undefined;
  const parsed = OrgPlacementInput.safeParse(raw);
  if (!parsed.success) return fail(400, parsed.error.issues.map((issue) => `orgPlacement.${issue.path.join(".")}: ${issue.message}`).join("; "));
  const data = parsed.data;
  if (data === null) return null;

  const territory = await rootFor(tx, tenantId, territoryId);
  const route = await canonicalUnit(tx, tenantId, territory.headquarterOrgUnitId!, "zone", data.route);
  let area: UnitIntent | null = null;
  if (data.area) {
    if (!("id" in route)) {
      // A new Route has no persisted children. An Area id here can only belong
      // to another Route, while a name is a valid new child proposal.
      if ("id" in data.area) return fail(400, "Select an existing Route before selecting an existing Area.");
      area = { name: cleanName(data.area.name) };
    } else {
      area = await canonicalUnit(tx, tenantId, route.id, "area", data.area);
    }
  }
  return { route, area };
}

async function resolveOrCreate(
  tx: Tx,
  tenantId: string,
  parentId: string,
  type: "zone" | "area",
  intent: UnitIntent,
) {
  if ("id" in intent) return { id: intent.id, name: intent.name ?? null, disposition: "reused" as const };
  const existing = await exactUnit(tx, tenantId, parentId, type, intent.name);
  if (existing) return { id: existing.id, name: existing.name, disposition: "reused" as const };
  const created = await tx.orgUnit.create({
    data: { tenantId, parentId, type, name: cleanName(intent.name), source: "manual", isActive: true },
    select: { id: true, name: true },
  });
  return { id: created.id, name: created.name, disposition: "created" as const };
}

/** Resolve/create a validated proposal at the publication/approval boundary. */
export async function materializePlacementDetailed(
  tx: Tx,
  tenantId: string,
  territoryId: string,
  intent: PlacementIntent,
): Promise<{
  orgUnitId: string | null;
  audit: null | {
    route: { id: string; name: string | null; disposition: "reused" | "created" };
    area: { id: string; name: string | null; disposition: "reused" | "created" } | null;
  };
}> {
  if (intent === null) return { orgUnitId: null, audit: null };
  const territory = await rootFor(tx, tenantId, territoryId);
  const route = await resolveOrCreate(tx, tenantId, territory.headquarterOrgUnitId!, "zone", intent.route);
  const area = intent.area ? await resolveOrCreate(tx, tenantId, route.id, "area", intent.area) : null;
  return {
    orgUnitId: area?.id ?? route.id,
    audit: {
      route: { id: route.id, name: route.name, disposition: route.disposition },
      area: area ? { id: area.id, name: area.name, disposition: area.disposition } : null,
    },
  };
}

export async function materializePlacement(
  tx: Tx,
  tenantId: string,
  territoryId: string,
  intent: PlacementIntent,
): Promise<string | null> {
  return (await materializePlacementDetailed(tx, tenantId, territoryId, intent)).orgUnitId;
}

export function placementView(record: any) {
  const unit = record?.orgUnit ?? null;
  const route = unit?.type === "zone" ? unit : unit?.type === "area" ? unit.parent : null;
  const area = unit?.type === "area" ? unit : null;
  return {
    headquarter: record?.territoryRef
      ? { id: record.territoryRef.id, name: record.territoryRef.name }
      : record?.territoryId ? { id: record.territoryId, name: record.territory ?? "Headquarter" } : null,
    orgPlacement: {
      route: route ? { id: route.id, name: route.name } : null,
      area: area ? { id: area.id, name: area.name } : null,
    },
  };
}

export const placementInclude = {
  territoryRef: { select: { id: true, name: true } },
  orgUnit: { select: { id: true, name: true, type: true, parent: { select: { id: true, name: true, type: true } } } },
} as const;

/** Build a safe dependent directory filter: Headquarter -> Route -> Area. */
export async function placementFilter(
  tx: Tx,
  tenantId: string,
  input: { headquarterId?: string; routeId?: string; areaId?: string },
): Promise<Record<string, unknown>> {
  if (input.areaId && !input.routeId) return fail(400, "An Area filter requires a Route.");
  if (input.routeId && !input.headquarterId) return fail(400, "A Route filter requires a Headquarter.");
  if (!input.headquarterId) return {};
  const territory = await rootFor(tx, tenantId, input.headquarterId);
  if (!input.routeId) return { territoryId: territory.id };
  const route = await tx.orgUnit.findFirst({
    where: {
      id: input.routeId,
      tenantId,
      parentId: territory.headquarterOrgUnitId!,
      type: "zone",
      isActive: true,
    },
    select: { id: true },
  });
  if (!route) return fail(400, "The selected Route does not belong to this Headquarter.");
  if (input.areaId) {
    const area = await tx.orgUnit.findFirst({
      where: { id: input.areaId, tenantId, parentId: route.id, type: "area", isActive: true },
      select: { id: true },
    });
    if (!area) return fail(400, "The selected Area does not belong to this Route.");
    return { territoryId: territory.id, orgUnitId: area.id };
  }
  const areas = await tx.orgUnit.findMany({
    where: { tenantId, parentId: route.id, type: "area", isActive: true },
    select: { id: true },
  });
  return { territoryId: territory.id, orgUnitId: { in: [route.id, ...areas.map((area) => area.id)] } };
}
