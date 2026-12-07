import { moveHrmsAssignment } from './hrms-assignment.js';
import { prisma } from "../db.js";
import { isHrmsActive } from "./hrms-org.js";
import { hrmsFetch } from "./hrms-bridge.js";

export interface HrmsHeadquarter {
  id: string;
  name: string;
  state: string | null;
  district: string | null;
  isActive: boolean;
  employeeCount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface HeadquarterSyncCounts {
  headquartersCreated: number;
  headquartersUpdated: number;
  headquartersReactivated: number;
  headquartersInactivated: number;
  headquartersSetupRequired: number;
  headquartersReconciliationRequired: number;
  unresolvedHeads: number;
}

export const emptyHeadquarterSyncCounts = (): HeadquarterSyncCounts => ({
  headquartersCreated: 0,
  headquartersUpdated: 0,
  headquartersReactivated: 0,
  headquartersInactivated: 0,
  headquartersSetupRequired: 0,
  headquartersReconciliationRequired: 0,
  unresolvedHeads: 0,
});

export async function fetchHrmsHeadquarters(
  baseUrl: string,
  apiKey: string,
): Promise<{ headquarters: HrmsHeadquarter[]; error?: string }> {
  try {
    const response = await hrmsFetch(`${baseUrl.replace(/\/$/, "")}/api/headquarters`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return {
        headquarters: [],
        error: `HRMS Headquarters returned HTTP ${response.status}: ${body.slice(0, 200)}`,
      };
    }
    const payload = await response.json() as unknown;
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { headquarters?: unknown })?.headquarters)
        ? (payload as { headquarters: unknown[] }).headquarters
        : [];
    const headquarters = rows
      .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
      .map((row) => ({
        id: String(row.id ?? "").trim(),
        name: String(row.name ?? "").trim(),
        state: row.state == null ? null : String(row.state).trim(),
        district: row.district == null ? null : String(row.district).trim(),
        isActive: row.is_active !== false,
        employeeCount: row.employee_count == null ? null : Number(row.employee_count),
        createdAt: row.created_at == null ? null : String(row.created_at),
        updatedAt: row.updated_at == null ? null : String(row.updated_at),
      }))
      .filter((row) => row.id && row.name);
    return { headquarters };
  } catch (error) {
    return {
      headquarters: [],
      error: `Fetch failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

const normalise = (value: string | null | undefined) =>
  String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");

const isOperationallyReady = (territory: {
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  geofenceRadiusMeters?: number | null;
}) => Boolean(
  territory.address?.trim()
  && territory.latitude != null
  && territory.longitude != null
  && territory.geofenceRadiusMeters != null,
);

async function transact<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const db = prisma as any;
  return typeof db.$transaction === "function" ? db.$transaction(fn) : fn(db);
}

/**
 * Materialise the HRMS catalogue without exposing incomplete records to legacy
 * operational clients. Existing data is adopted only on an unambiguous match.
 */
export async function syncHeadquarterCatalogue(
  tenantId: string,
  sourceKey: string,
  headquarters: HrmsHeadquarter[],
  dryRun: boolean,
): Promise<{
  territoryByExternalId: Map<string, string>;
  rootByExternalId: Map<string, string>;
  counts: HeadquarterSyncCounts;
}> {
  const db = prisma as any;
  const counts = emptyHeadquarterSyncCounts();
  const territoryByExternalId = new Map<string, string>();
  const rootByExternalId = new Map<string, string>();
  // Keeps older isolated sync tests and one-release compatibility adapters
  // working; production Prisma always exposes both delegates after migration.
  if (!db.territory?.findMany || !db.orgUnit?.findMany) {
    return { territoryByExternalId, rootByExternalId, counts };
  }
  const now = new Date();
  const existingTerritories = await db.territory.findMany({ where: { tenantId } });
  const existingRoots = await db.orgUnit.findMany({ where: { tenantId, type: "hq" } });
  const claimedTerritories = new Set<string>();
  const claimedRoots = new Set<string>();

  for (const hq of headquarters) {
    const bound = existingTerritories.find((row: any) =>
      row.source === "hrms"
      && row.hrmsSourceKey === sourceKey
      && row.hrmsHeadquarterId === hq.id);
    const territoryMatches = bound ? [] : existingTerritories.filter((row: any) =>
      row.source !== "hrms"
      && !row.hrmsHeadquarterId
      && !claimedTerritories.has(row.id)
      && normalise(row.name) === normalise(hq.name)
      && normalise(row.city) === normalise(hq.district));

    const adopted = bound ?? (territoryMatches.length === 1 ? territoryMatches[0] : null);
    const reconciliationRequired = !bound && territoryMatches.length > 1;
    const readiness = !hq.isActive
      ? "inactive"
      : reconciliationRequired
        ? "reconciliation_required"
        : adopted && isOperationallyReady(adopted)
          ? "ready"
          : "setup_required";

    if (readiness === "setup_required") counts.headquartersSetupRequired += 1;
    if (readiness === "reconciliation_required") counts.headquartersReconciliationRequired += 1;
    if (!hq.isActive && bound?.isActive !== false) counts.headquartersInactivated += 1;
    if (hq.isActive && bound?.isActive === false) counts.headquartersReactivated += 1;

    if (dryRun) {
      if (bound || adopted) counts.headquartersUpdated += 1;
      else counts.headquartersCreated += 1;
      continue;
    }

    const materialised = await transact(async (tx) => {
      let territory = adopted;
      if (territory) {
        claimedTerritories.add(territory.id);
        territory = await tx.territory.update({
          where: { id: territory.id },
          data: {
            name: hq.name,
            city: hq.district || hq.state || territory.city,
            source: "hrms",
            hrmsSourceKey: sourceKey,
            hrmsHeadquarterId: hq.id,
            hrmsState: hq.state,
            hrmsDistrict: hq.district,
            isActive: hq.isActive,
            readiness,
            hrmsLastSeenAt: now,
          },
        });
        counts.headquartersUpdated += 1;
      } else {
        territory = await tx.territory.create({
          data: {
            tenantId,
            name: hq.name,
            city: hq.district || hq.state || "Setup required",
            source: "hrms",
            hrmsSourceKey: sourceKey,
            hrmsHeadquarterId: hq.id,
            hrmsState: hq.state,
            hrmsDistrict: hq.district,
            isActive: hq.isActive,
            readiness,
            hrmsLastSeenAt: now,
          },
        });
        counts.headquartersCreated += 1;
      }

      let root = territory.headquarterOrgUnitId
        ? existingRoots.find((unit: any) => unit.id === territory.headquarterOrgUnitId)
        : existingRoots.find((unit: any) =>
            unit.source === "hrms"
            && unit.hrmsSourceKey === sourceKey
            && unit.hrmsHeadquarterId === hq.id);
      if (!root && !reconciliationRequired) {
        const rootMatches = existingRoots.filter((unit: any) =>
          unit.source !== "hrms"
          && !unit.hrmsHeadquarterId
          && !claimedRoots.has(unit.id)
          && normalise(unit.name) === normalise(hq.name));
        root = rootMatches.length === 1 ? rootMatches[0] : null;
      }
      if (root) {
        claimedRoots.add(root.id);
        root = await tx.orgUnit.update({
          where: { id: root.id },
          data: {
            name: hq.name,
            parentId: null,
            source: "hrms",
            hrmsSourceKey: sourceKey,
            hrmsHeadquarterId: hq.id,
            isActive: hq.isActive,
            hrmsLastSeenAt: now,
          },
        });
      } else {
        root = await tx.orgUnit.create({
          data: {
            tenantId,
            name: hq.name,
            type: "hq",
            source: "hrms",
            hrmsSourceKey: sourceKey,
            hrmsHeadquarterId: hq.id,
            isActive: hq.isActive,
            hrmsLastSeenAt: now,
          },
        });
      }
      if (territory.headquarterOrgUnitId !== root.id) {
        territory = await tx.territory.update({
          where: { id: territory.id },
          data: { headquarterOrgUnitId: root.id },
        });
      }
      return { territory, root };
    });
    territoryByExternalId.set(hq.id, materialised.territory.id);
    rootByExternalId.set(hq.id, materialised.root.id);
  }

  if (!dryRun) {
    const seen = headquarters.map((hq) => hq.id);
    const stale = existingTerritories.filter((row: any) =>
      row.source === "hrms" && row.hrmsSourceKey === sourceKey && !seen.includes(row.hrmsHeadquarterId));
    for (const row of stale) {
      if (row.isActive) counts.headquartersInactivated += 1;
      await transact(async (tx) => {
        await tx.territory.update({
          where: { id: row.id },
          data: { isActive: false, readiness: "inactive", managerId: null, headAssignmentSource: null },
        });
        if (row.headquarterOrgUnitId) {
          await tx.orgUnit.update({
            where: { id: row.headquarterOrgUnitId },
            data: { isActive: false, headUserId: null },
          });
        }
      });
    }
  }

  return { territoryByExternalId, rootByExternalId, counts };
}

interface EmployeeRow {
  id: string;
  headquarterId: string | null;
  managerId: string | null;
  active: boolean;
}

/** Return the unique reporting root only when it reaches every HQ member. */
export function resolveHeadquarterHead(members: EmployeeRow[]): { id: string | null; reason: string } {
  const active = members.filter((member) => member.active);
  if (active.length === 0) return { id: null, reason: "no_active_members" };
  if (active.length === 1) return { id: active[0]!.id, reason: "single_member" };
  const ids = new Set(active.map((member) => member.id));
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const member of active) {
    if (!member.managerId || !ids.has(member.managerId)) roots.push(member.id);
    else children.set(member.managerId, [...(children.get(member.managerId) ?? []), member.id]);
  }
  if (roots.length !== 1) return { id: null, reason: roots.length === 0 ? "reporting_cycle" : "multiple_roots" };
  const visited = new Set<string>();
  const pending = [roots[0]!];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) return { id: null, reason: "reporting_cycle" };
    visited.add(id);
    pending.push(...(children.get(id) ?? []));
  }
  return visited.size === active.length
    ? { id: roots[0]!, reason: "unique_reporting_root" }
    : { id: null, reason: "disconnected_reporting_lines" };
}

export async function applyHeadquarterPeople(
  tenantId: string,
  employees: Record<string, unknown>[],
  scopeIds: Set<string>,
  localIdByHrmsId: Map<string, string>,
  territoryByExternalId: Map<string, string>,
  rootByExternalId: Map<string, string>,
  dryRun: boolean,
): Promise<number> {
  const db = prisma as any;
  if (!db.orgUnit?.findMany) return 0;
  const rows: EmployeeRow[] = employees.map((employee) => ({
    id: String(employee.id ?? ""),
    headquarterId: employee.headquarter_id == null ? null : String(employee.headquarter_id),
    managerId: employee.reporting_manager_id == null ? null : String(employee.reporting_manager_id),
    active: isHrmsActive(employee.status == null ? null : String(employee.status)),
  }));

  if (!dryRun) {
    const units = await db.orgUnit.findMany({
      where: { tenantId },
      select: { id: true, parentId: true },
    });
    const parentById = new Map<string, string | null>(units.map((unit: any) => [unit.id, unit.parentId]));
    const belongsUnder = (unitId: string | null, rootId: string) => {
      let cursor = unitId;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        if (cursor === rootId) return true;
        seen.add(cursor);
        cursor = parentById.get(cursor) ?? null;
      }
      return false;
    };

    for (const row of rows) {
      if (!scopeIds.has(row.id)) continue;
      const localId = localIdByHrmsId.get(row.id);
      if (!localId) continue;
      if (!row.headquarterId) {
        await transact(async (tx) => {
          await tx.user.update({
            where: { id: localId },
            data: { territoryId: null, orgUnitId: null },
          });
          await moveHrmsAssignment(tx, tenantId, localId, null);
        });
        continue;
      }
      const territoryId = territoryByExternalId.get(row.headquarterId);
      const rootId = rootByExternalId.get(row.headquarterId);
      if (!territoryId || !rootId) continue;
      const user = await db.user.findUnique({ where: { id: localId }, select: { orgUnitId: true, territoryId: true } });
      await transact(async (tx) => {
        await tx.user.update({
          where: { id: localId },
          data: {
            territoryId,
            ...(!belongsUnder(user?.orgUnitId ?? null, rootId) ? { orgUnitId: rootId } : {}),
          },
        });
        await moveHrmsAssignment(tx, tenantId, localId, territoryId);
      });
    }
  }

  let unresolved = 0;
  for (const [externalId, territoryId] of territoryByExternalId) {
    const territory = dryRun ? null : await db.territory.findUnique({
      where: { id: territoryId },
      select: { managerId: true, headAssignmentSource: true, headquarterOrgUnitId: true, isActive: true },
    });
    if (territory?.isActive === false) {
      await transact(async (tx) => {
        await tx.territory.update({
          where: { id: territoryId },
          data: { managerId: null, headAssignmentSource: null, headResolution: "inactive_headquarter" },
        });
        const rootId = rootByExternalId.get(externalId) ?? territory.headquarterOrgUnitId;
        if (rootId) await tx.orgUnit.update({ where: { id: rootId }, data: { headUserId: null } });
      });
      continue;
    }
    const members = rows.filter((row) => row.headquarterId === externalId);
    const resolved = resolveHeadquarterHead(members);
    const localHeadId = resolved.id && scopeIds.has(resolved.id) ? localIdByHrmsId.get(resolved.id) ?? null : null;
    const eligible = resolved.id ? scopeIds.has(resolved.id) && Boolean(localHeadId) : false;
    let reason = resolved.reason;
    if (resolved.id && !eligible) reason = "top_manager_outside_onboarding_scope";
    if (!localHeadId) unresolved += 1;
    if (dryRun) continue;
    let managerId = localHeadId;
    let source = localHeadId ? "hrms" : "unresolved";
    if (!localHeadId && territory?.headAssignmentSource === "manual" && territory.managerId) {
      const manual = await db.user.findFirst({
        where: {
          id: territory.managerId,
          tenantId,
          accountStatus: "ACTIVE",
          territoryId,
          OR: [{hrmsEmployeeId:null},{hrmsStatus:"active"}],
        },
        select: { id: true },
      });
      if (manual) {
        managerId = manual.id;
        source = "manual";
      }
    }
    await transact(async (tx) => {
      await tx.territory.update({
        where: { id: territoryId },
        data: { managerId, headAssignmentSource: source, headResolution: reason },
      });
      const rootId = rootByExternalId.get(externalId) ?? territory?.headquarterOrgUnitId;
      if (rootId) await tx.orgUnit.update({ where: { id: rootId }, data: { headUserId: managerId } });
    });
  }
  return unresolved;
}

export async function retireOtherHrmsSources(tenantId: string, acceptedSourceKey: string): Promise<number> {
  const db = prisma as any;
  if (!db.territory?.findMany) return 0;
  const old = await db.territory.findMany({
    where: { tenantId, source: "hrms", hrmsSourceKey: { not: acceptedSourceKey }, isActive: true },
    select: { id: true, headquarterOrgUnitId: true },
  });
  for (const row of old) {
    await transact(async (tx) => {
      await tx.territory.update({
        where: { id: row.id },
        data: { isActive: false, readiness: "source_removed", managerId: null, headAssignmentSource: null },
      });
      if (row.headquarterOrgUnitId) {
        await tx.orgUnit.update({
          where: { id: row.headquarterOrgUnitId },
          data: { isActive: false, headUserId: null },
        });
      }
    });
  }
  return old.length;
}
