import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export const ORG_IMPORT_SIGNATURE = "MGAVENZA_ORG_ROUTE_AREA_V1";
export type OrgImportRow = { row: number; values: Record<string, string> };

const value = (row: OrgImportRow, header: string) => {
  const found = Object.entries(row.values).find(([key]) => key.replace(/\*/g, "").trim().toLowerCase() === header.toLowerCase());
  return String(found?.[1] ?? "").trim().replace(/\s+/g, " ");
};
const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();

export async function orgImportTemplate(headquarters: Array<{ name: string }>) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Routes and Areas");
  sheet.addRow(["Headquarter *", "Route *", "Area"]);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  sheet.columns = [{ width: 35 }, { width: 35 }, { width: 35 }];
  const refs = workbook.addWorksheet("Headquarters");
  refs.addRow(["Headquarter"]);
  for (const hq of headquarters.sort((a, b) => a.name.localeCompare(b.name))) refs.addRow([hq.name]);
  refs.getColumn(1).width = 40;
  const how = workbook.addWorksheet("How to Use");
  how.addRows([
    ["Neusaat Avenza — Route and Area bulk upload"],
    ["Headquarters are fixed master records and are never created by this file."],
    ["Route is required. Area is optional. Existing names are reused case-insensitively."],
    ["New Routes and Areas are created only after the preview is confirmed."],
  ]);
  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", ORG_IMPORT_SIGNATURE], ["generated", new Date().toISOString()]]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function checkOrgImport(db: Tx, tenantId: string, rows: OrgImportRow[]) {
  const headquarters = await db.territory.findMany({
    where: { tenantId, isActive: true },
    select: { id: true, name: true, headquarterOrgUnitId: true },
  });
  const results: any[] = [];
  const inputs = new Map<number, { headquarterId: string; rootId: string; route: string; area: string | null }>();
  for (const row of rows) {
    const headquarter = value(row, "headquarter");
    const routeName = value(row, "route");
    const areaName = value(row, "area");
    const errors: Array<{ column: string; message: string }> = [];
    if (!headquarter) errors.push({ column: "Headquarter", message: "is required" });
    if (!routeName) errors.push({ column: "Route", message: "is required" });
    const matches = headquarters.filter((hq) => nameKey(hq.name) === nameKey(headquarter));
    if (headquarter && matches.length !== 1) errors.push({ column: "Headquarter", message: matches.length ? "is ambiguous" : "does not exist" });
    const hq = matches[0];
    if (hq && !hq.headquarterOrgUnitId) errors.push({ column: "Headquarter", message: "has no Org Chart root" });
    if (errors.length) {
      results.push({ row: row.row, name: [routeName, areaName].filter(Boolean).join(" / "), status: "error", errors });
      continue;
    }
    const routes = await db.orgUnit.findMany({
      where: { tenantId, parentId: hq!.headquarterOrgUnitId!, type: "zone", isActive: true },
      select: { id: true, name: true },
    });
    const routeMatches = routes.filter((unit) => nameKey(unit.name) === nameKey(routeName));
    if (routeMatches.length > 1) {
      results.push({ row: row.row, name: [routeName, areaName].filter(Boolean).join(" / "), status: "error", errors: [{ column: "Route", message: "is ambiguous" }] });
      continue;
    }
    const route = routeMatches[0] ?? null;
    const areas = route && areaName ? await db.orgUnit.findMany({
      where: { tenantId, parentId: route.id, type: "area", isActive: true }, select: { id: true, name: true },
    }) : [];
    const areaMatches = areas.filter((unit) => nameKey(unit.name) === nameKey(areaName));
    if (areaMatches.length > 1) {
      results.push({ row: row.row, name: [routeName, areaName].filter(Boolean).join(" / "), status: "error", errors: [{ column: "Area", message: "is ambiguous" }] });
      continue;
    }
    const area = areaMatches[0] ?? null;
    const existing = !!route && (!areaName || !!area);
    results.push({
      row: row.row, name: [routeName, areaName].filter(Boolean).join(" / "),
      status: existing ? "duplicate" : "ready", errors: [],
      message: existing ? "Route/Area already exists" : [!route ? "New Route" : null, areaName && !area ? "New Area" : null].filter(Boolean).join(" · "),
    });
    if (!existing) inputs.set(row.row, { headquarterId: hq!.id, rootId: hq!.headquarterOrgUnitId!, route: routeName, area: areaName || null });
  }
  return {
    rows: results, inputs,
    summary: {
      total: results.length,
      ready: results.filter((item) => item.status === "ready").length,
      errors: results.filter((item) => item.status === "error").length,
      duplicates: results.filter((item) => item.status === "duplicate").length,
    },
  };
}

export async function commitOrgImportRow(tx: Tx, tenantId: string, input: { rootId: string; route: string; area: string | null }) {
  let route = (await tx.orgUnit.findMany({
    where: { tenantId, parentId: input.rootId, type: "zone", isActive: true },
  })).find((unit) => nameKey(unit.name) === nameKey(input.route));
  route ??= await tx.orgUnit.create({ data: { tenantId, parentId: input.rootId, type: "zone", name: input.route, source: "manual" } });
  if (!input.area) return { routeId: route.id, areaId: null };
  let area = (await tx.orgUnit.findMany({
    where: { tenantId, parentId: route.id, type: "area", isActive: true },
  })).find((unit) => nameKey(unit.name) === nameKey(input.area!));
  area ??= await tx.orgUnit.create({ data: { tenantId, parentId: route.id, type: "area", name: input.area, source: "manual" } });
  return { routeId: route.id, areaId: area.id };
}
