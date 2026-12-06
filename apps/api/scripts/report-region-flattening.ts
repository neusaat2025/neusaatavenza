import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const normalise = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();

async function main() {
  const units = await prisma.orgUnit.findMany({
    select: {
      id: true,
      tenantId: true,
      name: true,
      type: true,
      parentId: true,
      headUserId: true,
      isActive: true,
    },
  });
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const regions = units.filter((unit) => unit.type === "region");
  const issues: Array<Record<string, unknown>> = [];

  for (const region of regions) {
    const parent = region.parentId ? byId.get(region.parentId) : null;
    if (!parent || parent.type !== "zone" || parent.tenantId !== region.tenantId) {
      issues.push({
        kind: "malformed_region_parent",
        tenantId: region.tenantId,
        regionId: region.id,
        regionName: region.name,
        parentId: region.parentId,
        parentType: parent?.type ?? null,
      });
    }
  }

  // Model where each Area will sit after valid Regions are flattened, then
  // report the duplicate groups the migration intentionally refuses to merge.
  const areaGroups = new Map<string, typeof units>();
  for (const area of units.filter((unit) => unit.type === "area")) {
    const currentParent = area.parentId ? byId.get(area.parentId) : null;
    const targetParent = currentParent?.type === "region"
      ? currentParent.parentId
      : area.parentId;
    const key = `${area.tenantId}:${targetParent ?? "none"}:${normalise(area.name)}`;
    const group = areaGroups.get(key) ?? [];
    group.push(area);
    areaGroups.set(key, group);
  }
  for (const [key, group] of areaGroups) {
    if (group.length < 2) continue;
    const heads = [...new Set(group.map((unit) => unit.headUserId).filter(Boolean))];
    const groupIds = new Set(group.map((unit) => unit.id));
    const hasChildren = units.some((unit) => unit.parentId && groupIds.has(unit.parentId));
    if (heads.length > 1 || hasChildren) {
      issues.push({
        kind: "duplicate_area_requires_reconciliation",
        key,
        areaIds: group.map((unit) => unit.id),
        names: group.map((unit) => unit.name),
        headUserIds: heads,
        hasChildren,
      });
    }
  }

  // A parent walk catches self-links and longer cycles regardless of level.
  for (const unit of units) {
    const seen = new Set<string>();
    let cursor: typeof unit | undefined = unit;
    while (cursor) {
      if (seen.has(cursor.id)) {
        issues.push({ kind: "hierarchy_cycle", tenantId: unit.tenantId, startId: unit.id, cycleAtId: cursor.id });
        break;
      }
      seen.add(cursor.id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }

  const uniqueIssues = [...new Map(issues.map((issue) => [JSON.stringify(issue), issue])).values()];
  process.stdout.write(`${JSON.stringify({
    generatedAt: new Date().toISOString(),
    totals: {
      orgUnits: units.length,
      regions: regions.length,
      activeRegions: regions.filter((unit) => unit.isActive).length,
      reconciliationIssues: uniqueIssues.length,
    },
    issues: uniqueIssues,
  }, null, 2)}\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
