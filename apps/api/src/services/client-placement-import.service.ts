import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";
import { materializePlacement, preparePlacement, type PlacementIntent } from "./client-org-placement.service.js";
import type { ClientType } from "./client-changes.service.js";

type Tx = Prisma.TransactionClient;
export const PLACEMENT_IMPORT_SIGNATURE = (type: ClientType) => `MGAVENZA_CLIENT_PLACEMENT_${type.toUpperCase()}_V1`;
export type PlacementImportRow = { row: number; values: Record<string, string> };

const table = (db: any, type: ClientType) => db[type];
const value = (row: PlacementImportRow, header: string) => String(
  Object.entries(row.values).find(([key]) => key.replace(/\*/g, "").trim().toLowerCase() === header.toLowerCase())?.[1] ?? "",
).trim().replace(/\s+/g, " ");
const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();

export async function clientPlacementTemplate(
  type: ClientType,
  clients: Array<{ code: string | null; name: string; territoryRef?: { name: string } | null; orgUnit?: any }>,
) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Client placement");
  sheet.addRow(["Client Code *", "Client Name", "Headquarter *", "Route", "Area"]);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  sheet.columns = [{ width: 20 }, { width: 35 }, { width: 35 }, { width: 30 }, { width: 30 }];
  for (const client of clients) {
    const unit = client.orgUnit;
    const route = unit?.type === "zone" ? unit : unit?.type === "area" ? unit.parent : null;
    const area = unit?.type === "area" ? unit : null;
    sheet.addRow([client.code ?? "", client.name, client.territoryRef?.name ?? "", route?.name ?? "", area?.name ?? ""]);
  }
  const how = workbook.addWorksheet("How to Use");
  how.addRows([
    ["Update client placement only. Other client details are ignored."],
    ["Client Code is immutable and identifies the record."],
    ["Headquarter must exist. Route and Area may be existing or new; Area requires Route."],
  ]);
  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", PLACEMENT_IMPORT_SIGNATURE(type)], ["generated", new Date().toISOString()]]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function checkClientPlacementImport(
  db: Tx,
  tenantId: string,
  type: ClientType,
  rows: PlacementImportRow[],
  allowedHeadquarters: string[] | null,
) {
  const results: any[] = [];
  const inputs = new Map<number, { clientId: string; territoryId: string; territoryName: string; placement: PlacementIntent }>();
  for (const row of rows) {
    const code = value(row, "client code");
    const headquarterName = value(row, "headquarter");
    const route = value(row, "route");
    const area = value(row, "area");
    const errors: Array<{ column: string; message: string }> = [];
    if (!code) errors.push({ column: "Client Code", message: "is required" });
    if (!headquarterName) errors.push({ column: "Headquarter", message: "is required" });
    if (area && !route) errors.push({ column: "Area", message: "requires a Route" });
    const client = code ? await table(db, type).findFirst({
      where: { tenantId, code: { equals: code, mode: "insensitive" } },
      select: { id: true, name: true, territoryId: true, orgUnitId: true },
    }) : null;
    if (code && !client) errors.push({ column: "Client Code", message: "was not found" });
    const headquarters = headquarterName
      ? (await db.territory.findMany({
          where: { tenantId, isActive: true },
          select: { id: true, name: true },
        })).filter((hq: { name: string }) => nameKey(hq.name) === nameKey(headquarterName))
      : [];
    if (headquarterName && headquarters.length !== 1) {
      errors.push({ column: "Headquarter", message: headquarters.length ? "is ambiguous" : "does not exist" });
    }
    const hq = headquarters[0];
    if (hq && allowedHeadquarters !== null && !allowedHeadquarters.includes(hq.id)) {
      errors.push({ column: "Headquarter", message: "is outside your writable scope" });
    }
    let placement: PlacementIntent = null;
    if (errors.length === 0 && hq && route) {
      try {
        placement = (await preparePlacement(db, tenantId, hq.id, {
          route: { name: route },
          area: area ? { name: area } : null,
        })) ?? null;
      } catch (error) {
        errors.push({ column: "Route / Area", message: (error as Error).message });
      }
    }
    if (errors.length) {
      results.push({ row: row.row, name: client?.name ?? code, status: "error", errors });
      continue;
    }
    const unchanged = client!.territoryId === hq!.id && (
      placement === null ? client!.orgUnitId === null :
      "id" in placement.route && (!placement.area || "id" in placement.area) &&
      client!.orgUnitId === (placement.area && "id" in placement.area ? placement.area.id : placement.route.id)
    );
    results.push({
      row: row.row,
      name: client!.name,
      status: unchanged ? "duplicate" : "ready",
      errors: [],
      message: unchanged ? "Placement is already current" : "Ready to update placement",
    });
    if (!unchanged) inputs.set(row.row, {
      clientId: client!.id,
      territoryId: hq!.id,
      territoryName: hq!.name,
      placement,
    });
  }
  return {
    rows: results,
    inputs,
    summary: {
      total: results.length,
      ready: results.filter((item) => item.status === "ready").length,
      errors: results.filter((item) => item.status === "error").length,
      duplicates: results.filter((item) => item.status === "duplicate").length,
    },
  };
}

export async function commitClientPlacementImport(
  tx: Tx,
  tenantId: string,
  type: ClientType,
  input: { clientId: string; territoryId: string; territoryName: string; placement: PlacementIntent },
) {
  const orgUnitId = await materializePlacement(tx, tenantId, input.territoryId, input.placement);
  await table(tx, type).update({
    where: { id: input.clientId },
    data: { territoryId: input.territoryId, territory: input.territoryName, orgUnitId, masterVersion: { increment: 1 } },
  });
  return { id: input.clientId, orgUnitId };
}
